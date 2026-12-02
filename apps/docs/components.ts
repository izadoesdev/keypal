import { defineComponents } from "blume";

// The docs header brand and footer match the landing page.
export default defineComponents({
	layout: {
		Footer: "./components/SiteFooter.astro",
		Logo: "./components/Logo.astro",
	},
});
