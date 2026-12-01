# keypal.dev: the Blume docs, built to static HTML and served by Caddy on port 8080.
# Unkey builds this with apps/docs as the context:
#   docker build -t keypal-docs apps/docs && docker run -p 8080:8080 keypal-docs
FROM node:22-bookworm-slim AS builder
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN npx blume build

FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/dist /srv
EXPOSE 8080
