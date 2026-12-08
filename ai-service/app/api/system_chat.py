import json
import re
from typing import Any

import httpx
import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from app.api.text_to_sql import require_service_key
from app.config import OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL, engine

router = APIRouter(
    prefix="/api/v1/system",
    dependencies=[Depends(require_service_key)],
)

STOPWORDS = {
    "i", "me", "my", "need", "want", "looking", "for", "a", "an", "the", "show",
    "find", "give", "all", "products", "product", "company", "companies", "brand",
    "brands", "buy", "get", "please", "is", "are", "was", "were", "in", "on",
    "of", "to", "with", "about", "from", "have", "has", "do", "does", "can",
    "you", "tell", "which", "what", "who", "how", "many", "much", "any",
}


class SystemChatRequest(BaseModel):
    question: str
    mediaType: str | None = None
    mediaName: str | None = None
    imageDataUrl: str | None = None


def _describe_image_with_openai(image_data_url: str, question: str) -> str:
    if not OPENAI_API_KEY or not image_data_url.startswith("data:image/"):
        return ""
    try:
        response = httpx.post(
            f"{OPENAI_BASE_URL}/chat/completions",
            headers={
                "Authorization": f"Bearer {OPENAI_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "model": OPENAI_MODEL,
                "messages": [
                    {
                        "role": "system",
                        "content": (
                            "Identify the product, category, or item in this image in 2-5 concise keywords "
                            "(e.g. 'wireless headphone', 'smart watch', 'burger'). Return only the keywords."
                        ),
                    },
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": question or "Identify this product"},
                            {"type": "image_url", "image_url": {"url": image_data_url}},
                        ],
                    },
                ],
                "max_tokens": 40,
            },
            timeout=15.0,
        )
        if response.status_code == 200:
            data = response.json()
            return (
                data.get("choices", [{}])[0]
                .get("message", {})
                .get("content", "")
                .strip()
            )
    except Exception:
        return ""
    return ""


def _extract_keywords(text_input: str) -> list[str]:
    tokens = re.findall(r"[a-zA-Z0-9]+", text_input.lower())
    keywords = [t for t in tokens if len(t) >= 2 and t not in STOPWORDS]
    expanded: list[str] = []
    for kw in keywords:
        expanded.append(kw)
        if kw.endswith("s") and len(kw) > 3:
            expanded.append(kw[:-1])
    return list(dict.fromkeys(expanded))


def _ask_llm_with_db_context(
    question: str,
    catalog_rows: list[dict[str, Any]],
    order_summary_rows: list[dict[str, Any]],
    total_orders: int,
    paid_revenue: float,
    vision_hint: str,
) -> dict[str, Any] | None:
    if not OPENAI_API_KEY:
        return None
    context_payload = {
        "total_products": len(catalog_rows),
        "total_orders": total_orders,
        "paid_revenue_bdt": paid_revenue,
        "products_catalog": catalog_rows[:30],
        "order_status_breakdown": order_summary_rows,
        "image_detected_keywords": vision_hint or None,
    }
    system_prompt = (
        "You are NOVIQ, a helpful AI Business Intelligence & Shopping Assistant. "
        "You MUST answer using ONLY the live PostgreSQL database context provided below. "
        "Understand typos (e.g. 'height sell' = highest selling, 'low sell' = lowest selling, "
        "'best product' = top-selling product), greetings ('Hello', 'Hi'), and product/company requests "
        "(e.g. 'I need a headphone').\n"
        "Respond strictly as a JSON object with keys:\n"
        '- "mode": "CONVERSATIONAL" or "SQL_QUERY"\n'
        '- "intent": one of "GREETING", "TOP_SELLING", "LOW_SELLING", "REVENUE", "PRODUCT_SEARCH", "GENERAL"\n'
        '- "summary": concise, natural, exact answer grounded in the database\n'
        '- "findings": array of 1-3 short bullet strings with exact numbers/brands/products\n'
        '- "recommendations": array of 1-2 helpful next steps\n'
    )
    try:
        response = httpx.post(
            f"{OPENAI_BASE_URL}/chat/completions",
            headers={
                "Authorization": f"Bearer {OPENAI_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "model": OPENAI_MODEL,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": f"User message: {question}\n\nLive PostgreSQL Data:\n{json.dumps(context_payload)}",
                    },
                ],
                "max_tokens": 350,
                "temperature": 0.2,
            },
            timeout=20.0,
        )
        if response.status_code == 200:
            content = (
                response.json()
                .get("choices", [{}])[0]
                .get("message", {})
                .get("content", "")
            )
            return json.loads(content)
    except Exception:
        return None
    return None


@router.post("/chat")
def system_database_chat(request: SystemChatRequest) -> dict[str, Any]:
    if engine is None:
        raise HTTPException(status_code=503, detail="DATABASE_URL is not configured.")

    raw_question = request.question.strip()
    vision_hint = ""
    if request.imageDataUrl:
        vision_hint = _describe_image_with_openai(request.imageDataUrl, raw_question)

    combined_query = " ".join(
        part for part in [raw_question, vision_hint, request.mediaName or ""] if part
    ).strip()
    q_lower = combined_query.lower()

    with engine.connect() as connection:
        products_df = pd.read_sql(
            text(
                'SELECT id, name, title, description, brand, location, price::float AS price '
                'FROM "Product" ORDER BY "createdAt" DESC'
            ),
            connection,
        )
        orders_df = pd.read_sql(
            text(
                'SELECT id, "productId", amount::float AS amount, currency, '
                'status::text AS status, "createdAt" '
                'FROM "ProductOrder" ORDER BY "createdAt" DESC'
            ),
            connection,
        )

    if not orders_df.empty and not products_df.empty:
        agg = (
            orders_df.groupby("productId", as_index=False)
            .agg(
                total_orders=("id", "count"),
                paid_orders=("status", lambda s: int((s == "PAID").sum())),
                paid_revenue=(
                    "amount",
                    lambda s: float(s[orders_df.loc[s.index, "status"] == "PAID"].sum()),
                ),
            )
        )
        catalog_df = products_df.merge(
            agg, left_on="id", right_on="productId", how="left"
        )
    else:
        catalog_df = products_df.copy()
        catalog_df["total_orders"] = 0
        catalog_df["paid_orders"] = 0
        catalog_df["paid_revenue"] = 0.0

    if not catalog_df.empty:
        catalog_df["total_orders"] = catalog_df["total_orders"].fillna(0).astype(int)
        catalog_df["paid_orders"] = catalog_df["paid_orders"].fillna(0).astype(int)
        catalog_df["paid_revenue"] = catalog_df["paid_revenue"].fillna(0.0).astype(float)

    catalog_rows = [
        {
            "product": str(r["name"]),
            "title": str(r["title"]),
            "company": str(r["brand"]),
            "location": str(r["location"]),
            "price_bdt": float(r["price"]),
            "total_orders": int(r["total_orders"]),
            "paid_orders": int(r["paid_orders"]),
            "paid_revenue": float(r["paid_revenue"]),
        }
        for _, r in catalog_df.iterrows()
    ]

    status_df = (
        orders_df.groupby("status", as_index=False)
        .agg(orders=("id", "count"), amount=("amount", "sum"))
        if not orders_df.empty
        else pd.DataFrame(columns=["status", "orders", "amount"])
    )
    order_summary_rows = [
        {
            "status": str(r["status"]),
            "orders": int(r["orders"]),
            "amount": float(r["amount"]),
        }
        for _, r in status_df.iterrows()
    ]
    paid_total = (
        float(orders_df.loc[orders_df["status"] == "PAID", "amount"].sum())
        if not orders_df.empty
        else 0.0
    )

    # Try LLM first so greetings, typos ("height sell", "best product"), and natural queries get exact answers
    llm_result = _ask_llm_with_db_context(
        question=combined_query,
        catalog_rows=catalog_rows,
        order_summary_rows=order_summary_rows,
        total_orders=int(len(orders_df)),
        paid_revenue=paid_total,
        vision_hint=vision_hint,
    )

    if llm_result:
        intent = str(llm_result.get("intent", "GENERAL")).upper()
        if intent == "GREETING":
            return {
                "mode": "CONVERSATIONAL",
                "sql": None,
                "summary": llm_result.get("summary", "Hello! How can I help you explore your system data today?"),
                "findings": llm_result.get("findings", []),
                "recommendations": llm_result.get("recommendations", []),
                "rows": [],
                "rowCount": 0,
                "chartConfiguration": {"type": "TABLE", "xAxis": None, "series": []},
            }
        if intent == "REVENUE":
            return {
                "mode": "SQL_QUERY",
                "sql": 'SELECT status, COUNT(id) AS orders, SUM(amount) AS amount FROM "ProductOrder" GROUP BY status;',
                "summary": llm_result.get("summary", ""),
                "findings": llm_result.get("findings", []),
                "recommendations": llm_result.get("recommendations", []),
                "rows": order_summary_rows,
                "rowCount": len(order_summary_rows),
                "chartConfiguration": {
                    "type": "PIE_CHART" if len(order_summary_rows) >= 2 else "TABLE",
                    "xAxis": "status",
                    "series": ["orders"],
                },
            }
        if intent in {"TOP_SELLING", "LOW_SELLING"}:
            ascending = intent == "LOW_SELLING"
            sorted_rows = sorted(
                catalog_rows,
                key=lambda x: (x["total_orders"], x["paid_revenue"]),
                reverse=not ascending,
            )
            return {
                "mode": "SQL_QUERY",
                "sql": (
                    'SELECT p.name AS product, p.brand AS company, p.location, p.price, '
                    'COUNT(o.id) AS total_orders FROM "Product" p '
                    'LEFT JOIN "ProductOrder" o ON o."productId" = p.id '
                    f'GROUP BY p.id ORDER BY total_orders {"ASC" if ascending else "DESC"};'
                ),
                "summary": llm_result.get("summary", ""),
                "findings": llm_result.get("findings", []),
                "recommendations": llm_result.get("recommendations", []),
                "rows": sorted_rows[:10],
                "rowCount": len(sorted_rows[:10]),
                "chartConfiguration": {
                    "type": "BAR_CHART" if len(sorted_rows) >= 2 else "TABLE",
                    "xAxis": "product",
                    "series": ["total_orders"],
                },
            }
        # PRODUCT_SEARCH or GENERAL
        keywords = _extract_keywords(combined_query)
        matched = [
            r
            for r in catalog_rows
            if any(
                kw
                in f"{r['product']} {r['title']} {r['company']} {r['location']}".lower()
                for kw in keywords
            )
        ] if keywords else []
        display_rows = matched if matched else catalog_rows[:10]
        return {
            "mode": "SQL_QUERY" if matched else "CONVERSATIONAL",
            "sql": 'SELECT name AS product, title, brand AS company, location, price FROM "Product";'
            if matched
            else None,
            "summary": llm_result.get("summary", ""),
            "findings": llm_result.get("findings", []),
            "recommendations": llm_result.get("recommendations", []),
            "rows": display_rows,
            "rowCount": len(display_rows),
            "chartConfiguration": {
                "type": "BAR_CHART" if len(display_rows) >= 2 else "TABLE",
                "xAxis": "product",
                "series": ["price_bdt"],
            },
        }

    # Fallback if OpenAI is unavailable
    if re.search(r"\b(hello|hi|hey|salam|assalam)\b", q_lower):
        return {
            "mode": "CONVERSATIONAL",
            "sql": None,
            "summary": (
                f"Hello! I'm NOVIQ, connected to your live PostgreSQL database "
                f"({len(catalog_rows)} product(s) and {len(orders_df)} order(s)). Ask me anything!"
            ),
            "findings": [],
            "recommendations": [
                "Ask: 'Which product sold the most?', 'Which product has low sales?', or 'What is the total revenue?'",
            ],
            "rows": [],
            "rowCount": 0,
            "chartConfiguration": {"type": "TABLE", "xAxis": None, "series": []},
        }

    if any(w in q_lower for w in ["low", "least", "slow", "underperform", "worst"]):
        sorted_rows = sorted(
            catalog_rows, key=lambda x: (x["total_orders"], x["paid_revenue"])
        )
        low = sorted_rows[0] if sorted_rows else None
        return {
            "mode": "SQL_QUERY",
            "sql": 'SELECT p.name AS product, p.brand AS company, COUNT(o.id) AS total_orders FROM "Product" p LEFT JOIN "ProductOrder" o ON o."productId" = p.id GROUP BY p.id ORDER BY total_orders ASC;',
            "summary": (
                f"Lowest-selling product in your database is '{low['product']}' by {low['company']} "
                f"({low['total_orders']} orders, {low['paid_revenue']:,.2f} BDT paid revenue)."
                if low
                else "No products found."
            ),
            "findings": [f"{low['product']} ({low['company']}) — {low['total_orders']} orders"] if low else [],
            "recommendations": ["Run a promotional discount or bundle offer for low-selling products."],
            "rows": sorted_rows[:10],
            "rowCount": len(sorted_rows[:10]),
            "chartConfiguration": {"type": "BAR_CHART" if len(sorted_rows) >= 2 else "TABLE", "xAxis": "product", "series": ["total_orders"]},
        }

    if any(w in q_lower for w in ["best", "high", "height", "top", "most", "max"]):
        sorted_rows = sorted(
            catalog_rows, key=lambda x: (x["total_orders"], x["paid_revenue"]), reverse=True
        )
        top = sorted_rows[0] if sorted_rows else None
        return {
            "mode": "SQL_QUERY",
            "sql": 'SELECT p.name AS product, p.brand AS company, COUNT(o.id) AS total_orders FROM "Product" p LEFT JOIN "ProductOrder" o ON o."productId" = p.id GROUP BY p.id ORDER BY total_orders DESC;',
            "summary": (
                f"Top-selling product is '{top['product']}' by {top['company']} "
                f"({top['total_orders']} orders, {top['paid_revenue']:,.2f} BDT paid revenue)."
                if top
                else "No products found."
            ),
            "findings": [f"{top['product']} ({top['company']}) — {top['total_orders']} orders"] if top else [],
            "recommendations": ["Maintain safety stock for top-performing items."],
            "rows": sorted_rows[:10],
            "rowCount": len(sorted_rows[:10]),
            "chartConfiguration": {"type": "BAR_CHART" if len(sorted_rows) >= 2 else "TABLE", "xAxis": "product", "series": ["total_orders"]},
        }

    return {
        "mode": "CONVERSATIONAL",
        "sql": None,
        "summary": f"Your live system currently has {len(catalog_rows)} product(s) and {len(orders_df)} order(s) ({paid_total:,.2f} BDT paid revenue).",
        "findings": [
            f"{r['product']} by {r['company']} ({r['location']}) — {r['price_bdt']:,.2f} BDT, {r['total_orders']} orders"
            for r in catalog_rows[:5]
        ],
        "recommendations": ["Try asking about top-selling products, low-selling products, revenue, or search for a product name."],
        "rows": catalog_rows[:10],
        "rowCount": len(catalog_rows[:10]),
        "chartConfiguration": {"type": "TABLE", "xAxis": None, "series": []},
    }
