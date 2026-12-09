# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:22-alpine3.24 AS builder
WORKDIR /app

RUN apk add --no-cache libc6-compat

RUN npm install -g npm@11

COPY package*.json ./
COPY prisma ./prisma
# npm ci: installs exactly what the lock file says, or fails. `npm install`
# could resolve newer versions here than the ones tested in CI.
RUN npm ci

COPY . .
RUN npx prisma generate
ENV SKIP_ENV_VALIDATION=1
RUN npm run build
# The runner copies node_modules from here: leave only what runs in production.
RUN npm prune --omit=dev

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
# NOTE: Alpine fijo porque la 3.25 ya no trae postgresql16-client. Un pg_dump 17+
# escribe `SET transaction_timeout`, que el Postgres 16 del Panel rechaza al restaurar:
# cambiar de Alpine va junto con subir el Postgres del Panel.
FROM node:22-alpine3.24 AS runner
WORKDIR /app

ENV NODE_ENV=production

RUN apk add --no-cache libc6-compat git openssh-client docker-cli docker-cli-buildx docker-cli-compose restic postgresql16-client && \
    addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs -G nodejs

COPY --from=builder --chown=nextjs:nodejs /app/package*.json ./
COPY --from=builder --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/prisma.config.ts ./
COPY --from=builder --chown=nextjs:nodejs /app/CHANGELOG.md ./
COPY --from=builder --chown=nextjs:nodejs /app/docs/guia-usuario.md ./docs/guia-usuario.md

USER nextjs

EXPOSE 3000
ENV PORT=3000

CMD ["/bin/sh", "-c", "npx prisma migrate deploy && npm start"]
