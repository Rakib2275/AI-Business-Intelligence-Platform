"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, FileText } from "lucide-react";
import { ApiError, apiRequest } from "@/lib/api";
import type { QueryRecord } from "@/lib/types";
import { EmptyState, ErrorNotice, LoadingBlock, PageHeading } from "@/components/ui";

export default function ReportsPage() {
	const [queries, setQueries] = useState<QueryRecord[]>([]);
	const [selectedIds, setSelectedIds] = useState<string[]>([]);
	const [title, setTitle] = useState("Business analysis report");
	const [loading, setLoading] = useState(true);
	const [generating, setGenerating] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [liveReport, setLiveReport] = useState<{
		summary: {
			totalProducts?: number;
			totalOrders?: number;
			paidRevenue?: number;
			totalForecastUnits: number;
			recommendedStockUnits: number;
			topFutureProduct: string;
			criticalRestockCount: number;
			anomalyDaysDetected: number;
		};
		tierDistribution: Array<{ tier: string; count: number }>;
		restockRecommendations: Array<{
			product: string;
			demandTier: string;
			projectedUnits: number;
			recommendedInstallStock: number;
			priority: string;
			managerAction: string;
		}>;
	} | null>(null);

	useEffect(() => {
		let active = true;
		Promise.allSettled([
			apiRequest<QueryRecord[]>("/query/history"),
			apiRequest<{
				summary: {
					totalProducts?: number;
					totalOrders?: number;
					paidRevenue?: number;
					totalForecastUnits: number;
					recommendedStockUnits: number;
					topFutureProduct: string;
					criticalRestockCount: number;
					anomalyDaysDetected: number;
				};
				tierDistribution: Array<{ tier: string; count: number }>;
				restockRecommendations: Array<{
					product: string;
					demandTier: string;
					projectedUnits: number;
					recommendedInstallStock: number;
					priority: string;
					managerAction: string;
				}>;
			}>("/analytics/ml-overview"),
		])
			.then(([historyRes, mlRes]) => {
				if (!active) return;
				if (historyRes.status === "fulfilled") {
					setQueries(
						historyRes.value.data.filter((query) => query.status === "SUCCESS"),
					);
				} else {
					const caught = historyRes.reason;
					setError(
						caught instanceof ApiError
							? caught.message
							: "Query history could not be loaded.",
					);
				}
				if (mlRes.status === "fulfilled") {
					setLiveReport(mlRes.value.data);
				}
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	const selectedQueries = useMemo(
		() => queries.filter((query) => selectedIds.includes(query.id)),
		[queries, selectedIds],
	);

	const toggleQuery = (id: string) => {
		setSelectedIds((current) =>
			current.includes(id)
				? current.filter((selectedId) => selectedId !== id)
				: current.length < 50
					? [...current, id]
					: current,
		);
		setNotice("");
	};

	const generateReport = async () => {
		if (!title.trim() || generating) return;
		setGenerating(true);
		setError("");
		setNotice("");
		try {
			const response = await fetch("/api/v1/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				credentials: "same-origin",
				cache: "no-store",
				body: JSON.stringify({
					title: title.trim(),
					...(selectedIds.length ? { queryIds: selectedIds } : {}),
				}),
			});
			if (!response.ok) {
				const payload: unknown = await response.json().catch(() => null);
				const message =
					typeof payload === "object" &&
					payload !== null &&
					"message" in payload &&
					typeof payload.message === "string"
						? payload.message
						: `Report generation failed (${response.status}).`;
				throw new ApiError(message, response.status);
			}
			const pdf = await response.blob();
			const objectUrl = URL.createObjectURL(pdf);
			const downloadLink = document.createElement("a");
			downloadLink.href = objectUrl;
			downloadLink.download = `${title.trim().replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "business-report"}.pdf`;
			document.body.appendChild(downloadLink);
			downloadLink.click();
			downloadLink.remove();
			window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
			setNotice("AI report generated and downloaded.");
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "AI report could not be generated.",
			);
		} finally {
			setGenerating(false);
		}
	};

	return (
		<>
			<PageHeading
				eyebrow="EVIDENCE-BASED REPORTS"
				title="AI reports"
				description="Turn successful data conversations into a concise business report with key findings and suggested next steps."
			/>
			{error && <ErrorNotice message={error} />}
			{notice && <div className="forecast-note report-success" role="status">{notice}</div>}
			{loading ? (
				<LoadingBlock label="Loading successful queries" />
			) : queries.length === 0 ? (
				liveReport ? (
					<div style={{ fontSize: "16px" }}>
						<section className="panel forecast-panel" style={{ marginBottom: "20px" }}>
							<div
								style={{
									display: "flex",
									justifyContent: "space-between",
									alignItems: "center",
									flexWrap: "wrap",
									gap: "12px",
								}}
							>
								<div>
									<div className="eyebrow" style={{ fontSize: "13px" }}>
										LIVE SYSTEM EXECUTIVE REPORT
									</div>
									<h2 style={{ fontSize: "24px", margin: "4px 0" }}>
										Business Intelligence &amp; Inventory Summary
									</h2>
									<p style={{ fontSize: "14px", color: "#475467", margin: 0 }}>
										Generated directly from your live PostgreSQL database &amp; ML models.
									</p>
								</div>
								<button
									type="button"
									className="button button-primary"
									onClick={() => window.print()}
								>
									<Download size={16} /> Print / Save PDF
								</button>
							</div>
						</section>

						<section className="stat-grid" aria-label="Executive report KPIs" style={{ marginBottom: "20px" }}>
							<article className="stat-card">
								<div className="stat-label" style={{ fontSize: "13px" }}>PAID REVENUE</div>
								<div className="stat-value" style={{ fontSize: "32px" }}>
									৳ {(liveReport.summary.paidRevenue ?? 0).toLocaleString()}
								</div>
								<div className="stat-foot" style={{ fontSize: "14px" }}>
									Across {liveReport.summary.totalOrders ?? 0} total orders
								</div>
							</article>
							<article className="stat-card">
								<div className="stat-label" style={{ fontSize: "13px" }}>14-DAY DEMAND</div>
								<div className="stat-value" style={{ fontSize: "32px" }}>
									{liveReport.summary.totalForecastUnits.toLocaleString()}
								</div>
								<div className="stat-foot" style={{ fontSize: "14px" }}>
									Recommended stock: {liveReport.summary.recommendedStockUnits.toLocaleString()}
								</div>
							</article>
							<article className="stat-card">
								<div className="stat-label" style={{ fontSize: "13px" }}>TOP SELLER</div>
								<div className="stat-value" style={{ fontSize: "28px" }}>
									{liveReport.summary.topFutureProduct}
								</div>
								<div className="stat-foot" style={{ fontSize: "14px" }}>
									{liveReport.summary.criticalRestockCount} priority restock item(s)
								</div>
							</article>
						</section>

						<div
							className="dashboard-bottom-grid"
							style={{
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
										<div className="eyebrow" style={{ fontSize: "13px" }}>KEY FINDINGS</div>
										<h2 style={{ fontSize: "22px" }}>Order &amp; Catalog Health</h2>
									</div>
								</div>
								<ul style={{ margin: 0, paddingLeft: "20px", lineHeight: 1.8, fontSize: "15px" }}>
									<li>
										Catalog contains <strong>{liveReport.summary.totalProducts ?? 0}</strong> active product(s) with{" "}
										<strong>{liveReport.summary.totalOrders ?? 0}</strong> total customer orders.
									</li>
									<li>
										Top-performing product: <strong>{liveReport.summary.topFutureProduct}</strong>.
									</li>
									{liveReport.tierDistribution.map((row) => (
										<li key={row.tier}>
											Order status <strong>{row.tier}</strong>: {row.count} order(s)
										</li>
									))}
									<li>
										Anomaly spikes detected: <strong>{liveReport.summary.anomalyDaysDetected}</strong>
									</li>
								</ul>
							</section>

							<section
								className="panel"
								style={{ height: "100%", display: "flex", flexDirection: "column" }}
							>
								<div className="panel-heading">
									<div>
										<div className="eyebrow" style={{ fontSize: "13px" }}>RECOMMENDATIONS</div>
										<h2 style={{ fontSize: "22px" }}>Inventory Action Plan</h2>
									</div>
								</div>
								<div className="result-table-wrap">
									<table className="result-table" style={{ fontSize: "15px" }}>
										<thead>
											<tr>
												<th style={{ fontSize: "14px" }}>Product</th>
												<th style={{ fontSize: "14px" }}>Projected</th>
												<th style={{ fontSize: "14px" }}>New Stock</th>
												<th style={{ fontSize: "14px" }}>Priority</th>
											</tr>
										</thead>
										<tbody>
											{liveReport.restockRecommendations.map((item) => (
												<tr key={item.product}>
													<td><strong>{item.product}</strong></td>
													<td>{item.projectedUnits.toLocaleString()}</td>
													<td>{item.recommendedInstallStock.toLocaleString()}</td>
													<td>{item.priority}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</section>
						</div>
					</div>
				) : (
					<section className="panel panel-empty">
						<EmptyState
							title="No successful queries yet"
							description="Ask a question about a dataset first. Successful results can be included in an AI-generated report."
						/>
					</section>
				)
			) : (
				<section className="panel forecast-panel">
					<div className="forecast-panel-heading">
						<span className="forecast-icon"><FileText size={16} /></span>
						<div>
							<strong>Report content</strong>
							<p>Select up to 50 successful questions, or leave all unchecked to use the latest 10.</p>
						</div>
					</div>
					<label className="forecast-field report-title-field">
						<span>Report title</span>
						<input
							value={title}
							maxLength={120}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</label>
					<div className="report-query-list">
						{queries.map((query) => (
							<label className="report-query" key={query.id}>
								<input
									type="checkbox"
									checked={selectedIds.includes(query.id)}
									disabled={!selectedIds.includes(query.id) && selectedIds.length >= 50}
									onChange={() => toggleQuery(query.id)}
								/>
								<span className="report-query-copy">
									<strong>{query.question}</strong>
									<small>
										{query.businessData?.name ?? "Dataset"} ·{" "}
										{new Date(query.createdAt).toLocaleString()}
									</small>
									{query.resultSummary && <span>{query.resultSummary}</span>}
								</span>
							</label>
						))}
					</div>
					<div className="forecast-actions">
						<button
							type="button"
							className="button button-primary"
							onClick={() => void generateReport()}
							disabled={generating || !title.trim() || (!selectedIds.length && !queries.length)}
						>
							<Download size={15} />
							{generating ? "Generating report…" : "Generate and download PDF"}
						</button>
						<span className="report-selection-count">
							{selectedQueries.length
								? `${selectedQueries.length} selected`
								: "Latest 10 successful queries"}
						</span>
					</div>
					<p className="forecast-data-note">
						Reports use saved query summaries. If AI synthesis fails, no summary-only PDF is returned.
					</p>
				</section>
			)}
		</>
	);
}
