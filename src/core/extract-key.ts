export type KeyExtractionOptions = {
	headerNames?: string[];
	extractBearer?: boolean;
	/**
	 * Prefer the first header whose value starts with this prefix, so an
	 * unrelated `Authorization` header (Basic auth, a session token) does not hide
	 * a key sent in `x-api-key`. Falls back to the first non-empty value.
	 */
	prefix?: string;
};

const DEFAULT_HEADER_NAMES = ["authorization", "x-api-key"];
const BEARER_PREFIX = "bearer ";
const BEARER_PREFIX_LENGTH = 7;

function getHeader(
	headers: Record<string, string | undefined> | Headers,
	name: string
): string | null {
	if (headers instanceof Headers) {
		return headers.get(name);
	}

	const lowerName = name.toLowerCase();
	for (const key in headers) {
		if (key.toLowerCase() === lowerName) {
			return headers[key] ?? null;
		}
	}
	return null;
}

function processHeaderValue(
	value: string,
	extractBearer: boolean,
	prefix?: string
): string | null {
	const trimmed = value.trim();
	if (!trimmed) {
		return null;
	}
	// A configured prefix such as "bearer_" is part of the key, not a scheme.
	if (prefix && trimmed.startsWith(prefix)) {
		return trimmed;
	}

	const lowerValue = trimmed.toLowerCase();

	// Check if it's exactly "bearer" with nothing after
	if (lowerValue === "bearer") {
		return null;
	}

	// Check if it starts with "bearer "
	if (lowerValue.startsWith(BEARER_PREFIX)) {
		if (extractBearer) {
			const token = trimmed.slice(BEARER_PREFIX_LENGTH).trim();
			return token || null;
		}
		return trimmed;
	}

	return trimmed;
}

export function extractKeyFromHeaders(
	headers: Record<string, string | undefined> | Headers,
	options: KeyExtractionOptions = {}
): string | null {
	const {
		headerNames = DEFAULT_HEADER_NAMES,
		extractBearer = true,
		prefix,
	} = options;

	let fallback: string | null = null;
	for (const headerName of headerNames) {
		const value = getHeader(headers, headerName);
		if (!value) {
			continue;
		}

		const processed = processHeaderValue(value, extractBearer, prefix);
		if (!processed) {
			continue;
		}
		if (!prefix || processed.startsWith(prefix)) {
			return processed;
		}
		fallback ??= processed;
	}

	return fallback;
}

export function hasApiKey(
	headers: Record<string, string | undefined> | Headers,
	options: KeyExtractionOptions = {}
): boolean {
	return extractKeyFromHeaders(headers, options) !== null;
}
