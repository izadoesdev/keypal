import { describe, expect, it } from "vitest";
import { createKeys } from "../manager";
import { MemoryStore } from "../storage/memory";
import { generateKey } from "./generate";
import { type HashAlgorithm, hashKey } from "./hash";
import { validateKey } from "./validate";

// Hashes produced by the published keypal@0.2.0 package. Stored API keys are
// these hashes, so any change here would invalidate every issued key.
const DBDY_KEY_FORMAT = /^dbdy_[A-Za-z0-9]{48}$/;
const DEFAULT_KEY_FORMAT = /^[A-Za-z0-9]{32}$/;
const CUSTOM_ALPHABET_FORMAT = /^[ab]{8}$/;

const SAMPLE_KEY = "kp_test_AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const DBDY_KEY = "dbdy_Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe";

const VECTORS: {
	key: string;
	algorithm: HashAlgorithm;
	salt: string;
	hash: string;
}[] = [
	{
		key: SAMPLE_KEY,
		algorithm: "sha256",
		salt: "",
		hash: "e4c3dfaf3763d2be774a79679ac07ef2538512a97f02ef98b97f714a952ecc58",
	},
	{
		key: SAMPLE_KEY,
		algorithm: "sha256",
		salt: "pepper",
		hash: "8a5d56f60f0d839985bdb4bd9184ee90d9c27b7f407e72c21aaf505a61272b0c",
	},
	{
		key: SAMPLE_KEY,
		algorithm: "sha512",
		salt: "",
		hash: "74760a8ba079c1556ba681521775d9cac9de8b39dcaa2b3e5c36b12d3383ce2c775f9c86314bdc5a0e82b0d3a7d72cdaf516ce63d3d5a00b0596aa0d4f1e6427",
	},
	{
		key: SAMPLE_KEY,
		algorithm: "sha512",
		salt: "pepper",
		hash: "bc113680b7401c77764ed010d4243d5a5e416900762d2a7e6789085101bb52aa21e75bacb8aa58f77b4493414fcc111979dafe9a5c9df54ba10018d915d495fb",
	},
	{
		key: DBDY_KEY,
		algorithm: "sha256",
		salt: "",
		hash: "3698028e131511bb824d94289f12840659afacee48502d7b2aa5ad404b850abd",
	},
	{
		key: DBDY_KEY,
		algorithm: "sha256",
		salt: "pepper",
		hash: "58bc03d8ce8f633ee424eb473bb96a0fae28f32b56e3602b403e5f3159cc8c3f",
	},
	{
		key: DBDY_KEY,
		algorithm: "sha512",
		salt: "",
		hash: "e4496cb7380920a4e5b80e5d553f91aa2376edba11fa773fcc47cd89ec8d1588c2559a241ba005b0ab65299556b64808dc3a3f27df94810f9d370802e5f3b8e8",
	},
	{
		key: DBDY_KEY,
		algorithm: "sha512",
		salt: "pepper",
		hash: "1b32659c26ca342dad86e02ca3299dff9f8b2fcccba46b8237c4118632f1eb9409d07408ae92e4de69348f8ef63bef8287d86038427d9d5522ff7efd279a6614",
	},
	{
		key: "a",
		algorithm: "sha256",
		salt: "pepper",
		hash: "cc63fad7879dce2babd78ba3d1f181609d818fc35a8a3904b953c9aba0bd115a",
	},
	{
		key: "",
		algorithm: "sha256",
		salt: "",
		hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
	},
	{
		key: "",
		algorithm: "sha512",
		salt: "pepper",
		hash: "3fe4dc30d8842421cb1f5b1bfa63b825cedd8bd4543a922d281d66ea8050d26ff98f086884246e509b5ed0eaeab2bf2f51ca3d673b1c16182c3e53d8ebd03636",
	},
];

// createKeys pre-hashes config.salt with sha256 before using it.
const MANAGER_SALTED_HASH =
	"cd92096803bf8f380395f170394c7b692ebc6a7815c926c50e97b435dbfdb9dd";

describe("keypal@0.2.0 compatibility", () => {
	it.each(VECTORS)(
		"hashKey($key, $algorithm, salt=$salt) matches 0.2.0",
		({ key, algorithm, salt, hash }) => {
			expect(hashKey(key, { algorithm, salt })).toBe(hash);
			expect(validateKey(key, hash, { algorithm, salt })).toBe(true);
		}
	);

	it("createKeys hashes match 0.2.0 with and without a configured salt", () => {
		expect(createKeys({ prefix: "dbdy_" }).hashKey(DBDY_KEY)).toBe(
			VECTORS[4]?.hash
		);
		expect(
			createKeys({
				prefix: "dbdy_",
				salt: "server-secret",
				algorithm: "sha256",
			}).hashKey(DBDY_KEY)
		).toBe(MANAGER_SALTED_HASH);
	});

	it("verifies a key whose stored hash was written by 0.2.0", async () => {
		const storage = new MemoryStore();
		const keys = createKeys({ prefix: "dbdy_", length: 48, storage });
		await storage.save({
			id: "legacy",
			keyHash: VECTORS[4]?.hash ?? "",
			ownerId: "owner",
			scopes: ["read"],
			expiresAt: null,
			createdAt: "2025-01-01T00:00:00.000Z",
			enabled: true,
			revokedAt: null,
			rotatedTo: null,
		});

		const result = await keys.verify(DBDY_KEY);
		expect(result.valid).toBe(true);
		expect(result.record?.id).toBe("legacy");
	});

	it("keeps the 0.2.0 key format: prefix + length chars from the alphabet", () => {
		expect(generateKey({ prefix: "dbdy_", length: 48 })).toMatch(
			DBDY_KEY_FORMAT
		);
		expect(generateKey()).toMatch(DEFAULT_KEY_FORMAT);
		expect(generateKey({ length: 8, alphabet: "ab" })).toMatch(
			CUSTOM_ALPHABET_FORMAT
		);
	});
});
