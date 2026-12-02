/**
 * Whether a key's expiry has passed. An expiry that cannot be parsed counts as
 * expired, so a corrupt value never turns into a key that lives forever.
 */
export function isExpired(
	expiresAt: Date | string | null | undefined,
	now: number = Date.now()
): boolean {
	if (!expiresAt) {
		return false;
	}
	const time =
		expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(expiresAt);
	return !(time > now);
}

export function getExpirationTime(
	expiresAt: Date | string | null | undefined
): Date | null {
	if (!expiresAt) return null;
	return expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
}

export type KeyStatus = "active" | "revoked" | "expired" | "disabled";

export type KeyLifecycleFields = {
	enabled?: boolean | null;
	expiresAt?: Date | string | null;
	revokedAt?: Date | string | null;
};

/**
 * The one rule for whether a stored key may be used. Revocation wins over
 * expiry, and expiry over being disabled, so a key reports its most final state.
 */
export function getKeyStatus(
	record: KeyLifecycleFields,
	now: number = Date.now()
): KeyStatus {
	if (record.revokedAt) {
		return "revoked";
	}
	if (isExpired(record.expiresAt, now)) {
		return "expired";
	}
	if (record.enabled === false) {
		return "disabled";
	}
	return "active";
}
