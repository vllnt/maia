# syntax=docker/dockerfile:1
# Maia OS marketing/docs site — monorepo build, standalone Next.js runtime.
# Node 24.22.1 is the October 2026 security release and the exact Node the
# workspace pins (`.node-version`, `engines.node`). The Docker Hub index digest
# is the 24.22.1 image of 2026-10-21; it is deliberately newer than the usual
# 7-day supply-chain floor because it carries the fix.
FROM node:24.22.1-alpine@sha256:6a1c190e17215d844926b0677f4bf87273ff7d5e54db06d3b5b5863ab0b09a3d AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.20.0 --activate

COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @maiaos/site build

FROM node:24.22.1-alpine@sha256:6a1c190e17215d844926b0677f4bf87273ff7d5e54db06d3b5b5863ab0b09a3d AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# The standalone server needs Node only; remove npm/npx from the runtime image.
RUN rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx

COPY --from=build --chown=65532:65532 /app/apps/site/.next/standalone ./
COPY --from=build --chown=65532:65532 /app/apps/site/.next/static ./apps/site/.next/static
# No public/ COPY: icons, social image, robots, sitemap, and llms.txt are App
# Router metadata or route handlers, not files under public/.

USER 65532:65532
EXPOSE 3000
CMD ["node", "apps/site/server.js"]
