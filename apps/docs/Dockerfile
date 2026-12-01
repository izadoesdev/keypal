# keypal docs: a Next.js standalone server. Unkey builds this with apps/docs as the context.
#   docker build -t keypal-docs apps/docs && docker run -p 8080:8080 keypal-docs
FROM oven/bun:1-alpine AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN bunx fumadocs-mdx && bun run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
EXPOSE 8080
USER node
CMD ["node", "server.js"]
