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

/** 3045 → "3k", 18900000 → "18.9M". */
export function formatCount(n: number): string {
	const units: [number, string][] = [[1e6, "M"], [1e3, "k"]];
	for (const [size, suffix] of units) {
		if (n >= size) {
			return `${(n / size).toFixed(1).replace(/\.0$/, "")}${suffix}`;
		}
	}
	return String(n);
}

export const formatStars = formatCount;
