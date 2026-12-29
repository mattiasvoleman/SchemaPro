# =============================================================================
# SchemaPro API (NestJS gateway) — multi-stage build
#
# Node 24, which every CI job tests on too (src/node-version.spec.ts holds them to
# one major). Never below 22: @supabase/supabase-js constructs a RealtimeClient
# inside createClient(), which requires a native WebSocket global — added in Node
# 22. SupabaseAdminService calls createClient() in its CONSTRUCTOR, so on Node 20 a
# deployment with Supabase configured throws at boot:
#   "Node.js detected but native WebSocket not found."
#
# Both stages pin the same digest, which is what actually decides the bytes —
# `24-bookworm-slim` moves with every upstream patch release, so two builds of the same
# commit would otherwise not be the same image. The tag stays in front of the
# digest so a reader can see what is pinned. Refresh both lines together, and
# deliberately (a pin also freezes base-image CVE fixes until someone moves it):
#   docker buildx imagetools inspect node:24-bookworm-slim --format '{{.Manifest.Digest}}'
#
# Take a build that is at least seven days old, as for a package: the tag may
# have been rebuilt since, and the digests it has had are in the history of
# docker-library/repo-info (repos/node/remote/<tag>.md).
#
# Pinned 2026-12-25 → node 24.24.0, Debian bookworm (the image built 2026-12-09).
# The tag names the Debian: `24-slim` is bookworm today and need not stay so.
# =============================================================================
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS builder

# OpenSSL is required by Prisma's schema engine, which `prisma migrate deploy`
# runs (the compose `migrate` service uses this image). Prisma 7 has no Rust
# query engine any more; queries go through @prisma/adapter-pg.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# npm 11, as CI installs with and package.json's engines ask for, and not whichever
# the image has (11.21.3 too in node 24.24.0). With npm 10.9.8 (node 22.23.2), which
# reads the lock's overrides differently, `npm ci` stopped at "Missing: glob@13.0.7
# from lock file" after jest 30 (2026-12-07), and Railway kept the previous image.
# This stage only: the runtime stage keeps the image's npm, which the compose `migrate` service runs
# `npx prisma migrate deploy` with, and which reads no lock.
#
# Pinned like the base image, to the newest 11.x on 2026-12-07. CI's own
# `npm install -g npm@11` takes the newest 11.x on every run, so it moves without
# an edit and this line does not: move it when CI's npm has passed it and a build
# here fails (the nightly Quality Gates' API-latency job builds this image, and so
# does Railway). src/dockerfile-npm.spec.ts holds the three to one major.
RUN npm install -g npm@11.21.3 --no-audit --no-fund

# prisma.config.ts names the schema and, for migrate, the DIRECT_URL datasource.
# `prisma generate` needs no database variable to read it.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund \
    && npx prisma generate

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build \
    # Drop dev dependencies but keep the generated Prisma client.
    && npm prune --omit=dev \
    # @nestjs/swagger pulls in swagger-ui-dist (11 MB of browser assets) for SwaggerModule.setup, which serves a UI. The
    # gateway serves the OpenAPI document only (GET /api/v1/openapi.json) and never calls setup, which is the one place
    # that loads it, lazily; src/openapi/no-swagger-ui.spec.ts fails if a call to it appears.
    && rm -rf node_modules/swagger-ui-dist


# =============================================================================
# Runtime
# =============================================================================
# Same digest as the builder stage above — see the note there before changing it.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime

ENV NODE_ENV=production

RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1001 appgroup \
    && useradd --uid 1001 --gid appgroup --no-create-home --shell /usr/sbin/nologin appuser

WORKDIR /app

COPY --from=builder /build/package.json ./package.json
COPY --from=builder /build/node_modules ./node_modules
COPY --from=builder /build/prisma ./prisma
# The compose `migrate` service runs `prisma migrate deploy` from this image,
# and without the config the CLI has no datasource to migrate.
COPY --from=builder /build/prisma.config.ts ./prisma.config.ts
COPY --from=builder /build/dist ./dist

USER appuser

EXPOSE 4000

CMD ["node", "dist/main.js"]
