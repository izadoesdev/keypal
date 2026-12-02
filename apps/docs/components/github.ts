// Repository stats read once per build from the public GitHub API. A failed or
// rate-limited request returns null, and the pages simply leave the numbers out.

type Contributor = { login: string; avatar: string; url: string };
export type RepoStats = { stars: number; contributors: Contributor[] };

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
		const [repo, people] = await Promise.all([
			getJson<{ stargazers_count: number }>(API),
			getJson<{ login: string; avatar_url: string; html_url: string; type: string }[]>(
				`${API}/contributors?per_page=${MAX_CONTRIBUTORS}`
			),
		]);
		if (!repo) {
			return null;
		}
		return {
			stars: repo.stargazers_count,
			contributors: (people ?? [])
				.filter((p) => p.type === "User")
				.map((p) => ({ login: p.login, avatar: `${p.avatar_url}&s=64`, url: p.html_url })),
		};
	})();
	return cached;
}

export function formatStars(stars: number): string {
	return stars >= 1000 ? `${(stars / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(stars);
}
