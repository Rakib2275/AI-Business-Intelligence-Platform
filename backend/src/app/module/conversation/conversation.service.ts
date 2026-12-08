import {
	ConversationStatus,
	MessageRole,
	MessageType,
} from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../utils/appError.js";
import type { AuditRequestContext } from "../audit/audit.service.js";
import { auditService } from "../audit/audit.service.js";
import { prisma } from "../../lib/prisma.js";
import { queryService } from "../query/query.service.js";

const ensureOwnedConversation = async (userId: string, id: string) => {
	const conversation = await prisma.conversation.findFirst({
		where: { id, userId },
	});
	if (!conversation) throw new AppError("Conversation not found.", 404);
	return conversation;
};

const create = async (
	userId: string,
	title: string | undefined,
	context: AuditRequestContext,
) => {
	const conversation = await prisma.conversation.create({
		data: { userId, title: title ?? "New conversation" },
	});
	await auditService.log({
		userId,
		action: "CONVERSATION_CREATED",
		category: "CONVERSATION",
		resourceType: "Conversation",
		resourceId: conversation.id,
		description: "Conversation created.",
		...context,
	});
	return conversation;
};

const list = async (userId: string, page: number, limit: number) => {
	const where = { userId };
	const [items, total] = await prisma.$transaction([
		prisma.conversation.findMany({
			where,
			include: { _count: { select: { messages: true } } },
			orderBy: { updatedAt: "desc" },
			skip: (page - 1) * limit,
			take: limit,
		}),
		prisma.conversation.count({ where }),
	]);
	return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
};

const get = async (userId: string, id: string) => {
	const conversation = await prisma.conversation.findFirst({
		where: { id, userId },
		include: {
			messages: { orderBy: { createdAt: "desc" }, take: 20 },
			_count: { select: { messages: true } },
		},
	});
	if (!conversation) throw new AppError("Conversation not found.", 404);
	return { ...conversation, messages: conversation.messages.reverse() };
};

const update = async (
	userId: string,
	id: string,
	payload: { title?: string; status?: "ACTIVE" | "ARCHIVED" },
	context: AuditRequestContext,
) => {
	await ensureOwnedConversation(userId, id);
	const updated = await prisma.conversation.update({
		where: { id },
		data: {
			...(payload.title !== undefined ? { title: payload.title } : {}),
			...(payload.status !== undefined
				? { status: payload.status as ConversationStatus }
				: {}),
		},
	});
	await auditService.log({
		userId,
		action: "CONVERSATION_UPDATED",
		category: "CONVERSATION",
		resourceType: "Conversation",
		resourceId: id,
		description: "Conversation updated.",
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
	await ensureOwnedConversation(userId, id);
	await prisma.conversation.delete({ where: { id } });
	await auditService.log({
		userId,
		action: "CONVERSATION_DELETED",
		category: "CONVERSATION",
		resourceType: "Conversation",
		resourceId: id,
		description: "Conversation deleted.",
		...context,
	});
};

const listMessages = async (
	userId: string,
	id: string,
	page: number,
	limit: number,
) => {
	await ensureOwnedConversation(userId, id);
	const where = { conversationId: id };
	const [items, total] = await prisma.$transaction([
		prisma.message.findMany({
			where,
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			skip: (page - 1) * limit,
			take: limit,
		}),
		prisma.message.count({ where }),
	]);
	return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
};

const createMessage = async (
	userId: string,
	id: string,
	content: string,
	context: AuditRequestContext,
) => {
	const conversation = await ensureOwnedConversation(userId, id);
	if (conversation.status !== ConversationStatus.ACTIVE) {
		throw new AppError(
			"Archived conversations cannot receive new messages.",
			409,
		);
	}
	const message = await prisma.message.create({
		data: {
			conversationId: id,
			role: MessageRole.USER,
			messageType: MessageType.TEXT,
			content,
		},
	});
	await prisma.conversation.update({
		where: { id },
		data: { updatedAt: new Date() },
	});
	await auditService.log({
		userId,
		action: "MESSAGE_CREATED",
		category: "CONVERSATION",
		resourceType: "Message",
		resourceId: message.id,
		description: "Conversation message created.",
		metadata: { conversationId: id, messageType: "TEXT" },
		...context,
	});
	return message;
};

const deleteMessage = async (
	userId: string,
	id: string,
	messageId: string,
	context: AuditRequestContext,
) => {
	await ensureOwnedConversation(userId, id);
	const message = await prisma.message.findFirst({
		where: { id: messageId, conversationId: id },
		select: { id: true },
	});
	if (!message) throw new AppError("Message not found.", 404);
	await prisma.message.delete({ where: { id: messageId } });
	await auditService.log({
		userId,
		action: "MESSAGE_DELETED",
		category: "CONVERSATION",
		resourceType: "Message",
		resourceId: messageId,
		description: "Conversation message deleted.",
		metadata: { conversationId: id },
		...context,
	});
};

type SystemMediaInput = {
	mediaType?: string;
	mediaName?: string;
	imageDataUrl?: string;
};

const askSystemDatabase = async (
	id: string,
	question: string,
	media: SystemMediaInput = {},
) => {
	if (!config.ai_service_api_key) {
		throw new AppError("AI_SERVICE_API_KEY is not configured.", 503);
	}
	const aiResponse = await fetch(
		`${config.ai_service_url.replace(/\/$/, "")}/api/v1/system/chat`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": config.ai_service_api_key,
			},
			body: JSON.stringify({
				question,
				mediaType: media.mediaType ?? "text",
				mediaName: media.mediaName ?? null,
				imageDataUrl: media.imageDataUrl ?? null,
			}),
		},
	);
	if (!aiResponse.ok) {
		throw new AppError("AI service could not process the system query.", 502);
	}
	const result = (await aiResponse.json()) as {
		sql: string | null;
		summary: string;
		findings: string[];
		recommendations: string[];
		rows: Array<Record<string, unknown>>;
		rowCount: number;
		chartConfiguration: {
			type: "TABLE" | "BAR_CHART" | "LINE_CHART" | "PIE_CHART" | "KPI_CARDS";
			xAxis: string | null;
			series: string[];
		};
	};

	const rows = Array.isArray(result.rows) ? result.rows : [];
	const columns = rows.length ? Object.keys(rows[0]) : [];
	const userDisplay = media.mediaName
		? `${question} [Attachment: ${media.mediaName}]`
		: question;

	const baseTime = Date.now();
	const messagesToCreate: Array<{
		conversationId: string;
		role: MessageRole;
		messageType: MessageType;
		content: string;
		metadata?: object;
		createdAt: Date;
	}> = [
		{
			conversationId: id,
			role: MessageRole.USER,
			messageType: MessageType.TEXT,
			content: userDisplay,
			createdAt: new Date(baseTime),
		},
	];
	if (result.sql) {
		messagesToCreate.push({
			conversationId: id,
			role: MessageRole.ASSISTANT,
			messageType: MessageType.SQL,
			content: result.sql,
			createdAt: new Date(baseTime + 1),
		});
	}
	messagesToCreate.push({
		conversationId: id,
		role: MessageRole.ASSISTANT,
		messageType: MessageType.INSIGHT,
		content: result.summary,
		metadata: {
			findings: result.findings ?? [],
			recommendations: result.recommendations ?? [],
			chartConfiguration: result.chartConfiguration,
		},
		createdAt: new Date(baseTime + 2),
	});

	await prisma.message.createMany({ data: messagesToCreate });
	await prisma.conversation.update({
		where: { id },
		data: { updatedAt: new Date() },
	});

	return {
		conversationId: id,
		sql: result.sql,
		rows,
		columns,
		chartConfiguration: result.chartConfiguration,
		summary: result.summary,
		findings: result.findings ?? [],
		recommendations: result.recommendations ?? [],
		truncated: false,
	};
};

const ask = async (
	userId: string,
	id: string,
	datasetId: string | undefined,
	question: string,
	context: AuditRequestContext,
	media: SystemMediaInput = {},
) => {
	const conversation = await ensureOwnedConversation(userId, id);
	if (conversation.status !== ConversationStatus.ACTIVE) {
		throw new AppError(
			"Archived conversations cannot receive new questions.",
			409,
		);
	}
	if (!datasetId || datasetId === "system-db") {
		return askSystemDatabase(id, question, media);
	}
	return queryService.runQuery(userId, datasetId, question, id, context);
};

export const conversationService = {
	create,
	list,
	get,
	update,
	remove,
	listMessages,
	createMessage,
	deleteMessage,
	ask,
};
