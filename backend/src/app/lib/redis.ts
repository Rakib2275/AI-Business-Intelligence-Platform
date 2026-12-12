import { createClient, type SetOptions } from "redis";
import config from "../config/index.js";

const rawRedisClient = createClient({
	username: config.redis_user,
	password: config.redis_password,
	disableOfflineQueue: true,
	socket: {
		host: config.redis_host,
		port: Number(config.redis_port),
		connectTimeout: 2000,
		reconnectStrategy: false,
	},
});

let hasLoggedConnectionError = false;
let useMemoryFallback = false;
const memoryStore = new Map<string, { value: string; expiresAt?: number }>();

rawRedisClient.on("error", (error) => {
	if (!hasLoggedConnectionError) {
		console.error("Redis client error:", error.message);
		hasLoggedConnectionError = true;
	}
});

rawRedisClient.on("ready", () => {
	hasLoggedConnectionError = false;
	useMemoryFallback = false;
});

const resolveExpirationMs = (options?: SetOptions): number | undefined => {
	if (!options) return undefined;
	if (typeof options.EX === "number") return Date.now() + options.EX * 1000;
	if (typeof options.PX === "number") return Date.now() + options.PX;
	const exp = options.expiration;
	if (exp && typeof exp === "object" && "type" in exp && "value" in exp) {
		if (exp.type === "EX") return Date.now() + Number(exp.value) * 1000;
		if (exp.type === "PX") return Date.now() + Number(exp.value);
	}
	return undefined;
};

export const redisClient = {
	get isReady(): boolean {
		return rawRedisClient.isReady || useMemoryFallback;
	},
	async connect(): Promise<void> {
		try {
			await rawRedisClient.connect();
			if (!rawRedisClient.isReady) {
				throw new Error("Redis connection did not become ready.");
			}
			useMemoryFallback = false;
		} catch (error) {
			useMemoryFallback = true;
			console.warn(
				"Redis unavailable; falling back to in-memory OTP store for this session.",
				error instanceof Error ? error.message : error,
			);
		}
	},
	async get(key: string): Promise<string | null> {
		if (rawRedisClient.isReady) {
			return rawRedisClient.get(key);
		}
		const entry = memoryStore.get(key);
		if (!entry) return null;
		if (entry.expiresAt && entry.expiresAt <= Date.now()) {
			memoryStore.delete(key);
			return null;
		}
		return entry.value;
	},
	async set(
		key: string,
		value: string,
		options?: SetOptions,
	): Promise<string | null> {
		if (rawRedisClient.isReady) {
			return rawRedisClient.set(key, value, options);
		}
		memoryStore.set(key, {
			value,
			expiresAt: resolveExpirationMs(options),
		});
		return "OK";
	},
	async del(keys: string | string[]): Promise<number> {
		if (rawRedisClient.isReady) {
			return rawRedisClient.del(keys);
		}
		const list = Array.isArray(keys) ? keys : [keys];
		let deleted = 0;
		for (const key of list) {
			if (memoryStore.delete(key)) deleted += 1;
		}
		return deleted;
	},
};