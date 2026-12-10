"use client";

import { useEffect, useState } from "react";
import { BarChart3, CheckCircle2, ShoppingBag } from "lucide-react";
import { ApiError, apiRequest } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ResultChart } from "@/components/result-visual";
import {
	EmptyState,
	ErrorNotice,
	LoadingBlock,
	PageHeading,
	StatusPill,
} from "@/components/ui";

type ProductSalesSummary = {
	productId: string;
	name: string;
	brand: string;
	paidOrders: number;
	totalOrders: number;
	paidRevenue: number;
};

type AdminOrder = {
	id: string;
	amount: number | string;
	currency: string;
	status: string;
	bkashTrxId: string | null;
	paidAt: string | null;
	createdAt: string;
	product: { id: string; name: string; title: string; brand: string };
	user: { id: string; name: string; email: string };
};

type AdminSalesReport = {
	summary: {
		totalPaidRevenue: number;
		totalPaidOrders: number;
		totalOrders: number;
	};
	productBreakdown: ProductSalesSummary[];
	orders: AdminOrder[];
};

const formatCurrency = (amount: number | string, currency = "BDT") =>
	new Intl.NumberFormat(undefined, {
		style: "currency",
		currency,
		maximumFractionDigits: 2,
	}).format(Number(amount));

export default function AdminSalesPage() {
	const { user } = useSession();
	const [report, setReport] = useState<AdminSalesReport | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";

	useEffect(() => {
		if (!isAdmin) {
			setLoading(false);
			return;
		}
		let active = true;
		apiRequest<AdminSalesReport>("/payments/admin/sales")
			.then((res) => {
				if (active) setReport(res.data);
			})
			.catch((caught: unknown) => {
				if (active) {
					setError(
						caught instanceof ApiError
							? caught.message
							: "Admin sales report could not be loaded.",
					);
				}
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [isAdmin]);

	if (!isAdmin) return null;

	const breakdownChartRows = (report?.productBreakdown ?? [])
		.slice(0, 8)
		.map((item) => ({
			product: item.name,
			paidRevenue: item.paidRevenue,
			paidOrders: item.paidOrders,
		}));

	return (
		<>
			<PageHeading
				eyebrow="ADMIN REVENUE & ORDERS"
				title="Product sales report"
				description="Track every sold product, paid revenue in BDT, and customer order status."
			/>
			{error && <ErrorNotice message={error} />}
			{loading ? (
				<LoadingBlock label="Loading sales report" />
			) : !report ? null : (
				<div style={{ fontSize: "16px" }}>
					<section className="stat-grid" aria-label="Sales summary">
						<article className="stat-card">
							<div className="stat-icon icon-mint">
								<BarChart3 size={18} />
							</div>
							<div className="stat-label" style={{ fontSize: "13px" }}>TOTAL PAID REVENUE</div>
							<div className="stat-value" style={{ fontSize: "32px" }}>
								{formatCurrency(report.summary.totalPaidRevenue)}
							</div>
							<div className="stat-foot" style={{ fontSize: "14px" }}>Confirmed bKash payments</div>
						</article>
						<article className="stat-card">
							<div className="stat-icon icon-indigo">
								<CheckCircle2 size={18} />
							</div>
							<div className="stat-label" style={{ fontSize: "13px" }}>PAID ORDERS</div>
							<div className="stat-value" style={{ fontSize: "32px" }}>
								{report.summary.totalPaidOrders}
							</div>
							<div className="stat-foot" style={{ fontSize: "14px" }}>Completed purchases</div>
						</article>
						<article className="stat-card">
							<div className="stat-icon icon-amber">
								<ShoppingBag size={18} />
							</div>
							<div className="stat-label" style={{ fontSize: "13px" }}>TOTAL ORDERS</div>
							<div className="stat-value" style={{ fontSize: "32px" }}>{report.summary.totalOrders}</div>
							<div className="stat-foot" style={{ fontSize: "14px" }}>
								Includes paid, unpaid, failed &amp; cancelled
							</div>
						</article>
					</section>

					<div
						className="dashboard-bottom-grid"
						style={{
							marginBottom: "20px",
							display: "grid",
							gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
							gap: "20px",
							alignItems: "stretch",
						}}
					>
						<section
							className="panel"
							style={{ height: "100%", display: "flex", flexDirection: "column" }}
						>
							<div className="panel-heading">
								<div>
									<div className="eyebrow" style={{ fontSize: "13px" }}>BY PRODUCT</div>
									<h2 style={{ fontSize: "22px" }}>Revenue per product (BDT)</h2>
								</div>
							</div>
							{breakdownChartRows.length >= 2 ? (
								<ResultChart
									rows={breakdownChartRows}
									configuration={{
										type: "BAR_CHART",
										xAxis: "product",
										series: ["paidRevenue"],
									}}
								/>
							) : (
								<div className="result-table-wrap">
									<table className="result-table" style={{ fontSize: "15px" }}>
										<thead>
											<tr>
												<th style={{ fontSize: "14px" }}>Product</th>
												<th style={{ fontSize: "14px" }}>Brand</th>
												<th style={{ fontSize: "14px" }}>Paid Orders</th>
												<th style={{ fontSize: "14px" }}>Paid Revenue</th>
											</tr>
										</thead>
										<tbody>
											{report.productBreakdown.map((item) => (
												<tr key={item.productId}>
													<td>
														<strong>{item.name}</strong>
													</td>
													<td>{item.brand}</td>
													<td>{item.paidOrders}</td>
													<td>{formatCurrency(item.paidRevenue)}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
						</section>

						<section
							className="panel"
							style={{ height: "100%", display: "flex", flexDirection: "column" }}
						>
							<div className="panel-heading">
								<div>
									<div className="eyebrow" style={{ fontSize: "13px" }}>PRODUCT BREAKDOWN</div>
									<h2 style={{ fontSize: "22px" }}>Units sold &amp; total sales</h2>
								</div>
							</div>
							{report.productBreakdown.length ? (
								<div className="result-table-wrap">
									<table className="result-table" style={{ fontSize: "15px" }}>
										<thead>
											<tr>
												<th style={{ fontSize: "14px" }}>Product</th>
												<th style={{ fontSize: "14px" }}>Brand</th>
												<th style={{ fontSize: "14px" }}>Paid / Total</th>
												<th style={{ fontSize: "14px" }}>Total Sold (BDT)</th>
											</tr>
										</thead>
										<tbody>
											{report.productBreakdown.map((item) => (
												<tr key={item.productId}>
													<td>
														<strong>{item.name}</strong>
													</td>
													<td>{item.brand}</td>
													<td>
														{item.paidOrders} / {item.totalOrders}
													</td>
													<td>
														<strong>{formatCurrency(item.paidRevenue)}</strong>
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							) : (
								<div className="panel-blank">No product orders yet.</div>
							)}
						</section>
					</div>

					<section className="panel seller-list-panel">
						<div className="panel-heading">
							<div>
								<div className="eyebrow" style={{ fontSize: "13px" }}>ORDER HISTORY</div>
								<h2 style={{ fontSize: "22px" }}>All customer orders</h2>
							</div>
						</div>
						{report.orders.length ? (
							<div className="seller-table-scroll">
								<table className="seller-table" style={{ fontSize: "15px" }}>
									<thead>
										<tr>
											<th style={{ fontSize: "14px" }}>Product</th>
											<th style={{ fontSize: "14px" }}>Customer</th>
											<th style={{ fontSize: "14px" }}>Date</th>
											<th style={{ fontSize: "14px" }}>Status</th>
											<th style={{ fontSize: "14px" }}>TrxID</th>
											<th style={{ fontSize: "14px" }}>Amount</th>
										</tr>
									</thead>
									<tbody>
										{report.orders.map((order) => (
											<tr key={order.id}>
												<td>
													<strong>{order.product.name}</strong>
													<div style={{ fontSize: "13px", color: "#667085" }}>
														{order.product.brand}
													</div>
												</td>
												<td>
													<div>{order.user.name}</div>
													<div style={{ fontSize: "13px", color: "#667085" }}>
														{order.user.email}
													</div>
												</td>
												<td>{new Date(order.createdAt).toLocaleString()}</td>
												<td>
													<StatusPill status={order.status} />
												</td>
												<td>{order.bkashTrxId ?? "—"}</td>
												<td>
													<strong>
														{formatCurrency(order.amount, order.currency)}
													</strong>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : (
							<EmptyState
								title="No orders yet"
								description="Customer purchases will appear here once completed."
							/>
						)}
					</section>
				</div>
			)}
		</>
	);
}
