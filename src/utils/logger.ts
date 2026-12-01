type Level = "info" | "warn" | "error";

const log =
	(level: Level) =>
	(message: string, ...args: unknown[]): void =>
		// biome-ignore lint/suspicious/noConsole: keypal reports its own failures to the console
		console[level](`[keypal] ${level.toUpperCase()}: ${message}`, ...args);

export const logger = {
	info: log("info"),
	warn: log("warn"),
	error: log("error"),
};
