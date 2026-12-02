import type Redis from "ioredis";
import { nanoid } from "nanoid";
import { type Cache, MemoryCache, RedisCache } from "./core/cache";
import { getKeyStatus, isExpired, type KeyStatus } from "./core/expiration";
import {
	extractKeyFromHeaders,
	type KeyExtractionOptions,
} from "./core/extract-key";
import { assertKeyFormat, generateKey } from "./core/generate";
import { hashKey } from "./core/hash";
import {
	hasAllScopes,
	hasAnyScope,
	hasScope,
	type ScopeCheckOptions,
} from "./core/scopes";
import { validateKey } from "./core/validate";
import { MemoryStore } from "./storage/memory";
import { RedisStore } from "./storage/redis";
import type { ApiKeyMutableFields, ApiKeyRecord } from "./types/api-key-types";
import type {
	ActionContext,
	AuditAction,
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "./types/audit-log-types";
import type { Config, ConfigInput } from "./types/config-types";
import {
	ApiKeyErrorCode,
	createApiKeyError,
	createErrorResult,
} from "./types/error-types";
import type { PermissionScope } from "./types/permissions-types";
import type { KeyLookup, Storage, VerifiableKey } from "./types/storage-types";
import { logger } from "./utils/logger";

export type VerifyResult<TKey extends VerifiableKey = ApiKeyRecord> = {
	valid: boolean;
	record?: TKey;
	error?: string;
	errorCode?: ApiKeyErrorCode;
};

// verify re-reads the stored record, so the cache only needs the key's id.
// Entries written by older versions carry extra fields and still parse.
function isValidCacheRecord(data: unknown): data is { id: string } {
	return (
		typeof data === "object" &&
		data !== null &&
		"id" in data &&
		typeof data.id === "string"
	);
}

type LogMethod = "findLogs" | "countLogs" | "deleteLogs" | "getLogStats";

const BEARER_PREFIX_REGEX = /^bearer\s+/i;
const DEFAULT_KEY_LENGTH = 32;
/** Seven days. */
const DEFAULT_REVOKED_KEY_TTL_SECONDS = 604_800;
const DEFAULT_USAGE_TRACKING_INTERVAL_SECONDS = 60;
/** Bounds the per-process record of recent lastUsedAt writes. */
const MAX_TRACKED_USAGE_KEYS = 10_000;
/** How soon a failed lastUsedAt write may be retried. */
const USAGE_RETRY_DELAY_MS = 5000;
const MS_PER_SECOND = 1000;
/** Longer inputs are rejected before hashing, unless the configured keys are longer. */
const MAX_KEY_LENGTH = 512;

const STATUS_ERROR_CODES: Record<
	Exclude<KeyStatus, "active">,
	ApiKeyErrorCode
> = {
	revoked: ApiKeyErrorCode.REVOKED,
	expired: ApiKeyErrorCode.EXPIRED,
	disabled: ApiKeyErrorCode.DISABLED,
};

export type VerifyOptions = {
	skipCache?: boolean;
	headerNames?: string[];
	extractBearer?: boolean;
	skipTracking?: boolean;
};

/** Removes the expired entries at the front of a map ordered by time. */
function dropExpired(times: Map<string, number>, now: number): void {
	for (const [id, until] of times) {
		if (until > now) {
			return;
		}
		times.delete(id);
	}
}

/** Sets an entry at the end, keeping a map ordered by insertion time. */
function moveToEnd(
	times: Map<string, number>,
	id: string,
	until: number
): void {
	times.delete(id);
	times.set(id, until);
}

/** The fields scope checks read, so any row with them can be checked. */
type ScopedKey = Pick<ApiKeyRecord, "scopes" | "resources">;

/** The methods only a full Storage has; a KeyLookup has none of them. */
const STORAGE_ONLY_METHODS = [
	"save",
	"findById",
	"findByOwner",
	"findByTags",
	"findByTag",
	"update",
	"delete",
	"deleteByOwner",
] as const;

/**
 * A full Storage implements every management method. Anything less is a
 * KeyLookup, so a lookup that happens to have, say, a `save` method still
 * gets STORAGE_NOT_SUPPORTED from management calls instead of being used
 * as storage.
 */
function isFullStorage(storage: unknown): storage is Storage {
	if (typeof storage !== "object" || storage === null) {
		return false;
	}
	const candidate = storage as Record<string, unknown>;
	return STORAGE_ONLY_METHODS.every(
		(method) => typeof candidate[method] === "function"
	);
}

const notSupported = () =>
	Promise.reject(createApiKeyError(ApiKeyErrorCode.STORAGE_NOT_SUPPORTED));

/** Stands in for Storage when an app verifies against its own table. */
const UNSUPPORTED_STORAGE: Storage = {
	save: notSupported,
	findByHash: notSupported,
	findById: notSupported,
	findByOwner: notSupported,
	findByTags: notSupported,
	findByTag: notSupported,
	update: notSupported,
	delete: notSupported,
	deleteByOwner: notSupported,
};

export class ApiKeyManager<TKey extends VerifiableKey = ApiKeyRecord> {
	/** Where verify reads keys: the storage itself, or an app's own KeyLookup. */
	private readonly keyLookup: KeyLookup<TKey>;
	private readonly config: Config;
	private readonly maxKeyLength: number;
	private readonly storage: Storage;
	private readonly cache?: Cache;
	private readonly cacheTtl: number;
	private readonly extractionOptions: KeyExtractionOptions;
	private readonly revokedKeyTtl: number;
	/** Set only when keypal created the Redis store, which owns revoked-key expiry. */
	private readonly redisStore?: RedisStore;
	private readonly autoTrackUsage: boolean;
	private readonly usageTrackingIntervalMs: number;
	/**
	 * Key id → time before which lastUsedAt is not written again. Writes and
	 * failed-write retries use fixed delays, so keeping them in separate maps
	 * keeps each ordered by time and cleanup only touches the front. A key is
	 * in at most one of them.
	 */
	private readonly usageWrittenUntil = new Map<string, number>();
	private readonly usageRetryAfter = new Map<string, number>();
	private readonly auditLogsEnabled: boolean;
	private readonly defaultContext?: ActionContext;
	private readonly impliedScopes?: ScopeCheckOptions["impliedScopes"];

	constructor(config: ConfigInput<TKey> = {}) {
		let lookup: KeyLookup<TKey> | undefined;
		const salt = config.salt
			? hashKey(config.salt, { algorithm: "sha256" })
			: "";

		this.config = {
			prefix: config.prefix,
			length: config.length ?? DEFAULT_KEY_LENGTH,
			algorithm: config.algorithm ?? "sha256",
			alphabet: config.alphabet,
			salt,
		};
		assertKeyFormat(
			this.config.length ?? DEFAULT_KEY_LENGTH,
			this.config.alphabet
		);

		this.maxKeyLength = Math.max(
			MAX_KEY_LENGTH,
			(config.prefix?.length ?? 0) + (this.config.length ?? DEFAULT_KEY_LENGTH)
		);
		this.revokedKeyTtl =
			config.revokedKeyTtl ?? DEFAULT_REVOKED_KEY_TTL_SECONDS;
		this.usageTrackingIntervalMs =
			(config.usageTrackingInterval ??
				DEFAULT_USAGE_TRACKING_INTERVAL_SECONDS) * MS_PER_SECOND;
		this.auditLogsEnabled = config.auditLogs ?? false;
		this.defaultContext = config.auditContext;
		this.impliedScopes = config.impliedScopes;

		if (config.storage === "redis") {
			if (!config.redis) {
				throw new Error('Redis client required when storage is "redis"');
			}
			if (!("pipeline" in config.redis)) {
				throw new Error(
					'[keypal] storage: "redis" needs an ioredis client; a cache-only client is not enough'
				);
			}
			this.redisStore = new RedisStore({
				// Checked above for the pipeline support RedisStore relies on.
				client: config.redis as Redis,
			});
			this.storage = this.redisStore;
		} else if (isFullStorage(config.storage)) {
			this.storage = config.storage;
		} else if (config.storage && typeof config.storage === "object") {
			// A KeyLookup: verify reads the app's own table; managing keys there
			// stays with the app.
			this.storage = UNSUPPORTED_STORAGE;
			lookup = config.storage;
		} else {
			this.storage = new MemoryStore();
		}
		// A full Storage returns ApiKeyRecords, which are VerifiableKeys; TKey is
		// ApiKeyRecord unless the app passed its own KeyLookup.
		this.keyLookup = lookup ?? (this.storage as unknown as KeyLookup<TKey>);
		this.autoTrackUsage =
			(config.autoTrackUsage ?? true) && Boolean(this.keyLookup.update);

		this.cacheTtl = config.cacheTtl ?? 60;
		this.extractionOptions = {
			headerNames: config.headerNames ?? ["authorization", "x-api-key"],
			extractBearer: config.extractBearer ?? true,
		};

		if (config.cache === "redis") {
			if (!config.redis) {
				throw new Error("[keypal] Redis client required when cache is 'redis'");
			}
			this.cache = new RedisCache(config.redis);
		} else if (config.cache === true) {
			this.cache = new MemoryCache();
		} else if (config.cache && typeof config.cache === "object") {
			this.cache = config.cache;
		}
	}

	generateKey(): string {
		return generateKey({
			prefix: this.config.prefix,
			length: this.config.length,
			alphabet: this.config.alphabet,
		});
	}

	hashKey(key: string): string {
		return hashKey(key, {
			algorithm: this.config.algorithm,
			salt: this.config.salt,
		});
	}

	validateKey(key: string, storedHash: string): boolean {
		return validateKey(key, storedHash, {
			algorithm: this.config.algorithm,
			salt: this.config.salt,
		});
	}

	extractKey(
		headers: Record<string, string | undefined> | Headers,
		options?: KeyExtractionOptions
	): string | null {
		const mergedOptions = {
			headerNames: options?.headerNames ?? this.extractionOptions.headerNames,
			extractBearer:
				options?.extractBearer ?? this.extractionOptions.extractBearer,
			prefix: options?.prefix ?? this.config.prefix,
		};
		return extractKeyFromHeaders(headers, mergedOptions);
	}

	hasKey(
		headers: Record<string, string | undefined> | Headers,
		options?: KeyExtractionOptions
	): boolean {
		return this.extractKey(headers, options) !== null;
	}

	/** The key id a previous verify cached, or null when there is no usable entry. */
	private async readCachedId(keyHash: string): Promise<string | null> {
		const cached = await this.cache?.get(`apikey:${keyHash}`);
		if (!cached) {
			return null;
		}
		try {
			const parsed: unknown = JSON.parse(cached);
			if (isValidCacheRecord(parsed)) {
				return parsed.id;
			}
			logger.error("CRITICAL: Invalid cache record shape, invalidating entry");
		} catch (error) {
			logger.error(
				"CRITICAL: Cache corruption detected, invalidating entry:",
				error
			);
		}
		await this.forgetCachedKey(keyHash, "read");
		return null;
	}

	async verify(
		keyOrHeader: string | Record<string, string | undefined> | Headers,
		options: VerifyOptions = {}
	): Promise<VerifyResult<TKey>> {
		let key: string | null;

		if (typeof keyOrHeader === "string") {
			const trimmed = keyOrHeader.trim();
			// A configured prefix such as "bearer_" is part of the key, not a scheme.
			key =
				this.config.prefix && trimmed.startsWith(this.config.prefix)
					? trimmed
					: trimmed.replace(BEARER_PREFIX_REGEX, "");
		} else {
			key = this.extractKey(keyOrHeader, options);
		}

		if (!key) {
			return createErrorResult(ApiKeyErrorCode.MISSING_KEY);
		}

		if (
			key.length > this.maxKeyLength ||
			(this.config.prefix && !key.startsWith(this.config.prefix))
		) {
			return createErrorResult(ApiKeyErrorCode.INVALID_FORMAT);
		}

		const keyHash = this.hashKey(key);
		// The cache stores ids, so it needs a way to re-read a key by id.
		const useCache =
			Boolean(this.cache && this.keyLookup.findById) && !options.skipCache;
		const cachedId = useCache ? await this.readCachedId(keyHash) : null;

		// A cached id is re-checked against the stored record, so a key disabled,
		// revoked or rotated elsewhere stops working at once. If the id no longer
		// holds this key, the key may have been re-saved under a new id.
		let record =
			cachedId && this.keyLookup.findById
				? await this.keyLookup.findById(cachedId)
				: null;
		if (record?.keyHash !== keyHash) {
			record = await this.keyLookup.findByHash(keyHash);
		}

		// Failed checks clear the cached id so the next verify starts fresh;
		// a failed clear is logged and never changes the result.
		if (!record || record.keyHash !== keyHash) {
			await this.forgetCachedKey(keyHash, "verify");
			return createErrorResult(ApiKeyErrorCode.INVALID_KEY);
		}

		const status = getKeyStatus(record);
		if (status !== "active") {
			await this.forgetCachedKey(keyHash, "verify");
			return createErrorResult(STATUS_ERROR_CODES[status]);
		}

		if (useCache && record.id !== cachedId) {
			try {
				await this.cache?.set(
					`apikey:${keyHash}`,
					JSON.stringify({ id: record.id }),
					this.cacheTtl
				);
			} catch (error) {
				logger.error("CRITICAL: Failed to write to cache:", error);
			}
		}

		if (this.autoTrackUsage && !options.skipTracking) {
			this.trackUsage(record.id);
		}

		return { valid: true, record };
	}

	async create(
		input: Partial<ApiKeyMutableFields>,
		context?: ActionContext
	): Promise<{ key: string; record: ApiKeyRecord }> {
		const key = this.generateKey();
		const keyHash = this.hashKey(key);
		const now = new Date().toISOString();
		const tags = input.tags?.map((t) => t.toLowerCase());

		const record: ApiKeyRecord = {
			id: nanoid(),
			keyHash,
			ownerId: input.ownerId ?? "",
			name: input.name,
			description: input.description,
			scopes: input.scopes,
			resources: input.resources,
			expiresAt: input.expiresAt ?? null,
			createdAt: now,
			lastUsedAt: undefined,
			enabled: input.enabled ?? true,
			revokedAt: null,
			rotatedTo: null,
			tags,
		};

		await this.storage.save(record);

		await this.logAction("created", record.id, record.ownerId, {
			...context,
			metadata: {
				name: record.name,
				scopes: record.scopes,
				...context?.metadata,
			},
		});

		return { key, record };
	}

	async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
		return await this.storage.findByHash(keyHash);
	}

	async findById(id: string): Promise<ApiKeyRecord | null> {
		return await this.storage.findById(id);
	}

	async findByTags(tags: string[], ownerId?: string): Promise<ApiKeyRecord[]> {
		return await this.storage.findByTags(tags, ownerId);
	}

	async findByTag(tag: string, ownerId?: string): Promise<ApiKeyRecord[]> {
		return await this.storage.findByTag(tag, ownerId);
	}

	async list(ownerId: string): Promise<ApiKeyRecord[]> {
		return await this.storage.findByOwner(ownerId);
	}

	async revoke(id: string, context?: ActionContext): Promise<void> {
		const record = await this.findMutableRecord(
			id,
			ApiKeyErrorCode.ALREADY_REVOKED
		);
		await this.storage.update(id, { revokedAt: new Date().toISOString() });
		await this.logAction("revoked", id, record.ownerId, context);
		await this.forgetCachedKey(record.keyHash, "revoke");
		await this.expireRevokedRecord(id);
	}

	/** Revokes every key of an owner that isn't revoked already. */
	async revokeAll(ownerId: string, context?: ActionContext): Promise<void> {
		const records = await this.list(ownerId);
		await Promise.all(
			records
				.filter((record) => !record.revokedAt)
				.map((record) => this.revoke(record.id, context))
		);
	}

	async enable(id: string, context?: ActionContext): Promise<void> {
		await this.setEnabled(id, true, context);
	}

	async disable(id: string, context?: ActionContext): Promise<void> {
		await this.setEnabled(id, false, context);
	}

	async rotate(
		id: string,
		input?: Partial<ApiKeyMutableFields>,
		context?: ActionContext
	): Promise<{ key: string; record: ApiKeyRecord; oldRecord: ApiKeyRecord }> {
		const oldRecord = await this.findMutableRecord(id);

		// The new key inherits every setting (including being disabled); fields in
		// `input` replace them, so `expiresAt: null` clears an expiry.
		const { key, record: newRecord } = await this.create({
			name: oldRecord.name,
			description: oldRecord.description,
			scopes: oldRecord.scopes,
			resources: oldRecord.resources,
			expiresAt: oldRecord.expiresAt,
			tags: oldRecord.tags,
			enabled: oldRecord.enabled,
			...input,
			ownerId: oldRecord.ownerId,
		});

		await this.storage.update(id, {
			rotatedTo: newRecord.id,
			revokedAt: new Date().toISOString(),
		});
		await this.logAction("rotated", id, oldRecord.ownerId, {
			...context,
			metadata: { rotatedTo: newRecord.id, ...context?.metadata },
		});
		await this.forgetCachedKey(oldRecord.keyHash, "rotate");
		await this.expireRevokedRecord(id);

		return { key, record: newRecord, oldRecord };
	}

	/** Loads a key that may still be changed, or throws why it cannot be. */
	private async findMutableRecord(
		id: string,
		revokedError: ApiKeyErrorCode = ApiKeyErrorCode.CANNOT_MODIFY_REVOKED
	): Promise<ApiKeyRecord> {
		const record = await this.storage.findById(id);
		if (!record) {
			throw createApiKeyError(ApiKeyErrorCode.KEY_NOT_FOUND);
		}
		if (record.revokedAt) {
			throw createApiKeyError(revokedError);
		}
		return record;
	}

	private async setEnabled(
		id: string,
		enabled: boolean,
		context?: ActionContext
	): Promise<void> {
		const record = await this.findMutableRecord(id);
		// An unset `enabled` counts as enabled, the same as verify.
		if ((record.enabled !== false) === enabled) {
			throw createApiKeyError(
				enabled
					? ApiKeyErrorCode.ALREADY_ENABLED
					: ApiKeyErrorCode.ALREADY_DISABLED
			);
		}
		await this.storage.update(id, { enabled });
		await this.logAction(
			enabled ? "enabled" : "disabled",
			id,
			record.ownerId,
			context
		);
		await this.forgetCachedKey(record.keyHash, enabled ? "enable" : "disable");
	}

	/** The change is already saved, so a failed cache clear is logged, not thrown. */
	private async forgetCachedKey(
		keyHash: string,
		action: string
	): Promise<void> {
		try {
			await this.cache?.del(`apikey:${keyHash}`);
		} catch (error) {
			logger.error(`CRITICAL: Failed to invalidate cache on ${action}:`, error);
		}
	}

	/** Lets Redis drop a revoked key's record after `revokedKeyTtl` seconds. */
	private async expireRevokedRecord(id: string): Promise<void> {
		if (!this.redisStore || this.revokedKeyTtl <= 0) {
			return;
		}
		try {
			await this.redisStore.setTtl(id, this.revokedKeyTtl);
		} catch (error) {
			logger.error("Failed to set TTL on revoked key:", error);
		}
	}

	/**
	 * Writes lastUsedAt in the background, at most once per key per
	 * usageTrackingInterval per manager, so busy keys don't cost a write
	 * per request. When every tracked slot is still live, a new key's write
	 * waits until one expires, so no key ever writes more often than that.
	 */
	private trackUsage(id: string): void {
		const now = Date.now();
		const blockedUntil =
			this.usageWrittenUntil.get(id) ?? this.usageRetryAfter.get(id) ?? 0;
		if (blockedUntil > now) {
			return;
		}
		const interval = this.usageTrackingIntervalMs;
		if (interval > 0) {
			dropExpired(this.usageWrittenUntil, now);
			dropExpired(this.usageRetryAfter, now);
			const isTracked =
				this.usageWrittenUntil.has(id) || this.usageRetryAfter.has(id);
			const tracked = this.usageWrittenUntil.size + this.usageRetryAfter.size;
			if (!isTracked && tracked >= MAX_TRACKED_USAGE_KEYS) {
				return;
			}
			this.usageRetryAfter.delete(id);
			moveToEnd(this.usageWrittenUntil, id, now + interval);
		}
		const deadline = this.usageWrittenUntil.get(id);
		this.updateLastUsed(id).catch((error) => {
			// Retry soon rather than waiting out the interval, but only if no later
			// write has replaced this attempt's deadline.
			if (
				deadline !== undefined &&
				this.usageWrittenUntil.get(id) === deadline
			) {
				this.usageWrittenUntil.delete(id);
				moveToEnd(
					this.usageRetryAfter,
					id,
					Date.now() + Math.min(interval, USAGE_RETRY_DELAY_MS)
				);
			}
			logger.error("Failed to track usage:", error);
		});
	}

	async updateLastUsed(id: string): Promise<void> {
		if (!this.keyLookup.update) {
			throw createApiKeyError(ApiKeyErrorCode.STORAGE_NOT_SUPPORTED);
		}
		await this.keyLookup.update(id, { lastUsedAt: new Date().toISOString() });
	}

	private async logAction(
		action: AuditAction,
		keyId: string,
		ownerId: string,
		context?: ActionContext
	): Promise<void> {
		if (!(this.auditLogsEnabled && this.storage.saveLog)) {
			return;
		}

		const mergedContext = {
			...this.defaultContext,
			...context,
			...(this.defaultContext?.metadata || context?.metadata
				? {
						metadata: {
							...this.defaultContext?.metadata,
							...context?.metadata,
						},
					}
				: {}),
		};

		const log: AuditLog = {
			id: nanoid(),
			action,
			keyId,
			ownerId,
			timestamp: new Date().toISOString(),
			data: Object.keys(mergedContext).length > 0 ? mergedContext : undefined,
		};

		try {
			await this.storage.saveLog(log);
		} catch (error) {
			logger.error("Failed to save audit log:", error);
		}
	}

	async getLogs(query: AuditLogQuery = {}): Promise<AuditLog[]> {
		return await this.logStorage("findLogs")(query);
	}

	async countLogs(query: AuditLogQuery = {}): Promise<number> {
		return await this.logStorage("countLogs")(query);
	}

	async deleteLogs(query: AuditLogQuery): Promise<number> {
		return await this.logStorage("deleteLogs")(query);
	}

	async clearLogs(keyId: string): Promise<number> {
		return await this.deleteLogs({ keyId });
	}

	async getLogStats(ownerId: string): Promise<AuditLogStats> {
		return await this.logStorage("getLogStats")(ownerId);
	}

	/** The storage's audit-log method, or the error saying why it is unavailable. */
	private logStorage<M extends LogMethod>(method: M): NonNullable<Storage[M]> {
		if (!this.auditLogsEnabled) {
			throw createApiKeyError(ApiKeyErrorCode.AUDIT_LOGGING_DISABLED);
		}
		const fn = this.storage[method];
		if (!fn) {
			throw createApiKeyError(ApiKeyErrorCode.STORAGE_NOT_SUPPORTED);
		}
		// bind keeps class-based stores working; TS widens bind's result to a union.
		return fn.bind(this.storage) as NonNullable<Storage[M]>;
	}

	async invalidateCache(keyHash: string): Promise<void> {
		if (this.cache) {
			try {
				await this.cache.del(`apikey:${keyHash}`);
			} catch (error) {
				logger.error("CRITICAL: Failed to invalidate cache:", error);
				throw error;
			}
		}
	}

	isExpired(record: Pick<VerifiableKey, "expiresAt">): boolean {
		return isExpired(record.expiresAt);
	}

	hasScope(
		record: ScopedKey,
		scope: PermissionScope,
		options?: ScopeCheckOptions
	): boolean {
		return hasScope(record.scopes, scope, this.scopeOptions(record, options));
	}

	hasAnyScope(
		record: ScopedKey,
		requiredScopes: PermissionScope[],
		options?: ScopeCheckOptions
	): boolean {
		return hasAnyScope(
			record.scopes,
			requiredScopes,
			this.scopeOptions(record, options)
		);
	}

	hasAllScopes(
		record: ScopedKey,
		requiredScopes: PermissionScope[],
		options?: ScopeCheckOptions
	): boolean {
		return hasAllScopes(
			record.scopes,
			requiredScopes,
			this.scopeOptions(record, options)
		);
	}

	/** The record's resources and the configured implications, unless the caller overrides them. */
	private scopeOptions(
		record: ScopedKey,
		options?: ScopeCheckOptions
	): ScopeCheckOptions {
		return {
			...options,
			resources: options?.resources ?? record.resources,
			impliedScopes: options?.impliedScopes ?? this.impliedScopes,
		};
	}

	async verifyFromHeaders(
		headers: Record<string, string | undefined> | Headers,
		options?: VerifyOptions
	): Promise<TKey | null> {
		const result = await this.verify(headers, options);
		return result.valid ? (result.record ?? null) : null;
	}

	checkResourceScope(
		record: ScopedKey | null,
		resourceType: string,
		resourceId: string,
		scope: PermissionScope
	): boolean {
		if (!record) {
			return false;
		}
		return this.hasScope(record, scope, {
			resource: `${resourceType}:${resourceId}`,
		});
	}

	checkResourceAnyScope(
		record: ScopedKey | null,
		resourceType: string,
		resourceId: string,
		scopes: PermissionScope[]
	): boolean {
		if (!record) {
			return false;
		}
		return this.hasAnyScope(record, scopes, {
			resource: `${resourceType}:${resourceId}`,
		});
	}

	checkResourceAllScopes(
		record: ScopedKey | null,
		resourceType: string,
		resourceId: string,
		scopes: PermissionScope[]
	): boolean {
		if (!record) {
			return false;
		}
		return this.hasAllScopes(record, scopes, {
			resource: `${resourceType}:${resourceId}`,
		});
	}
}

/** Keys verified against the app's own table: verify returns its rows. */
export function createKeys<TKey extends VerifiableKey>(
	// Omit, so the lookup's callbacks are typed by KeyLookup alone rather than
	// by its union with Storage, whose update takes different arguments.
	config: Omit<ConfigInput<TKey>, "storage"> & { storage: KeyLookup<TKey> }
): ApiKeyManager<TKey>;
// Last, so ReturnType<typeof createKeys> stays ApiKeyManager<ApiKeyRecord>.
export function createKeys(config?: ConfigInput): ApiKeyManager;
export function createKeys<TKey extends VerifiableKey = ApiKeyRecord>(
	config: ConfigInput<TKey> = {}
): ApiKeyManager<TKey> {
	return new ApiKeyManager(config);
}
