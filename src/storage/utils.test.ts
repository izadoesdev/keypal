import { describe, expect, it } from "vitest";
import { inTimeZone } from "./store-contract";
import { toStoredTimestamp } from "./utils";

describe("toStoredTimestamp", () => {
	it.each([
		["2024-06-01T10:00:00", "2024-06-01T10:00:00.000Z"],
		["2024-06-01T10:00", "2024-06-01T10:00:00.000Z"],
		["2024-06-01T01:00:00.000+02:00", "2024-05-31T23:00:00.000Z"],
		["2024-06-01T10:00:00Z", "2024-06-01T10:00:00.000Z"],
		["2024-12-31", "2024-12-31T00:00:00.000Z"],
	])(
		"reads %s as %s, whatever the server's time zone",
		async (input, stored) => {
			// Run ahead of and behind UTC, so local-time parsing would show up.
			for (const zone of ["Asia/Tokyo", "America/Los_Angeles"]) {
				expect(await inTimeZone(zone, () => toStoredTimestamp(input))).toBe(
					stored
				);
			}
		}
	);

	it("leaves strings that aren't ISO dates unchanged", () => {
		expect(toStoredTimestamp("1")).toBe("1");
		expect(toStoredTimestamp("yesterday")).toBe("yesterday");
	});
});
