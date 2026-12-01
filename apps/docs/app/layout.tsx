import { RootProvider } from "fumadocs-ui/provider/next";
import "./global.css";
import type { Metadata } from "next";
import { Manrope } from "next/font/google";

const manrope = Manrope({
	subsets: ["latin"],
});

export const metadata: Metadata = {
	// Absolute URLs for social preview images.
	metadataBase: new URL("https://keypal-docs-databuddy.unkey.app"),
	title: "keypal - Secure API Key Management",
	description:
		"Secure API key management for TypeScript with cryptographic hashing, expiration, scopes, and pluggable storage adapters.",
};

export default function Layout({ children }: LayoutProps<"/">) {
	return (
		<html className={manrope.className} lang="en" suppressHydrationWarning>
			<body className="flex min-h-screen flex-col">
				<RootProvider>{children}</RootProvider>
			</body>
		</html>
	);
}
