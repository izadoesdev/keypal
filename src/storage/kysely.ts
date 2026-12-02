import { type Kysely, sql } from "kysely";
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
	createAdapterFactory,
	type SchemaConfig,
} from "./adapter-factory";
import { calculateLogStats, DEFAULT_QUERY_LIMIT } from "./utils";

/**
 * Generic Kysely database interface
 * Supports any Kysely database with any schema
 */
export type KyselyDB = {
	// biome-ignore lint/suspicious/noExplicitAny: Support any Kysely schema
	[key: string]: any;
};

/**
 * Configuration for Kysely adapter
 */
export type KyselyAdapterConfig = {
	/**
	 * The Kysely database instance
	 * Supports PostgreSQL, MySQL, SQLite, and other Kysely dialects. Typed
	 * loosely so an app's own `Kysely<Database>` (or an untyped instance) is
	 * accepted; Kysely's schema type parameter doesn't vary covariantly.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: accept any Kysely schema
	db: Kysely<any>;

	/**
	 * Table name for API keys
	 */
	table: string;

	/**
	 * The database provider, detected from the Kysely dialect when omitted.
	 * "mssql" is untested and its JSON-metadata updates aren't atomic.
	 */
	provider?: "pg" | "mysql" | "sqlite" | "mssql";

	/**
	 * Schema configuration for custom column names and flattened metadata
	 */
	schema?: SchemaConfig;

	/**
	 * Optional table for audit logs
	 */
	auditLogTable?: string;

	/**
	 * Enable debug logging
	 * @default false
	 */
	debugLogs?: boolean;
};

type DatabaseProvider = "pg" | "mysql" | "sqlite" | "mssql";

/**
 * Detect the database provider from the DB instance
 */
function detectProvider(db: KyselyAdapterConfig["db"]): DatabaseProvider {
	// The executor is always a DefaultQueryExecutor; its adapter names the
	// database (PostgresAdapter, MysqlAdapter, SqliteAdapter, MssqlAdapter).
	const executor = db.getExecutor?.();
	const dialectName =
		`${executor?.adapter?.constructor?.name ?? ""} ${executor?.constructor?.name ?? ""}`.toLowerCase();

	if (dialectName.includes("postgres") || dialectName.includes("pg")) {
		return "pg";
	}
	if (dialectName.includes("mysql") || dialectName.includes("maria")) {
		return "mysql";
	}
	if (dialectName.includes("sqlite")) {
		return "sqlite";
	}
	if (dialectName.includes("mssql") || dialectName.includes("sqlserver")) {
		return "mssql";
	}

	logger.warn(
		"[Kysely Store] Could not detect database provider, defaulting to PostgreSQL"
	);
	return "pg";
}

/**
 * Create a Kysely storage adapter for API keys
 *
 * **Supports:**
 * - PostgreSQL, MySQL/MariaDB, SQLite (SQL Server is untested, and its
 *   JSON-metadata updates are not safe against concurrent writes)
 * - Custom column names
 * - Custom table names
 * - Flattened metadata schema
 * - JSON/JSONB columns
 * - Audit logging
 *
 * **Required Table Columns (default schema):**
 * - `id`: TEXT PRIMARY KEY
 * - `key_hash`: TEXT (or `keyHash` in camelCase)
 * - `metadata`: JSONB (PostgreSQL) or TEXT (others)
 *
 * @example
 * ```typescript
 * // PostgreSQL with default schema
 * import { createKyselyStore } from 'keypal/kysely';
 * import { Kysely, PostgresDialect } from 'kysely';
 * import { Pool } from 'pg';
 *
 * const db = new Kysely({ dialect: new PostgresDialect({ pool: new Pool(...) }) });
 * const store = createKyselyStore({ db, table: 'apikey', provider: 'pg' });
 *
 * // MySQL with custom column names
 * const store = createKyselyStore({
 *   db,
 *   table: 'api_keys',
 *   provider: 'mysql',
 *   schema: {
 *     apiKeyColumns: {
 *       id: 'key_id',
 *       keyHash: 'key_hash',
 *       metadata: 'key_metadata'
 *     }
 *   }
 * });
 *
 * // SQLite with flattened metadata
 * const store = createKyselyStore({
 *   db,
 *   table: 'apikey',
 *   provider: 'sqlite',
 *   schema: {
 *     flattenMetadata: true,
 *     apiKeyColumns: {
 *       metadataColumns: {
 *         ownerId: 'owner_id',
 *         name: 'key_name',
 *         scopes: 'key_scopes'
 *       }
 *     }
 *   }
 * });
 * ```
 */
export function createKyselyStore(options: KyselyAdapterConfig): Storage {
	const { db, table, auditLogTable } = options;
	const provider = options.provider ?? detectProvider(db);

	return createAdapterFactory({
		adapterName: "Kysely Query Builder",
		supportsJSON: provider === "pg",
		debugLogs: options.debugLogs,
		schema: options.schema,
		adapter: (context) => {
			const { transformApiKeyInput, transformApiKeyOutput } = context;

			return {
				async save(record: ApiKeyRecord): Promise<void> {
					const row = transformApiKeyInput(record);
					await db.insertInto(table).values(row).execute();
				},

				async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
					const keyHashCol = context.getColumnName("apikey", "keyHash");
					const result = await db
						.selectFrom(table)
						.selectAll()
						.where(keyHashCol, "=", keyHash)
						.limit(1)
						.executeTakeFirst();

					return result ? transformApiKeyOutput(result) : null;
				},

				async findById(id: string): Promise<ApiKeyRecord | null> {
					const idCol = context.getColumnName("apikey", "id");
					const result = await db
						.selectFrom(table)
						.selectAll()
						.where(idCol, "=", id)
						.limit(1)
						.executeTakeFirst();

					return result ? transformApiKeyOutput(result) : null;
				},

				async findByOwner(ownerId: string): Promise<ApiKeyRecord[]> {
					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						const results = await db
							.selectFrom(table)
							.selectAll()
							.where(ownerCol, "=", ownerId)
							.execute();
						return results.map(transformApiKeyOutput);
					}

					if (provider === "pg") {
						const metadataCol = context.getColumnName("apikey", "metadata");
						const results = await db
							.selectFrom(table)
							.selectAll()
							.where(
								sql<boolean>`${sql.ref(metadataCol)} @> ${JSON.stringify({ ownerId })}`
							)
							.execute();
						return results.map(transformApiKeyOutput);
					}

					// For other databases, fetch all and filter
					const results = await db.selectFrom(table).selectAll().execute();
					return results
						.map(transformApiKeyOutput)
						.filter((record) => record.ownerId === ownerId);
				},

				async findByTags(
					tags: string[],
					ownerId?: string
				): Promise<ApiKeyRecord[]> {
					if (tags.length === 0) {
						return [];
					}

					const lowercasedTags = tags.map((t) => t.toLowerCase());

					if (context.schema.flattenMetadata) {
						let query = db.selectFrom(table).selectAll();

						if (ownerId !== undefined) {
							const ownerCol = context.getColumnName("apikey", "ownerId");
							query = query.where(ownerCol, "=", ownerId);
						}

						const results = await query.execute();
						return results.map(transformApiKeyOutput).filter((record) => {
							const recordTags = record.tags || [];
							return lowercasedTags.some((tag) => recordTags.includes(tag));
						});
					}

					if (provider === "pg") {
						const metadataCol = context.getColumnName("apikey", "metadata");
						let query = db.selectFrom(table).selectAll();

						const tagConditions = lowercasedTags.map(
							(tag) =>
								sql<boolean>`${sql.ref(metadataCol)} @> ${JSON.stringify({ tags: [tag] })}`
						);

						// biome-ignore lint/suspicious/noExplicitAny: Kysely or types are complex
						query = query.where(({ or }: any) => or(tagConditions));

						if (ownerId !== undefined) {
							query = query.where(
								sql<boolean>`${sql.ref(metadataCol)} @> ${JSON.stringify({ ownerId })}`
							);
						}

						const results = await query.execute();
						return results.map(transformApiKeyOutput);
					}

					// For other databases, fetch all and filter
					const results = await db.selectFrom(table).selectAll().execute();
					return results.map(transformApiKeyOutput).filter((record) => {
						const recordTags = record.tags || [];
						const hasTag = lowercasedTags.some((tag) =>
							recordTags.includes(tag)
						);
						const matchesOwner =
							ownerId === undefined || record.ownerId === ownerId;
						return hasTag && matchesOwner;
					});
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
						let merged = sql`${sql.ref(metadataCol)}::jsonb`;
						for (const key of remove) {
							merged = sql`${merged} - ${key}::text`;
						}
						const result = await db
							.updateTable(table)
							.set({
								[metadataCol]: sql`${merged} || ${JSON.stringify(set)}::jsonb`,
							})
							.where(idCol, "=", id)
							.executeTakeFirst();
						if (Number(result.numUpdatedRows) === 0) {
							throw new Error(`API key with id ${id} not found`);
						}
						return;
					}

					const existing = await this.findById(id);
					if (!existing) {
						throw new Error(`API key with id ${id} not found`);
					}

					if (
						(provider === "mysql" || provider === "sqlite") &&
						!context.schema.flattenMetadata
					) {
						// json_set/json_remove change only the given fields in one
						// statement, so a concurrent update can't be overwritten.
						const metadataCol = context.getColumnName("apikey", "metadata");
						const { set, remove } = context.metadataPatch(fields);
						const asJson = (value: unknown) =>
							provider === "mysql"
								? sql`JSON_EXTRACT(${JSON.stringify(value)}, '$')`
								: sql`json(${JSON.stringify(value)})`;
						let merged = sql`${sql.ref(metadataCol)}`;
						if (remove.length > 0) {
							merged = sql`json_remove(${merged}, ${sql.join(remove.map((key) => `$.${key}`))})`;
						}
						const changes = Object.entries(set);
						if (changes.length > 0) {
							merged = sql`json_set(${merged}, ${sql.join(
								changes.map(
									([key, value]) => sql`${`$.${key}`}, ${asJson(value)}`
								)
							)})`;
						}
						await db
							.updateTable(table)
							.set({ [metadataCol]: merged })
							.where(idCol, "=", id)
							.execute();
						return;
					}

					await db
						.updateTable(table)
						.set(context.transformApiKeyUpdate(existing, fields))
						.where(idCol, "=", id)
						.execute();
				},

				async delete(id: string): Promise<void> {
					const idCol = context.getColumnName("apikey", "id");
					await db.deleteFrom(table).where(idCol, "=", id).execute();
				},

				async deleteByOwner(ownerId: string): Promise<void> {
					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						await db.deleteFrom(table).where(ownerCol, "=", ownerId).execute();
					} else if (provider === "pg") {
						const metadataCol = context.getColumnName("apikey", "metadata");
						await db
							.deleteFrom(table)
							.where(
								sql<boolean>`${sql.ref(metadataCol)} @> ${JSON.stringify({ ownerId })}`
							)
							.execute();
					} else {
						const records = await this.findByOwner(ownerId);
						const idCol = context.getColumnName("apikey", "id");
						if (records.length > 0) {
							await db
								.deleteFrom(table)
								.where(
									idCol,
									"in",
									records.map((r) => r.id)
								)
								.execute();
						}
					}
				},

				...(auditLogTable && {
					async saveLog(log: AuditLog): Promise<void> {
						const row = context.transformAuditLogInput(log);
						await db.insertInto(auditLogTable).values(row).execute();
					},

					async findLogs(query: AuditLogQuery): Promise<AuditLog[]> {
						let select = db.selectFrom(auditLogTable).selectAll();
						for (const { column, operator, value } of context.auditLogFilters(
							query
						)) {
							select = select.where(column, operator, value);
						}
						const rows = await select
							.orderBy(context.getColumnName("auditlog", "timestamp"), "desc")
							.offset(query.offset ?? 0)
							.limit(query.limit ?? DEFAULT_QUERY_LIMIT)
							.execute();
						return rows.map(context.transformAuditLogOutput);
					},

					async countLogs(query: AuditLogQuery): Promise<number> {
						let select = db
							.selectFrom(auditLogTable)
							.select(({ fn }) => fn.countAll().as("count"));
						for (const { column, operator, value } of context.auditLogFilters(
							query
						)) {
							select = select.where(column, operator, value);
						}
						const result = await select.executeTakeFirst();
						return Number(result?.count ?? 0);
					},

					async deleteLogs(query: AuditLogQuery): Promise<number> {
						const filters = context.auditLogFilters(query);
						if (filters.length === 0) {
							return 0;
						}
						let remove = db.deleteFrom(auditLogTable);
						for (const { column, operator, value } of filters) {
							remove = remove.where(column, operator, value);
						}
						const result = await remove.executeTakeFirst();
						return Number(result.numDeletedRows ?? 0);
					},

					async getLogStats(ownerId: string): Promise<AuditLogStats> {
						const col = context.getColumnName("auditlog", "ownerId");
						const results = await db
							.selectFrom(auditLogTable)
							.selectAll()
							.where(col, "=", ownerId)
							.execute();

						const logs = results.map((row: Record<string, unknown>) =>
							context.transformAuditLogOutput(row)
						);

						return calculateLogStats(logs);
					},
				}),
			};
		},
	});
}

/**
 * Storage adapter class for Kysely Query Builder
 *
 * @example
 * ```typescript
 * const store = new KyselyStore({ db, table: 'apikey', provider: 'pg' });
 * ```
 */
export class KyselyStore extends AdapterStore {
	constructor(options: KyselyAdapterConfig) {
		super(createKyselyStore(options));
	}
}
