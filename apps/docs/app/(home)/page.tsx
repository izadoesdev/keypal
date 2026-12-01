import Link from "next/link";

export default function HomePage() {
	return (
		<div className="min-h-screen bg-landing-bg">
			{/* Hero Section */}
			<section className="flex min-h-screen items-center justify-center px-4 py-32">
				<div className="w-full max-w-5xl text-center">
					<h1 className="mb-8 font-semibold text-7xl text-landing-text leading-tight">
						keypal
					</h1>
					<p className="mb-6 font-medium text-3xl text-landing-text-muted leading-relaxed">
						Secure API key management for TypeScript
					</p>
					<p className="mx-auto mb-16 max-w-3xl text-landing-text-subtle text-xl leading-relaxed">
						Cryptographic hashing, expiration, scopes, and pluggable storage
						adapters. Built for production with zero configuration required.
					</p>
					<div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
						<Link
							className="border border-landing-btn-border bg-landing-btn-primary-bg px-10 py-4 font-medium text-landing-btn-primary-text text-lg transition-opacity hover:opacity-90"
							href="/docs"
						>
							Get Started
						</Link>
						<a
							className="border border-landing-btn-border bg-landing-btn-secondary-bg px-10 py-4 font-medium text-landing-btn-secondary-text text-lg transition-opacity hover:opacity-80"
							href="https://github.com/izadoesdev/keypal"
							rel="noopener noreferrer"
							target="_blank"
						>
							GitHub
						</a>
					</div>
				</div>
			</section>

			{/* Installation Section */}
			<section className="border-landing-border border-t px-4 py-24">
				<div className="mx-auto max-w-4xl">
					<h2 className="mb-4 text-center font-semibold text-4xl text-landing-text">
						Installation
					</h2>
					<p className="mx-auto mb-12 max-w-2xl text-center text-landing-text-muted text-lg">
						Install keypal with your preferred package manager
					</p>
					<div className="overflow-x-auto rounded-lg bg-landing-code-bg p-6 text-landing-code-text">
						<pre className="text-base leading-relaxed">
							<code>{`npm install keypal
# or
bun add keypal
# or
pnpm add keypal`}</code>
						</pre>
					</div>
				</div>
			</section>

			{/* Features Section */}
			<section className="border-landing-border border-t bg-landing-bg-muted px-4 py-24">
				<div className="mx-auto max-w-6xl">
					<div className="mb-16 text-center">
						<h2 className="mb-4 font-semibold text-4xl text-landing-text">
							Features
						</h2>
						<p className="mx-auto max-w-2xl text-landing-text-muted text-lg">
							Everything you need for secure API key management
						</p>
					</div>
					<div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
						{[
							{
								title: "Secure by Default",
								description:
									"SHA-256/SHA-512 hashing with optional salt and timing-safe comparison",
							},
							{
								title: "Smart Detection",
								description:
									"Automatically extracts keys from Authorization headers or custom headers",
							},
							{
								title: "Flexible Storage",
								description:
									"Memory, Redis, Drizzle, Prisma, and Kysely adapters included",
							},
							{
								title: "Scope-based Permissions",
								description:
									"Fine-grained access control with resource-specific scopes",
							},
							{
								title: "Built-in Caching",
								description:
									"Optional in-memory or Redis caching for validated keys",
							},
							{
								title: "TypeScript",
								description:
									"Full type safety with zero configuration required",
							},
						].map((feature) => (
							<div
								className="rounded-lg border border-landing-border bg-landing-bg p-6"
								key={feature.title}
							>
								<h3 className="mb-3 font-semibold text-landing-text text-xl">
									{feature.title}
								</h3>
								<p className="text-base text-landing-text-muted leading-relaxed">
									{feature.description}
								</p>
							</div>
						))}
					</div>
				</div>
			</section>

			{/* Code Example Section */}
			<section className="border-landing-border border-t px-4 py-24">
				<div className="mx-auto max-w-5xl">
					<div className="mb-16 text-center">
						<h2 className="mb-4 font-semibold text-4xl text-landing-text">
							Quick Start
						</h2>
						<p className="mx-auto max-w-2xl text-landing-text-muted text-lg">
							Get up and running in minutes with a simple example
						</p>
					</div>
					<div className="overflow-x-auto rounded-lg bg-landing-code-bg p-8 text-landing-code-text">
						<pre className="text-sm leading-relaxed">
							<code>{`import { createKeys } from 'keypal'

const keys = createKeys({
  prefix: 'sk_',
  cache: true,
})

// Create a key
const { key, record } = await keys.create({
  ownerId: 'user_123',
  scopes: ['read', 'write'],
})

// Verify from headers
const result = await keys.verify(request.headers)
if (result.valid) {
  console.log('Authenticated:', result.record.metadata.ownerId)
}`}</code>
						</pre>
					</div>
				</div>
			</section>

			{/* Storage Adapters Section */}
			<section className="border-landing-border border-t bg-landing-bg-muted px-4 py-24">
				<div className="mx-auto max-w-6xl">
					<div className="mb-16 text-center">
						<h2 className="mb-4 font-semibold text-4xl text-landing-text">
							Storage Adapters
						</h2>
						<p className="mx-auto max-w-2xl text-landing-text-muted text-lg">
							Choose the storage backend that fits your infrastructure
						</p>
					</div>
					<div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
						{[
							{
								title: "Memory",
								description: "In-memory storage for development",
							},
							{
								title: "Redis",
								description: "Distributed storage for production",
							},
							{ title: "Drizzle", description: "PostgreSQL, MySQL, SQLite" },
							{
								title: "Prisma",
								description: "Works with any Prisma database",
							},
							{ title: "Kysely", description: "Type-safe SQL query builder" },
							{ title: "Custom", description: "Implement your own adapter" },
							{ title: "More", description: "See all adapters in the docs" },
						].map((adapter) => (
							<div
								className="rounded-lg border border-landing-border bg-landing-bg p-4"
								key={adapter.title}
							>
								<h3 className="mb-2 font-semibold text-landing-text text-lg">
									{adapter.title}
								</h3>
								<p className="text-landing-text-muted">{adapter.description}</p>
							</div>
						))}
					</div>
				</div>
			</section>

			{/* CTA Section */}
			<section className="border-landing-border border-t px-4 py-32">
				<div className="mx-auto max-w-3xl text-center">
					<h2 className="mb-6 font-semibold text-5xl text-landing-text">
						Ready to get started?
					</h2>
					<p className="mb-12 text-landing-text-muted text-xl leading-relaxed">
						Install keypal and start managing API keys in minutes. Full
						documentation available with examples and guides.
					</p>
					<div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
						<Link
							className="border border-landing-btn-border bg-landing-btn-primary-bg px-10 py-4 font-medium text-landing-btn-primary-text text-lg transition-opacity hover:opacity-90"
							href="/docs"
						>
							View Documentation
						</Link>
						<a
							className="border border-landing-btn-border bg-landing-btn-secondary-bg px-10 py-4 font-medium text-landing-btn-secondary-text text-lg transition-opacity hover:opacity-80"
							href="https://github.com/izadoesdev/keypal"
							rel="noopener noreferrer"
							target="_blank"
						>
							View on GitHub
						</a>
					</div>
				</div>
			</section>
		</div>
	);
}
