import type { ApiKeyMutableFields, ApiKeyRecord } from "../types/api-key-types";
import type {
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";
import {
	AdapterStore,
	createAdapterFactory,
	type SchemaConfig,
} from "./adapter-factory";
import { calculateLogStats, DEFAULT_QUERY_LIMIT } from "./utils";

/**
 * Generic Prisma Client interface
 * Supports any Prisma Client instance
 */
const PRISMA_RANGE = { ">=": "gte", "<=": "lte" } as const;

const MAX_UPDATE_ATTEMPTS = 5;

export type PrismaClientLike = {
	// biome-ignore lint/suspicious/noExplicitAny: Support any Prisma model
	[key: string]: any;
	$transaction?: <R>(fn: (tx: PrismaClientLike) => Promise<R>) => Promise<R>;
};

/**
 * Configuration for Prisma adapter
 */
export type PrismaAdapterConfig = {
	/**
	 * The Prisma Client instance
	 */
	prisma: PrismaClientLike;

	/**
	 * Name of the Prisma model for API keys
	 * (e.g., 'apiKey' for model ApiKey)
	 */
	model: string;

	/**
	 * Schema configuration for custom column names and flattened metadata
	 */
	schema?: SchemaConfig;

	/**
	 * Optional model name for audit logs
	 */
	auditLogModel?: string;

	/**
	 * Enable debug logging
	 * @default false
	 */
	debugLogs?: boolean;
};

/**
 * Create a Prisma storage adapter for API keys
 *
 * **Supports:**
 * - PostgreSQL (the owner and tag queries use JSON path and array filters
 *   that Prisma only offers there; the tests run on PostgreSQL)
 * - Custom column names
 * - Custom model names
 * - Flattened metadata schema
 * - JSON columns
 * - Audit logging
 *
 * **Required Model Fields (default schema):**
 * - `id`: String @id
 * - `keyHash`: String @unique
 * - `metadata`: Json
 *
 * @example
 * ```typescript
 * // Default schema
 * import { PrismaClient } from '@prisma/client';
 * import { createPrismaStore } from 'keypal/prisma';
 *
 * const prisma = new PrismaClient();
 * const store = createPrismaStore({ prisma, model: 'apiKey' });
 *
 * // With custom field names
 * const store = createPrismaStore({
 *   prisma,
 *   model: 'apiKey',
 *   schema: {
 *     apiKeyColumns: {
 *       id: 'keyId',
 *       keyHash: 'hash',
 *       metadata: 'data'
 *     }
 *   }
 * });
 *
 * // With flattened metadata
 * const store = createPrismaStore({
 *   prisma,
 *   model: 'apiKey',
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
 *
 * **Example Prisma Schema:**
 * ```prisma
 * model ApiKey {
 *   id       String @id @default(cuid())
 *   keyHash  String @unique
 *   metadata Json
 *
 *   @@index([keyHash])
 *   @@map("api_keys")
 * }
 * ```
 */
export function createPrismaStore(options: PrismaAdapterConfig): Storage {
	const { prisma, auditLogModel } = options;
	const model = prisma[options.model];
	let compareAndSet = true;

	if (!model) {
		throw new Error(
			`[Prisma Store] Model "${options.model}" not found in Prisma client. ` +
				"Make sure the model name matches your schema (camelCase)."
		);
	}

	return createAdapterFactory({
		adapterName: "Prisma ORM",
		supportsJSON: true,
		debugLogs: options.debugLogs,
		schema: options.schema,
		adapter: (context) => {
			const { transformApiKeyInput, transformApiKeyOutput } = context;
			const logWhere = (query: AuditLogQuery) => {
				const where: Record<string, unknown> = {};
				for (const { column, operator, value } of context.auditLogFilters(
					query
				)) {
					const current = where[column];
					where[column] =
						operator === "="
							? value
							: {
									...(typeof current === "object" ? current : {}),
									[PRISMA_RANGE[operator]]: value,
								};
				}
				return where;
			};

			return {
				async save(record: ApiKeyRecord): Promise<void> {
					const row = transformApiKeyInput(record);
					await model.create({ data: row });
				},

				async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
					const keyHashCol = context.getColumnName("apikey", "keyHash");
					const row = await model.findUnique({
						where: { [keyHashCol]: keyHash },
					});

					return row ? transformApiKeyOutput(row) : null;
				},

				async findById(id: string): Promise<ApiKeyRecord | null> {
					const idCol = context.getColumnName("apikey", "id");
					const row = await model.findUnique({
						where: { [idCol]: id },
					});

					return row ? transformApiKeyOutput(row) : null;
				},

				async findByOwner(ownerId: string): Promise<ApiKeyRecord[]> {
					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						const rows = await model.findMany({
							where: { [ownerCol]: ownerId },
						});
						return rows.map(transformApiKeyOutput);
					}

					const metadataCol = context.getColumnName("apikey", "metadata");
					const rows = await model.findMany({
						where: {
							[metadataCol]: {
								path: ["ownerId"],
								equals: ownerId,
							},
						},
					});

					return rows.map(transformApiKeyOutput);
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
						const tagsCol = context.getColumnName("apikey", "tags");
						const where: Record<string, unknown> = {
							OR: lowercasedTags.map((tag) => ({
								[tagsCol]: { has: tag },
							})),
						};

						if (ownerId !== undefined) {
							const ownerCol = context.getColumnName("apikey", "ownerId");
							where.AND = { [ownerCol]: ownerId };
						}

						const rows = await model.findMany({ where });
						return rows.map(transformApiKeyOutput);
					}

					const metadataCol = context.getColumnName("apikey", "metadata");
					const where: Record<string, unknown> = {
						OR: lowercasedTags.map((tag) => ({
							[metadataCol]: {
								path: ["tags"],
								array_contains: [tag],
							},
						})),
					};

					if (ownerId !== undefined) {
						where.AND = {
							[metadataCol]: {
								path: ["ownerId"],
								equals: ownerId,
							},
						};
					}

					const rows = await model.findMany({ where });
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
					const metadataCol = context.getColumnName("apikey", "metadata");
					// Compare-and-set on the stored JSON, so a write based on a stale
					// read (e.g. a usage update racing a revoke) can't overwrite it.
					for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt++) {
						const row = await model.findUnique({ where: { [idCol]: id } });
						if (!row) {
							throw new Error(`API key with id ${id} not found`);
						}
						const data = context.transformApiKeyUpdate(
							transformApiKeyOutput(row),
							fields
						);
						if (context.schema.flattenMetadata || !compareAndSet) {
							await model.update({ where: { [idCol]: id }, data });
							return;
						}
						try {
							const { count: written } = await model.updateMany({
								where: {
									[idCol]: id,
									[metadataCol]: { equals: row[metadataCol] },
								},
								data,
							});
							if (written > 0) {
								return;
							}
						} catch (error) {
							// Databases without JSON filters fall back to a plain update.
							if (
								!(
									error instanceof Error &&
									error.name === "PrismaClientValidationError"
								)
							) {
								throw error;
							}
							compareAndSet = false;
						}
					}
					throw new Error(
						`API key ${id} kept changing during update; try again`
					);
				},

				async delete(id: string): Promise<void> {
					try {
						const idCol = context.getColumnName("apikey", "id");
						await model.delete({
							where: { [idCol]: id },
						});
					} catch (error) {
						// Prisma throws P2025 when record doesn't exist, make delete idempotent
						// biome-ignore lint/suspicious/noExplicitAny: Prisma error has code property
						if ((error as any)?.code !== "P2025") {
							throw error;
						}
					}
				},

				async deleteByOwner(ownerId: string): Promise<void> {
					if (context.schema.flattenMetadata) {
						const ownerCol = context.getColumnName("apikey", "ownerId");
						await model.deleteMany({
							where: { [ownerCol]: ownerId },
						});
					} else {
						const records = await this.findByOwner(ownerId);
						const idCol = context.getColumnName("apikey", "id");
						await model.deleteMany({
							where: {
								[idCol]: {
									in: records.map((r) => r.id),
								},
							},
						});
					}
				},

				...(auditLogModel && {
					async saveLog(log: AuditLog): Promise<void> {
						const auditModel = prisma[auditLogModel];
						if (!auditModel) {
							throw new Error(
								`[Prisma Store] Audit model "${auditLogModel}" not found`
							);
						}
						const row = context.transformAuditLogInput(log);
						await auditModel.create({ data: row });
					},

					async findLogs(query: AuditLogQuery): Promise<AuditLog[]> {
						const rows = await prisma[auditLogModel].findMany({
							where: logWhere(query),
							skip: query.offset ?? 0,
							take: query.limit ?? DEFAULT_QUERY_LIMIT,
							orderBy: {
								[context.getColumnName("auditlog", "timestamp")]: "desc",
							},
						});
						return rows.map(context.transformAuditLogOutput);
					},

					countLogs(query: AuditLogQuery): Promise<number> {
						return prisma[auditLogModel].count({ where: logWhere(query) });
					},

					async deleteLogs(query: AuditLogQuery): Promise<number> {
						const where = logWhere(query);
						if (Object.keys(where).length === 0) {
							return 0;
						}
						const result = await prisma[auditLogModel].deleteMany({ where });
						return result.count;
					},

					async getLogStats(ownerId: string): Promise<AuditLogStats> {
						const auditModel = prisma[auditLogModel];
						const col = context.getColumnName("auditlog", "ownerId");
						const rows = await auditModel.findMany({
							where: { [col]: ownerId },
						});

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

/**
 * Storage adapter class for Prisma ORM
 *
 * @example
 * ```typescript
 * const store = new PrismaStore({ prisma, model: 'apiKey' });
 * ```
 */
export class PrismaStore extends AdapterStore {
	constructor(options: PrismaAdapterConfig) {
		super(createPrismaStore(options));
	}
}
