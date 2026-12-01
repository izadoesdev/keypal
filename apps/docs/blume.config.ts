import { defineConfig } from "blume";

export default defineConfig({
	title: "keypal",
	description:
		"API keys for TypeScript. Issue keys, check them on every request, and revoke them everywhere at once. keypal stores only hashes, in the database you already run.",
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
		// Brass, the color of a cut key: the one accent, for links and highlights.
		accent: { light: "oklch(0.5 0.1 70)", dark: "oklch(0.8 0.11 80)" },
		radius: "sm",
		fonts: {
			display: { name: "Instrument Serif", weights: [400] },
			body: "geist",
			mono: "geist-mono",
		},
	},
});
