# syntax=docker/dockerfile:1.7
#
# 2つの実行イメージを作る：
#   --target app    : Next.js standalone サーバー（最小構成・非root・読み取り専用FS想定）
#   --target tools  : ワーカー（定期集計・保持期間処理）、DB マイグレーション、CSV 取り込み・管理者作成 CLI
#
# 社内プロキシ等で独自 CA が必要な場合のみ、BuildKit シークレット extra_ca を渡す（イメージには残らない）:
#   docker build --secret id=extra_ca,src=/path/to/ca.crt ...

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# ビルド時に秘密鍵は不要（環境変数は起動時に検証される）
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm prisma generate && pnpm build

# ---- ワーカー・運用 CLI ----
FROM base AS tools
ENV NODE_ENV=production
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --chown=root:root package.json pnpm-lock.yaml tsconfig.json prisma.config.ts ./
COPY --chown=root:root config ./config
COPY --chown=root:root prisma ./prisma
COPY --chown=root:root scripts ./scripts
COPY --chown=root:root src ./src
COPY --from=build --chown=root:root /app/src/generated ./src/generated
USER node
CMD ["node", "--import", "tsx", "scripts/worker.ts"]

# ---- Web アプリ ----
FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
# アプリのファイルは root 所有・node ユーザーは読み取りのみ
COPY --from=build --chown=root:root /app/.next/standalone ./
COPY --from=build --chown=root:root /app/.next/static ./.next/static
COPY --from=build --chown=root:root /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
