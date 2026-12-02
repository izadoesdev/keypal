import { defineConfig } from "blume";
import { filesystem, githubReleases } from "blume/sources";

export default defineConfig({
	title: "keypal",
	description:
		"API key authentication for TypeScript. Issue keys, check them on every request, scope them, and revoke them everywhere at once, with keys stored in the database you already run.",
	logo: { image: "/logo.svg", text: "keypal", href: "/" },
	// Every docs page lives under /docs; the landing page at / is pages/index.astro.
	basePath: "/docs",
	content: {
		sources: [
			filesystem({ root: "docs" }),
			// Release notes on GitHub are the changelog: /docs/changelog.
			githubReleases({ owner: "izadoesdev", repo: "keypal", prefix: "changelog" }),
		],
	},
	changelog: {
		title: "Changelog",
		description: "Every keypal release, straight from the release notes on GitHub.",
	},
	deployment: { site: "https://keypal.dev" },
	github: { owner: "izadoesdev", repo: "keypal", dir: "apps/docs" },
	navigation: {
		actions: [
			{ label: "Docs", href: "/" },
			{ label: "GitHub", href: "https://github.com/izadoesdev/keypal" },
			{ label: "npm", href: "https://www.npmjs.com/package/keypal" },
		],
	},
	theme: {
		// Monochrome, like the landing page: ink on paper, white on black.
		accent: { light: "oklch(0.2 0 0)", dark: "oklch(0.97 0 0)" },
		radius: "none",
		mode: "dark",
		fonts: { display: "geist", body: "geist", mono: "geist-mono" },
	},
});
