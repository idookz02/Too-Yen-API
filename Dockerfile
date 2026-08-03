# Bun runs TypeScript directly — no build step, so a single stage is enough.
# Debian-based (glibc): sharp's prebuilt libvips and the ffmpeg-static binary
# both need glibc. Do NOT switch to an Alpine/musl base.
# Pinned, not floating: the sharp/ffmpeg-static binaries were verified against
# this exact Bun (matches the version that generated the lockfile). Bump on purpose.
FROM oven/bun:1.3.14-debian

WORKDIR /app

# Deps first so the layer caches until the lockfile changes.
# --production drops drizzle-kit/typescript (build-time only; nothing imports
# them at runtime). trustedDependencies in package.json lets the ffmpeg-static
# and sharp postinstall scripts fetch their linux-x64 binaries.
# Glob matches the legacy binary bun.lockb and the text bun.lock Bun >=1.2 writes,
# so regenerating the lockfile locally does not break this build.
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

# bunfig.toml is deliberately left out — its only key is [test].preload, which
# points at tests/ (not shipped).
COPY src ./src
COPY tsconfig.json ./

ENV NODE_ENV=production
# Set PORT explicitly on the platform too, matching this value. Railway does not
# reliably infer it: leaving it unset got a random runtime PORT that did not match
# the generated domain's target port, and every request came back 502
# "Application failed to respond" even though the healthcheck had passed.
ENV PORT=3000
EXPOSE 3000

# The base image ships a non-root `bun` user.
USER bun

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT??3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Migrations are NOT run here — production is not baselined yet (ADR-010 amendment).
CMD ["bun", "run", "src/index.ts"]
