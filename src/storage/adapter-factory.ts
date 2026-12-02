import type { ApiKeyMutableFields, ApiKeyRecord } from "../types/api-key-types";
import type {
	AuditAction,
	AuditLog,
	AuditLogQuery,
} from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";
import { logger } from "../utils/logger";
import { toStoredTimestamp, withLowercaseTags } from "./utils";

/** Column names for the API key table, when they differ from keypal's field names. */
export type ApiKeyColumnMapping = {
	/** Column name for the key ID (default: 'id') */
	id?: string;
	/** Column name for the hashed key (default: 'keyHash') */
	keyHash?: string;
	/** Column name for the metadata JSON (default: 'metadata') */
	metadata?: string;
	/** Column names for individual fields when `flattenMetadata` is on */
	metadataColumns?: Partial<Record<string, string>>;
};

/** Column names for the audit log table, when they differ from keypal's field names. */
export type AuditLogColumnMapping = {
	id?: string;
	keyId?: string;
	ownerId?: string;
	action?: string;
	timestamp?: string;
	data?: string;
};

export type SchemaConfig = {
	apiKeyColumns?: ApiKeyColumnMapping;
	auditLogColumns?: AuditLogColumnMapping;
	/** Store each field in its own column instead of one metadata JSON column */
	flattenMetadata?: boolean;
};

type Table = "apikey" | "auditlog";
type Row = Record<string, unknown>;

/** One condition of an audit-log query, already mapped to its column. */
export type AuditLogFilter = {
	column: string;
	operator: "=" | ">=" | "<=";
	value: string;
};

export type AdapterContext = {
	schema: SchemaConfig;
	getColumnName: (table: Table, field: string) => string;
	transformApiKeyInput: (record: ApiKeyRecord) => Row;
	transformApiKeyOutput: (row: Row) => ApiKeyRecord;
	/** The keys an update sets in the metadata JSON, and the ones it clears (explicit undefined) */
	metadataPatch: (fields: Partial<ApiKeyMutableFields>) => {
		set: Row;
		remove: string[];
	};
	/** The columns to write when `fields` change on `existing` */
	transformApiKeyUpdate: (
		existing: ApiKeyRecord,
		fields: Partial<ApiKeyMutableFields>
	) => Row;
	transformAuditLogInput: (log: AuditLog) => Row;
	transformAuditLogOutput: (row: Row) => AuditLog;
	/** The conditions an audit-log query sets, the same for every adapter */
	auditLogFilters: (query: AuditLogQuery) => AuditLogFilter[];
};

type AdapterFactoryOptions = {
	/** Name used in debug logs */
	adapterName: string;
	/** Whether the database stores JSON natively; otherwise JSON is stored as text */
	supportsJSON: boolean;
	/** Log every storage call and its result */
	debugLogs?: boolean;
	schema?: SchemaConfig;
	adapter: (context: AdapterContext) => Storage;
};

// Typed against ApiKeyMutableFields, so a new record field fails the build
// until storage knows about it.
const MUTABLE_FIELD_SET: Record<keyof ApiKeyMutableFields, true> = {
	ownerId: true,
	name: true,
	description: true,
	scopes: true,
	resources: true,
	expiresAt: true,
	revokedAt: true,
	lastUsedAt: true,
	createdAt: true,
	tags: true,
	enabled: true,
	rotatedTo: true,
};
// Object.keys widens to string[]; the keys come from the typed set above.
const MUTABLE_FIELDS = Object.keys(
	MUTABLE_FIELD_SET
) as (keyof ApiKeyMutableFields)[];

const JSON_FIELDS = new Set<string>(["scopes", "resources", "tags"]);

/**
 * Builds a Storage from a database-specific adapter, giving it the shared
 * column mapping and row conversion every SQL adapter needs.
 */
export function createAdapterFactory(options: AdapterFactoryOptions): Storage {
	const { supportsJSON } = options;
	const schema = options.schema ?? {};
	const apiKeyColumns = schema.apiKeyColumns ?? {};
	const auditLogColumns: Partial<Record<string, string>> =
		schema.auditLogColumns ?? {};

	const getColumnName = (table: Table, field: string): string => {
		if (table === "auditlog") {
			return auditLogColumns[field] ?? field;
		}
		const custom = apiKeyColumns.metadataColumns?.[field];
		if (custom) {
			return custom;
		}
		if (field === "id" || field === "keyHash" || field === "metadata") {
			return apiKeyColumns[field] ?? field;
		}
		return field;
	};

	const toJson = (value: unknown) =>
		supportsJSON ? value : JSON.stringify(value);
	const fromJson = (value: unknown) =>
		typeof value === "string" ? JSON.parse(value) : value;

	const transformApiKeyInput = (record: ApiKeyRecord): Row => {
		const fields: Row = withLowercaseTags(record);
		const row: Row = {
			[getColumnName("apikey", "id")]: record.id,
			[getColumnName("apikey", "keyHash")]: record.keyHash,
		};

		if (!schema.flattenMetadata) {
			const metadata = Object.fromEntries(
				MUTABLE_FIELDS.filter((field) => fields[field] !== undefined).map(
					(field) => [field, fields[field]]
				)
			);
			row[getColumnName("apikey", "metadata")] = toJson(metadata);
			return row;
		}

		for (const field of MUTABLE_FIELDS) {
			const value = fields[field] ?? null;
			const isJson =
				typeof value === "object" && value !== null && !(value instanceof Date);
			row[getColumnName("apikey", field)] = isJson ? toJson(value) : value;
		}
		return row;
	};

	const transformApiKeyOutput = (row: Row): ApiKeyRecord => {
		const record: Row = {
			id: String(row[getColumnName("apikey", "id")]),
			keyHash: String(row[getColumnName("apikey", "keyHash")]),
		};

		if (schema.flattenMetadata) {
			for (const field of MUTABLE_FIELDS) {
				const value = row[getColumnName("apikey", field)];
				if (value === undefined || value === null) {
					continue;
				}
				if (field === "enabled") {
					// SQLite and MySQL return boolean columns as 0/1; a disabled key
					// must read back as false or verify would accept it.
					record[field] = value === true || value === 1 || value === "1";
				} else {
					record[field] =
						JSON_FIELDS.has(field) && !supportsJSON ? fromJson(value) : value;
				}
			}
		} else {
			const metadata: Row =
				fromJson(row[getColumnName("apikey", "metadata")]) ?? {};
			for (const [field, value] of Object.entries(metadata)) {
				if (value !== undefined) {
					record[field] = value;
				}
			}
		}

		// Rows are written by transformApiKeyInput, so they hold an ApiKeyRecord's fields.
		return record as ApiKeyRecord;
	};

	const transformApiKeyUpdate = (
		existing: ApiKeyRecord,
		fields: Partial<ApiKeyMutableFields>
	): Row => {
		const row = transformApiKeyInput({ ...existing, ...fields });
		const columns = schema.flattenMetadata
			? Object.keys(fields).map((field) => getColumnName("apikey", field))
			: [getColumnName("apikey", "metadata")];
		return Object.fromEntries(columns.map((column) => [column, row[column]]));
	};

	const metadataPatch = (changes: Partial<ApiKeyMutableFields>) => {
		const fields = withLowercaseTags(changes);
		const set: Row = {};
		const remove: string[] = [];
		for (const field of MUTABLE_FIELDS) {
			if (!(field in fields)) {
				continue;
			}
			const value = fields[field];
			if (value === undefined) {
				remove.push(field);
			} else {
				set[field] = value;
			}
		}
		return { set, remove };
	};

	const transformAuditLogInput = (log: AuditLog): Row => {
		const row: Row = {
			[getColumnName("auditlog", "id")]: log.id,
			[getColumnName("auditlog", "keyId")]: log.keyId,
			[getColumnName("auditlog", "ownerId")]: log.ownerId,
			[getColumnName("auditlog", "action")]: log.action,
			[getColumnName("auditlog", "timestamp")]: toStoredTimestamp(
				log.timestamp
			),
		};
		if (log.data) {
			row[getColumnName("auditlog", "data")] = toJson(log.data);
		}
		return row;
	};

	const transformAuditLogOutput = (row: Row): AuditLog => {
		const log: AuditLog = {
			id: String(row[getColumnName("auditlog", "id")]),
			keyId: String(row[getColumnName("auditlog", "keyId")]),
			ownerId: String(row[getColumnName("auditlog", "ownerId")]),
			// Written from an AuditLog by transformAuditLogInput.
			action: row[getColumnName("auditlog", "action")] as AuditAction,
			timestamp: String(row[getColumnName("auditlog", "timestamp")]),
		};
		const data = row[getColumnName("auditlog", "data")];
		if (data) {
			log.data = fromJson(data);
		}
		return log;
	};

	const auditLogFilters = (query: AuditLogQuery): AuditLogFilter[] => {
		const conditions: [
			string,
			AuditLogFilter["operator"],
			string | undefined,
		][] = [
			["keyId", "=", query.keyId],
			["ownerId", "=", query.ownerId],
			["action", "=", query.action],
			["timestamp", ">=", query.startDate],
			["timestamp", "<=", query.endDate],
		];
		return conditions.flatMap(([field, operator, value]) => {
			// Ids filter even when empty (ownerless keys); empty dates mean no bound.
			const isSet =
				field === "timestamp" ? Boolean(value) : value !== undefined;
			if (!isSet || value === undefined) {
				return [];
			}
			const column = getColumnName("auditlog", field);
			const compared = field === "timestamp" ? toStoredTimestamp(value) : value;
			return [{ column, operator, value: compared }];
		});
	};

	const storage = options.adapter({
		schema,
		getColumnName,
		transformApiKeyInput,
		transformApiKeyOutput,
		transformApiKeyUpdate,
		metadataPatch,
		transformAuditLogInput,
		transformAuditLogOutput,
		auditLogFilters,
	});

	return options.debugLogs
		? withDebugLogs(storage, options.adapterName)
		: bindMethods(storage);
}

/** Binds every method to its store, so `const { findByTag } = store` keeps working. */
function bindMethods(storage: Storage): Storage {
	const bound: Row = {};
	for (const [method, fn] of Object.entries(storage)) {
		bound[method] = typeof fn === "function" ? fn.bind(storage) : fn;
	}
	// Every Storage method was copied above, bound to its original store.
	return bound as Storage;
}

const HEX_DIGEST = /^[a-f0-9]{64}(?:[a-f0-9]{64})?$/i;

/** What debug logs show of a value: ids and counts, never key hashes or log data. */
function describeForLog(value: unknown): unknown {
	if (typeof value === "string" && HEX_DIGEST.test(value)) {
		return "[key hash]";
	}
	if (Array.isArray(value)) {
		return `${value.length} items`;
	}
	if (typeof value === "object" && value !== null) {
		return "id" in value ? { id: value.id } : "{…}";
	}
	return value;
}

/** Logs every storage call and its result, for the adapters' `debugLogs` option. */
function withDebugLogs(storage: Storage, adapterName: string): Storage {
	const logged: Row = {};
	for (const [method, fn] of Object.entries(storage)) {
		if (typeof fn !== "function") {
			continue;
		}
		logged[method] = async (...args: unknown[]) => {
			logger.info(`[${adapterName}] ${method}`, ...args.map(describeForLog));
			const result = await Reflect.apply(fn, storage, args);
			logger.info(
				`[${adapterName}] ${method} returned`,
				describeForLog(result)
			);
			return result;
		};
	}
	// Every Storage method was copied above with its arguments and result unchanged.
	return logged as Storage;
}

/**
 * Base for the adapter classes (`new DrizzleStore(...)` and friends): the
 * factory-built Storage, constructible with `new`.
 */
export class AdapterStore implements Storage {
	declare save: Storage["save"];
	declare findByHash: Storage["findByHash"];
	declare findById: Storage["findById"];
	declare findByOwner: Storage["findByOwner"];
	declare findByTags: Storage["findByTags"];
	declare findByTag: Storage["findByTag"];
	declare update: Storage["update"];
	declare delete: Storage["delete"];
	declare deleteByOwner: Storage["deleteByOwner"];
	declare saveLog?: Storage["saveLog"];
	declare findLogs?: Storage["findLogs"];
	declare countLogs?: Storage["countLogs"];
	declare deleteLogs?: Storage["deleteLogs"];
	declare getLogStats?: Storage["getLogStats"];

	constructor(storage: Storage) {
		Object.assign(this, storage);
	}
}
