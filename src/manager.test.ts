import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryCache } from "./core/cache";
import { createKeys } from "./manager";
import { MemoryStore } from "./storage/memory";
import { ApiKeyErrorCode } from "./types/error-types";

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}T/;
const SK_TEST_PREFIX_REGEX = /^sk_test_/;
const SHA256_HEX_LENGTH = 64;
const SHA512_HEX_LENGTH = 128;

describe("ApiKeyManager", () => {
	let keys: ReturnType<typeof createKeys>;
	let storage: MemoryStore;

	beforeEach(() => {
		storage = new MemoryStore();
		keys = createKeys({
			prefix: "sk_test_",
			length: 32,
			algorithm: "sha256",
			storage,
		});
	});

	describe("key generation", () => {
		it("should generate a key with configured prefix", () => {
			const key = keys.generateKey();
			expect(key.startsWith("sk_test_")).toBe(true);
		});

		it("should generate unique keys", () => {
			const key1 = keys.generateKey();
			const key2 = keys.generateKey();
			expect(key1).not.toBe(key2);
		});
	});

	describe("key hashing", () => {
		it("should hash a key with configured algorithm", () => {
			const key = "test-key-123";
			const hash = keys.hashKey(key);

			expect(hash).toBeDefined();
			expect(hash.length).toBe(SHA256_HEX_LENGTH);
		});

		it("should use sha512 when configured", () => {
			const manager512 = createKeys({ algorithm: "sha512" });

			const key = "test-key-123";
			const hash = manager512.hashKey(key);

			expect(hash.length).toBe(SHA512_HEX_LENGTH);
		});
	});

	describe("key validation", () => {
		it("should validate a correct key", () => {
			const key = "test-key-123";
			const hash = keys.hashKey(key);

			const isValid = keys.validateKey(key, hash);
			expect(isValid).toBe(true);
		});

		it("should reject an incorrect key", () => {
			const key = "test-key-123";
			const wrongKey = "test-key-456";
			const hash = keys.hashKey(key);

			const isValid = keys.validateKey(wrongKey, hash);
			expect(isValid).toBe(false);
		});
	});

	describe("verify method", () => {
		it("should verify a valid key", async () => {
			const { key } = await keys.create({ ownerId: "user_123" });

			const result = await keys.verify(key);
			expect(result.valid).toBe(true);
			expect(result.record).toBeDefined();
			expect(result.record?.ownerId).toBe("user_123");
		});

		it("should verify with Bearer token", async () => {
			const { key } = await keys.create({ ownerId: "user_123" });

			const result = await keys.verify(`Bearer ${key}`);
			expect(result.valid).toBe(true);
		});

		it("should reject invalid key", async () => {
			const result = await keys.verify("sk_test_invalid123");
			expect(result.valid).toBe(false);
			expect(result.error).toBeDefined();
		});

		it("should reject expired key", async () => {
			const pastDate = new Date();
			pastDate.setFullYear(pastDate.getFullYear() - 1);

			const { key } = await keys.create({
				ownerId: "user_123",
				expiresAt: pastDate.toISOString(),
			});

			const result = await keys.verify(key);
			expect(result.valid).toBe(false);
			expect(result.error).toContain("expired");
		});
	});

	describe("creating keys", () => {
		it("should create a key with fields", async () => {
			const { key, record } = await keys.create({
				ownerId: "user_123",
				name: "Test Key",
				description: "A test API key",
			});

			expect(key).toMatch(SK_TEST_PREFIX_REGEX);
			expect(record.id).toBeDefined();
			expect(record.keyHash).toBeDefined();
			expect(record.ownerId).toBe("user_123");
			expect(record.name).toBe("Test Key");
			expect(record.description).toBe("A test API key");
		});

		it("should create a key with scopes", async () => {
			const { record } = await keys.create({
				ownerId: "user_123",
				scopes: ["read", "write"],
			});

			expect(record.scopes).toEqual(["read", "write"]);
		});

		it("should create a key with expiration", async () => {
			const expiresAt = new Date("2099-12-31");

			const { record } = await keys.create({
				ownerId: "user_expires",
				expiresAt: expiresAt.toISOString(),
			});

			expect(record.expiresAt).toBe(expiresAt.toISOString());
		});

		it("should automatically set createdAt timestamp", async () => {
			const { record } = await keys.create({
				ownerId: "user_123",
			});

			expect(record.createdAt).toBeDefined();
			expect(record.createdAt).toMatch(ISO_DATE_REGEX);
		});
	});

	describe("listing keys", () => {
		it("should list all keys for an owner", async () => {
			await keys.create({ ownerId: "user_123" });
			await keys.create({ ownerId: "user_123" });

			const keyList = await keys.list("user_123");
			expect(keyList.length).toBe(2);
		});

		it("should return empty array for non-existent owner", async () => {
			const keyList = await keys.list("non_existent");
			expect(keyList).toEqual([]);
		});
	});

	describe("revoking keys", () => {
		it("should revoke a key by ID", async () => {
			const { record } = await keys.create({
				ownerId: "user_123",
			});

			await keys.revoke(record.id);

			const found = await keys.findById(record.id);
			expect(found).not.toBeNull();
			expect(found?.revokedAt).toBeDefined();
		});

		it("should revoke all keys for an owner", async () => {
			const { key: key1 } = await keys.create({ ownerId: "user_123" });
			const { key: key2 } = await keys.create({ ownerId: "user_123" });

			await keys.revokeAll("user_123");

			const keyList = await keys.list("user_123");
			expect(keyList.length).toBe(2);
			expect(keyList[0]?.revokedAt).toBeDefined();
			expect(keyList[1]?.revokedAt).toBeDefined();

			const result1 = await keys.verify(key1);
			const result2 = await keys.verify(key2);
			expect(result1.valid).toBe(false);
			expect(result2.valid).toBe(false);
		});
	});

	describe("end-to-end workflow", () => {
		it("should create, verify, and revoke a key", async () => {
			const { key, record } = await keys.create({
				ownerId: "user_123",
				name: "Production Key",
			});
			expect(key.startsWith("sk_test_")).toBe(true);

			const result = await keys.verify(key);
			expect(result.valid).toBe(true);
			expect(result.record?.id).toBe(record.id);

			await keys.revoke(record.id);
			const afterRevoke = await keys.findById(record.id);
			expect(afterRevoke).not.toBeNull();
			expect(afterRevoke?.revokedAt).toBeDefined();
		});

		it("should handle multiple keys for the same owner", async () => {
			const { key: key1, record: record1 } = await keys.create({
				ownerId: "user_123",
			});
			const { key: key2, record: record2 } = await keys.create({
				ownerId: "user_123",
			});

			expect(record1.id).not.toBe(record2.id);

			const ownerKeys = await keys.list("user_123");
			expect(ownerKeys.length).toBe(2);

			const result1 = await keys.verify(key1);
			const result2 = await keys.verify(key2);

			expect(result1.valid).toBe(true);
			expect(result2.valid).toBe(true);
		});
	});
});

describe("ApiKeyManager - Key Extraction", () => {
	let keys: ReturnType<typeof createKeys>;

	beforeEach(() => {
		keys = createKeys({ prefix: "sk_" });
	});

	it("should extract key from plain object", async () => {
		const { key } = await keys.create({ ownerId: "user_1" });

		const headers = {
			authorization: `Bearer ${key}`,
		};

		const result = await keys.verify(headers);
		expect(result.valid).toBe(true);
	});

	it("should support custom header names per request", async () => {
		const { key } = await keys.create({ ownerId: "user_1" });

		const headers = new Headers({
			"x-custom-auth": key,
		});

		const result = await keys.verify(headers, {
			headerNames: ["x-custom-auth"],
		});

		expect(result.valid).toBe(true);
	});

	it("should provide extractKey helper", () => {
		const headers = new Headers({
			"x-api-key": "sk_test_123",
		});

		const key = keys.extractKey(headers);
		expect(key).toBe("sk_test_123");
	});

	it("should provide hasKey helper", () => {
		const headers1 = new Headers({
			"x-api-key": "sk_test_123",
		});

		const headers2 = new Headers({
			"content-type": "application/json",
		});

		expect(keys.hasKey(headers1)).toBe(true);
		expect(keys.hasKey(headers2)).toBe(false);
	});
});

describe("ApiKeyManager - Config-based Header Extraction", () => {
	it("should support custom headers and config options", async () => {
		const keys1 = createKeys({
			prefix: "sk_",
			headerNames: ["x-custom-auth"],
		});
		const { key } = await keys1.create({ ownerId: "user_1" });
		expect(
			(await keys1.verify(new Headers({ "x-custom-auth": key }))).valid
		).toBe(true);

		const keys2 = createKeys({ prefix: "sk_", extractBearer: false });
		const { key: key2 } = await keys2.create({ ownerId: "user_1" });
		expect(
			(await keys2.verify(new Headers({ authorization: key2 }))).valid
		).toBe(true);

		const keys3 = createKeys({
			prefix: "sk_",
			headerNames: ["authorization"],
		});
		const { key: key3 } = await keys3.create({ ownerId: "user_1" });
		expect(
			(
				await keys3.verify(new Headers({ "x-special-key": key3 }), {
					headerNames: ["x-special-key"],
				})
			).valid
		).toBe(true);

		const keys4 = createKeys({ prefix: "sk_", headerNames: ["x-api-key"] });
		expect(keys4.hasKey(new Headers({ "x-api-key": "sk_test_123" }))).toBe(
			true
		);
		expect(keys4.extractKey(new Headers({ "x-api-key": "sk_test_123" }))).toBe(
			"sk_test_123"
		);
	});
});

describe("ApiKeyManager - Caching", () => {
	describe("without cache", () => {
		it("should work normally without caching", async () => {
			const keys = createKeys({ prefix: "sk_" });
			const { key } = await keys.create({ ownerId: "user_1" });

			const result1 = await keys.verify(key);
			const result2 = await keys.verify(key);

			expect(result1.valid).toBe(true);
			expect(result2.valid).toBe(true);
		});
	});

	describe("with in-memory cache (cache: true)", () => {
		it("should cache valid keys", async () => {
			const storage = new MemoryStore();
			const keys = createKeys({
				prefix: "sk_",
				cache: true,
				storage,
			});

			const { key } = await keys.create({ ownerId: "user_1" });

			const spyFindByHash = vi.spyOn(storage, "findByHash");

			await keys.verify(key);
			await keys.verify(key);
			await keys.verify(key);

			expect(spyFindByHash).toHaveBeenCalledTimes(1);
		});

		it("should not cache invalid keys", async () => {
			const keys = createKeys({ prefix: "sk_", cache: true });

			const result1 = await keys.verify("sk_invalid_123");
			const result2 = await keys.verify("sk_invalid_123");

			expect(result1.valid).toBe(false);
			expect(result2.valid).toBe(false);
		});

		it("should invalidate cache on revoke", async () => {
			const storage = new MemoryStore();
			const keys = createKeys({
				prefix: "sk_",
				cache: true,
				storage,
			});

			const { key, record } = await keys.create({ ownerId: "user_1" });

			const result1 = await keys.verify(key);
			expect(result1.valid).toBe(true);

			await keys.revoke(record.id);

			const result2 = await keys.verify(key);
			expect(result2.valid).toBe(false);
		});

		it("should skip cache when skipCache option is true", async () => {
			const storage = new MemoryStore();
			const keys = createKeys({
				prefix: "sk_",
				cache: true,
				storage,
			});

			const { key } = await keys.create({ ownerId: "user_1" });

			const spyFindByHash = vi.spyOn(storage, "findByHash");

			await keys.verify(key);
			await keys.verify(key, { skipCache: true });

			expect(spyFindByHash).toHaveBeenCalledTimes(2);
		});

		it("should not cache expired keys", async () => {
			const keys = createKeys({ prefix: "sk_", cache: true });

			const pastDate = new Date();
			pastDate.setFullYear(pastDate.getFullYear() - 1);

			const { key } = await keys.create({
				ownerId: "user_1",
				expiresAt: pastDate.toISOString(),
			});

			const result1 = await keys.verify(key);
			const result2 = await keys.verify(key);

			expect(result1.valid).toBe(false);
			expect(result2.valid).toBe(false);
		});

		it("should invalidate cache for all user keys on revokeAll", async () => {
			const storage = new MemoryStore();
			const keys = createKeys({
				prefix: "sk_",
				cache: true,
				storage,
			});

			const { key: key1 } = await keys.create({ ownerId: "user_1" });
			const { key: key2 } = await keys.create({ ownerId: "user_1" });

			await keys.verify(key1);
			await keys.verify(key2);

			await keys.revokeAll("user_1");

			const result1 = await keys.verify(key1);
			const result2 = await keys.verify(key2);

			expect(result1.valid).toBe(false);
			expect(result2.valid).toBe(false);
		});
	});

	describe("with custom cache", () => {
		it("should use custom cache implementation", async () => {
			const customCache = new MemoryCache();
			const keys = createKeys({
				prefix: "sk_",
				cache: customCache,
			});

			const { key } = await keys.create({ ownerId: "user_1" });

			const result = await keys.verify(key);
			expect(result.valid).toBe(true);

			const cacheKey = `apikey:${keys.hashKey(key)}`;
			const cached = customCache.get(cacheKey);
			expect(cached).toBeTruthy();
		});

		it("should allow manual cache invalidation", async () => {
			const keys = createKeys({ prefix: "sk_", cache: true });
			const { key, record } = await keys.create({ ownerId: "user_1" });

			await keys.verify(key);
			await keys.invalidateCache(record.keyHash);

			const result = await keys.verify(key);
			expect(result.valid).toBe(true);
		});
	});
});

describe("ApiKeyManager - Additional Operations", () => {
	let keys: ReturnType<typeof createKeys>;
	let storage: MemoryStore;

	beforeEach(() => {
		storage = new MemoryStore();
		keys = createKeys({
			prefix: "sk_test_",
			length: 32,
			algorithm: "sha256",
			storage,
		});
	});

	describe("enable/disable operations", () => {
		it("should enable a disabled key", async () => {
			const { key, record } = await keys.create({ ownerId: "user_1" });

			await keys.disable(record.id);
			const disabledResult = await keys.verify(key);
			expect(disabledResult.valid).toBe(false);
			expect(disabledResult.error).toBe("API key is disabled");

			await keys.enable(record.id);
			const enabledResult = await keys.verify(key);
			expect(enabledResult.valid).toBe(true);
		});

		it("should disable an enabled key", async () => {
			const { key, record } = await keys.create({ ownerId: "user_1" });

			await keys.disable(record.id);
			const result = await keys.verify(key);
			expect(result.valid).toBe(false);
			expect(result.error).toBe("API key is disabled");
		});

		it("should throw error when enabling/disabling non-existent key", async () => {
			await expect(keys.enable("non-existent")).rejects.toThrow(
				"API key not found"
			);
			await expect(keys.disable("non-existent")).rejects.toThrow(
				"API key not found"
			);
		});
	});

	describe("rotate operations", () => {
		it("should rotate a key successfully", async () => {
			const { key: oldKey, record: oldRecord } = await keys.create({
				ownerId: "user_1",
				name: "Old Key",
				scopes: ["read"],
			});

			const {
				key: newKey,
				record: newRecord,
				oldRecord: rotatedOldRecord,
			} = await keys.rotate(oldRecord.id, {
				name: "New Key",
				scopes: ["read", "write"],
			});

			expect(newKey).toBeDefined();
			expect(newKey).not.toBe(oldKey);
			expect(newRecord.name).toBe("New Key");
			expect(newRecord.scopes).toEqual(["read", "write"]);
			expect(rotatedOldRecord.id).toBe(oldRecord.id);

			const oldResult = await keys.verify(oldKey);
			expect(oldResult.valid).toBe(false);
			expect(oldResult.error).toBe("API key has been revoked");

			const newResult = await keys.verify(newKey);
			expect(newResult.valid).toBe(true);
		});

		it("should throw error when rotating non-existent key", async () => {
			await expect(keys.rotate("non-existent")).rejects.toThrow(
				"API key not found"
			);
		});
	});

	describe("revokeAll operations", () => {
		it("should revoke all keys for an owner", async () => {
			const { key: key1 } = await keys.create({ ownerId: "user_1" });
			const { key: key2 } = await keys.create({ ownerId: "user_1" });
			const { key: key3 } = await keys.create({ ownerId: "user_2" });

			await keys.revokeAll("user_1");

			const result1 = await keys.verify(key1);
			const result2 = await keys.verify(key2);
			const result3 = await keys.verify(key3);

			expect(result1.valid).toBe(false);
			expect(result2.valid).toBe(false);
			expect(result3.valid).toBe(true);
		});
	});

	describe("verifyFromHeaders", () => {
		it("should return record when valid", async () => {
			const { key } = await keys.create({ ownerId: "user_1" });
			const headers = new Headers({ "x-api-key": key });

			const record = await keys.verifyFromHeaders(headers);
			expect(record).toBeDefined();
			expect(record?.ownerId).toBe("user_1");
		});

		it("should return null when invalid", async () => {
			const headers = new Headers({ "x-api-key": "invalid-key" });

			const record = await keys.verifyFromHeaders(headers);
			expect(record).toBeNull();
		});
	});

	describe("scope helpers", () => {
		it("should check hasAnyScope", async () => {
			const { record } = await keys.create({
				ownerId: "user_1",
				scopes: ["read", "write"],
			});

			expect(keys.hasAnyScope(record, ["read"])).toBe(true);
			expect(keys.hasAnyScope(record, ["admin"])).toBe(false);
			expect(keys.hasAnyScope(record, ["read", "admin"])).toBe(true);
		});

		it("should check hasAllScopes", async () => {
			const { record } = await keys.create({
				ownerId: "user_1",
				scopes: ["read", "write"],
			});

			expect(keys.hasAllScopes(record, ["read"])).toBe(true);
			expect(keys.hasAllScopes(record, ["read", "write"])).toBe(true);
			expect(keys.hasAllScopes(record, ["read", "admin"])).toBe(false);
		});
	});

	describe("resource scope checks", () => {
		it("should check resource scope", async () => {
			const { record } = await keys.create({
				ownerId: "user_1",
				scopes: ["read", "write"],
				resources: { website: ["site1", "site2"] },
			});

			expect(keys.checkResourceScope(record, "website", "site1", "read")).toBe(
				true
			);
			expect(keys.checkResourceScope(record, "website", "site3", "read")).toBe(
				true
			);
			expect(keys.checkResourceScope(null, "website", "site1", "read")).toBe(
				false
			);
		});

		it("should check resource any scope", async () => {
			const { record } = await keys.create({
				ownerId: "user_1",
				scopes: ["read", "write"],
				resources: { website: ["site1"] },
			});

			expect(
				keys.checkResourceAnyScope(record, "website", "site1", [
					"read",
					"admin",
				])
			).toBe(true);
			expect(
				keys.checkResourceAnyScope(record, "website", "site2", ["read"])
			).toBe(true);
			expect(
				keys.checkResourceAnyScope(null, "website", "site1", ["read"])
			).toBe(false);
		});

		it("should check resource all scopes", async () => {
			const { record } = await keys.create({
				ownerId: "user_1",
				scopes: ["read", "write"],
				resources: { website: ["site1"] },
			});

			expect(
				keys.checkResourceAllScopes(record, "website", "site1", [
					"read",
					"write",
				])
			).toBe(true);
			expect(
				keys.checkResourceAllScopes(record, "website", "site1", [
					"read",
					"admin",
				])
			).toBe(false);
			expect(
				keys.checkResourceAllScopes(null, "website", "site1", ["read"])
			).toBe(false);
		});
	});

	describe("findByHash", () => {
		it("should find record by hash", async () => {
			const { key, record } = await keys.create({ ownerId: "user_1" });
			const keyHash = keys.hashKey(key);

			const found = await keys.findByHash(keyHash);
			expect(found).toBeDefined();
			expect(found?.id).toBe(record.id);
		});
	});

	describe("error handling", () => {
		it("should handle updateLastUsed errors gracefully", async () => {
			const errorStorage = new MemoryStore();

			errorStorage.update = () => {
				throw new Error("Database error");
			};

			const keysWithErrorStorage = createKeys({
				prefix: "sk_",
				storage: errorStorage,
				autoTrackUsage: true,
			});

			const { key } = await keysWithErrorStorage.create({
				ownerId: "user_1",
			});

			const result = await keysWithErrorStorage.verify(key);
			expect(result.valid).toBe(true);
		});

		it("should handle cache deletion errors in invalidateCache", async () => {
			const errorCache = new MemoryCache();

			errorCache.del = () => {
				throw new Error("Cache error");
			};

			const keysWithErrorCache = createKeys({
				prefix: "sk_",
				cache: errorCache,
			});

			const { record } = await keysWithErrorCache.create({
				ownerId: "user_1",
			});

			await expect(
				keysWithErrorCache.invalidateCache(record.keyHash)
			).rejects.toThrow("Cache error");
		});
	});

	describe("missing key validation", () => {
		it("should return error when API key is missing", async () => {
			const result = await keys.verify("");
			expect(result.valid).toBe(false);
			expect(result.error).toBe("Missing API key");
		});

		it("should return error when API key is undefined", async () => {
			const result = await keys.verify(undefined as unknown as string);
			expect(result.valid).toBe(false);
			expect(result.error).toBe("Missing API key");
		});
	});

	describe("cache error handling", () => {
		it("should handle cache write errors during verify", async () => {
			const errorCache = new MemoryCache();
			errorCache.set = vi
				.fn()
				.mockRejectedValue(new Error("Cache write failed"));

			const keysWithErrorCache = createKeys({
				prefix: "sk_",
				cache: errorCache,
			});

			const { key } = await keysWithErrorCache.create({ ownerId: "user_1" });
			const result = await keysWithErrorCache.verify(key);

			expect(result.valid).toBe(true);
		});

		it("should handle cache corruption gracefully", async () => {
			const cache = new MemoryCache();
			const keysWithCache = createKeys({
				prefix: "sk_",
				cache,
			});

			const { key } = await keysWithCache.create({ ownerId: "user_1" });
			const keyHash = keysWithCache.hashKey(key);

			await cache.set(`apikey:${keyHash}`, "invalid json", 60);

			const result = await keysWithCache.verify(key);
			expect(result.valid).toBe(true);
		});

		it("should handle cache del errors gracefully during operations", async () => {
			const errorCache = new MemoryCache();
			errorCache.del = vi.fn().mockRejectedValue(new Error("Cache del failed"));

			const keysWithErrorCache = createKeys({
				prefix: "sk_",
				cache: errorCache,
			});

			const { key, record } = await keysWithErrorCache.create({
				ownerId: "user_1",
			});
			await keysWithErrorCache.verify(key);

			await keysWithErrorCache.disable(record.id);
			await keysWithErrorCache.enable(record.id);
			await keysWithErrorCache.disable(record.id);
			const rotateResult = await keysWithErrorCache.rotate(record.id);
			expect(rotateResult).toBeDefined();
		});
	});

	describe("cache cleanup on invalid keys", () => {
		it("should clean up invalid keys from cache", async () => {
			const cache = new MemoryCache();
			const keysWithCache = createKeys({ prefix: "sk_", cache });

			const pastDate = new Date();
			pastDate.setFullYear(pastDate.getFullYear() - 1);
			const { key: expiredKey, record: expiredRecord } =
				await keysWithCache.create({
					ownerId: "user_1",
					expiresAt: pastDate.toISOString(),
				});
			const expiredHash = keysWithCache.hashKey(expiredKey);
			await cache.set(
				`apikey:${expiredHash}`,
				JSON.stringify(expiredRecord),
				60
			);
			expect((await keysWithCache.verify(expiredKey)).valid).toBe(false);
			expect(await cache.get(`apikey:${expiredHash}`)).toBeNull();

			const { key: revokedKey, record: revokedRecord } =
				await keysWithCache.create({ ownerId: "user_1" });
			const revokedHash = keysWithCache.hashKey(revokedKey);
			await keysWithCache.verify(revokedKey);
			await keysWithCache.revoke(revokedRecord.id);
			expect(await cache.get(`apikey:${revokedHash}`)).toBeNull();

			const { key: disabledKey, record: disabledRecord } =
				await keysWithCache.create({ ownerId: "user_1" });
			const disabledHash = keysWithCache.hashKey(disabledKey);
			await keysWithCache.verify(disabledKey);
			await keysWithCache.disable(disabledRecord.id);
			expect(await cache.get(`apikey:${disabledHash}`)).toBeNull();
		});
	});
});

describe("ApiKeyManager - Audit Logging", () => {
	describe("configuration", () => {
		it("should enable audit logging when configured", async () => {
			const keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});

			const { record } = await keys.create({ ownerId: "user_1" });

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs.length).toBe(1);
			expect(logs[0]?.action).toBe("created");
		});

		it("should not log when audit logging is disabled", async () => {
			const keys = createKeys({
				prefix: "sk_",
				auditLogs: false,
			});

			const { record } = await keys.create({ ownerId: "user_1" });

			await expect(keys.getLogs({ keyId: record.id })).rejects.toThrow(
				"Audit logging is not enabled"
			);
		});

		it("should throw error when accessing logs without audit logging", async () => {
			const keys = createKeys({ prefix: "sk_" });

			await expect(keys.getLogs()).rejects.toThrow(
				"Audit logging is not enabled"
			);
		});
	});

	describe("logging key actions", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should log all key operations with context", async () => {
			const { record } = await keys.create(
				{ ownerId: "user_1", name: "Test Key", scopes: ["read"] },
				{
					userId: "admin_123",
					ip: "192.168.1.1",
					metadata: { reason: "New user" },
				}
			);
			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs[0]?.action).toBe("created");
			expect(logs[0]?.data?.userId).toBe("admin_123");

			await keys.disable(record.id, { userId: "admin_111" });
			const disabledLogs = await keys.getLogs({
				keyId: record.id,
				action: "disabled",
			});
			expect(disabledLogs[0]?.action).toBe("disabled");

			await keys.enable(record.id, { userId: "admin_789" });
			const enabledLogs = await keys.getLogs({
				keyId: record.id,
				action: "enabled",
			});
			expect(enabledLogs[0]?.action).toBe("enabled");

			const rotateResult = await keys.rotate(record.id, undefined, {
				userId: "admin_222",
				metadata: { reason: "Scheduled rotation" },
			});
			const rotatedLogs = await keys.getLogs({
				keyId: record.id,
				action: "rotated",
			});
			expect(rotatedLogs[0]?.action).toBe("rotated");
			expect(rotatedLogs[0]?.data?.metadata).toHaveProperty("rotatedTo");

			await keys.revoke(rotateResult.record.id, {
				userId: "admin_456",
				metadata: { reason: "Security breach" },
			});
			const revokedLogs = await keys.getLogs({
				keyId: rotateResult.record.id,
				action: "revoked",
			});
			expect(revokedLogs[0]?.action).toBe("revoked");
		});
	});

	describe("default context", () => {
		it("should merge default context with action context", async () => {
			const keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
				auditContext: {
					userId: "system",
					metadata: { environment: "production", app: "api" },
				},
			});

			const { record } = await keys.create(
				{ ownerId: "user_1" },
				{
					metadata: { reason: "User request" },
				}
			);

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs[0]?.data?.userId).toBe("system");
			expect(logs[0]?.data?.metadata).toMatchObject({
				environment: "production",
				app: "api",
				reason: "User request",
			});
		});

		it("should override default context with action context", async () => {
			const keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
				auditContext: {
					userId: "system",
					ip: "0.0.0.0",
				},
			});

			const { record } = await keys.create(
				{ ownerId: "user_1" },
				{
					userId: "admin_999",
					ip: "192.168.1.100",
				}
			);

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs[0]?.data?.userId).toBe("admin_999");
			expect(logs[0]?.data?.ip).toBe("192.168.1.100");
		});

		it("should use only default context when no action context provided", async () => {
			const keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
				auditContext: {
					userId: "system",
					metadata: { source: "automated" },
				},
			});

			const { record } = await keys.create({ ownerId: "user_1" });

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs[0]?.data?.userId).toBe("system");
			expect(logs[0]?.data?.metadata).toMatchObject({
				source: "automated",
			});
		});
	});

	describe("querying logs", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should query logs by keyId", async () => {
			const { record: record1 } = await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });

			const logs = await keys.getLogs({ keyId: record1.id });
			expect(logs.length).toBe(1);
			expect(logs[0]?.keyId).toBe(record1.id);
		});

		it("should query logs by ownerId", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_2" });

			const logs = await keys.getLogs({ ownerId: "user_1" });
			expect(logs.length).toBe(2);
			expect(logs.every((log) => log.ownerId === "user_1")).toBe(true);
		});

		it("should query logs by action", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.disable(record.id);
			await keys.enable(record.id);
			await keys.revoke(record.id);

			const revokedLogs = await keys.getLogs({ action: "revoked" });
			expect(revokedLogs.length).toBe(1);
			expect(revokedLogs[0]?.action).toBe("revoked");
		});

		it("should query logs by date range", async () => {
			const now = new Date();
			const yesterday = new Date(now);
			yesterday.setDate(yesterday.getDate() - 1);
			const tomorrow = new Date(now);
			tomorrow.setDate(tomorrow.getDate() + 1);

			await keys.create({ ownerId: "user_1" });

			const logs = await keys.getLogs({
				startDate: yesterday.toISOString(),
				endDate: tomorrow.toISOString(),
			});

			expect(logs.length).toBeGreaterThan(0);
		});

		it("should apply limit to query results", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });

			const logs = await keys.getLogs({ ownerId: "user_1", limit: 2 });
			expect(logs.length).toBe(2);
		});

		it("should apply offset to query results", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });

			const allLogs = await keys.getLogs({ ownerId: "user_1" });
			const offsetLogs = await keys.getLogs({
				ownerId: "user_1",
				offset: 1,
			});

			expect(offsetLogs.length).toBe(2);
			expect(offsetLogs[0]?.id).toBe(allLogs[1]?.id);
		});

		it("should return logs sorted by timestamp descending", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });

			await new Promise((resolve) => setTimeout(resolve, 10));
			await keys.revoke(record.id);

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs.length).toBe(2);
			expect(logs[0]?.action).toBe("revoked");
			expect(logs[1]?.action).toBe("created");
		});
	});

	describe("counting logs", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should count all logs", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });

			const count = await keys.countLogs({});
			expect(count).toBe(2);
		});

		it("should count logs by action", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.revoke(record.id);

			const createdCount = await keys.countLogs({ action: "created" });
			const revokedCount = await keys.countLogs({ action: "revoked" });

			expect(createdCount).toBe(1);
			expect(revokedCount).toBe(1);
		});

		it("should count logs by ownerId", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_2" });

			const count = await keys.countLogs({ ownerId: "user_1" });
			expect(count).toBe(2);
		});
	});

	describe("deleting logs", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should delete logs by keyId", async () => {
			const { record: record1 } = await keys.create({ ownerId: "user_1" });
			const { record: record2 } = await keys.create({ ownerId: "user_1" });

			const deleted = await keys.deleteLogs({ keyId: record1.id });
			expect(deleted).toBe(1);

			const logs = await keys.getLogs({ keyId: record1.id });
			expect(logs.length).toBe(0);

			const remainingLogs = await keys.getLogs({ keyId: record2.id });
			expect(remainingLogs.length).toBe(1);
		});

		it("should delete logs by action", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.revoke(record.id);

			const deleted = await keys.deleteLogs({ action: "created" });
			expect(deleted).toBe(1);

			const logs = await keys.getLogs({});
			expect(logs.length).toBe(1);
			expect(logs[0]?.action).toBe("revoked");
		});

		it("should delete logs by date range", async () => {
			await keys.create({ ownerId: "user_1" });

			const yesterday = new Date();
			yesterday.setDate(yesterday.getDate() - 1);

			const deleted = await keys.deleteLogs({
				endDate: yesterday.toISOString(),
			});

			expect(deleted).toBe(0);
		});

		it("should return count of deleted logs", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_2" });

			const deleted = await keys.deleteLogs({ ownerId: "user_1" });
			expect(deleted).toBe(2);
		});
	});

	describe("clearing logs", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should clear all logs for a specific key", async () => {
			const expectedLogs = 3;
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.disable(record.id);
			await keys.enable(record.id);

			const deleted = await keys.clearLogs(record.id);
			expect(deleted).toBe(expectedLogs);

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs.length).toBe(0);
		});

		it("should not affect logs for other keys", async () => {
			const { record: record1 } = await keys.create({ ownerId: "user_1" });
			const { record: record2 } = await keys.create({ ownerId: "user_1" });

			await keys.clearLogs(record1.id);

			const logs = await keys.getLogs({ keyId: record2.id });
			expect(logs.length).toBe(1);
		});
	});

	describe("log statistics", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should return total log count", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_1" });

			const stats = await keys.getLogStats("user_1");
			expect(stats.total).toBe(2);
		});

		it("should return count by action", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.disable(record.id);
			await keys.enable(record.id);
			await keys.revoke(record.id);

			const stats = await keys.getLogStats("user_1");
			expect(stats.byAction.created).toBe(1);
			expect(stats.byAction.disabled).toBe(1);
			expect(stats.byAction.enabled).toBe(1);
			expect(stats.byAction.revoked).toBe(1);
		});

		it("should return last activity timestamp", async () => {
			const { record } = await keys.create({ ownerId: "user_1" });
			await keys.revoke(record.id);

			const stats = await keys.getLogStats("user_1");
			expect(stats.lastActivity).toMatch(ISO_DATE_REGEX);
			expect(stats.lastActivity).not.toBeNull();
		});

		it("should only count logs for specified owner", async () => {
			await keys.create({ ownerId: "user_1" });
			await keys.create({ ownerId: "user_2" });
			await keys.create({ ownerId: "user_2" });

			const stats1 = await keys.getLogStats("user_1");
			const stats2 = await keys.getLogStats("user_2");

			expect(stats1.total).toBe(1);
			expect(stats2.total).toBe(2);
		});
	});

	describe("log entries structure", () => {
		let keys: ReturnType<typeof createKeys>;

		beforeEach(() => {
			keys = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});
		});

		it("should include data field when context provided", async () => {
			const { record } = await keys.create(
				{ ownerId: "user_1" },
				{ userId: "admin_1" }
			);

			const logs = await keys.getLogs({ keyId: record.id });
			expect(logs[0]?.data).toBeDefined();
			expect(logs[0]?.data?.userId).toBe("admin_1");
		});

		it("should include data even when no context provided", async () => {
			const keysNoContext = createKeys({
				prefix: "sk_",
				auditLogs: true,
			});

			const { record } = await keysNoContext.create({ ownerId: "user_1" });

			const logs = await keysNoContext.getLogs({ keyId: record.id });
			expect(logs[0]?.data).toBeDefined();
		});
	});
});

describe("ApiKeyManager - verify re-checks the stored record", () => {
	async function cachedKey() {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", cache: true, storage });
		const { key, record } = await keys.create({ ownerId: "user_1" });
		// Warm the cache so the next verify goes through the cached path.
		await keys.verify(key);
		const findById = vi.spyOn(storage, "findById");
		return { keys, storage, key, record, findById };
	}

	// Changes written straight to storage stand in for another server or an
	// admin tool, which cannot clear this process's cache.
	it("rejects a cached key disabled elsewhere", async () => {
		const { keys, storage, key, record, findById } = await cachedKey();
		await storage.update(record.id, { enabled: false });
		const result = await keys.verify(key);
		expect(result.valid).toBe(false);
		expect(result.errorCode).toBe(ApiKeyErrorCode.DISABLED);
		expect(findById).toHaveBeenCalledWith(record.id);
	});

	it("rejects a cached key revoked elsewhere", async () => {
		const { keys, storage, key, record } = await cachedKey();
		await storage.update(record.id, { revokedAt: new Date().toISOString() });
		expect((await keys.verify(key)).errorCode).toBe(ApiKeyErrorCode.REVOKED);
	});

	it("rejects a cached key whose stored hash changed", async () => {
		const { keys, storage, key, record } = await cachedKey();
		await storage.delete(record.id);
		await storage.save({ ...record, keyHash: "replaced" });
		expect((await keys.verify(key)).errorCode).toBe(
			ApiKeyErrorCode.INVALID_KEY
		);
	});

	it("reports revoked before expired", async () => {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const { key, record } = await keys.create({
			ownerId: "user_1",
			expiresAt: "2020-01-01T00:00:00.000Z",
		});
		await storage.update(record.id, { revokedAt: new Date().toISOString() });
		expect((await keys.verify(key)).errorCode).toBe(ApiKeyErrorCode.REVOKED);
	});

	it("accepts a lowercase bearer string", async () => {
		const keys = createKeys({ prefix: "sk_" });
		const { key } = await keys.create({ ownerId: "user_1" });
		expect((await keys.verify(`bearer  ${key}`)).valid).toBe(true);
	});

	it("finds the key in x-api-key behind a Basic Authorization header", async () => {
		const keys = createKeys({ prefix: "sk_" });
		const { key } = await keys.create({ ownerId: "user_1" });
		const headers = new Headers({
			authorization: "Basic dXNlcjpwYXNz",
			"x-api-key": key,
		});
		expect((await keys.verify(headers)).valid).toBe(true);
	});
});

describe("ApiKeyManager - enable and disable", () => {
	it("disables a stored key whose enabled flag was never set", async () => {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const { key, record } = await keys.create({ ownerId: "user_1" });
		await storage.delete(record.id);
		await storage.save({ ...record, enabled: undefined });

		await keys.disable(record.id);

		expect((await keys.verify(key)).errorCode).toBe(ApiKeyErrorCode.DISABLED);
		await expect(keys.disable(record.id)).rejects.toMatchObject({
			code: ApiKeyErrorCode.ALREADY_DISABLED,
		});
	});
});

describe("ApiKeyManager - usage tracking", () => {
	const USAGE_INTERVAL_SECONDS = 60;
	const MS_PER_SECOND = 1000;
	const USAGE_INTERVAL_MS = USAGE_INTERVAL_SECONDS * MS_PER_SECOND;

	async function trackedKeys(usageTrackingInterval?: number) {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage, usageTrackingInterval });
		const { key, record } = await keys.create({ ownerId: "user_1" });
		const update = vi.spyOn(storage, "update");
		return { keys, key, record, update };
	}

	const lastUsedWrites = (calls: Parameters<MemoryStore["update"]>[]) =>
		calls.filter(([, fields]) => "lastUsedAt" in fields).length;

	it("writes lastUsedAt once per key per interval", async () => {
		const { keys, key, update } = await trackedKeys();
		await keys.verify(key);
		await keys.verify(key);
		await keys.verify(key);
		expect(lastUsedWrites(update.mock.calls)).toBe(1);
	});

	it("writes again once the interval has passed", async () => {
		const { keys, key, update } = await trackedKeys(USAGE_INTERVAL_SECONDS);
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		await keys.verify(key);
		clock.mockReturnValue(now + USAGE_INTERVAL_MS + 1);
		await keys.verify(key);
		clock.mockRestore();
		expect(lastUsedWrites(update.mock.calls)).toBe(2);
	});

	it("never writes a key twice within the interval, even when full", async () => {
		const TRACKED_LIMIT = 10_000;
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const created = await Promise.all(
			Array.from({ length: TRACKED_LIMIT + 1 }, () =>
				keys.create({ ownerId: "user_1" })
			)
		);
		const update = vi.spyOn(storage, "update");
		for (const { key } of created) {
			await keys.verify(key);
		}
		const first = created[0];
		if (first) {
			await keys.verify(first.key);
		}

		// Every slot is live: the extra key waits, and the first key isn't rewritten.
		expect(lastUsedWrites(update.mock.calls)).toBe(TRACKED_LIMIT);
	});

	it("gives a slot freed by an expired retry to a new key when full", async () => {
		const TRACKED_LIMIT = 10_000;
		const RETRY_DELAY_MS = 5000;
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const created = await Promise.all(
			Array.from({ length: TRACKED_LIMIT + 1 }, () =>
				keys.create({ ownerId: "user_1" })
			)
		);
		const failingId = created[TRACKED_LIMIT / 2]?.record.id;
		const save = storage.update.bind(storage);
		const update = vi
			.spyOn(storage, "update")
			.mockImplementation((id, fields) =>
				id === failingId
					? Promise.reject(new Error("storage down"))
					: save(id, fields)
			);
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		for (const { key } of created.slice(0, TRACKED_LIMIT)) {
			await keys.verify(key);
		}
		await vi.waitFor(() =>
			expect(lastUsedWrites(update.mock.calls)).toBe(TRACKED_LIMIT)
		);

		clock.mockReturnValue(now + RETRY_DELAY_MS + 1);
		const newest = created[TRACKED_LIMIT];
		if (newest) {
			await keys.verify(newest.key);
		}
		clock.mockRestore();
		expect(lastUsedWrites(update.mock.calls)).toBe(TRACKED_LIMIT + 1);
	});

	it("writes on every verify when the interval is 0", async () => {
		const { keys, key, update } = await trackedKeys(0);
		await keys.verify(key);
		await keys.verify(key);
		expect(lastUsedWrites(update.mock.calls)).toBe(2);
	});
});

describe("ApiKeyManager - implied scopes", () => {
	it("applies the configured implications to record checks", async () => {
		const keys = createKeys({
			prefix: "sk_",
			impliedScopes: { "manage:websites": ["delete:visitor_data"] },
		});
		const { record } = await keys.create({
			ownerId: "user_1",
			resources: { "website:site_1": ["manage:websites"] },
		});

		expect(
			keys.checkResourceScope(
				record,
				"website",
				"site_1",
				"delete:visitor_data"
			)
		).toBe(true);
		expect(keys.hasScope(record, "delete:visitor_data")).toBe(false);
	});
});

describe("ApiKeyManager - key length guard", () => {
	const OVERSIZED_LENGTH = 10_000;

	it("rejects oversized keys without touching storage", async () => {
		const storage = new MemoryStore();
		const findByHash = vi.spyOn(storage, "findByHash");
		const keys = createKeys({ prefix: "sk_", storage });

		const result = await keys.verify(`sk_${"a".repeat(OVERSIZED_LENGTH)}`);

		expect(result.errorCode).toBe(ApiKeyErrorCode.INVALID_FORMAT);
		expect(findByHash).not.toHaveBeenCalled();
	});

	it("still accepts keys configured longer than the default limit", async () => {
		const keys = createKeys({ prefix: "sk_", length: 600 });
		const { key } = await keys.create({ ownerId: "user_1" });
		expect((await keys.verify(key)).valid).toBe(true);
	});
});

describe("ApiKeyManager - review follow-ups", () => {
	it("verifies a raw key whose configured prefix looks like a Bearer scheme", async () => {
		const keys = createKeys({ prefix: "bearer " });
		const { key } = await keys.create({ ownerId: "user_1" });
		expect((await keys.verify(key)).valid).toBe(true);
		expect((await keys.verify(`Bearer ${key}`)).valid).toBe(true);
	});

	it("finds a key re-saved under a new id despite a cached old id", async () => {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", cache: true, storage });
		const { key, record } = await keys.create({ ownerId: "user_1" });
		await keys.verify(key);
		await storage.delete(record.id);
		await storage.save({ ...record, id: "moved" });

		const result = await keys.verify(key);
		expect(result.valid).toBe(true);
		expect(result.record?.id).toBe("moved");
	});

	it("returns the storage result when clearing the cache fails", async () => {
		const cache = new MemoryCache();
		cache.del = vi.fn().mockRejectedValue(new Error("cache down"));
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", cache, storage });
		const { key, record } = await keys.create({ ownerId: "user_1" });
		await storage.update(record.id, { enabled: false });

		expect((await keys.verify(key)).errorCode).toBe(ApiKeyErrorCode.DISABLED);
		expect((await keys.verify(key, { skipCache: true })).errorCode).toBe(
			ApiKeyErrorCode.DISABLED
		);
	});

	it("retries a failed lastUsedAt write after a short delay", async () => {
		const RETRY_DELAY_MS = 5000;
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const { key } = await keys.create({ ownerId: "user_1" });
		const update = vi
			.spyOn(storage, "update")
			.mockRejectedValueOnce(new Error("storage down"));
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);

		await keys.verify(key);
		await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
		await keys.verify(key);
		expect(update).toHaveBeenCalledTimes(1);

		clock.mockReturnValue(now + RETRY_DELAY_MS + 1);
		await keys.verify(key);
		clock.mockRestore();
		expect(update).toHaveBeenCalledTimes(2);
	});

	it("keeps a newer write's deadline when an older overlapping write fails", async () => {
		const INTERVAL_SECONDS = 60;
		const MS_PER_SECOND = 1000;
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "sk_", storage });
		const { key } = await keys.create({ ownerId: "user_1" });
		let failFirstWrite: ((error: Error) => void) | undefined;
		const update = vi
			.spyOn(storage, "update")
			.mockImplementationOnce(
				() =>
					new Promise((_, reject) => {
						failFirstWrite = reject;
					})
			)
			.mockResolvedValue(undefined);
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);

		await keys.verify(key); // first write, still pending
		const later = now + INTERVAL_SECONDS * MS_PER_SECOND + 1;
		clock.mockReturnValue(later);
		await keys.verify(key); // interval passed: second write starts
		failFirstWrite?.(new Error("storage down"));
		await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
		await Promise.resolve();

		await keys.verify(key); // the second write's deadline still holds
		clock.mockRestore();
		expect(update).toHaveBeenCalledTimes(2);
	});

	it("refuses a cache-only Redis client for Redis storage", () => {
		const cacheOnly = {
			get: () => Promise.resolve(null),
			setex: () => Promise.resolve("OK"),
			del: () => Promise.resolve(0),
		};
		expect(() => createKeys({ storage: "redis", redis: cacheOnly })).toThrow(
			"needs an ioredis client"
		);
	});
});

describe("ApiKeyManager - bug hunt fixes", () => {
	it("rejects key settings that would hang or repeat keys", () => {
		expect(() => createKeys({ length: -5 })).toThrow("positive integer");
		expect(() => createKeys({ length: 0 })).toThrow("positive integer");
		expect(() => createKeys({ length: 1.5 })).toThrow("positive integer");
		expect(() => createKeys({ alphabet: "" })).toThrow("2 distinct");
		expect(() => createKeys({ alphabet: "aaaa" })).toThrow("2 distinct");
	});

	it("revokeAll skips keys that are already revoked", async () => {
		const keys = createKeys({ prefix: "sk_" });
		const first = await keys.create({ ownerId: "owner_1" });
		const second = await keys.create({ ownerId: "owner_1" });
		await keys.revoke(first.record.id);

		await keys.revokeAll("owner_1");
		expect((await keys.verify(second.key)).errorCode).toBe(
			ApiKeyErrorCode.REVOKED
		);
	});

	it("rotating a disabled key gives a disabled key", async () => {
		const keys = createKeys({ prefix: "sk_" });
		const { record } = await keys.create({ ownerId: "owner_1" });
		await keys.disable(record.id);

		const rotated = await keys.rotate(record.id);
		expect((await keys.verify(rotated.key)).errorCode).toBe(
			ApiKeyErrorCode.DISABLED
		);
	});

	it("rotate with expiresAt: null clears the old expiry", async () => {
		const keys = createKeys({ prefix: "sk_" });
		const { record } = await keys.create({
			ownerId: "owner_1",
			expiresAt: "2999-01-01T00:00:00.000Z",
		});
		const rotated = await keys.rotate(record.id, { expiresAt: null });
		expect(rotated.record.expiresAt).toBeNull();
	});
});

describe("ApiKeyManager - verifying against an app's own table", () => {
	// Shaped like a typical app row: Date columns, app-specific fields, no
	// keypal metadata column.
	type AppKeyRow = {
		id: string;
		keyHash: string;
		organizationId: string | null;
		scopes: string[];
		enabled: boolean;
		expiresAt: Date | null;
		revokedAt: Date | null;
	};

	function appTable(withUpdate = true) {
		const rows = new Map<string, AppKeyRow>();
		const lastUsed = new Map<string, string>();
		const lookup = {
			findByHash: (hash: string) =>
				Promise.resolve(
					[...rows.values()].find((row) => row.keyHash === hash) ?? null
				),
			...(withUpdate && {
				update: (id: string, fields: { lastUsedAt: string }) => {
					lastUsed.set(id, fields.lastUsedAt);
					return Promise.resolve();
				},
			}),
		};
		const keys = createKeys({ prefix: "app_", storage: lookup });
		const issue = (overrides: Partial<AppKeyRow> = {}) => {
			const secret = keys.generateKey();
			const row: AppKeyRow = {
				id: `key_${rows.size}`,
				keyHash: keys.hashKey(secret),
				organizationId: "org_1",
				scopes: ["read:data"],
				enabled: true,
				expiresAt: null,
				revokedAt: null,
				...overrides,
			};
			rows.set(row.id, row);
			return { secret, row };
		};
		return { keys, issue, lastUsed };
	}

	it("verifies and returns the app's own row type", async () => {
		const { keys, issue } = appTable();
		const { secret } = issue();

		const result = await keys.verify(new Headers({ "x-api-key": secret }));
		const organizationId: string | null | undefined =
			result.record?.organizationId;
		expect(result.valid).toBe(true);
		expect(organizationId).toBe("org_1");
		expect(result.record && keys.hasScope(result.record, "read:data")).toBe(
			true
		);
	});

	it("applies keypal's status rules to Date columns", async () => {
		const { keys, issue } = appTable();
		const past = new Date("2020-01-01T00:00:00.000Z");
		const revoked = issue({ revokedAt: past, expiresAt: past });
		const expired = issue({ expiresAt: past });
		const disabled = issue({ enabled: false });

		expect((await keys.verify(revoked.secret)).errorCode).toBe(
			ApiKeyErrorCode.REVOKED
		);
		expect((await keys.verify(expired.secret)).errorCode).toBe(
			ApiKeyErrorCode.EXPIRED
		);
		expect((await keys.verify(disabled.secret)).errorCode).toBe(
			ApiKeyErrorCode.DISABLED
		);
		expect((await keys.verify("app_unknown")).errorCode).toBe(
			ApiKeyErrorCode.INVALID_KEY
		);
	});

	it("tracks usage only when the lookup can update", async () => {
		const withUpdate = appTable(true);
		const used = withUpdate.issue();
		await withUpdate.keys.verify(used.secret);
		expect(withUpdate.lastUsed.has(used.row.id)).toBe(true);

		const readOnly = appTable(false);
		const { secret } = readOnly.issue();
		expect((await readOnly.keys.verify(secret)).valid).toBe(true);
	});

	it("leaves managing keys to the app", async () => {
		const { keys } = appTable();
		await expect(keys.create({ ownerId: "org_1" })).rejects.toMatchObject({
			code: ApiKeyErrorCode.STORAGE_NOT_SUPPORTED,
		});
	});

	it("treats a lookup with some Storage-like methods as a lookup", async () => {
		const lookup = {
			findByHash: () => Promise.resolve(null),
			// Unrelated to keypal; must not make this look like full storage.
			save: () => Promise.resolve(),
		};
		const keys = createKeys({ storage: lookup });
		await expect(keys.create({ ownerId: "org_1" })).rejects.toMatchObject({
			code: ApiKeyErrorCode.STORAGE_NOT_SUPPORTED,
		});
	});

	it("only types records as the app's rows when given a lookup", () => {
		type AppRow = {
			id: string;
			keyHash: string;
			enabled: boolean;
			expiresAt: Date | null;
			revokedAt: Date | null;
			tenantId: string;
		};
		// Memory storage returns ApiKeyRecords, so promising AppRow is a type error.
		// @ts-expect-error a custom row type needs a KeyLookup
		const keys = createKeys<AppRow>({ storage: "memory" });
		expect(keys).toBeDefined();
	});

	it("types an inline lookup's callbacks without annotations", async () => {
		// The parameters below are unannotated on purpose: tsc reports implicit
		// any here if createKeys stops typing them from KeyLookup.
		const writes: string[] = [];
		const storedHash = createKeys({ prefix: "app_" }).hashKey("app_inline");
		const keys = createKeys({
			prefix: "app_",
			storage: {
				findByHash: (keyHash) =>
					Promise.resolve(
						keyHash === storedHash
							? {
									id: "key_inline",
									keyHash,
									enabled: true,
									expiresAt: null,
									revokedAt: null,
								}
							: null
					),
				update: (id, { lastUsedAt }) => {
					writes.push(`${id}@${lastUsedAt}`);
					return Promise.resolve();
				},
			},
		});
		expect((await keys.verify("app_inline")).valid).toBe(true);
		await vi.waitFor(() => expect(writes).toHaveLength(1));
	});
});
