import { randomUUID } from "node:crypto";
import { PamentStatus } from "../../../generated/prisma/enums.js";
import { prisma } from "../../lib/prisma.js";
import { getBkashIdToken } from "../../lib/bkash.js";
import config from "../../config/index.js";
import { AppError } from "../../utils/appError.js";

type BkashCreateResponse = {
	statusCode?: string;
	statusMessage?: string;
	paymentID?: string;
	bkashURL?: string;
};

type BkashExecuteResponse = {
	statusCode?: string;
	statusMessage?: string;
	paymentID?: string;
	trxID?: string;
	transactionStatus?: string;
	amount?: string;
	merchantInvoiceNumber?: string;
};

const bkashHeaders = async () => {
	const authorization = await getBkashIdToken();
	if (!authorization || !config.bkash_app_key) {
		throw new AppError("bKash payment is not configured.", 503);
	}

	return {
		accept: "application/json",
		"content-type": "application/json",
		authorization,
		"x-app-key": config.bkash_app_key,
	};
};

const getProviderResponse = async <T>(response: Response): Promise<T> => {
	const result: unknown = await response.json().catch(() => null);
	if (!response.ok || !result || typeof result !== "object") {
		throw new AppError("bKash payment service is unavailable.", 502);
	}
	return result as T;
};

const isBkashCheckoutUrl = (value: string | undefined): value is string => {
	const checkoutUrl = value?.trim();
	if (!checkoutUrl) return false;
	try {
		const url = new URL(checkoutUrl);
		return (
			url.protocol === "https:" &&
			(url.hostname === "bka.sh" ||
				url.hostname.endsWith(".bka.sh") ||
				url.hostname === "bkash.com" ||
				url.hostname.endsWith(".bkash.com"))
		);
	} catch {
		return false;
	}
};

const paymentReturnUrl = (orderId: string) => {
	try {
		const url = new URL("/payment-return", config.frontend_url);
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			throw new Error("Invalid payment callback protocol.");
		}
		url.searchParams.set("orderId", orderId);
		return url.toString();
	} catch {
		throw new AppError("The payment callback URL is misconfigured.", 500);
	}
};

const startProductCheckout = async (userId: string, productId: string) => {
	if (!config.bkash_base_url || !config.frontend_url) {
		throw new AppError("bKash payment is not configured.", 503);
	}
	const product = await prisma.product.findUnique({
		where: { id: productId },
		select: { id: true, price: true },
	});
	if (!product) throw new AppError("Product not found.", 404);

	const order = await prisma.productOrder.create({
		data: {
			userId,
			productId,
			amount: product.price,
			merchantInvoiceNumber: `NQ-${randomUUID()}`,
		},
	});

	try {
		let response: Response;
		try {
			response = await fetch(
				`${config.bkash_base_url}/tokenized/checkout/create`,
				{
					method: "POST",
					headers: await bkashHeaders(),
					body: JSON.stringify({
						mode: "0011",
						payerReference: order.merchantInvoiceNumber,
						callbackURL: paymentReturnUrl(order.id),
						amount: Number(order.amount).toFixed(2),
						currency: order.currency,
						intent: "sale",
						merchantInvoiceNumber: order.merchantInvoiceNumber,
					}),
				},
			);
		} catch (error) {
			if (error instanceof AppError) throw error;
			throw new AppError("Could not connect to the bKash payment service.", 502);
		}
		const result = await getProviderResponse<BkashCreateResponse>(response);

		const statusCode = result.statusCode?.trim();
		if (statusCode !== "0000") {
			const statusMessage =
				result.statusMessage &&
				!/^(successful|success)$/i.test(result.statusMessage.trim())
					? result.statusMessage
					: `bKash returned an unexpected checkout status (code: ${statusCode || "missing"}).`;
			throw new AppError(
				statusMessage,
				502,
			);
		}
		if (typeof result.paymentID !== "string" || !result.paymentID.trim()) {
			throw new AppError(
				"bKash accepted the checkout request but did not return a payment ID.",
				502,
			);
		}
		if (!isBkashCheckoutUrl(result.bkashURL)) {
			throw new AppError(
				"bKash accepted the checkout request but did not return a valid checkout URL.",
				502,
			);
		}

		await prisma.productOrder.update({
			where: { id: order.id },
			data: { bkashPaymentId: result.paymentID },
		});

		return { orderId: order.id, paymentUrl: result.bkashURL.trim() };
	} catch (error) {
		await prisma.productOrder.update({
			where: { id: order.id },
			data: { status: PamentStatus.FAILED },
		});
		throw error;
	}
};

const inFlightExecutions = new Map<
	string,
	Promise<{ orderId: string; status: PamentStatus }>
>();

const completeProductCheckout = async (orderId: string, paymentId: string) => {
	const existingExecution = inFlightExecutions.get(orderId);
	if (existingExecution) {
		return existingExecution;
	}

	const executionPromise = (async () => {
		const order = await prisma.productOrder.findUnique({
			where: { id: orderId },
			select: {
				id: true,
				status: true,
				amount: true,
				merchantInvoiceNumber: true,
				bkashPaymentId: true,
			},
		});
		if (!order) throw new AppError("Payment order not found.", 404);
		if (order.bkashPaymentId !== paymentId) {
			throw new AppError("Payment does not match this order.", 400);
		}
		if (order.status === PamentStatus.PAID) {
			return { orderId: order.id, status: order.status };
		}

		const response = await fetch(
			`${config.bkash_base_url}/tokenized/checkout/execute`,
			{
				method: "POST",
				headers: await bkashHeaders(),
				body: JSON.stringify({ paymentID: paymentId }),
			},
		);
		let result = await getProviderResponse<BkashExecuteResponse>(response);

		// If bKash reports execution was already called, query payment status
		if (result.statusCode === "2117") {
			const statusResponse = await fetch(
				`${config.bkash_base_url}/tokenized/checkout/payment/status`,
				{
					method: "POST",
					headers: await bkashHeaders(),
					body: JSON.stringify({ paymentID: paymentId }),
				},
			);
			result = await getProviderResponse<BkashExecuteResponse>(statusResponse);
		}

		const invoiceMatch =
			result.merchantInvoiceNumber === order.merchantInvoiceNumber ||
			(result as Record<string, unknown>).merchantInvoice ===
				order.merchantInvoiceNumber;
		const amountMatches =
			typeof result.amount === "string" &&
			Math.round(Number(result.amount) * 100) ===
				Math.round(Number(order.amount) * 100);
		const paymentSucceeded =
			result.statusCode === "0000" &&
			result.transactionStatus === "Completed" &&
			result.paymentID === paymentId &&
			invoiceMatch &&
			amountMatches &&
			typeof result.trxID === "string" &&
			result.trxID.length > 0;

		if (!paymentSucceeded) {
			if (result.statusCode === "0000" && result.transactionStatus !== "Completed") {
				await prisma.productOrder.update({
					where: { id: order.id },
					data: { status: PamentStatus.FAILED },
				});
			}
			throw new AppError(
				result.statusMessage || "bKash could not confirm this payment.",
				402,
			);
		}

		const paidOrder = await prisma.productOrder.update({
			where: { id: order.id },
			data: {
				status: PamentStatus.PAID,
				bkashTrxId: result.trxID,
				paidAt: new Date(),
			},
			select: { id: true, status: true },
		});

		return { orderId: paidOrder.id, status: paidOrder.status };
	})();

	inFlightExecutions.set(orderId, executionPromise);
	try {
		return await executionPromise;
	} finally {
		inFlightExecutions.delete(orderId);
	}
};

const cancelProductCheckout = async (userId: string, orderId: string) => {
	const order = await prisma.productOrder.findFirst({
		where: { id: orderId, userId, status: PamentStatus.UNPAID },
		select: { id: true },
	});
	if (!order) return;

	await prisma.productOrder.update({
		where: { id: order.id },
		data: { status: PamentStatus.CANCELLED },
	});
};

const getAdminSalesReport = async () => {
	const orders = await prisma.productOrder.findMany({
		orderBy: { createdAt: "desc" },
		select: {
			id: true,
			amount: true,
			currency: true,
			status: true,
			bkashTrxId: true,
			paidAt: true,
			createdAt: true,
			product: {
				select: { id: true, name: true, title: true, brand: true },
			},
			user: {
				select: { id: true, name: true, email: true },
			},
		},
	});

	let totalPaidRevenue = 0;
	let totalPaidOrders = 0;
	const byProduct = new Map<
		string,
		{
			productId: string;
			name: string;
			brand: string;
			paidOrders: number;
			totalOrders: number;
			paidRevenue: number;
		}
	>();

	for (const order of orders) {
		const amt = Number(order.amount);
		const isPaid = order.status === PamentStatus.PAID;
		if (isPaid) {
			totalPaidRevenue += amt;
			totalPaidOrders += 1;
		}
		const existing = byProduct.get(order.product.id) ?? {
			productId: order.product.id,
			name: order.product.name,
			brand: order.product.brand,
			paidOrders: 0,
			totalOrders: 0,
			paidRevenue: 0,
		};
		existing.totalOrders += 1;
		if (isPaid) {
			existing.paidOrders += 1;
			existing.paidRevenue += amt;
		}
		byProduct.set(order.product.id, existing);
	}

	const productBreakdown = Array.from(byProduct.values()).sort(
		(a, b) => b.paidRevenue - a.paidRevenue || b.totalOrders - a.totalOrders,
	);

	return {
		summary: {
			totalPaidRevenue,
			totalPaidOrders,
			totalOrders: orders.length,
		},
		productBreakdown,
		orders,
	};
};

export const paymentService = {
	startProductCheckout,
	completeProductCheckout,
	cancelProductCheckout,
	getAdminSalesReport,
};
