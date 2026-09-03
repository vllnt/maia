# syntax=docker/dockerfile:1
# Maia OS marketing/docs site — monorepo build, standalone Next.js runtime.
# Docker Hub index digest resolved 2026-08-13; tag last updated 2026-08-03
# (10 days old, satisfying the 7-day supply-chain floor).
FROM node:24.19.0-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.20.0 --activate

COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @maiaos/site build

FROM node:24.19.0-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS runner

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
