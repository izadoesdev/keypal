/** biome-ignore-all lint/performance/noBarrelFile: this file is the package's public API */

export type { Cache, MemoryCacheOptions, RedisClient } from "./core/cache";
export { MemoryCache, RedisCache } from "./core/cache";
export type { KeyLifecycleFields, KeyStatus } from "./core/expiration";
export { getExpirationTime, getKeyStatus, isExpired } from "./core/expiration";
export { extractKeyFromHeaders, hasApiKey } from "./core/extract-key";
export type { GenerateKeyOptions } from "./core/generate";
export { generateKey } from "./core/generate";
export type { HashAlgorithm, HashKeyOptions } from "./core/hash";
export { hashKey } from "./core/hash";
export { createResourceBuilder, ResourceBuilder } from "./core/resources";
export type { ScopeCheckOptions } from "./core/scopes";
export {
	hasAllScopes,
	// Deprecated — use hasScope/hasAnyScope/hasAllScopes with options.resources
	hasAllScopesWithResources,
	hasAnyScope,
	hasAnyScopeWithResources,
	hasScope,
	hasScopeWithResources,
} from "./core/scopes";
export { validateKey } from "./core/validate";

export type { ApiKeyManager, VerifyOptions, VerifyResult } from "./manager";
export { createKeys } from "./manager";

export type {
	ApiKeyMetadata,
	ApiKeyMutableFields,
	ApiKeyRecord,
	CreateApiKeyInput,
} from "./types/api-key-types";
export type {
	ActionContext,
	AuditAction,
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "./types/audit-log-types";
export type { Config, ConfigInput } from "./types/config-types";
export type { ApiKeyError } from "./types/error-types";
export { ApiKeyErrorCode, createApiKeyError } from "./types/error-types";
export type { Permission, PermissionScope } from "./types/permissions-types";
export type {
	KeyLookup,
	Storage,
	StorageOptions,
	VerifiableKey,
} from "./types/storage-types";
