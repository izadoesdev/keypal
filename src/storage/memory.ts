/** biome-ignore-all lint/suspicious/useAwait: methods stay async so errors reject like every other Storage, even without awaiting */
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
	withLowercaseTags,
} from "./utils";

export class MemoryStore implements Storage {
	private readonly keys = new Map<string, ApiKeyRecord>();
	private readonly hashIndex = new Map<string, string>();
	private readonly ownerIndex = new Map<string, Set<string>>();
	private readonly tagIndex = new Map<string, Set<string>>();
	private readonly logs = new Map<string, AuditLog>();

	async save(input: ApiKeyRecord): Promise<void> {
		const record = withLowercaseTags(input);
		if (this.keys.has(record.id)) {
			throw new Error(`API key with id ${record.id} already exists`);
		}
		if (this.hashIndex.has(record.keyHash)) {
			throw new Error("API key hash collision detected");
		}

		// Stored and returned records are copies, so callers can't change stored keys by mutating them.
		this.keys.set(record.id, structuredClone(record));
		this.hashIndex.set(record.keyHash, record.id);

		const { ownerId, tags } = record;
		// "" is a real owner (the default), so it gets an index entry too.
		if (ownerId !== undefined) {
			const ownerKeys = this.ownerIndex.get(ownerId) ?? new Set();
			ownerKeys.add(record.id);
			this.ownerIndex.set(ownerId, ownerKeys);
		}

		if (tags) {
			for (const tag of tags) {
				this.indexTag(record.id, tag);
			}
		}
	}

	async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
		const id = this.hashIndex.get(keyHash);
		return id ? this.copyOf(id) : null;
	}

	async findById(id: string): Promise<ApiKeyRecord | null> {
		return this.copyOf(id);
	}

	async findByOwner(ownerId: string): Promise<ApiKeyRecord[]> {
		const ids = this.ownerIndex.get(ownerId);
		if (!ids?.size) {
			return [];
		}

		const records: ApiKeyRecord[] = [];
		for (const id of ids) {
			const record = this.keys.get(id);
			if (record) {
				records.push(structuredClone(record));
			}
		}
		return records;
	}

	async findByTags(tags: string[], ownerId?: string): Promise<ApiKeyRecord[]> {
		const lowercaseTags = tags.map((t) => t.toLowerCase());

		const matchingIds = new Set<string>();
		for (const tag of lowercaseTags) {
			const ids = this.tagIndex.get(tag);
			if (ids) {
				for (const id of ids) {
					matchingIds.add(id);
				}
			}
		}

		const records: ApiKeyRecord[] = [];
		for (const id of matchingIds) {
			const record = this.keys.get(id);
			if (record && (ownerId === undefined || record.ownerId === ownerId)) {
				records.push(structuredClone(record));
			}
		}
		return records;
	}

	async findByTag(tag: string, ownerId?: string): Promise<ApiKeyRecord[]> {
		const lowercaseTag = tag.toLowerCase();
		const ids = this.tagIndex.get(lowercaseTag);
		if (!ids?.size) {
			return [];
		}

		const records: ApiKeyRecord[] = [];
		for (const id of ids) {
			const record = this.keys.get(id);
			if (record && (ownerId === undefined || record.ownerId === ownerId)) {
				records.push(structuredClone(record));
			}
		}
		return records;
	}

	async update(
		id: string,
		fields: Partial<ApiKeyMutableFields>
	): Promise<void> {
		// Copied, so later changes to the caller's arrays or objects don't reach the store.
		const changes = structuredClone(withLowercaseTags(fields));
		const record = this.keys.get(id);
		if (!record) {
			throw new Error(`API key with id ${id} not found`);
		}

		const oldOwnerId = record.ownerId;
		const oldTags = record.tags;
		Object.assign(record, changes);
		const newOwnerId = record.ownerId;
		const newTags = record.tags;

		if (oldOwnerId !== newOwnerId) {
			if (oldOwnerId !== undefined) {
				const oldOwnerKeys = this.ownerIndex.get(oldOwnerId);
				oldOwnerKeys?.delete(id);
				if (oldOwnerKeys?.size === 0) {
					this.ownerIndex.delete(oldOwnerId);
				}
			}
			if (newOwnerId !== undefined) {
				const newOwnerKeys = this.ownerIndex.get(newOwnerId) ?? new Set();
				newOwnerKeys.add(id);
				this.ownerIndex.set(newOwnerId, newOwnerKeys);
			}
		}

		if (fields.tags !== undefined) {
			if (oldTags) {
				for (const tag of oldTags) {
					this.unindexTag(id, tag);
				}
			}
			if (newTags) {
				for (const tag of newTags) {
					this.indexTag(id, tag);
				}
			}
		}
	}

	async delete(id: string): Promise<void> {
		const record = this.keys.get(id);
		if (record) {
			this.hashIndex.delete(record.keyHash);
			const { ownerId, tags } = record;
			if (ownerId !== undefined) {
				const ownerKeys = this.ownerIndex.get(ownerId);
				ownerKeys?.delete(id);
				if (ownerKeys?.size === 0) {
					this.ownerIndex.delete(ownerId);
				}
			}
			if (tags) {
				for (const tag of tags) {
					this.unindexTag(id, tag);
				}
			}
		}
		this.keys.delete(id);
	}

	async deleteByOwner(ownerId: string): Promise<void> {
		const ids = this.ownerIndex.get(ownerId);
		if (!ids) {
			return;
		}

		for (const id of ids) {
			const record = this.keys.get(id);
			if (record) {
				this.hashIndex.delete(record.keyHash);
				if (record.tags) {
					for (const tag of record.tags) {
						this.unindexTag(id, tag);
					}
				}
				this.keys.delete(id);
			}
		}
		this.ownerIndex.delete(ownerId);
	}

	async saveLog(log: AuditLog): Promise<void> {
		this.logs.set(log.id, structuredClone(log));
	}

	async findLogs(query: AuditLogQuery): Promise<AuditLog[]> {
		const logs = this.filterLogs(query);
		logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

		const offset = query.offset ?? 0;
		const limit = query.limit ?? DEFAULT_QUERY_LIMIT;
		return logs
			.slice(offset, offset + limit)
			.map((log) => structuredClone(log));
	}

	async countLogs(query: AuditLogQuery): Promise<number> {
		return this.filterLogs(query).length;
	}

	async deleteLogs(query: AuditLogQuery): Promise<number> {
		if (!hasAuditLogFilter(query)) {
			return 0;
		}
		const logsToDelete = this.filterLogs(query);
		for (const log of logsToDelete) {
			this.logs.delete(log.id);
		}
		return logsToDelete.length;
	}

	async getLogStats(ownerId: string): Promise<AuditLogStats> {
		const logs = Array.from(this.logs.values()).filter(
			(log) => log.ownerId === ownerId
		);
		return calculateLogStats(logs);
	}

	/** Tags are indexed lowercase, as findByTag(s) and the other stores expect. */
	private indexTag(id: string, tag: string): void {
		const key = tag.toLowerCase();
		const ids = this.tagIndex.get(key) ?? new Set();
		ids.add(id);
		this.tagIndex.set(key, ids);
	}

	private unindexTag(id: string, tag: string): void {
		const key = tag.toLowerCase();
		const ids = this.tagIndex.get(key);
		ids?.delete(id);
		if (ids?.size === 0) {
			this.tagIndex.delete(key);
		}
	}

	private copyOf(id: string): ApiKeyRecord | null {
		const record = this.keys.get(id);
		return record ? structuredClone(record) : null;
	}

	private filterLogs(query: AuditLogQuery): AuditLog[] {
		return [...this.logs.values()].filter((log) =>
			matchesAuditLogQuery(log, query)
		);
	}
}
