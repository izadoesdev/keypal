import { defineConfig } from "blume";

export default defineConfig({
	title: "keypal",
	description:
		"API keys for TypeScript: generate, hash, verify, scope, rotate, and revoke them, stored wherever you already keep data.",
	logo: { image: "/logo.svg", text: "keypal", href: "/" },
	// Every docs page lives under /docs; the landing page at / is pages/index.astro.
	basePath: "/docs",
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
		accent: { light: "oklch(0.5 0.12 162)", dark: "oklch(0.8 0.13 162)" },
		radius: "sm",
		fonts: { display: "geist", body: "geist", mono: "geist-mono" },
	},
});
