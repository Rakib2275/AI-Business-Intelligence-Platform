import type { UploadApiResponse } from "cloudinary";
import * as XLSX from "xlsx";
import { cloudinary } from "../../lib/cloudinry.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/appError.js";
import { type AuditRequestContext, auditService } from "../audit/audit.service.js";
import { createProductSchema } from "./product.validation.js";

const uploadProductPhoto = (buffer: Buffer) =>
	new Promise<UploadApiResponse>((resolve, reject) => {
		cloudinary.uploader
			.upload_stream(
				{
					folder: "products",
					resource_type: "image",
				},
				(error, result) => {
					if (error) return reject(error);
					if (!result)
						return reject(new Error("No result returned from Cloudinary"));
					resolve(result);
				},
			)
			.end(buffer);
	});

const createProduct = async (
	userId: string,
	payload: unknown,
	photo: Buffer,
	context: AuditRequestContext = {},
	sellerId?: string,
) => {
	const productData = createProductSchema.parse(payload);
	const uploadedPhoto = await uploadProductPhoto(photo);

	const product = await prisma.product.create({
		data: {
			...productData,
			sellerId,
			imageUrl: uploadedPhoto.secure_url,
			imagePublicId: uploadedPhoto.public_id,
		},
		select: {
			id: true,
			name: true,
			title: true,
			description: true,
			brand: true,
			location: true,
			price: true,
			imageUrl: true,
			createdAt: true,
		},
	});

	await auditService.log({
		userId,
		action: "PRODUCT_CREATED",
		category: "DATA",
		resourceType: "Product",
		resourceId: product.id,
		description: "Product added to the public catalog.",
		metadata: { name: product.name, title: product.title },
		...context,
	});

	return product;
};

const getSellerProducts = async (sellerId: string) =>
	prisma.product.findMany({
		where: { sellerId },
		orderBy: { createdAt: "desc" },
		select: {
			id: true,
			name: true,
			title: true,
			description: true,
			brand: true,
			location: true,
			price: true,
			imageUrl: true,
			createdAt: true,
		},
	});

const getPublicProducts = async () => {
	return prisma.product.findMany({
		orderBy: { createdAt: "desc" },
		select: {
			id: true,
			name: true,
			title: true,
			description: true,
			brand: true,
			location: true,
			price: true,
			imageUrl: true,
			createdAt: true,
		},
	});
};

const requirePhoto = (photo: Express.Multer.File | undefined) => {
	if (!photo) {
		throw new AppError("Product photo is required.", 400);
	}

	if (
		![
			"image/jpeg",
			"image/png",
			"image/webp",
			"image/gif",
			"image/avif",
		].includes(photo.mimetype)
	) {
		throw new AppError(
			"Product photo must be a JPEG, PNG, WebP, GIF, or AVIF image.",
			400,
		);
	}

	return photo.buffer;
};

const DEFAULT_PRODUCT_IMAGE =
	"https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=720&q=80";

const bulkUploadProducts = async (
	userId: string,
	file: Express.Multer.File | undefined,
	context: AuditRequestContext = {},
	sellerId?: string,
) => {
	if (!file) {
		throw new AppError("Please choose a CSV or Excel file.", 400);
	}
	if (!/\.(csv|xls|xlsx)$/i.test(file.originalname)) {
		throw new AppError("File must be a CSV, XLS, or XLSX file.", 400);
	}

	const workbook = XLSX.read(file.buffer, { type: "buffer" });
	const firstSheetName = workbook.SheetNames[0];
	if (!firstSheetName) {
		throw new AppError("The uploaded file has no sheets.", 400);
	}
	const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
		workbook.Sheets[firstSheetName],
		{ defval: "" },
	);
	if (!rawRows.length) {
		throw new AppError("The uploaded file contains no product rows.", 400);
	}

	const validProducts = rawRows.map((row, index) => {
		const normalized: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(row)) {
			normalized[key.trim().toLowerCase()] = val;
		}
		const parsed = createProductSchema.safeParse({
			name: normalized.name,
			title: normalized.title || normalized.name,
			description: normalized.description || normalized.title || normalized.name,
			brand: normalized.brand || "Generic",
			location: normalized.location || "Dhaka",
			price: normalized.price,
		});
		if (!parsed.success) {
			throw new AppError(
				`Row ${index + 2}: ${parsed.error.issues[0]?.message ?? "Invalid product data."}`,
				400,
			);
		}
		const rawImageUrl = String(
			normalized.imageurl ?? normalized.image_url ?? "",
		).trim();
		const imageUrl = /^https?:\/\//i.test(rawImageUrl)
			? rawImageUrl
			: DEFAULT_PRODUCT_IMAGE;

		return {
			...parsed.data,
			sellerId,
			imageUrl,
			imagePublicId: "csv-import",
		};
	});

	const result = await prisma.product.createMany({ data: validProducts });

	await auditService.log({
		userId,
		action: "PRODUCTS_BULK_UPLOADED",
		category: "DATA",
		resourceType: "Product",
		description: `Bulk uploaded ${result.count} products from ${file.originalname}.`,
		metadata: { count: result.count, fileName: file.originalname },
		...context,
	});

	return {
		insertedCount: result.count,
		fileName: file.originalname,
	};
};

export const productService = {
	createProduct,
	bulkUploadProducts,
	getPublicProducts,
	getSellerProducts,
	requirePhoto,
};
