import { customAlphabet } from "nanoid";

const defaultAlphabet =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const defaultLength = 32;
// Cache the default generator to avoid recreation
const defaultGenerator = customAlphabet(defaultAlphabet, defaultLength);

export type GenerateKeyOptions = {
	prefix?: string;
	length?: number;
	alphabet?: string;
};

/** nanoid's limit on alphabet size. */
const MAX_ALPHABET_LENGTH = 256;

/**
 * Throws for settings that would hang, repeat keys or ignore the length:
 * a length that isn't a positive integer, or an alphabet without at least
 * two distinct characters.
 */
export function assertKeyFormat(
	length: number,
	alphabet: string = defaultAlphabet
): void {
	if (!(Number.isInteger(length) && length > 0)) {
		throw new RangeError(
			`[keypal] key length must be a positive integer, got ${length}`
		);
	}
	if (new Set(alphabet).size < 2 || alphabet.length > MAX_ALPHABET_LENGTH) {
		throw new RangeError(
			`[keypal] key alphabet needs 2 to ${MAX_ALPHABET_LENGTH} characters with at least 2 distinct`
		);
	}
}

export function generateKey(options: GenerateKeyOptions = {}): string {
	const { prefix = "", length = 32, alphabet = defaultAlphabet } = options;
	if (length !== defaultLength || alphabet !== defaultAlphabet) {
		assertKeyFormat(length, alphabet);
	}

	// Use cached generator for default case (most common)
	const key =
		length === defaultLength && alphabet === defaultAlphabet
			? defaultGenerator()
			: customAlphabet(alphabet, length)();

	return prefix ? `${prefix}${key}` : key;
}
