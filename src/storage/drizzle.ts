import {
	and,
	arrayContains,
	count,
	desc,
	eq,
	gte,
	lte,
	or,
	sql,
} from "drizzle-orm";
import type { ApiKeyMutableFields, ApiKeyRecord } from "../types/api-key-types";
import type {
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";
import { logger } from "../utils/logger";
import {
	AdapterStore,
	type AuditLogFilter,
	createAdapterFactory,
	type SchemaConfig,
} from "./adapter-factory";
import { calculateLogStats, DEFAULT_QUERY_LIMIT } from "./utils";

// biome-ignore lint/performance/noBarrelFile: public alias of the Drizzle schema for keypal/drizzle users
export { apikey as DrizzleApiKeySchema } from "../drizzle/schema";

const DRIZZLE_OPERATORS = { "=": eq, ">=": gte, "<=": lte } satisfies Record<
	AuditLogFilter["operator"],
	unknown
>;

export type DrizzleDB = {
	// biome-ignore lint/suspicious/noExplicitAny: Support any Drizzle schema
	[key: string]: any;
};

export type DrizzleTable = {
	// biome-ignore lint/suspicious/noExplicitAny: Support any Drizzle table structure
	[key: string]: any;
};

export type DrizzleAdapterConfig = {
	db: DrizzleDB;
	table: DrizzleTable;
	provider?: "pg" | "mysql" | "sqlite";
	schema?: SchemaConfig;
	auditLogTable?: DrizzleTable;
	debugLogs?: boolean;
};

type DatabaseProvider = "pg" | "mysql" | "sqlite";

function detectProvider(db: DrizzleDB): DatabaseProvider {
	const dbName = db.constructor?.name || "";

	if (dbName.includes("Pg") || dbName.includes("Postgres")) {
		return "pg";
	}
	if (dbName.includes("MySQL") || dbName.includes("Maria")) {
		return "mysql";
	}
	if (dbName.includes("SQLite") || dbName.includes("Sqlite")) {
		return "sqlite";
	}

	logger.warn(
		"[Drizzle Store] Could not detect database provider, defaulting to PostgreSQL"
	);
	return "pg";
}

export function createDrizzleStore(options: DrizzleAdapterConfig): Storage {
	const { db, table, auditLogTable } = options;
	const provider = options.provider ?? detectProvider(db);

	if (provider === "mysql" && auditLogTable) {
		logger.warn(
			"[Drizzle Store] MySQL detected: RETURNING clause not supported, using fallback queries"
		);
	}

	return createAdapterFactory({
		adapterName: "Drizzle ORM",
		supportsJSON: provider !== "sqlite",
		debugLogs: options.debugLogs,
		schema: options.schema,
		adapter: (context) => {
			const { transformApiKeyInput, transformApiKeyOutput } = context;
			const logCondition = (logTable: DrizzleTable, query: AuditLogQuery) =>
				and(
					...context
						.auditLogFilters(query)
						.map(({ column, operator, value }) =>
							DRIZZLE_OPERATORS[operator](logTable[column], value)
						)
				);

			return {
				async save(record: ApiKeyRecord): Promise<void> {
					const row = transformApiKeyInput(record);
					await db.insert(table).values(row);
				},

				async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
					const keyHashCol = context.getColumnName("apikey", "keyHash");
					const rows = await db
						.select()
						.from(table)
						.where(eq(table[keyHashCol], keyHash))
						.limit(1);

					return rows.length > 0 && rows[0]
						? transformApiKeyOutput(rows[0])
						: null;
				},

				async findById(id: string): Promise<ApiKeyRecord | null> {
					const idCol = context.getColumnName("apikey", "id");
					const rows = await db
						.select()
						.from(table)
						.where(eq(table[idCol], id))
						.limit(1);

					return rows.length > 0 && rows[0]
						? transformApiKeyOutput(rows[0])
						: null;
				},

				async findByOwner(ownerId: string): Promise<ApiKeyRecord[]> {
					let rows: Record<string, unknown>[];

					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						rows = await db
							.select()
							.from(table)
							.where(eq(table[ownerCol], ownerId));
					} else {
						const metadataCol = context.getColumnName("apikey", "metadata");
						rows = await db
							.select()
							.from(table)
							.where(arrayContains(table[metadataCol], { ownerId }));
					}

					return rows.map(transformApiKeyOutput);
				},

				async findByTags(
					tags: string[],
					ownerId?: string
				): Promise<ApiKeyRecord[]> {
					// biome-ignore lint/suspicious/noExplicitAny: arrayContains returns SQL[]
					const conditions: any = [];

					if (context.schema.flattenMetadata) {
						const tagsCol = context.getColumnName("apikey", "tags");
						const lowercasedTags = tags.map((t) => t.toLowerCase());

						for (const tag of lowercasedTags) {
							conditions.push(arrayContains(table[tagsCol], [tag]));
						}

						if (ownerId !== undefined) {
							const ownerCol = context.getColumnName("apikey", "ownerId");
							conditions.push(eq(table[ownerCol], ownerId));
						}
					} else {
						const metadataCol = context.getColumnName("apikey", "metadata");
						if (tags.length > 0) {
							const lowercasedTags = tags.map((t) => t.toLowerCase());
							const tagConditions = lowercasedTags.map((tag) =>
								arrayContains(table[metadataCol], { tags: [tag] })
							);
							conditions.push(or(...tagConditions));
						}

						if (ownerId !== undefined) {
							conditions.push(arrayContains(table[metadataCol], { ownerId }));
						}
					}

					if (conditions.length === 0) {
						return [];
					}

					const rows = await db
						.select()
						.from(table)
						.where(and(...conditions));

					return rows.map(transformApiKeyOutput);
				},

				findByTag(tag: string, ownerId?: string): Promise<ApiKeyRecord[]> {
					return this.findByTags([tag], ownerId);
				},

				async update(
					id: string,
					fields: Partial<ApiKeyMutableFields>
				): Promise<void> {
					const idCol = context.getColumnName("apikey", "id");
					if (provider === "pg" && !context.schema.flattenMetadata) {
						// One statement merges the change into the stored JSON, so a
						// concurrent update (e.g. a revoke) can't be overwritten.
						const metadataCol = context.getColumnName("apikey", "metadata");
						const { set, remove } = context.metadataPatch(fields);
						let merged = sql`${table[metadataCol]}::jsonb`;
						for (const key of remove) {
							merged = sql`${merged} - ${key}::text`;
						}
						const updated = await db
							.update(table)
							.set({
								[metadataCol]: sql`${merged} || ${JSON.stringify(set)}::jsonb`,
							})
							.where(eq(table[idCol], id))
							.returning({ id: table[idCol] });
						if (updated.length === 0) {
							throw new Error(`API key with id ${id} not found`);
						}
						return;
					}

					const existing = await this.findById(id);
					if (!existing) {
						throw new Error(`API key with id ${id} not found`);
					}

					await db
						.update(table)
						.set(context.transformApiKeyUpdate(existing, fields))
						.where(eq(table[idCol], id));
				},

				async delete(id: string): Promise<void> {
					const idCol = context.getColumnName("apikey", "id");
					await db.delete(table).where(eq(table[idCol], id));
				},

				async deleteByOwner(ownerId: string): Promise<void> {
					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						await db.delete(table).where(eq(table[ownerCol], ownerId));
					} else {
						const metadataCol = context.getColumnName("apikey", "metadata");
						await db
							.delete(table)
							.where(arrayContains(table[metadataCol], { ownerId }));
					}
				},

				...(auditLogTable && {
					async saveLog(log: AuditLog): Promise<void> {
						const row = context.transformAuditLogInput(log);
						await db.insert(auditLogTable).values(row);
					},

					async findLogs(query: AuditLogQuery): Promise<AuditLog[]> {
						const timestampCol = context.getColumnName("auditlog", "timestamp");
						const rows = await db
							.select()
							.from(auditLogTable)
							.where(logCondition(auditLogTable, query))
							.orderBy(desc(auditLogTable[timestampCol]))
							.limit(query.limit ?? DEFAULT_QUERY_LIMIT)
							.offset(query.offset ?? 0);
						return rows.map(context.transformAuditLogOutput);
					},

					async countLogs(query: AuditLogQuery): Promise<number> {
						const [row] = await db
							.select({ total: count() })
							.from(auditLogTable)
							.where(logCondition(auditLogTable, query));
						return Number(row?.total ?? 0);
					},

					async deleteLogs(query: AuditLogQuery): Promise<number> {
						const condition = logCondition(auditLogTable, query);
						if (!condition) {
							return 0;
						}
						// MySQL has no RETURNING, so count the rows before deleting them.
						if (provider === "mysql") {
							const total = await this.countLogs?.(query);
							await db.delete(auditLogTable).where(condition);
							return total ?? 0;
						}
						const deleted: unknown = await db
							.delete(auditLogTable)
							.where(condition)
							.returning();
						return Array.isArray(deleted) ? deleted.length : 0;
					},

					async getLogStats(ownerId: string): Promise<AuditLogStats> {
						const col = context.getColumnName("auditlog", "ownerId");
						const rows = await db
							.select()
							.from(auditLogTable)
							.where(eq(auditLogTable[col], ownerId));

						const logs = rows.map((row: Record<string, unknown>) =>
							context.transformAuditLogOutput(row)
						);

						return calculateLogStats(logs);
					},
				}),
			};
		},
	});
}

export class DrizzleStore extends AdapterStore {
	constructor(options: DrizzleAdapterConfig) {
		super(createDrizzleStore(options));
	}
}
