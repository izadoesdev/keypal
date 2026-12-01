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
	matchesAuditLogQuery,
} from "./utils";

export class MemoryStore implements Storage {
	private readonly keys = new Map<string, ApiKeyRecord>();
	private readonly hashIndex = new Map<string, string>();
	private readonly ownerIndex = new Map<string, Set<string>>();
	private readonly tagIndex = new Map<string, Set<string>>();
	private readonly logs = new Map<string, AuditLog>();

	async save(record: ApiKeyRecord): Promise<void> {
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
		if (ownerId) {
			const ownerKeys = this.ownerIndex.get(ownerId) ?? new Set();
			ownerKeys.add(record.id);
			this.ownerIndex.set(ownerId, ownerKeys);
		}

		if (tags) {
			for (const tag of tags) {
				const tagKeys = this.tagIndex.get(tag) ?? new Set();
				tagKeys.add(record.id);
				this.tagIndex.set(tag, tagKeys);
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
		const record = this.keys.get(id);
		if (!record) {
			throw new Error(`API key with id ${id} not found`);
		}

		const oldOwnerId = record.ownerId;
		const oldTags = record.tags;
		Object.assign(record, fields);
		const newOwnerId = record.ownerId;
		const newTags = record.tags;

		if (oldOwnerId !== newOwnerId) {
			if (oldOwnerId) {
				const oldOwnerKeys = this.ownerIndex.get(oldOwnerId);
				oldOwnerKeys?.delete(id);
				if (oldOwnerKeys?.size === 0) {
					this.ownerIndex.delete(oldOwnerId);
				}
			}
			if (newOwnerId) {
				const newOwnerKeys = this.ownerIndex.get(newOwnerId) ?? new Set();
				newOwnerKeys.add(id);
				this.ownerIndex.set(newOwnerId, newOwnerKeys);
			}
		}

		if (fields.tags !== undefined) {
			if (oldTags) {
				for (const tag of oldTags) {
					const tagKeys = this.tagIndex.get(tag);
					tagKeys?.delete(id);
					if (tagKeys?.size === 0) {
						this.tagIndex.delete(tag);
					}
				}
			}
			if (newTags) {
				for (const tag of newTags) {
					const tagKeys = this.tagIndex.get(tag) ?? new Set();
					tagKeys.add(id);
					this.tagIndex.set(tag, tagKeys);
				}
			}
		}
	}

	async delete(id: string): Promise<void> {
		const record = this.keys.get(id);
		if (record) {
			this.hashIndex.delete(record.keyHash);
			const { ownerId, tags } = record;
			if (ownerId) {
				const ownerKeys = this.ownerIndex.get(ownerId);
				ownerKeys?.delete(id);
				if (ownerKeys?.size === 0) {
					this.ownerIndex.delete(ownerId);
				}
			}
			if (tags) {
				for (const tag of tags) {
					const tagKeys = this.tagIndex.get(tag);
					tagKeys?.delete(id);
					if (tagKeys?.size === 0) {
						this.tagIndex.delete(tag);
					}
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
						const tagKeys = this.tagIndex.get(tag);
						tagKeys?.delete(id);
						if (tagKeys?.size === 0) {
							this.tagIndex.delete(tag);
						}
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
