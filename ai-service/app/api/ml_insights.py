from typing import Any
from uuid import uuid4

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text

from app.api.text_to_sql import require_service_key
from app.config import engine
from app.ml.anomaly_detection import detect_with_artifact, train_anomaly_model
from app.ml.forecasting import predict_with_artifact
from app.ml.train_forecast import train_forecast_model

router = APIRouter(
    prefix="/api/v1/ml",
    dependencies=[Depends(require_service_key)],
)


def _compute_system_db_insights() -> dict[str, Any]:
    if engine is None:
        raise RuntimeError("DATABASE_URL is not configured.")

    with engine.connect() as connection:
        products_df = pd.read_sql(
            text(
                'SELECT id, name, title, brand, location, price::float AS price, "createdAt" '
                'FROM "Product" ORDER BY "createdAt" DESC'
            ),
            connection,
        )
        orders_df = pd.read_sql(
            text(
                'SELECT id, "productId", amount::float AS amount, currency, status::text AS status, '
                '"paidAt", "createdAt" FROM "ProductOrder" ORDER BY "createdAt" ASC'
            ),
            connection,
        )

    total_products = int(len(products_df))
    total_orders = int(len(orders_df))

    if orders_df.empty and products_df.empty:
        return {
            "source": "postgresql",
            "summary": {
                "totalProducts": 0,
                "totalOrders": 0,
                "paidRevenue": 0,
                "totalForecastUnits": 0,
                "recommendedStockUnits": 0,
                "topFutureProduct": "No products yet",
                "criticalRestockCount": 0,
                "anomalyDaysDetected": 0,
                "forecastHorizonDays": 14,
            },
            "tierDistribution": [],
            "topFutureProducts": [],
            "forecastTrend": [],
            "restockRecommendations": [],
        }

    # 1. Order status distribution for Pie Chart (PAID vs UNPAID / others)
    if not orders_df.empty:
        status_counts = orders_df["status"].value_counts()
        tier_distribution = [
            {"tier": str(status), "count": int(count)}
            for status, count in status_counts.items()
        ]
    else:
        tier_distribution = [{"tier": "NO_ORDERS", "count": 0}]

    # 2. Paid revenue & daily time-series for ML Forecasting & Anomaly Detection
    paid_orders = (
        orders_df[orders_df["status"] == "PAID"].copy()
        if not orders_df.empty
        else pd.DataFrame()
    )
    paid_revenue = float(paid_orders["amount"].sum()) if not paid_orders.empty else 0.0

    orders_for_series = paid_orders if not paid_orders.empty else orders_df
    forecast_trend: list[dict[str, Any]] = []
    total_forecast_units = 0
    anomaly_count = 0

    if not orders_for_series.empty:
        orders_for_series = orders_for_series.copy()
        orders_for_series["date"] = pd.to_datetime(
            orders_for_series["createdAt"]
        ).dt.strftime("%Y-%m-%d")
        daily_df = (
            orders_for_series.groupby("date", as_index=False)
            .agg(orderCount=("id", "count"), revenue=("amount", "sum"))
            .sort_values("date")
            .reset_index(drop=True)
        )
        rows = daily_df.to_dict(orient="records")

        # Run project's ML Forecast model if >= 5 distinct dates, else project from daily average
        if len(daily_df) >= 5:
            try:
                fc_artifact, _, _ = train_forecast_model(
                    dataset_id=uuid4(),
                    date_column="date",
                    value_column="orderCount",
                    data_version="live-db",
                    rows=rows,
                )
                fc_pred = predict_with_artifact(fc_artifact, periods=14)
                for pt in fc_pred.get("forecast", []):
                    val = round(float(pt["value"]), 2)
                    forecast_trend.append(
                        {"date": str(pt["date"])[:10], "forecastSales": val}
                    )
                total_forecast_units = max(
                    1,
                    int(round(sum(pt["forecastSales"] for pt in forecast_trend))),
                )
            except ValueError:
                pass

        if not forecast_trend:
            avg_daily_orders = max(1.0, float(daily_df["orderCount"].mean()))
            last_date = pd.to_datetime(daily_df["date"].iloc[-1])
            for day_offset in range(1, 15):
                next_date = (last_date + pd.Timedelta(days=day_offset)).strftime(
                    "%Y-%m-%d"
                )
                projected = round(avg_daily_orders * (1.0 + 0.01 * day_offset), 2)
                forecast_trend.append(
                    {"date": next_date, "forecastSales": projected}
                )
            total_forecast_units = max(
                1, int(round(sum(pt["forecastSales"] for pt in forecast_trend)))
            )

        # Run project's ML Anomaly Detection if >= 20 rows, else IQR/z-score check
        if len(rows) >= 20:
            try:
                anom_artifact, _, _ = train_anomaly_model(
                    dataset_id=uuid4(),
                    feature_columns=["orderCount", "revenue"],
                    data_version="live-db",
                    rows=rows,
                )
                anom_res = detect_with_artifact(anom_artifact, rows)
                anomaly_count = int(anom_res.get("anomalyCount", 0))
            except ValueError:
                anomaly_count = 0
        elif len(daily_df) >= 3:
            mean_rev = float(daily_df["revenue"].mean())
            std_rev = float(daily_df["revenue"].std()) or 0.0
            if std_rev > 0:
                anomaly_count = int(
                    ((daily_df["revenue"] - mean_rev).abs() > 2 * std_rev).sum()
                )

    recommended_stock_units = int(round(total_forecast_units * 1.15))

    # 3. Per-product demand & Senior Manager replenishment recommendations
    if not orders_df.empty:
        product_stats = (
            orders_df.groupby("productId", as_index=False)
            .agg(
                totalOrders=("id", "count"),
                paidOrders=("status", lambda s: int((s == "PAID").sum())),
                totalAmount=("amount", "sum"),
            )
        )
        merged_products = products_df.merge(
            product_stats, left_on="id", right_on="productId", how="left"
        )
    else:
        merged_products = products_df.copy()
        merged_products["totalOrders"] = 0
        merged_products["paidOrders"] = 0
        merged_products["totalAmount"] = 0.0

    merged_products["totalOrders"] = (
        merged_products["totalOrders"].fillna(0).astype(int)
    )
    merged_products["paidOrders"] = (
        merged_products["paidOrders"].fillna(0).astype(int)
    )
    merged_products["totalAmount"] = (
        merged_products["totalAmount"].fillna(0.0).astype(float)
    )
    merged_products = merged_products.sort_values(
        ["totalOrders", "totalAmount", "price"], ascending=[False, False, False]
    ).reset_index(drop=True)

    sum_orders = max(1, int(merged_products["totalOrders"].sum()))
    top_future_products = []
    restock_recommendations = []
    critical_count = 0

    for idx, row in merged_products.head(8).iterrows():
        order_count = int(row["totalOrders"])
        share = order_count / sum_orders if order_count > 0 else (1.0 / max(1, total_products))
        projected_units = max(1, int(round(share * total_forecast_units)))
        recommended_stock = max(2, int(round(projected_units * 1.15)))

        if idx == 0 or order_count >= max(3, sum_orders * 0.4):
            priority = "CRITICAL"
            critical_count += 1
            tier = "PEAK_SALES"
            action = "High demand product — restock immediately (+15% safety buffer)"
        elif order_count > 0:
            priority = "HIGH"
            critical_count += 1
            tier = "HIGH_SALES"
            action = "Active order velocity — schedule replenishment batch"
        else:
            priority = "MODERATE"
            tier = "LOW_SALES"
            action = "New/low-order item — promote or maintain base stock"

        if idx < 6:
            top_future_products.append(
                {
                    "product": str(row["name"]),
                    "projectedDemand": projected_units,
                    "recommendedStock": recommended_stock,
                }
            )

        restock_recommendations.append(
            {
                "product": str(row["name"]),
                "demandTier": tier,
                "projectedUnits": projected_units,
                "recommendedInstallStock": recommended_stock,
                "promoItems": int(row["paidOrders"]),
                "priority": priority,
                "managerAction": action,
            }
        )

    top_product_name = (
        str(merged_products.iloc[0]["name"])
        if not merged_products.empty
        else "No products yet"
    )

    return {
        "source": "postgresql",
        "summary": {
            "totalProducts": total_products,
            "totalOrders": total_orders,
            "paidRevenue": round(paid_revenue, 2),
            "totalForecastUnits": total_forecast_units,
            "recommendedStockUnits": recommended_stock_units,
            "topFutureProduct": top_product_name,
            "criticalRestockCount": critical_count,
            "anomalyDaysDetected": anomaly_count,
            "forecastHorizonDays": len(forecast_trend),
        },
        "tierDistribution": tier_distribution,
        "topFutureProducts": top_future_products,
        "forecastTrend": forecast_trend,
        "restockRecommendations": restock_recommendations,
    }


@router.get("/dashboard-insights")
def get_ml_dashboard_insights() -> dict[str, Any]:
    try:
        return _compute_system_db_insights()
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail=f"Failed to compute live system ML insights: {error}",
        ) from error
