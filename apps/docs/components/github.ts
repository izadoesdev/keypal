// Repository stats read once per build from the public GitHub API. A failed or
// rate-limited request returns null, and the pages simply leave the numbers out.

type Contributor = { login: string; avatar: string; url: string };
export type RepoStats = { stars: number; weeklyDownloads: number | null; contributors: Contributor[] };

const API = "https://api.github.com/repos/izadoesdev/keypal";
const TIMEOUT_MS = 5000;
const MAX_CONTRIBUTORS = 12;

async function getJson<T>(url: string): Promise<T | null> {
	try {
		const response = await fetch(url, {
			headers: { accept: "application/vnd.github+json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		return response.ok ? ((await response.json()) as T) : null;
	} catch {
		return null;
	}
}

let cached: Promise<RepoStats | null> | undefined;

export function getRepoStats(): Promise<RepoStats | null> {
	cached ??= (async () => {
		const [repo, people, npm] = await Promise.all([
			getJson<{ stargazers_count: number }>(API),
			getJson<{ login: string; avatar_url: string; html_url: string; type: string }[]>(
				`${API}/contributors?per_page=${MAX_CONTRIBUTORS}`
			),
			getJson<{ downloads: number }>("https://api.npmjs.org/downloads/point/last-week/keypal"),
		]);
		if (!repo) {
			return null;
		}
		return {
			stars: repo.stargazers_count,
			weeklyDownloads: npm?.downloads ?? null,
			contributors: (people ?? [])
				.filter((p) => p.type === "User")
				.map((p) => ({ login: p.login, avatar: `${p.avatar_url}&s=64`, url: p.html_url })),
		};
	})();
	return cached;
}

/** 3045 → "3k", 18900000 → "18.9M", 999999 → "1M" (not "1000k"). */
export function formatCount(n: number): string {
	const units: [number, string][] = [
		[1e9, "B"],
		[1e6, "M"],
		[1e3, "k"],
	];
	for (const [index, [size, suffix]] of units.entries()) {
		if (n < size) {
			continue;
		}
		const rounded = Number((n / size).toFixed(1));
		// Rounding can reach the next unit up: 999,950 is "1M", not "1000k".
		const bigger = units[index - 1];
		if (rounded >= 1000 && bigger) {
			return `${Number((n / bigger[0]).toFixed(1))}${bigger[1]}`;
		}
		return `${rounded}${suffix}`;
	}
	return String(n);
}

export const formatStars = formatCount;
