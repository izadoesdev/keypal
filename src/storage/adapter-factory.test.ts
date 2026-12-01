import { describe, expect, it, vi } from "vitest";
import type { ApiKeyRecord } from "../types/api-key-types";
import type { Storage } from "../types/storage-types";
import {
	type AdapterContext,
	AdapterStore,
	createAdapterFactory,
	type SchemaConfig,
} from "./adapter-factory";

const record: ApiKeyRecord = {
	id: "key_1",
	keyHash: "hash_1",
	ownerId: "owner_1",
	scopes: ["read"],
	tags: ["prod"],
	expiresAt: null,
	enabled: true,
};

/** Builds a store over one in-memory row, exposing the rows the factory produces. */
function rowStore(
	supportsJSON: boolean,
	schema?: SchemaConfig,
	debugLogs = false
) {
	const rows: Record<string, unknown>[] = [];
	let context: AdapterContext | undefined;
	const store = createAdapterFactory({
		adapterName: "Test",
		supportsJSON,
		schema,
		debugLogs,
		adapter: (ctx) => {
			context = ctx;
			const notUsed = () => Promise.reject(new Error("not used"));
			return {
				save: (r) => {
					rows.push(ctx.transformApiKeyInput(r));
					return Promise.resolve();
				},
				findById: () =>
					Promise.resolve(rows[0] ? ctx.transformApiKeyOutput(rows[0]) : null),
				findByHash: notUsed,
				// A regular method that reaches a sibling through `this`, so taking it
				// off the store only works if the factory binds it.
				findByOwner(ownerId: string) {
					return this.findById(ownerId).then((found) => (found ? [found] : []));
				},
				findByTags: notUsed,
				findByTag: notUsed,
				update: notUsed,
				delete: notUsed,
				deleteByOwner: notUsed,
			} satisfies Storage;
		},
	});
	return { store, rows, context: () => context as AdapterContext };
}

describe("createAdapterFactory", () => {
	it("round-trips a record through one metadata column stored as text", async () => {
		const { store, rows } = rowStore(false);
		await store.save(record);

		expect(typeof rows[0]?.metadata).toBe("string");
		expect(await store.findById(record.id)).toEqual(record);
	});

	it("round-trips flattened columns with custom names", async () => {
		const { store, rows } = rowStore(false, {
			flattenMetadata: true,
			apiKeyColumns: {
				keyHash: "key_hash",
				metadataColumns: { ownerId: "owner" },
			},
		});
		await store.save(record);

		expect(rows[0]).toMatchObject({
			id: "key_1",
			key_hash: "hash_1",
			owner: "owner_1",
			scopes: '["read"]',
			enabled: true,
		});
		expect(Object.keys(rows[0] ?? {})).not.toContain("rateLimit");
		// Null columns are left off the record, as before.
		expect(await store.findById(record.id)).toEqual({
			...record,
			expiresAt: undefined,
		});
	});

	it("updates only the changed columns when flattened", () => {
		const { context } = rowStore(true, { flattenMetadata: true });
		expect(context().transformApiKeyUpdate(record, { enabled: false })).toEqual(
			{
				enabled: false,
			}
		);
	});

	it("rewrites the whole metadata column otherwise", () => {
		const { context } = rowStore(false);
		const update = context().transformApiKeyUpdate(record, { name: "renamed" });
		expect(JSON.parse(String(update.metadata))).toMatchObject({
			ownerId: "owner_1",
			name: "renamed",
		});
	});

	it("keeps methods working when taken off the store", async () => {
		const { store } = rowStore(true);
		await store.save(record);
		const { findByOwner } = store;
		expect(await findByOwner(record.id)).toHaveLength(1);
		const { findByOwner: fromClass } = new AdapterStore(store);
		expect(await fromClass(record.id)).toHaveLength(1);
	});

	it("logs ids instead of full records when debugLogs is on", async () => {
		const info = vi.spyOn(console, "info").mockReturnValue(undefined);
		const { store } = rowStore(true, undefined, true);
		await store.save(record);

		expect(info).toHaveBeenCalledWith("[keypal] INFO: [Test] save", {
			id: "key_1",
		});
		expect(JSON.stringify(info.mock.calls)).not.toContain("hash_1");
		info.mockRestore();
	});

	it("logs each call and its result when debugLogs is on", async () => {
		const info = vi.spyOn(console, "info").mockReturnValue(undefined);
		const { store } = rowStore(true, undefined, true);

		expect(await store.findById("key_1")).toBeNull();
		expect(info).toHaveBeenCalledWith(
			"[keypal] INFO: [Test] findById",
			"key_1"
		);
		expect(info).toHaveBeenCalledWith(
			"[keypal] INFO: [Test] findById returned",
			null
		);
		info.mockRestore();
	});
});

describe("createAdapterFactory with 0/1 boolean columns", () => {
	const SHA256_HEX_PAIRS = 32;
	const KEY_HASH = "ab".repeat(SHA256_HEX_PAIRS);
	it("reads a disabled key stored as 0 back as disabled", async () => {
		const { store, rows } = rowStore(false, { flattenMetadata: true });
		await store.save({ ...record, enabled: false });
		const row = rows[0];
		if (row) {
			row.enabled = 0; // what SQLite returns for false
		}
		expect((await store.findById(record.id))?.enabled).toBe(false);
	});

	it("keeps key hashes out of debug logs", async () => {
		const info = vi.spyOn(console, "info").mockReturnValue(undefined);
		const { store } = rowStore(true, undefined, true);
		await expect(store.findByHash(KEY_HASH)).rejects.toThrow("not used");
		expect(JSON.stringify(info.mock.calls)).not.toContain(KEY_HASH);
		info.mockRestore();
	});
});

describe("createAdapterFactory audit timestamps", () => {
	it("stores audit timestamps in UTC so text ranges compare instants", () => {
		const { context } = rowStore(true);
		const row = context().transformAuditLogInput({
			id: "log_1",
			action: "created",
			keyId: "key_1",
			ownerId: "owner_1",
			timestamp: "2024-06-01T07:30:00.000-02:00",
		});
		expect(row.timestamp).toBe("2024-06-01T09:30:00.000Z");
	});
});
