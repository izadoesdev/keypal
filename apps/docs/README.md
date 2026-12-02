# keypal docs

The site at [keypal.dev](https://keypal.dev), built with [Blume](https://useblume.dev).

- `docs/` holds the pages, served under `/docs`. Each folder's `meta.ts` sets its sidebar title and page order.
- `pages/index.astro` is the landing page at `/`.
- `blume.config.ts` and `theme.css` hold the site settings and design tokens.

```bash
bun install
bun run dev        # local preview with hot reload
bun run build      # static HTML in dist/
bun run validate   # check links and anchors
```

Pushes to `main` that touch `apps/docs/` deploy to keypal.dev on Unkey, which builds the `Dockerfile` here (static build served by Caddy on port 8080).
