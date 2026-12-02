import {
	and,
	arrayContains,
	count,
	desc,
	eq,
	gte,
	inArray,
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
	// Drizzle databases expose their dialect (PgDialect, MySqlDialect,
	// SQLiteSyncDialect, ...); the class name is a fallback.
	const names =
		`${db.dialect?.constructor?.name ?? ""} ${db.constructor?.name ?? ""}`.toLowerCase();

	if (["mysql", "maria", "planetscale"].some((name) => names.includes(name))) {
		return "mysql";
	}
	if (["sqlite", "libsql", "d1"].some((name) => names.includes(name))) {
		return "sqlite";
	}
	if (["pg", "postgres"].some((name) => names.includes(name))) {
		return "pg";
	}

	logger.warn(
		"[Drizzle Store] Could not detect database provider, defaulting to PostgreSQL"
	);
	return "pg";
}

export function createDrizzleStore(options: DrizzleAdapterConfig): Storage {
	const { db, table, auditLogTable } = options;
	const provider = options.provider ?? detectProvider(db);

	return createAdapterFactory({
		adapterName: "Drizzle ORM",
		supportsJSON: provider !== "sqlite",
		debugLogs: options.debugLogs,
		schema: options.schema,
		adapter: (context) => {
			const { transformApiKeyInput, transformApiKeyOutput } = context;
			// A query condition for one owner, or undefined where the database can't
			// query inside the JSON column (MySQL and SQLite) and callers filter.
			const ownerCondition = (ownerId: string) => {
				if (context.schema.flattenMetadata) {
					return eq(table[context.getColumnName("apikey", "ownerId")], ownerId);
				}
				return provider === "pg"
					? arrayContains(table[context.getColumnName("apikey", "metadata")], {
							ownerId,
						})
					: undefined;
			};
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
					const condition = ownerCondition(ownerId);
					if (condition) {
						const rows = await db.select().from(table).where(condition);
						return rows.map(transformApiKeyOutput);
					}
					// MySQL and SQLite can't query inside the JSON column portably.
					const rows = await db.select().from(table);
					return rows
						.map(transformApiKeyOutput)
						.filter((record: ApiKeyRecord) => record.ownerId === ownerId);
				},

				async findByTags(
					tags: string[],
					ownerId?: string
				): Promise<ApiKeyRecord[]> {
					if (tags.length === 0) {
						return [];
					}
					const wanted = tags.map((tag) => tag.toLowerCase());

					if (provider === "pg") {
						// Any of the tags matches, as on every other store.
						const tagColumn = context.schema.flattenMetadata
							? table[context.getColumnName("apikey", "tags")]
							: table[context.getColumnName("apikey", "metadata")];
						const tagMatch = or(
							...wanted.map((tag) =>
								context.schema.flattenMetadata
									? arrayContains(tagColumn, [tag])
									: arrayContains(tagColumn, { tags: [tag] })
							)
						);
						const owner =
							ownerId === undefined ? undefined : ownerCondition(ownerId);
						const rows = await db
							.select()
							.from(table)
							.where(and(tagMatch, owner));
						return rows.map(transformApiKeyOutput);
					}

					const candidates =
						ownerId === undefined
							? (await db.select().from(table)).map(transformApiKeyOutput)
							: await this.findByOwner(ownerId);
					return candidates.filter((record: ApiKeyRecord) =>
						(record.tags ?? []).some((tag) =>
							wanted.includes(tag.toLowerCase())
						)
					);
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

					if (!context.schema.flattenMetadata) {
						// MySQL and SQLite: json_set/json_remove change only the given
						// fields in one statement, so a concurrent update can't be
						// overwritten.
						const metadataCol = context.getColumnName("apikey", "metadata");
						const { set, remove } = context.metadataPatch(fields);
						const asJson = (value: unknown) =>
							provider === "mysql"
								? sql`JSON_EXTRACT(${JSON.stringify(value)}, '$')`
								: sql`json(${JSON.stringify(value)})`;
						let merged = sql`${table[metadataCol]}`;
						if (remove.length > 0) {
							merged = sql`json_remove(${merged}, ${sql.join(
								remove.map((key) => sql`${`$.${key}`}`),
								sql`, `
							)})`;
						}
						const changes = Object.entries(set);
						if (changes.length > 0) {
							merged = sql`json_set(${merged}, ${sql.join(
								changes.map(
									([key, value]) => sql`${`$.${key}`}, ${asJson(value)}`
								),
								sql`, `
							)})`;
						}
						await db
							.update(table)
							.set({ [metadataCol]: merged })
							.where(eq(table[idCol], id));
						return;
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
					const condition = ownerCondition(ownerId);
					if (condition) {
						await db.delete(table).where(condition);
						return;
					}
					const ids = (await this.findByOwner(ownerId)).map(
						(record) => record.id
					);
					if (ids.length > 0) {
						const idCol = context.getColumnName("apikey", "id");
						const metadata = table[context.getColumnName("apikey", "metadata")];
						// Recheck the owner in the delete itself, so a key moved to
						// another owner after the lookup above isn't deleted.
						const storedOwner =
							provider === "mysql"
								? sql`JSON_UNQUOTE(JSON_EXTRACT(${metadata}, '$.ownerId'))`
								: sql`json_extract(${metadata}, '$.ownerId')`;
						await db
							.delete(table)
							.where(
								and(
									inArray(table[idCol], ids),
									sql`${storedOwner} = ${ownerId}`
								)
							);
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
