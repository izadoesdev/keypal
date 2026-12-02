import { defineConfig } from "blume";
import { filesystem, githubReleases } from "blume/sources";

export default defineConfig({
	title: "keypal",
	description:
		"API key authentication for TypeScript. Issue keys, verify them on every request, scope and revoke them, storing only key hashes in the database you run.",
	logo: { image: "/logo.svg", text: "keypal", href: "/" },
	// Every docs page lives under /docs; the landing page at / is pages/index.astro.
	basePath: "/docs",
	content: {
		sources: [
			filesystem({ root: "docs" }),
			// Release notes on GitHub are the changelog, at /changelog.
			githubReleases({ owner: "izadoesdev", repo: "keypal", prefix: "changelog" }),
		],
	},
	changelog: {
		title: "Changelog",
		description: "Every keypal release with its notes, generated straight from the GitHub releases of izadoesdev/keypal, newest first, with links to each version.",
	},
	deployment: { site: "https://keypal.dev" },
	seo: {
		// Tells search engines and AI answers that the home page documents a free,
		// MIT-licensed developer library, and where its package and source live.
		software: {
			applicationCategory: "DeveloperApplication",
			license: "MIT",
			operatingSystem: "Node.js, Bun",
			price: 0,
			sameAs: ["https://www.npmjs.com/package/keypal", "https://github.com/izadoesdev/keypal"],
		},
	},
	github: { owner: "izadoesdev", repo: "keypal", dir: "apps/docs" },
	navigation: {
		actions: [
			{ label: "Docs", href: "/" },
			{ label: "API", href: "/api-reference/create-keys" },
			{ label: "GitHub", href: "https://github.com/izadoesdev/keypal" },
		],
		cta: { label: "Get started", href: "/getting-started/quick-start" },
	},
	theme: {
		// Monochrome, like the landing page: ink on paper, white on black.
		accent: { light: "oklch(0.2 0 0)", dark: "oklch(0.97 0 0)" },
		radius: "none",
		mode: "dark",
		fonts: { display: "geist", body: "geist", mono: "geist-mono" },
	},
});
