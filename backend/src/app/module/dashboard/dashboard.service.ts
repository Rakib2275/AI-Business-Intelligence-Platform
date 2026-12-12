import { Prisma } from "../../../generated/prisma/client.js";
import {
	DashboardWidgetType,
	QueryStatus,
} from "../../../generated/prisma/enums.js";
import type { AuditRequestContext } from "../audit/audit.service.js";
import { auditService } from "../audit/audit.service.js";
import { AppError } from "../../utils/appError.js";
import { prisma } from "../../lib/prisma.js";
import { queryService } from "../query/query.service.js";

type DashboardPayload = {
	name?: string;
	description?: string | null;
	isDefault?: boolean;
	layout?: Record<string, unknown> | null;
};

type WidgetPayload = {
	title?: string;
	type?: DashboardWidgetType;
	queryId?: string | null;
	position?: number;
	configuration?: Record<string, unknown> | null;
};

const ensureOwnedDashboard = async (userId: string, id: string) => {
	const dashboard = await prisma.dashboard.findFirst({ where: { id, userId } });
	if (!dashboard) throw new AppError("Dashboard not found.", 404);
	return dashboard;
};

const ensureOwnedWidget = async (
	userId: string,
	dashboardId: string,
	widgetId: string,
) => {
	await ensureOwnedDashboard(userId, dashboardId);
	const widget = await prisma.dashboardWidget.findFirst({
		where: { id: widgetId, dashboardId },
	});
	if (!widget) throw new AppError("Dashboard widget not found.", 404);
	return widget;
};

const asJson = (value: Record<string, unknown> | null | undefined) =>
	value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue | undefined);

const create = async (
	userId: string,
	payload: DashboardPayload,
	context: AuditRequestContext,
) => {
	const dashboard = await prisma.$transaction(async (transaction) => {
		if (payload.isDefault) {
			await transaction.dashboard.updateMany({
				where: { userId },
				data: { isDefault: false },
			});
		}
		return transaction.dashboard.create({
			data: {
				userId,
				name: payload.name ?? "Untitled dashboard",
				description: payload.description,
				isDefault: payload.isDefault ?? false,
				layout: asJson(payload.layout),
			},
		});
	});
	await auditService.log({
		userId,
		action: "DASHBOARD_CREATED",
		category: "DASHBOARD",
		resourceType: "Dashboard",
		resourceId: dashboard.id,
		description: "Dashboard created.",
		...context,
	});
	return dashboard;
};

const list = async (userId: string, page: number, limit: number) => {
	const where = { userId };
	const [items, total] = await prisma.$transaction([
		prisma.dashboard.findMany({
			where,
			include: { _count: { select: { widgets: true } } },
			orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
			skip: (page - 1) * limit,
			take: limit,
		}),
		prisma.dashboard.count({ where }),
	]);
	return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
};

const get = async (userId: string, id: string) => {
	const dashboard = await prisma.dashboard.findFirst({
		where: { id, userId },
		include: {
			widgets: {
				orderBy: [{ position: "asc" }, { createdAt: "asc" }],
				include: {
					query: {
						select: {
							id: true,
							question: true,
							resultSummary: true,
							status: true,
							createdAt: true,
						},
					},
				},
			},
		},
	});
	if (!dashboard) throw new AppError("Dashboard not found.", 404);
	return dashboard;
};

const update = async (
	userId: string,
	id: string,
	payload: DashboardPayload,
	context: AuditRequestContext,
) => {
	await ensureOwnedDashboard(userId, id);
	const updated = await prisma.$transaction(async (transaction) => {
		if (payload.isDefault) {
			await transaction.dashboard.updateMany({
				where: { userId, id: { not: id } },
				data: { isDefault: false },
			});
		}
		return transaction.dashboard.update({
			where: { id },
			data: {
				...(payload.name !== undefined ? { name: payload.name } : {}),
				...(payload.description !== undefined
					? { description: payload.description }
					: {}),
				...(payload.isDefault !== undefined
					? { isDefault: payload.isDefault }
					: {}),
				...(payload.layout !== undefined
					? { layout: asJson(payload.layout) }
					: {}),
			},
		});
	});
	await auditService.log({
		userId,
		action: "DASHBOARD_UPDATED",
		category: "DASHBOARD",
		resourceType: "Dashboard",
		resourceId: id,
		description: "Dashboard updated.",
		metadata: { changedFields: Object.keys(payload) },
		...context,
	});
	return updated;
};

const remove = async (
	userId: string,
	id: string,
	context: AuditRequestContext,
) => {
	await ensureOwnedDashboard(userId, id);
	await prisma.dashboard.delete({ where: { id } });
	await auditService.log({
		userId,
		action: "DASHBOARD_DELETED",
		category: "DASHBOARD",
		resourceType: "Dashboard",
		resourceId: id,
		description: "Dashboard deleted.",
		...context,
	});
};

const listWidgets = async (userId: string, id: string) => {
	await ensureOwnedDashboard(userId, id);
	return prisma.dashboardWidget.findMany({
		where: { dashboardId: id },
		include: {
			query: {
				select: {
					id: true,
					question: true,
					resultSummary: true,
					status: true,
					createdAt: true,
				},
			},
		},
		orderBy: [{ position: "asc" }, { createdAt: "asc" }],
	});
};

const createWidget = async (
	userId: string,
	id: string,
	payload: WidgetPayload,
	context: AuditRequestContext,
) => {
	await ensureOwnedDashboard(userId, id);
	if (payload.queryId) {
		const query = await prisma.queryHistory.findFirst({
			where: { id: payload.queryId, userId, status: QueryStatus.SUCCESS },
			select: { id: true },
		});
		if (!query) throw new AppError("Query history not found.", 404);
	}
	const count = await prisma.dashboardWidget.count({
		where: { dashboardId: id },
	});
	if (count >= 100)
		throw new AppError("A dashboard may contain at most 100 widgets.", 409);
	const widget = await prisma.dashboardWidget.create({
		data: {
			dashboardId: id,
			title: payload.title ?? "Untitled widget",
			type: payload.type ?? DashboardWidgetType.TABLE,
			queryId: payload.queryId,
			position: payload.position ?? count,
			configuration: asJson(payload.configuration),
		},
	});
	await auditService.log({
		userId,
		action: "DASHBOARD_WIDGET_CREATED",
		category: "DASHBOARD",
		resourceType: "DashboardWidget",
		resourceId: widget.id,
		description: "Dashboard widget created.",
		metadata: {
			dashboardId: id,
			widgetType: widget.type,
			queryId: widget.queryId,
		},
		...context,
	});
	return widget;
};

const updateWidget = async (
	userId: string,
	id: string,
	widgetId: string,
	payload: WidgetPayload,
	context: AuditRequestContext,
) => {
	await ensureOwnedWidget(userId, id, widgetId);
	if (payload.queryId) {
		const query = await prisma.queryHistory.findFirst({
			where: { id: payload.queryId, userId, status: QueryStatus.SUCCESS },
			select: { id: true },
		});
		if (!query) throw new AppError("Query history not found.", 404);
	}
	const widget = await prisma.dashboardWidget.update({
		where: { id: widgetId },
		data: {
			...(payload.title !== undefined ? { title: payload.title } : {}),
			...(payload.type !== undefined ? { type: payload.type } : {}),
			...(payload.queryId !== undefined ? { queryId: payload.queryId } : {}),
			...(payload.position !== undefined ? { position: payload.position } : {}),
			...(payload.configuration !== undefined
				? { configuration: asJson(payload.configuration) }
				: {}),
		},
	});
	await auditService.log({
		userId,
		action: "DASHBOARD_WIDGET_UPDATED",
		category: "DASHBOARD",
		resourceType: "DashboardWidget",
		resourceId: widgetId,
		description: "Dashboard widget updated.",
		metadata: { dashboardId: id, changedFields: Object.keys(payload) },
		...context,
	});
	return widget;
};

const removeWidget = async (
	userId: string,
	id: string,
	widgetId: string,
	context: AuditRequestContext,
) => {
	await ensureOwnedWidget(userId, id, widgetId);
	await prisma.dashboardWidget.delete({ where: { id: widgetId } });
	await auditService.log({
		userId,
		action: "DASHBOARD_WIDGET_DELETED",
		category: "DASHBOARD",
		resourceType: "DashboardWidget",
		resourceId: widgetId,
		description: "Dashboard widget deleted.",
		metadata: { dashboardId: id },
		...context,
	});
};

const reorderWidgets = async (
	userId: string,
	id: string,
	widgets: Array<{ id: string; position: number }>,
	context: AuditRequestContext,
) => {
	await ensureOwnedDashboard(userId, id);
	const records = await prisma.dashboardWidget.findMany({
		where: {
			dashboardId: id,
			id: { in: widgets.map(({ id: widgetId }) => widgetId) },
		},
		select: { id: true },
	});
	if (records.length !== widgets.length) {
		throw new AppError(
			"One or more widgets do not belong to this dashboard.",
			404,
		);
	}
	await prisma.$transaction(
		widgets.map(({ id: widgetId, position }) =>
			prisma.dashboardWidget.updateMany({
				where: { id: widgetId, dashboardId: id },
				data: { position },
			}),
		),
	);
	await auditService.log({
		userId,
		action: "DASHBOARD_WIDGETS_REORDERED",
		category: "DASHBOARD",
		resourceType: "Dashboard",
		resourceId: id,
		description: "Dashboard widgets reordered.",
		metadata: { widgetCount: widgets.length },
		...context,
	});
	return listWidgets(userId, id);
};

const inferLivePreset = (
	widget: {
		title: string;
		type: DashboardWidgetType;
		configuration: Prisma.JsonValue | null;
	},
): string => {
	const config =
		widget.configuration &&
		typeof widget.configuration === "object" &&
		!Array.isArray(widget.configuration)
			? (widget.configuration as Record<string, unknown>)
			: null;
	if (typeof config?.preset === "string" && config.preset.trim()) {
		return config.preset.trim().toUpperCase();
	}
	const lowerTitle = widget.title.toLowerCase();
	if (widget.type === "KPI" || widget.type === "METRIC") {
		return "SUMMARY_KPI";
	}
	if (lowerTitle.includes("status") || widget.type === "PIE_CHART") {
		return "ORDERS_BY_STATUS";
	}
	if (
		lowerTitle.includes("revenue") ||
		lowerTitle.includes("daily") ||
		lowerTitle.includes("month") ||
		widget.type === "LINE_CHART" ||
		widget.type === "AREA_CHART"
	) {
		return "DAILY_REVENUE";
	}
	if (lowerTitle.includes("brand")) {
		return "TOP_BRANDS";
	}
	return "REVENUE_BY_PRODUCT";
};

const refreshLiveDatabasePreset = async (preset: string) => {
	const [products, orders] = await Promise.all([
		prisma.product.findMany({
			select: { id: true, name: true, title: true, brand: true, price: true },
		}),
		prisma.productOrder.findMany({
			select: {
				id: true,
				productId: true,
				amount: true,
				status: true,
				createdAt: true,
				product: { select: { name: true, brand: true } },
			},
			orderBy: { createdAt: "asc" },
		}),
	]);

	const paidOrders = orders.filter((order) => order.status === "PAID");

	if (preset === "SUMMARY_KPI") {
		const totalRevenue = paidOrders.reduce(
			(sum, order) => sum + Number(order.amount),
			0,
		);
		const row = {
			total_revenue: Number(totalRevenue.toFixed(2)),
			paid_orders: paidOrders.length,
			total_orders: orders.length,
			total_products: products.length,
		};
		return {
			rows: [row],
			columns: Object.keys(row),
			chartConfiguration: {
				type: "KPI_CARDS" as const,
				series: Object.keys(row),
			},
			summary: `Live PostgreSQL summary across ${products.length} products and ${orders.length} orders.`,
		};
	}

	if (preset === "ORDERS_BY_STATUS") {
		const byStatus = new Map<
			string,
			{ status: string; orders: number; amount: number }
		>();
		for (const order of orders) {
			const entry = byStatus.get(order.status) ?? {
				status: order.status,
				orders: 0,
				amount: 0,
			};
			entry.orders += 1;
			entry.amount = Number((entry.amount + Number(order.amount)).toFixed(2));
			byStatus.set(order.status, entry);
		}
		const rows = Array.from(byStatus.values());
		return {
			rows,
			columns: ["status", "orders", "amount"],
			chartConfiguration: {
				type: "PIE_CHART" as const,
				xAxis: "status",
				series: ["orders", "amount"],
			},
			summary: `Order status distribution across ${orders.length} total orders.`,
		};
	}

	if (preset === "DAILY_REVENUE") {
		const byDay = new Map<
			string,
			{ date: string; orders: number; revenue: number }
		>();
		for (const order of paidOrders) {
			const date = order.createdAt.toISOString().slice(0, 10);
			const entry = byDay.get(date) ?? { date, orders: 0, revenue: 0 };
			entry.orders += 1;
			entry.revenue = Number((entry.revenue + Number(order.amount)).toFixed(2));
			byDay.set(date, entry);
		}
		const rows = Array.from(byDay.values());
		return {
			rows,
			columns: ["date", "orders", "revenue"],
			chartConfiguration: {
				type: "LINE_CHART" as const,
				xAxis: "date",
				series: ["revenue", "orders"],
			},
			summary: `Daily paid revenue trend (${paidOrders.length} paid orders).`,
		};
	}

	if (preset === "TOP_BRANDS") {
		const byBrand = new Map<
			string,
			{ brand: string; products: number; orders: number; revenue: number }
		>();
		for (const product of products) {
			const key = product.brand || "Unknown";
			const entry = byBrand.get(key) ?? {
				brand: key,
				products: 0,
				orders: 0,
				revenue: 0,
			};
			entry.products += 1;
			byBrand.set(key, entry);
		}
		for (const order of paidOrders) {
			const key = order.product?.brand || "Unknown";
			const entry = byBrand.get(key) ?? {
				brand: key,
				products: 0,
				orders: 0,
				revenue: 0,
			};
			entry.orders += 1;
			entry.revenue = Number((entry.revenue + Number(order.amount)).toFixed(2));
			byBrand.set(key, entry);
		}
		const rows = Array.from(byBrand.values()).sort(
			(a, b) => b.revenue - a.revenue || b.orders - a.orders,
		);
		return {
			rows,
			columns: ["brand", "products", "orders", "revenue"],
			chartConfiguration: {
				type: "BAR_CHART" as const,
				xAxis: "brand",
				series: ["revenue", "orders"],
			},
			summary: `Brand performance across ${rows.length} brands.`,
		};
	}

	// Default: REVENUE_BY_PRODUCT
	const byProduct = new Map<
		string,
		{ product: string; orders: number; revenue: number }
	>();
	for (const order of paidOrders) {
		const name = order.product?.name || "Unknown product";
		const entry = byProduct.get(name) ?? {
			product: name,
			orders: 0,
			revenue: 0,
		};
		entry.orders += 1;
		entry.revenue = Number((entry.revenue + Number(order.amount)).toFixed(2));
		byProduct.set(name, entry);
	}
	if (!byProduct.size) {
		for (const product of products) {
			byProduct.set(product.name, {
				product: product.name,
				orders: 0,
				revenue: 0,
			});
		}
	}
	const rows = Array.from(byProduct.values())
		.sort((a, b) => b.revenue - a.revenue || b.orders - a.orders)
		.slice(0, 10);
	return {
		rows,
		columns: ["product", "orders", "revenue"],
		chartConfiguration: {
			type: "BAR_CHART" as const,
			xAxis: "product",
			series: ["revenue", "orders"],
		},
		summary: `Top products by paid revenue (${paidOrders.length} paid orders).`,
	};
};

const refreshWidget = async (
	userId: string,
	id: string,
	widgetId: string,
	context: AuditRequestContext = {},
) => {
	const widget = await ensureOwnedWidget(userId, id, widgetId);
	const config =
		widget.configuration &&
		typeof widget.configuration === "object" &&
		!Array.isArray(widget.configuration)
			? (widget.configuration as Record<string, unknown>)
			: null;

	if (!widget.queryId && !config?.preset && (widget.type === "TEXT" || widget.type === "INSIGHT" || typeof config?.text === "string")) {
		throw new AppError("This widget is a static note and has no data source to refresh.", 409);
	}

	const result = widget.queryId
		? await queryService.refreshSavedQuery(userId, widget.queryId)
		: await refreshLiveDatabasePreset(inferLivePreset(widget));

	await auditService.log({
		userId,
		action: "DASHBOARD_WIDGET_REFRESHED",
		category: "DASHBOARD",
		resourceType: "DashboardWidget",
		resourceId: widgetId,
		description: widget.queryId
			? "Dashboard widget data refreshed from its saved query."
			: "Dashboard widget data refreshed from live PostgreSQL database.",
		metadata: {
			dashboardId: id,
			queryId: widget.queryId,
			preset: widget.queryId ? null : inferLivePreset(widget),
			resultCount: result.rows.length,
		},
		...context,
	});
	return { widget, ...result };
};

export const dashboardService = {
	create,
	list,
	get,
	update,
	remove,
	listWidgets,
	createWidget,
	updateWidget,
	removeWidget,
	reorderWidgets,
	refreshWidget,
};
