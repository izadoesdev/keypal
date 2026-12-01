import type { Cache, RedisClient } from "../core/cache";
import type { ApiKeyRecord } from "./api-key-types";
import type { ActionContext } from "./audit-log-types";
import type { KeyLookup, Storage, VerifiableKey } from "./storage-types";

/** The resolved key settings a manager hashes and generates with. */
export type Config = {
	prefix?: string;
	length?: number;
	algorithm?: "sha256" | "sha512";
	alphabet?: string;
	salt?: string;
};

/**
 * Configuration options for API key management
 * @example
 * ```typescript
 * const keys = createKeys({
 *   prefix: "sk_live_",
 *   length: 40,
 *   storage: "redis",
 *   redis: redisClient,
 *   cache: true,
 *   cacheTtl: 300
 * });
 * ```
 */
export type ConfigInput<TKey extends VerifiableKey = ApiKeyRecord> = {
	/**
	 * Prefix for all generated API keys (e.g., "sk_live_", "sk_test_")
	 * @example "sk_live_"
	 */
	prefix?: string;

	/**
	 * Length of the generated key (excluding prefix)
	 * @default 32
	 * @example 40
	 */
	length?: number;

	/**
	 * Hashing algorithm for storing keys
	 * @default "sha256"
	 */
	algorithm?: "sha256" | "sha512";

	/**
	 * Custom alphabet for key generation (default: A–Z, a–z and 0–9)
	 * @example "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	 */
	alphabet?: string;

	/**
	 * Salt for hashing (increases security)
	 * @example "my-secret-salt"
	 */
	salt?: string;

	/**
	 * Storage backend for API keys
	 * - "memory": In-memory storage (default, not persistent)
	 * - "redis": Redis storage (requires redis client)
	 * - Custom Storage object: Use your own storage implementation
	 * - KeyLookup (`{ findByHash, findById?, update? }`): verify keys kept in
	 *   your own table; verify returns your rows with their type
	 * @default "memory"
	 */
	storage?: Storage | KeyLookup<TKey> | "memory" | "redis";

	/**
	 * Caches which key id a key hash belongs to. verify still reads the key by
	 * id every time, so revoking or disabling it anywhere applies at once. With
	 * Redis storage the in-memory cache saves one round trip; other setups save
	 * nothing. Needs `findById`.
	 * - true: In-memory cache
	 * - "redis": Redis cache (requires redis client)
	 * - Custom Cache object: Use your own cache implementation
	 * - false: No caching
	 * @default false
	 */
	cache?: Cache | boolean | "redis";

	/**
	 * Cache TTL in seconds
	 * @default 60
	 */
	cacheTtl?: number;

	/**
	 * HTTP header names to look for API keys
	 * @default ["authorization", "x-api-key"]
	 */
	headerNames?: string[];

	/**
	 * Extract Bearer token from Authorization header
	 * @default true
	 */
	extractBearer?: boolean;

	/**
	 * ioredis client instance (required when using "redis" storage or cache)
	 */
	redis?: RedisClient;

	/**
	 * TTL in seconds for revoked keys in Redis
	 * @default 604800 (7 days)
	 * @example 0 to keep forever
	 */
	revokedKeyTtl?: number;

	/**
	 * Automatically update lastUsedAt when verifying a key
	 * @default true
	 */
	autoTrackUsage?: boolean;

	/**
	 * Seconds between lastUsedAt writes for the same key by this manager (each createKeys instance keeps its own record).
	 * Busy keys otherwise cost a storage write per request. 0 writes on every verify.
	 * @default 60
	 */
	usageTrackingInterval?: number;

	/**
	 * Scopes that grant other scopes, applied by the manager's scope checks.
	 * Use it so a broad scope keeps working after you split out a narrower one.
	 * @example { "manage:websites": ["delete:visitor_data"] }
	 */
	impliedScopes?: Readonly<Record<string, readonly string[]>>;

	/**
	 * Enable audit logging for key actions
	 * @default false
	 */
	auditLogs?: boolean;

	/**
	 * Default context for audit log entries (can be overridden per operation)
	 * @example { userId: 'system', metadata: { service: 'api' } }
	 */
	auditContext?: ActionContext;
};
