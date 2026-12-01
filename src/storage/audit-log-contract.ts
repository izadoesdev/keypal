import type { AuditLog } from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";

/** What every store must report from `runAuditLogQueries`. */
export const EXPECTED_AUDIT_LOG_RESULTS = {
	recentNewestFirst: ["new", "mid"],
	countUntilEnd: 2,
	deletedUntilEnd: 2,
	remaining: 1,
};

/**
 * Exercises the audit-log behavior every store must share: date ranges,
 * newest-first order and retention deletes that keep logs outside the range.
 */
export async function runAuditLogQueries(store: Storage) {
	const ownerId = `retention_${Date.now()}`;
	const log = (name: string, timestamp: string): AuditLog => ({
		id: `${ownerId}_${name}`,
		action: "created",
		keyId: `${ownerId}_key`,
		ownerId,
		timestamp,
	});
	for (const entry of [
		log("old", "2024-01-01T00:00:00.000Z"),
		log("mid", "2024-06-01T00:00:00.000Z"),
		log("new", "2025-01-01T00:00:00.000Z"),
	]) {
		await store.saveLog?.(entry);
	}

	const recent = await store.findLogs?.({ ownerId, startDate: "2024-03-01" });
	const endDate = "2024-12-31";
	return {
		recentNewestFirst: recent?.map((entry) =>
			entry.id.slice(ownerId.length + 1)
		),
		countUntilEnd: await store.countLogs?.({ ownerId, endDate }),
		deletedUntilEnd: await store.deleteLogs?.({ ownerId, endDate }),
		remaining: await store.countLogs?.({ ownerId }),
	};
}
