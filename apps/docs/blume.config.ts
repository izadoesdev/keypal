import { defineConfig } from "blume";

export default defineConfig({
	title: "keypal",
	description:
		"API keys for your TypeScript app. Create keys, check them on every request, limit what each can do, and revoke them in one call. keypal stores only hashes.",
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
		// Amber is the one accent: links, active states, highlights.
		accent: { light: "oklch(0.55 0.13 65)", dark: "oklch(0.8 0.14 75)" },
		radius: "md",
		fonts: { display: "geist", body: "geist", mono: "geist-mono" },
	},
});
