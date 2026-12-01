import type {
	AuditLog,
	AuditLogQuery,
	AuditLogStats,
} from "../types/audit-log-types";

/** Default query limit for paginated results */
export const DEFAULT_QUERY_LIMIT = 100;

/**
 * Calculate statistics from an array of audit logs
 */
export function calculateLogStats(logs: AuditLog[]): AuditLogStats {
	const byAction: Partial<Record<string, number>> = {};
	let lastActivity: string | null = null;

	for (const log of logs) {
		byAction[log.action] = (byAction[log.action] || 0) + 1;
		if (!lastActivity || log.timestamp > lastActivity) {
			lastActivity = log.timestamp;
		}
	}

	return { total: logs.length, byAction, lastActivity };
}

/**
 * A query date in the UTC ISO form keypal stores timestamps in, so range
 * checks compare instants even when the caller sends another offset.
 */
export function toStoredTimestamp(value: string): string {
	const time = Date.parse(value);
	return Number.isNaN(time) ? value : new Date(time).toISOString();
}

/**
 * Whether a query filters anything. Deleting with an empty query is refused
 * (it would wipe every log), the same way in every store.
 */
export function hasAuditLogFilter(query: AuditLogQuery): boolean {
	return (
		query.keyId !== undefined ||
		query.ownerId !== undefined ||
		query.action !== undefined ||
		Boolean(query.startDate || query.endDate)
	);
}

/**
 * Whether a log matches a query. An empty-string id is a real filter (logs
 * of keys without an owner), not "any"; an empty date means no bound.
 */
export function matchesAuditLogQuery(
	log: AuditLog,
	query: AuditLogQuery
): boolean {
	return (
		(query.keyId === undefined || log.keyId === query.keyId) &&
		(query.ownerId === undefined || log.ownerId === query.ownerId) &&
		(query.action === undefined || log.action === query.action) &&
		(!query.startDate ||
			toStoredTimestamp(log.timestamp) >= toStoredTimestamp(query.startDate)) &&
		(!query.endDate ||
			toStoredTimestamp(log.timestamp) <= toStoredTimestamp(query.endDate))
	);
}

/** Tags are case-insensitive: every store writes them lowercase. */
export function withLowercaseTags<T extends { tags?: string[] }>(fields: T): T {
	return fields.tags
		? { ...fields, tags: fields.tags.map((tag) => tag.toLowerCase()) }
		: fields;
}
