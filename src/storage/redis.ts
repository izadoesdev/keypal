import type Redis from "ioredis";
import type { ChainableCommander } from "ioredis";
import type { ApiKeyMutableFields, ApiKeyRecord } from "../types/api-key-types";
import type {
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";
import {
	calculateLogStats,
	DEFAULT_QUERY_LIMIT,
	hasAuditLogFilter,
	matchesAuditLogQuery,
	toStoredTimestamp,
	withLowercaseTags,
} from "./utils";

function isValidApiKeyRecord(data: unknown): data is ApiKeyRecord {
	if (typeof data !== "object" || data === null) {
		return false;
	}
	const record = data as Record<string, unknown>;
	return (
		typeof record.id === "string" &&
		typeof record.keyHash === "string" &&
		typeof record.ownerId === "string"
	);
}

function isValidAuditLog(data: unknown): data is AuditLog {
	if (typeof data !== "object" || data === null) {
		return false;
	}
	const log = data as Record<string, unknown>;
	return (
		typeof log.id === "string" &&
		typeof log.keyId === "string" &&
		typeof log.ownerId === "string" &&
		typeof log.action === "string" &&
		typeof log.timestamp === "string"
	);
}

async function execPipeline(
	pipeline: ChainableCommander,
	operation: string
): Promise<[Error | null, unknown][]> {
	const results = await pipeline.exec();
	if (!results) {
		throw new Error(`Redis pipeline returned null for ${operation}`);
	}

	for (let i = 0; i < results.length; i++) {
		const result = results[i];
		if (result?.[0]) {
			throw new Error(
				`Redis pipeline command ${i} failed in ${operation}: ${result[0].message}`
			);
		}
	}
	return results;
}

const MAX_UPDATE_ATTEMPTS = 5;
/** Deletes KEYS[1] only if its record's ownerId is ARGV[1]; returns the deleted JSON. */
const DELETE_IF_OWNER_SCRIPT = `
local stored = redis.call("GET", KEYS[1])
if not stored then return false end
local ok, record = pcall(cjson.decode, stored)
if not ok or type(record) ~= "table" or record.ownerId ~= ARGV[1] then return false end
redis.call("DEL", KEYS[1])
return stored`;

/** How many id filters (key, owner, action) a log query sets. */
function filterCount(query: AuditLogQuery): number {
	return [query.keyId, query.ownerId, query.action].filter(
		(value) => value !== undefined
	).length;
}
/** Writes ARGV[2] only if the key still holds ARGV[1]. */
const COMPARE_AND_SET_SCRIPT = `if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[1], ARGV[2], "KEEPTTL") return 1 end return 0`;

function parseRecord(data: string): ApiKeyRecord | null {
	try {
		const parsed: unknown = JSON.parse(data);
		return isValidApiKeyRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function parseAuditLog(data: string): AuditLog | null {
	try {
		const parsed: unknown = JSON.parse(data);
		return isValidAuditLog(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

export class RedisStore implements Storage {
	private readonly redis: Redis;
	private readonly prefix: string;

	constructor(options: { client: Redis; prefix?: string }) {
		this.redis = options.client;
		this.prefix = options.prefix ?? "apikey:";
	}

	private key(id: string): string {
		return `${this.prefix}${id}`;
	}

	private tagKey(tag: string): string {
		return `${this.prefix}tag:${tag}`;
	}

	private hashKey(hash: string): string {
		return `${this.prefix}hash:${hash}`;
	}

	private ownerKey(ownerId: string): string {
		return `${this.prefix}owner:${ownerId}`;
	}

	private logKey(id: string): string {
		return `${this.prefix}log:${id}`;
	}

	private logsByKeyIndex(keyId: string): string {
		return `${this.prefix}logs:key:${keyId}`;
	}

	private logsByOwnerIndex(ownerId: string): string {
		return `${this.prefix}logs:owner:${ownerId}`;
	}

	private logsByActionIndex(action: string): string {
		return `${this.prefix}logs:action:${action}`;
	}

	private allLogsIndex(): string {
		return `${this.prefix}logs:all`;
	}

	async save(input: ApiKeyRecord): Promise<void> {
		const record = withLowercaseTags(input);
		// Claim the id and then the hash with SET NX, each a single-key atomic
		// step, so two concurrent saves can't both take the same id or hash.
		const claimedId = await this.redis.set(
			this.key(record.id),
			JSON.stringify(record),
			"NX"
		);
		if (claimedId !== "OK") {
			throw new Error(`API key with id ${record.id} already exists`);
		}
		const claimedHash = await this.redis.set(
			this.hashKey(record.keyHash),
			record.id,
			"NX"
		);
		if (claimedHash !== "OK") {
			await this.redis.del(this.key(record.id));
			throw new Error("API key hash collision detected");
		}

		const pipeline = this.redis.pipeline();
		pipeline.sadd(this.ownerKey(record.ownerId), record.id);

		if (record.tags?.length) {
			for (const tag of record.tags) {
				pipeline.sadd(this.tagKey(tag.toLowerCase()), record.id);
			}
		}

		await execPipeline(pipeline, "save");
	}

	async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
		const id = await this.redis.get(this.hashKey(keyHash));
		return id ? this.findById(id) : null;
	}

	async findById(id: string): Promise<ApiKeyRecord | null> {
		const data = await this.redis.get(this.key(id));
		return data ? parseRecord(data) : null;
	}

	async findByOwner(ownerId: string): Promise<ApiKeyRecord[]> {
		const ids = await this.redis.smembers(this.ownerKey(ownerId));
		if (!ids.length) {
			return [];
		}

		const pipeline = this.redis.pipeline();
		for (const id of ids) {
			pipeline.get(this.key(id));
		}
		const results = await execPipeline(pipeline, "findByOwner");

		const records: ApiKeyRecord[] = [];
		for (const result of results) {
			if (result[1]) {
				const record = parseRecord(result[1] as string);
				// Trust the stored owner over the index, which a race can leave stale.
				if (record?.ownerId === ownerId) {
					records.push(record);
				}
			}
		}
		return records;
	}

	async findByTags(tags: string[], ownerId?: string): Promise<ApiKeyRecord[]> {
		const tagKeys = tags.map((t) => this.tagKey(t.toLowerCase()));
		if (!tagKeys.length) {
			return [];
		}

		let tagIds =
			tagKeys.length === 1 && tagKeys[0]
				? await this.redis.smembers(tagKeys[0])
				: await this.redis.sunion(...tagKeys);

		if (ownerId !== undefined && tagIds.length) {
			const ownerIds = await this.redis.smembers(this.ownerKey(ownerId));
			tagIds = tagIds.filter((id) => ownerIds.includes(id));
		}

		if (!tagIds.length) {
			return [];
		}

		const pipeline = this.redis.pipeline();
		for (const id of tagIds) {
			pipeline.get(this.key(id));
		}
		const results = await execPipeline(pipeline, "findByTags");

		// Tag indexes are updated after the record, so a race can leave a stale
		// entry; trust only records whose stored tags still match.
		const wanted = new Set(tags.map((t) => t.toLowerCase()));
		const records: ApiKeyRecord[] = [];
		for (const result of results) {
			if (result[1]) {
				const record = parseRecord(result[1] as string);
				const matchesOwner =
					ownerId === undefined || record?.ownerId === ownerId;
				if (
					matchesOwner &&
					// Stored data may be malformed; skip it rather than throw.
					Array.isArray(record?.tags) &&
					record.tags.some(
						(tag) => typeof tag === "string" && wanted.has(tag.toLowerCase())
					)
				) {
					records.push(record);
				}
			}
		}
		return records;
	}

	findByTag(tag: string, ownerId?: string): Promise<ApiKeyRecord[]> {
		return this.findByTags([tag], ownerId);
	}

	async update(
		id: string,
		fields: Partial<ApiKeyMutableFields>
	): Promise<void> {
		// Compare-and-set, so a write based on a stale read (such as a background
		// lastUsedAt update) cannot undo a concurrent revoke.
		for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt++) {
			const stored = await this.redis.get(this.key(id));
			const record = stored ? parseRecord(stored) : null;
			if (!(stored && record)) {
				throw new Error(`API key with id ${id} not found`);
			}

			const before = { ownerId: record.ownerId, tags: record.tags ?? [] };
			Object.assign(record, withLowercaseTags(fields));
			const written = await this.redis.eval(
				COMPARE_AND_SET_SCRIPT,
				1,
				this.key(id),
				stored,
				JSON.stringify(record)
			);
			if (written === 1) {
				await this.updateIndexes(record, fields, before);
				return;
			}
		}
		throw new Error(`API key ${id} kept changing during update; try again`);
	}

	private async updateIndexes(
		record: ApiKeyRecord,
		fields: Partial<ApiKeyMutableFields>,
		before: { ownerId: string; tags: string[] }
	): Promise<void> {
		// The hash index stays after a revoke, so verify reports REVOKED as on
		// every other store; setTtl expires it together with the record.
		const pipeline = this.redis.pipeline();
		if (fields.ownerId !== undefined) {
			// Always (re)add, so repeating an owner update repairs an index write
			// that failed after the record changed.
			pipeline.sadd(this.ownerKey(record.ownerId), record.id);
			if (fields.ownerId !== before.ownerId) {
				pipeline.srem(this.ownerKey(before.ownerId), record.id);
			}
		}
		if (fields.tags !== undefined) {
			const oldTagsSet = new Set(before.tags.map((t) => t.toLowerCase()));
			const newTagsSet = new Set(
				(record.tags ?? []).map((t) => t.toLowerCase())
			);
			for (const tag of oldTagsSet) {
				if (!newTagsSet.has(tag)) {
					pipeline.srem(this.tagKey(tag), record.id);
				}
			}
			for (const tag of newTagsSet) {
				if (!oldTagsSet.has(tag)) {
					pipeline.sadd(this.tagKey(tag), record.id);
				}
			}
		}
		if (pipeline.length > 0) {
			await execPipeline(pipeline, "update");
			await this.repairIndexes(record.id);
		}
	}

	/**
	 * Re-adds the stored record to its owner and tag indexes. Concurrent
	 * updates write the record before their index changes, so a slower update
	 * can remove the key from an index the newest record needs (A to B racing
	 * B to A). Every update ends by reading the record back and re-adding it,
	 * so the last update to touch the indexes leaves the current owner and
	 * tags indexed. Extra entries are harmless: reads check the stored record.
	 * Single-key commands only, so it also works where keys span hash slots.
	 */
	private async repairIndexes(id: string): Promise<void> {
		const current = await this.findById(id);
		if (!current) {
			return;
		}
		const pipeline = this.redis.pipeline();
		pipeline.sadd(this.ownerKey(current.ownerId), id);
		for (const tag of current.tags ?? []) {
			pipeline.sadd(this.tagKey(tag.toLowerCase()), id);
		}
		await execPipeline(pipeline, "update");
	}

	async delete(id: string): Promise<void> {
		const record = await this.findById(id);
		if (!record) {
			return;
		}

		const pipeline = this.redis.pipeline();
		pipeline.del(this.key(id));
		pipeline.del(this.hashKey(record.keyHash));
		pipeline.srem(this.ownerKey(record.ownerId), id);

		if (record.tags?.length) {
			for (const tag of record.tags) {
				pipeline.srem(this.tagKey(tag.toLowerCase()), id);
			}
		}

		await execPipeline(pipeline, "delete");
	}

	async deleteByOwner(ownerId: string): Promise<void> {
		const ids = await this.redis.smembers(this.ownerKey(ownerId));
		if (!ids.length) {
			return;
		}

		// Each delete checks the stored owner atomically, so a key moved to
		// another owner after the index was read is kept.
		const deletes = this.redis.pipeline();
		for (const id of ids) {
			deletes.eval(DELETE_IF_OWNER_SCRIPT, 1, this.key(id), ownerId);
		}
		const results = await execPipeline(deletes, "deleteByOwner:delete");

		// Clean up indexes only for keys actually deleted; stale entries for keys
		// that moved are left alone (lookups check the stored owner).
		const cleanup = this.redis.pipeline();
		results.forEach(([, deleted], index) => {
			const id = ids[index];
			const record = typeof deleted === "string" ? parseRecord(deleted) : null;
			if (!(id && record)) {
				return;
			}
			cleanup.del(this.hashKey(record.keyHash));
			cleanup.srem(this.ownerKey(ownerId), id);
			for (const tag of record.tags ?? []) {
				cleanup.srem(this.tagKey(tag.toLowerCase()), id);
			}
		});
		if (cleanup.length > 0) {
			await execPipeline(cleanup, "deleteByOwner:cleanup");
		}
	}

	async setTtl(id: string, ttlSeconds: number): Promise<void> {
		const record = await this.findById(id);
		if (!record) {
			return;
		}

		const pipeline = this.redis.pipeline();
		pipeline.expire(this.key(id), ttlSeconds);
		pipeline.expire(this.hashKey(record.keyHash), ttlSeconds);
		await execPipeline(pipeline, "setTtl");
	}

	async saveLog(log: AuditLog): Promise<void> {
		const score = new Date(log.timestamp).getTime();
		const pipeline = this.redis.pipeline();

		pipeline.set(this.logKey(log.id), JSON.stringify(log));
		pipeline.zadd(this.allLogsIndex(), score, log.id);
		pipeline.zadd(this.logsByKeyIndex(log.keyId), score, log.id);
		pipeline.zadd(this.logsByOwnerIndex(log.ownerId), score, log.id);
		pipeline.zadd(this.logsByActionIndex(log.action), score, log.id);

		await execPipeline(pipeline, "saveLog");
	}

	async findLogs(query: AuditLogQuery): Promise<AuditLog[]> {
		const offset = query.offset ?? 0;
		const limit = query.limit ?? DEFAULT_QUERY_LIMIT;

		const { indexKey, minScore, maxScore } = this.logRange(query);
		// One index can only page by itself; with more filters, page after
		// filtering or results go missing.
		const pageAfterFilter = filterCount(query) > 1;

		const logIds = pageAfterFilter
			? await this.redis.zrevrangebyscore(indexKey, maxScore, minScore)
			: await this.redis.zrevrangebyscore(
					indexKey,
					maxScore,
					minScore,
					"LIMIT",
					offset,
					limit
				);

		if (!logIds.length) {
			return [];
		}

		const pipeline = this.redis.pipeline();
		for (const id of logIds) {
			pipeline.get(this.logKey(id));
		}
		const results = await execPipeline(pipeline, "findLogs");

		const logs: AuditLog[] = [];
		for (const result of results) {
			if (result[1]) {
				const log = parseAuditLog(result[1] as string);
				if (log && matchesAuditLogQuery(log, query)) {
					logs.push(log);
				}
			}
		}

		return pageAfterFilter ? logs.slice(offset, offset + limit) : logs;
	}

	async countLogs(query: AuditLogQuery): Promise<number> {
		const { indexKey, minScore, maxScore } = this.logRange(query);

		if (filterCount(query) <= 1) {
			return this.redis.zcount(indexKey, minScore, maxScore);
		}

		const logs = await this.findLogs({
			...query,
			limit: Number.MAX_SAFE_INTEGER,
			offset: 0,
		});
		return logs.length;
	}

	async deleteLogs(query: AuditLogQuery): Promise<number> {
		if (!hasAuditLogFilter(query)) {
			return 0;
		}
		const logs = await this.findLogs({
			...query,
			limit: Number.MAX_SAFE_INTEGER,
			offset: 0,
		});
		if (!logs.length) {
			return 0;
		}

		const pipeline = this.redis.pipeline();
		for (const log of logs) {
			pipeline.del(this.logKey(log.id));
			pipeline.zrem(this.allLogsIndex(), log.id);
			pipeline.zrem(this.logsByKeyIndex(log.keyId), log.id);
			pipeline.zrem(this.logsByOwnerIndex(log.ownerId), log.id);
			pipeline.zrem(this.logsByActionIndex(log.action), log.id);
		}

		await execPipeline(pipeline, "deleteLogs");
		return logs.length;
	}

	async getLogStats(ownerId: string): Promise<AuditLogStats> {
		const logs = await this.findLogs({
			ownerId,
			limit: Number.MAX_SAFE_INTEGER,
		});
		return calculateLogStats(logs);
	}

	/** The narrowest index for a query and its timestamp score range. */
	private logRange(query: AuditLogQuery) {
		let indexKey = this.allLogsIndex();
		if (query.keyId !== undefined) {
			indexKey = this.logsByKeyIndex(query.keyId);
		} else if (query.ownerId !== undefined) {
			indexKey = this.logsByOwnerIndex(query.ownerId);
		} else if (query.action !== undefined) {
			indexKey = this.logsByActionIndex(query.action);
		}
		return {
			indexKey,
			// Same normalization as the stored timestamps, so a zone-less bound
			// means UTC whatever the server's time zone.
			minScore: query.startDate
				? Date.parse(toStoredTimestamp(query.startDate))
				: "-inf",
			maxScore: query.endDate
				? Date.parse(toStoredTimestamp(query.endDate))
				: "+inf",
		};
	}
}
