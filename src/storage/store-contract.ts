import type { ApiKeyRecord } from "../types/api-key-types";
import type { AuditLog } from "../types/audit-log-types";
import type { Storage } from "../types/storage-types";

/** Runs `run` with the process in another time zone, then restores it. */
export async function inTimeZone<T>(
	zone: string,
	run: () => T
): Promise<Awaited<T>> {
	const previous = process.env.TZ;
	process.env.TZ = zone;
	try {
		return await run();
	} finally {
		// Assigning undefined would store the string "undefined".
		Reflect.deleteProperty(process.env, "TZ");
		if (previous !== undefined) {
			process.env.TZ = previous;
		}
	}
}

/** What every store must report from `runAuditLogQueries`. */
export const EXPECTED_AUDIT_LOG_RESULTS = {
	recentNewestFirst: ["revoked", "new", "mid"],
	createdPageNewestFirst: ["new", "mid"],
	deletedWithEmptyQuery: 0,
	// 01:00 at +02:00 is 23:00 UTC the day before, so "mid" is past the cutoff.
	countBeforeOffsetCutoff: 1,
	// "2024-06-01T00:00:00" is midnight UTC, so "mid" is inside the range even
	// when the server's local time is ahead of UTC.
	countZonelessCutoffInTokyo: 2,
	deletedOwnerless: 1,
	countUntilEnd: 2,
	deletedUntilEnd: 2,
	remaining: ["revoked", "new"],
};

/**
 * Exercises the audit-log behavior every store must share: date ranges
 * compared as instants, newest-first order, ownerless logs as their own
 * owner, and retention deletes that keep logs outside the range.
 */
export async function runAuditLogQueries(store: Storage) {
	const ownerId = `retention_${Date.now()}`;
	const log = (
		name: string,
		timestamp: string,
		owner = ownerId,
		action: AuditLog["action"] = "created"
	): AuditLog => ({
		id: `${ownerId}_${name}`,
		action,
		keyId: `${ownerId}_key`,
		ownerId: owner,
		timestamp,
	});
	for (const entry of [
		log("old", "2024-01-01T00:00:00.000Z"),
		log("mid", "2024-06-01T00:00:00.000Z"),
		log("new", "2025-01-01T00:00:00.000Z"),
		log("ownerless", "2024-01-01T00:00:00.000Z", ""),
		log("revoked", "2025-06-01T00:00:00.000Z", ownerId, "revoked"),
	]) {
		await store.saveLog?.(entry);
	}

	const shortName = (entry: AuditLog) => entry.id.slice(ownerId.length + 1);
	const endDate = "2024-12-31";
	const recent = await store.findLogs?.({ ownerId, startDate: "2024-03-01" });
	// Two filters with a page size: the newest log is "revoked", so paging
	// before filtering would return too few.
	const createdPage = await store.findLogs?.({
		ownerId,
		action: "created",
		limit: 2,
	});
	const deletedWithEmptyQuery = await store.deleteLogs?.({});
	const countBeforeOffsetCutoff = await store.countLogs?.({
		ownerId,
		endDate: "2024-06-01T01:00:00.000+02:00",
	});
	const countZonelessCutoffInTokyo = await inTimeZone("Asia/Tokyo", () =>
		store.countLogs?.({ ownerId, endDate: "2024-06-01T00:00:00" })
	);
	const deletedOwnerless = await store.deleteLogs?.({ ownerId: "", endDate });
	const countUntilEnd = await store.countLogs?.({ ownerId, endDate });
	const deletedUntilEnd = await store.deleteLogs?.({ ownerId, endDate });
	const remaining = await store.findLogs?.({ ownerId });

	return {
		recentNewestFirst: recent?.map(shortName),
		createdPageNewestFirst: createdPage?.map(shortName),
		deletedWithEmptyQuery,
		countBeforeOffsetCutoff,
		countZonelessCutoffInTokyo,
		deletedOwnerless,
		countUntilEnd,
		deletedUntilEnd,
		remaining: remaining?.map(shortName),
	};
}

/** What every store must report from `runUpdateChecks`. */
export const EXPECTED_UPDATE_RESULTS = {
	keptOtherFields: { name: "Original", scopes: ["read"], tags: ["prod"] },
	lastUsedAt: "2025-01-02T03:04:05.000Z",
	revokeSurvivesUsageWrite: true,
	clearedName: undefined,
	missingKeyError: true,
	ownerMove: { underNewOwner: true, underOldOwner: false },
	foundByLowercaseTag: true,
};

/**
 * Exercises the update behavior every store must share: partial updates keep
 * other fields, a usage write never undoes a revoke, an explicit undefined
 * clears a field, and updating a missing key fails.
 */
export async function runUpdateChecks(store: Storage) {
	const suffix = crypto.randomUUID();
	const record: ApiKeyRecord = {
		id: `update_${suffix}`,
		keyHash: `hash_${suffix}`,
		ownerId: `owner_${suffix}`,
		name: "Original",
		scopes: ["read"],
		tags: ["prod"],
		expiresAt: null,
		enabled: true,
		revokedAt: null,
	};
	await store.save(record);

	await store.update(record.id, {
		lastUsedAt: EXPECTED_UPDATE_RESULTS.lastUsedAt,
	});
	const afterUsage = await store.findById(record.id);

	await store.update(record.id, { revokedAt: "2025-02-01T00:00:00.000Z" });
	await store.update(record.id, { lastUsedAt: "2025-02-02T00:00:00.000Z" });
	const afterRevoke = await store.findById(record.id);

	await store.update(record.id, { name: undefined });
	const afterClear = await store.findById(record.id);

	const newOwner = `new_owner_${suffix}`;
	await store.update(record.id, {
		ownerId: newOwner,
		tags: ["Prod", "Billing"],
	});
	const underNewOwner = (await store.findByOwner(newOwner)).some(
		(found) => found.id === record.id
	);
	const underOldOwner = (await store.findByOwner(record.ownerId)).some(
		(found) => found.id === record.id
	);
	const foundByLowercaseTag = (await store.findByTag("billing")).some(
		(found) => found.id === record.id
	);

	const missingKeyError = await store
		.update(`missing_${suffix}`, { name: "x" })
		.then(() => false)
		.catch((error: Error) => error.message.includes("not found"));

	return {
		keptOtherFields: {
			name: afterUsage?.name,
			scopes: afterUsage?.scopes,
			tags: afterUsage?.tags,
		},
		lastUsedAt: afterUsage?.lastUsedAt,
		revokeSurvivesUsageWrite:
			afterRevoke?.revokedAt === "2025-02-01T00:00:00.000Z",
		clearedName: afterClear?.name,
		missingKeyError,
		ownerMove: { underNewOwner, underOldOwner },
		foundByLowercaseTag,
	};
}
