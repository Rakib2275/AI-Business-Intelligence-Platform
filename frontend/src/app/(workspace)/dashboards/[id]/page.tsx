"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import {
	useCallback,
	useEffect,
	useMemo,
	useState,
	type FormEvent,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
	ArrowDown,
	ArrowLeft,
	ArrowUp,
	BarChart3,
	Check,
	ChevronDown,
	Database,
	Grid2X2,
	Pencil,
	Plus,
	RefreshCw,
	Save,
	Trash2,
} from "lucide-react";
import { ApiError, apiRequest, jsonRequest } from "@/lib/api";
import type {
	ChartConfiguration,
	Dashboard,
	DashboardWidget,
	QueryRecord,
	RefreshedWidgetData,
} from "@/lib/types";
import { workspaceQueries, workspaceQueryKeys } from "@/lib/workspace-queries";
import { ResultChart, ResultTable } from "@/components/result-visual";
import {
	EmptyState,
	ErrorNotice,
	LoadingBlock,
	Modal,
	PageHeading,
	StatusPill,
} from "@/components/ui";

const widgetTypes = [
	"KPI",
	"TABLE",
	"BAR_CHART",
	"LINE_CHART",
	"PIE_CHART",
	"AREA_CHART",
	"SCATTER",
	"METRIC",
	"TEXT",
	"INSIGHT",
];

const livePresets = [
	{ value: "", label: "Auto / Saved query only" },
	{ value: "SUMMARY_KPI", label: "Business Summary KPIs (Live DB)" },
	{ value: "REVENUE_BY_PRODUCT", label: "Revenue by Product (Live DB)" },
	{ value: "DAILY_REVENUE", label: "Daily Revenue Trend (Live DB)" },
	{ value: "ORDERS_BY_STATUS", label: "Orders by Status (Live DB)" },
	{ value: "TOP_BRANDS", label: "Top Brands (Live DB)" },
];

const canRefreshWidget = (widget: DashboardWidget) => {
	if (widget.queryId) return true;
	if (typeof widget.configuration?.preset === "string" && widget.configuration.preset) {
		return true;
	}
	return (
		widget.type !== "TEXT" &&
		widget.type !== "INSIGHT" &&
		typeof widget.configuration?.text !== "string"
	);
};

const isNumericValue = (value: unknown) => {
	if (typeof value === "number") return Number.isFinite(value);
	if (typeof value !== "string" || !value.trim()) return false;
	return Number.isFinite(Number(value.replaceAll(",", "")));
};

const mapWidgetTypeToChartType = (
	widgetType: string,
	fallback: ChartConfiguration["type"],
): ChartConfiguration["type"] => {
	switch (widgetType) {
		case "KPI":
		case "METRIC":
			return "KPI_CARDS";
		case "BAR_CHART":
			return "BAR_CHART";
		case "LINE_CHART":
		case "AREA_CHART":
		case "SCATTER":
			return "LINE_CHART";
		case "PIE_CHART":
			return "PIE_CHART";
		case "TABLE":
			return "TABLE";
		default:
			return fallback;
	}
};

const resolveWidgetChartConfig = (
	widgetType: string,
	refreshed: RefreshedWidgetData,
): ChartConfiguration => {
	const base = refreshed.chartConfiguration ?? { type: "TABLE", series: [] };
	const mappedType = mapWidgetTypeToChartType(widgetType, base.type);
	const firstRow = refreshed.rows[0] ?? {};
	const columns = refreshed.columns.length
		? refreshed.columns
		: Object.keys(firstRow);
	const numericColumns = columns.filter((column) =>
		isNumericValue(firstRow[column]),
	);
	const inferredXAxis =
		base.xAxis ||
		columns.find((column) => !numericColumns.includes(column)) ||
		columns[0];
	const inferredSeries = base.series.length ? base.series : numericColumns;
	return {
		type: mappedType,
		xAxis: inferredXAxis,
		series: inferredSeries,
	};
};

const parseJsonConfig = (rawText: string): Record<string, unknown> => {
	const parsed: unknown = JSON.parse(rawText);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("Configuration must be a JSON object.");
	}
	return parsed as Record<string, unknown>;
};

export default function DashboardDetailPage() {
	const params = useParams<{ id: string }>();
	const id = params?.id ?? "";
	const queryClient = useQueryClient();
	const [dashboard, setDashboard] = useState<Dashboard | null>(null);
	const [queries, setQueries] = useState<QueryRecord[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [editingName, setEditingName] = useState(false);
	const [nameDraft, setNameDraft] = useState("");
	const [showWidget, setShowWidget] = useState(false);
	const [editingWidget, setEditingWidget] = useState<DashboardWidget | null>(
		null,
	);
	const [editTitle, setEditTitle] = useState("");
	const [editType, setEditType] = useState("TABLE");
	const [editQueryId, setEditQueryId] = useState("");
	const [editPreset, setEditPreset] = useState("");
	const [editNote, setEditNote] = useState("");
	const [editConfigText, setEditConfigText] = useState("{}");
	const [widgetTitle, setWidgetTitle] = useState("");
	const [widgetType, setWidgetType] = useState("TABLE");
	const [queryId, setQueryId] = useState("");
	const [widgetPreset, setWidgetPreset] = useState("REVENUE_BY_PRODUCT");
	const [widgetNote, setWidgetNote] = useState("");
	const [configText, setConfigText] = useState("{}");
	const [saving, setSaving] = useState(false);
	const [busyWidget, setBusyWidget] = useState("");
	const [refreshingAll, setRefreshingAll] = useState(false);
	const [widgetErrors, setWidgetErrors] = useState<Record<string, string>>({});
	const [refreshes, setRefreshes] = useState<
		Record<string, RefreshedWidgetData>
	>({});

	const refreshWidgetsBatch = useCallback(
		async (widgetsToRefresh: DashboardWidget[]) => {
			const targets = widgetsToRefresh.filter((item) => canRefreshWidget(item));
			if (!targets.length) return;
			setRefreshingAll(true);
			await Promise.all(
				targets.map(async (widget) => {
					try {
						const response = await apiRequest<
							RefreshedWidgetData & { widget: DashboardWidget }
						>(`/dashboards/${id}/widgets/${widget.id}/refresh`, {
							method: "POST",
						});
						setRefreshes((current) => ({
							...current,
							[widget.id]: response.data,
						}));
						setWidgetErrors((current) => {
							if (!current[widget.id]) return current;
							const next = { ...current };
							delete next[widget.id];
							return next;
						});
					} catch (caught) {
						setWidgetErrors((current) => ({
							...current,
							[widget.id]:
								caught instanceof ApiError
									? caught.message
									: "Widget data could not be refreshed.",
						}));
					}
				}),
			);
			setRefreshingAll(false);
		},
		[id],
	);

	const load = useCallback(async () => {
		if (!id) {
			setLoading(false);
			return;
		}
		setLoading(true);
		setError("");
		try {
			const [dashboardData, queryData] = await Promise.all([
				queryClient.fetchQuery(workspaceQueries.dashboard(id)),
				queryClient.fetchQuery(workspaceQueries.queryHistory()),
			]);
			setDashboard(dashboardData);
			setNameDraft(dashboardData.name);
			setQueries(queryData.filter((query) => query.status === "SUCCESS"));
			if (dashboardData.widgets?.length) {
				void refreshWidgetsBatch(dashboardData.widgets);
			}
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Dashboard could not be loaded.",
			);
		} finally {
			setLoading(false);
		}
	}, [id, queryClient, refreshWidgetsBatch]);

	useEffect(() => {
		void load();
	}, [load]);

	const updateName = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!dashboard || !nameDraft.trim()) return;
		setSaving(true);
		try {
			const response = await jsonRequest<Dashboard>(
				`/dashboards/${id}`,
				"PATCH",
				{ name: nameDraft.trim() },
			);
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboard(id),
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboards,
			});
			setDashboard((current) =>
				current ? { ...current, ...response.data } : current,
			);
			setEditingName(false);
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Dashboard name could not be saved.",
			);
		} finally {
			setSaving(false);
		}
	};

	const createWidget = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!dashboard) return;
		let configuration: Record<string, unknown>;
		try {
			configuration = parseJsonConfig(configText);
			if (widgetNote.trim()) {
				configuration = { ...configuration, text: widgetNote.trim() };
			}
			if (widgetPreset) {
				configuration = { ...configuration, preset: widgetPreset };
			}
		} catch (caught) {
			setError(
				caught instanceof Error
					? caught.message
					: "Widget configuration is not valid JSON.",
			);
			return;
		}
		setSaving(true);
		setError("");
		try {
			await jsonRequest<DashboardWidget>(`/dashboards/${id}/widgets`, "POST", {
				title: widgetTitle,
				type: widgetType,
				...(queryId ? { queryId } : {}),
				position: dashboard.widgets?.length ?? 0,
				configuration,
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboard(id),
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboards,
			});
			setShowWidget(false);
			setWidgetTitle("");
			setQueryId("");
			setWidgetPreset("REVENUE_BY_PRODUCT");
			setWidgetNote("");
			setConfigText("{}");
			await load();
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Widget could not be saved.",
			);
		} finally {
			setSaving(false);
		}
	};

	const refreshWidget = async (widget: DashboardWidget) => {
		setBusyWidget(widget.id);
		setError("");
		try {
			const response = await apiRequest<
				RefreshedWidgetData & { widget: DashboardWidget }
			>(`/dashboards/${id}/widgets/${widget.id}/refresh`, { method: "POST" });
			setRefreshes((current) => ({ ...current, [widget.id]: response.data }));
			setWidgetErrors((current) => {
				if (!current[widget.id]) return current;
				const next = { ...current };
				delete next[widget.id];
				return next;
			});
		} catch (caught) {
			const message =
				caught instanceof ApiError
					? caught.message
					: "Widget data could not be refreshed.";
			setWidgetErrors((current) => ({ ...current, [widget.id]: message }));
		} finally {
			setBusyWidget("");
		}
	};

	const deleteWidget = async (widget: DashboardWidget) => {
		if (!window.confirm(`Delete the “${widget.title}” widget?`)) return;
		try {
			await apiRequest<null>(`/dashboards/${id}/widgets/${widget.id}`, {
				method: "DELETE",
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboard(id),
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboards,
			});
			setDashboard((current) =>
				current
					? {
							...current,
							widgets: current.widgets?.filter((item) => item.id !== widget.id),
						}
					: current,
			);
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Widget could not be deleted.",
			);
		}
	};

	const openWidgetEditor = (widget: DashboardWidget) => {
		setEditingWidget(widget);
		setEditTitle(widget.title);
		setEditType(widget.type);
		setEditQueryId(widget.queryId ?? "");
		setEditPreset(
			typeof widget.configuration?.preset === "string"
				? widget.configuration.preset
				: "",
		);
		setEditNote(
			typeof widget.configuration?.text === "string"
				? widget.configuration.text
				: "",
		);
		setEditConfigText(JSON.stringify(widget.configuration ?? {}, null, 2));
	};

	const saveWidget = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!editingWidget) return;
		let configuration: Record<string, unknown>;
		try {
			configuration = parseJsonConfig(editConfigText);
			if (editNote.trim()) {
				configuration = { ...configuration, text: editNote.trim() };
			} else if (editType === "TEXT" || editType === "INSIGHT") {
				const rest = { ...configuration };
				delete rest.text;
				configuration = rest;
			}
			if (editPreset) {
				configuration = { ...configuration, preset: editPreset };
			} else if ("preset" in configuration) {
				const rest = { ...configuration };
				delete rest.preset;
				configuration = rest;
			}
		} catch (caught) {
			setError(
				caught instanceof Error
					? caught.message
					: "Widget configuration is not valid JSON.",
			);
			return;
		}
		setSaving(true);
		setError("");
		try {
			const response = await jsonRequest<DashboardWidget>(
				`/dashboards/${id}/widgets/${editingWidget.id}`,
				"PATCH",
				{
					title: editTitle.trim(),
					type: editType,
					queryId: editQueryId ? editQueryId : null,
					configuration,
				},
			);
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboard(id),
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboards,
			});
			const updatedWidget = response.data;
			setDashboard((current) =>
				current
					? {
							...current,
							widgets: current.widgets?.map((item) =>
								item.id === editingWidget.id
									? { ...item, ...updatedWidget }
									: item,
							),
						}
					: current,
			);
			setEditingWidget(null);
			if (canRefreshWidget(updatedWidget)) {
				void refreshWidget(updatedWidget);
			}
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Widget could not be updated.",
			);
		} finally {
			setSaving(false);
		}
	};

	const moveWidget = async (widget: DashboardWidget, direction: -1 | 1) => {
		const currentIndex = sortedWidgets.findIndex(
			(item) => item.id === widget.id,
		);
		const targetIndex = currentIndex + direction;
		if (targetIndex < 0 || targetIndex >= sortedWidgets.length) return;
		const reordered = [...sortedWidgets];
		const currentWidget = reordered[currentIndex];
		const targetWidget = reordered[targetIndex];
		if (!currentWidget || !targetWidget) return;
		reordered[currentIndex] = targetWidget;
		reordered[targetIndex] = currentWidget;
		try {
			const response = await jsonRequest<DashboardWidget[]>(
				`/dashboards/${id}/widgets/reorder`,
				"PATCH",
				{
					widgets: reordered.map((item, position) => ({
						id: item.id,
						position,
					})),
				},
			);
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboard(id),
			});
			await queryClient.invalidateQueries({
				queryKey: workspaceQueryKeys.dashboards,
			});
			setDashboard((current) =>
				current ? { ...current, widgets: response.data } : current,
			);
		} catch (caught) {
			setError(
				caught instanceof ApiError
					? caught.message
					: "Widgets could not be reordered.",
			);
		}
	};

	const sortedWidgets = useMemo(
		() =>
			[...(dashboard?.widgets ?? [])].sort(
				(left, right) => left.position - right.position,
			),
		[dashboard?.widgets],
	);

	if (loading)
		return (
			<div className="panel">
				<LoadingBlock label="Opening dashboard" />
			</div>
		);
	if (error && !dashboard)
		return <ErrorNotice message={error} onRetry={() => void load()} />;
	if (!dashboard) return null;

	return (
		<>
			<Link href="/dashboards" className="back-link">
				<ArrowLeft size={15} /> All dashboards
			</Link>
			<PageHeading
				eyebrow="DASHBOARD · PRIVATE TO YOU"
				title={dashboard.name}
				description={
					dashboard.description ||
					"A living view of the questions and metrics you care about."
				}
				action={
					<div className="action-row">
						{sortedWidgets.some((item) => canRefreshWidget(item)) && (
							<button
								className="button button-quiet"
								type="button"
								disabled={refreshingAll}
								onClick={() => void refreshWidgetsBatch(sortedWidgets)}
							>
								<RefreshCw size={15} />{" "}
								{refreshingAll ? "Refreshing…" : "Refresh all"}
							</button>
						)}
						<button
							className="button button-primary"
							type="button"
							onClick={() => setShowWidget(true)}
						>
							<Plus size={16} /> Add widget
						</button>
					</div>
				}
			/>
			{error && <ErrorNotice message={error} />}
			<div className="dashboard-detail-meta">
				<span>
					<Grid2X2 size={14} /> {sortedWidgets.length} widget
					{sortedWidgets.length === 1 ? "" : "s"}
				</span>
				<span>
					<Check size={13} /> Read-only data sources
				</span>
				<button
					className="text-button"
					type="button"
					onClick={() => setEditingName((current) => !current)}
				>
					<Save size={13} /> Rename dashboard
				</button>
			</div>
			{editingName && (
				<form className="rename-form" onSubmit={updateName}>
					<input
						aria-label="Dashboard name"
						value={nameDraft}
						onChange={(event) => setNameDraft(event.target.value)}
						maxLength={120}
					/>
					<button
						className="button button-primary button-small"
						type="submit"
						disabled={saving}
					>
						{saving ? "Saving…" : "Save name"}
					</button>
					<button
						className="button button-quiet button-small"
						type="button"
						onClick={() => {
							setNameDraft(dashboard.name);
							setEditingName(false);
						}}
					>
						Cancel
					</button>
				</form>
			)}
			{sortedWidgets.length ? (
				<section className="widget-grid">
					{sortedWidgets.map((widget, index) => {
						const refreshed = refreshes[widget.id];
						const widgetError = widgetErrors[widget.id];
						const chart = refreshed
							? resolveWidgetChartConfig(widget.type, refreshed)
							: undefined;
						return (
							<article
								className={`widget-card ${widget.type === "TEXT" || widget.type === "INSIGHT" ? "widget-card-wide" : ""}`}
								key={widget.id}
							>
								<header className="widget-header">
									<div className="widget-title-icon">
										<BarChart3 size={15} />
									</div>
									<div className="widget-heading-copy">
										<strong>{widget.title}</strong>
										<small>
											{widget.query?.question ??
												widget.type.replaceAll("_", " ")}
										</small>
									</div>
									<div className="widget-menu-actions">
										<button
											type="button"
											className="icon-button"
											title="Move earlier"
											aria-label="Move widget up"
											disabled={index === 0}
											onClick={() => void moveWidget(widget, -1)}
										>
											<ArrowUp size={14} />
										</button>
										<button
											type="button"
											className="icon-button"
											title="Move later"
											aria-label="Move widget down"
											disabled={index === sortedWidgets.length - 1}
											onClick={() => void moveWidget(widget, 1)}
										>
											<ArrowDown size={14} />
										</button>
										<button
											type="button"
											className="icon-button"
											title="Edit widget"
											aria-label={`Edit ${widget.title}`}
											onClick={() => openWidgetEditor(widget)}
										>
											<Pencil size={13} />
										</button>
										<button
											type="button"
											className="icon-button widget-delete"
											title="Delete widget"
											aria-label={`Delete ${widget.title}`}
											onClick={() => void deleteWidget(widget)}
										>
											<Trash2 size={14} />
										</button>
									</div>
								</header>
								<div className="widget-content">
									{widgetError && <ErrorNotice message={widgetError} />}
									{refreshed ? (
										<>
											{refreshed.summary && (
												<p className="widget-summary">{refreshed.summary}</p>
											)}
											{chart?.type !== "TABLE" ? (
												<ResultChart
													rows={refreshed.rows}
													configuration={chart ?? { type: "TABLE", series: [] }}
												/>
											) : (
												<ResultTable
													rows={refreshed.rows}
													columns={refreshed.columns}
													compact
												/>
											)}
										</>
									) : canRefreshWidget(widget) ? (
										<div className="widget-unrefreshed">
											<div className="widget-mini-chart">
												<i />
												<i />
												<i />
												<i />
												<i />
												<i />
												<i />
												<i />
											</div>
											<p>
												{refreshingAll || busyWidget === widget.id
													? "Refreshing latest data…"
													: "Ready to refresh against your latest database."}
											</p>
										</div>
									) : widget.configuration?.text ? (
										<p className="widget-text">
											{String(widget.configuration.text)}
										</p>
									) : (
										<EmptyState
											title="Connect a saved query"
											description="Refresh a successful query to show its current result here."
										/>
									)}
								</div>
								<footer className="widget-footer">
									<span>
										{widget.query ? (
											<>
												<StatusPill status={widget.query.status} /> · Saved
												query
											</>
										) : canRefreshWidget(widget) ? (
											<>
												<StatusPill status="SUCCESS" /> · Live PostgreSQL
											</>
										) : (
											"Static note"
										)}
									</span>
									<button
										type="button"
										className="widget-refresh"
										onClick={() => void refreshWidget(widget)}
										disabled={!canRefreshWidget(widget) || busyWidget === widget.id}
									>
										{busyWidget === widget.id ? (
											<span className="button-spinner" />
										) : (
											<RefreshCw size={13} />
										)}{" "}
										Refresh data
									</button>
								</footer>
							</article>
						);
					})}
					<button
						className="widget-add-card"
						type="button"
						onClick={() => setShowWidget(true)}
					>
						<span>
							<Plus size={20} />
						</span>
						<strong>Add another insight</strong>
						<small>Attach a successful query as a widget</small>
					</button>
				</section>
			) : (
				<div className="panel panel-empty">
					<EmptyState
						title="This dashboard is ready for its first insight"
						description="Choose a successful query and turn its result into a live, refreshable widget."
						action={
							<button
								className="button button-primary"
								type="button"
								onClick={() => setShowWidget(true)}
							>
								<Plus size={15} /> Add your first widget
							</button>
						}
					/>
				</div>
			)}

			{showWidget && (
				<Modal
					title="Add a dashboard widget"
					description="Save a visualization and optionally attach one of your successful queries."
					onClose={() => setShowWidget(false)}
				>
					<form className="stack-form" onSubmit={createWidget}>
						<label htmlFor="widget-title">Widget title</label>
						<input
							id="widget-title"
							value={widgetTitle}
							onChange={(event) => setWidgetTitle(event.target.value)}
							placeholder="e.g. Monthly revenue"
							maxLength={120}
							required
						/>
						<label htmlFor="widget-type">Visualization</label>
						<div className="select-wrap">
							<select
								id="widget-type"
								value={widgetType}
								onChange={(event) => setWidgetType(event.target.value)}
							>
								{widgetTypes.map((type) => (
									<option key={type} value={type}>
										{type.replaceAll("_", " ")}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						<label htmlFor="widget-preset">
							Live database source{" "}
							<span className="optional-label">POSTGRESQL</span>
						</label>
						<div className="select-wrap">
							<select
								id="widget-preset"
								value={widgetPreset}
								onChange={(event) => setWidgetPreset(event.target.value)}
							>
								{livePresets.map((preset) => (
									<option key={preset.value} value={preset.value}>
										{preset.label}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						<label htmlFor="widget-query">
							Successful query <span className="optional-label">OPTIONAL</span>
						</label>
						<div className="select-wrap">
							<select
								id="widget-query"
								value={queryId}
								onChange={(event) => setQueryId(event.target.value)}
							>
								<option value="">No query attached</option>
								{queries.map((query) => (
									<option key={query.id} value={query.id}>
										{query.question.slice(0, 90)}
										{query.question.length > 90 ? "…" : ""}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						{(widgetType === "TEXT" || widgetType === "INSIGHT") && (
							<>
								<label htmlFor="widget-note">Note / Insight text</label>
								<textarea
									id="widget-note"
									value={widgetNote}
									onChange={(event) => setWidgetNote(event.target.value)}
									placeholder="Write key observations, targets, or commentary for this dashboard…"
									rows={3}
								/>
							</>
						)}
						<label htmlFor="widget-config">
							Visualization settings{" "}
							<span className="optional-label">JSON</span>
						</label>
						<textarea
							id="widget-config"
							className="config-input"
							value={configText}
							onChange={(event) => setConfigText(event.target.value)}
							rows={3}
							spellCheck={false}
						/>
						<div className="form-helper">
							<Database size={13} /> Only successful queries owned by you can be
							attached.
						</div>
						<div className="modal-actions">
							<button
								className="button button-quiet"
								type="button"
								onClick={() => setShowWidget(false)}
							>
								Cancel
							</button>
							<button
								className="button button-primary"
								type="submit"
								disabled={saving || !widgetTitle.trim()}
							>
								{saving ? "Saving…" : "Add widget"} <Plus size={15} />
							</button>
						</div>
					</form>
				</Modal>
			)}
			{editingWidget && (
				<Modal
					title="Edit dashboard widget"
					description="Update its title, visualization, or display settings."
					onClose={() => setEditingWidget(null)}
				>
					<form className="stack-form" onSubmit={saveWidget}>
						<label htmlFor="edit-widget-title">Widget title</label>
						<input
							id="edit-widget-title"
							value={editTitle}
							onChange={(event) => setEditTitle(event.target.value)}
							maxLength={120}
							required
						/>
						<label htmlFor="edit-widget-type">Visualization</label>
						<div className="select-wrap">
							<select
								id="edit-widget-type"
								value={editType}
								onChange={(event) => setEditType(event.target.value)}
							>
								{widgetTypes.map((type) => (
									<option key={type} value={type}>
										{type.replaceAll("_", " ")}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						<label htmlFor="edit-widget-preset">
							Live database source{" "}
							<span className="optional-label">POSTGRESQL</span>
						</label>
						<div className="select-wrap">
							<select
								id="edit-widget-preset"
								value={editPreset}
								onChange={(event) => setEditPreset(event.target.value)}
							>
								{livePresets.map((preset) => (
									<option key={preset.value} value={preset.value}>
										{preset.label}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						<label htmlFor="edit-widget-query">
							Successful query <span className="optional-label">OPTIONAL</span>
						</label>
						<div className="select-wrap">
							<select
								id="edit-widget-query"
								value={editQueryId}
								onChange={(event) => setEditQueryId(event.target.value)}
							>
								<option value="">No query attached</option>
								{queries.map((query) => (
									<option key={query.id} value={query.id}>
										{query.question.slice(0, 90)}
										{query.question.length > 90 ? "…" : ""}
									</option>
								))}
							</select>
							<ChevronDown size={15} />
						</div>
						{(editType === "TEXT" || editType === "INSIGHT") && (
							<>
								<label htmlFor="edit-widget-note">Note / Insight text</label>
								<textarea
									id="edit-widget-note"
									value={editNote}
									onChange={(event) => setEditNote(event.target.value)}
									placeholder="Write key observations, targets, or commentary…"
									rows={3}
								/>
							</>
						)}
						<label htmlFor="edit-widget-config">
							Visualization settings{" "}
							<span className="optional-label">JSON</span>
						</label>
						<textarea
							id="edit-widget-config"
							className="config-input"
							value={editConfigText}
							onChange={(event) => setEditConfigText(event.target.value)}
							rows={5}
							spellCheck={false}
						/>
						<div className="modal-actions">
							<button
								className="button button-quiet"
								type="button"
								onClick={() => setEditingWidget(null)}
							>
								Cancel
							</button>
							<button
								className="button button-primary"
								type="submit"
								disabled={saving || !editTitle.trim()}
							>
								{saving ? "Saving…" : "Save changes"} <Save size={14} />
							</button>
						</div>
					</form>
				</Modal>
			)}
		</>
	);
}
