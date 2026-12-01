import { describe, expect, it } from "vitest";
import { getExpirationTime, getKeyStatus, isExpired } from "./expiration";

const EXPIRATION_TIME_BUFFER = 5;

describe("expiration", () => {
	describe("isExpired", () => {
		it("should return false for null expiration", () => {
			expect(isExpired(null)).toBe(false);
		});

		it("should return false for undefined expiration", () => {
			expect(isExpired(undefined)).toBe(false);
		});

		it("should return false for future date", () => {
			const future = new Date();
			future.setFullYear(future.getFullYear() + 1);
			expect(isExpired(future.toISOString())).toBe(false);
		});

		it("should return true for past date", () => {
			const past = new Date();
			past.setFullYear(past.getFullYear() - 1);
			expect(isExpired(past.toISOString())).toBe(true);
		});

		it("should return true for current time", () => {
			const now = new Date();
			now.setSeconds(now.getSeconds() - 1);
			expect(isExpired(now.toISOString())).toBe(true);
		});

		it("treats an unparseable expiry as expired", () => {
			expect(isExpired("invalid-date")).toBe(true);
			expect(isExpired(new Date(Number.NaN))).toBe(true);
		});
	});

	describe("getExpirationTime", () => {
		it("should return null for null expiration", () => {
			expect(getExpirationTime(null)).toBeNull();
		});

		it("should return null for undefined expiration", () => {
			expect(getExpirationTime(undefined)).toBeNull();
		});

		it("should return expiration date", () => {
			const future = new Date();
			future.setMinutes(future.getMinutes() + EXPIRATION_TIME_BUFFER);
			const time = getExpirationTime(future.toISOString());
			expect(time).toBeInstanceOf(Date);
			expect(time?.getTime()).toBeGreaterThan(Date.now());
		});
	});
});

describe("getKeyStatus", () => {
	const past = "2020-01-01T00:00:00.000Z";
	const future = "2999-01-01T00:00:00.000Z";

	it("reports active keys", () => {
		expect(getKeyStatus({})).toBe("active");
		expect(getKeyStatus({ enabled: true, expiresAt: future })).toBe("active");
	});

	it("reports the most final state when several apply", () => {
		expect(
			getKeyStatus({ revokedAt: past, expiresAt: past, enabled: false })
		).toBe("revoked");
		expect(getKeyStatus({ expiresAt: past, enabled: false })).toBe("expired");
		expect(getKeyStatus({ enabled: false })).toBe("disabled");
	});

	it("accepts Date values and a fixed clock", () => {
		const expiresAt = new Date("2025-06-01T00:00:00.000Z");
		expect(getKeyStatus({ expiresAt }, expiresAt.getTime() - 1)).toBe("active");
		expect(getKeyStatus({ expiresAt }, expiresAt.getTime())).toBe("expired");
	});
});
