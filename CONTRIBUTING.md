# Contributing to keypal

Thanks for helping. The full guide, with database setup and test commands, is at **https://keypal.dev/docs/community/contributing** (source: `apps/docs/docs/community/contributing.mdx`).

The short version:

```bash
bun install
docker compose up -d          # Redis and Postgres for the adapter tests
bun run test                  # everything; see the guide for single suites
```

- Search issues first, and open one before large changes.
- Keep key generation and hashing compatible: `src/core/compat.test.ts` must pass.
- Add a test that fails without your change.
- Report security problems privately to [@izadoesdev](https://github.com/izadoesdev), not in public issues.
