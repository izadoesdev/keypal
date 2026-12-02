# Contributing to keypal

Thanks for helping. The full guide, with database setup and test commands, is at **https://keypal.dev/docs/community/contributing** (source: `apps/docs/docs/community/contributing.mdx`).

The short version:

```bash
bun install
bunx lefthook install         # once, to enable the pre-commit hook
docker compose up -d          # Redis and Postgres for the adapter tests
DATABASE_URL="${DATABASE_URL:-postgresql://keypal:keypal_dev@localhost:5435/keypal_prisma}" \
  bunx prisma db push         # once, creates the Prisma test schema
bunx vitest run               # every suite; see the guide for single suites
```

- Search issues first, and open one before large changes.
- Keep key generation and hashing compatible: `src/core/compat.test.ts` must pass.
- Add a test that fails without your change.
- Report security problems privately to [@izadoesdev](https://github.com/izadoesdev), not in public issues.
