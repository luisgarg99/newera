FROM node:22-alpine AS deps
WORKDIR /app
# The lockfile is optional: some project exports don't include it.
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time placeholder so Next.js route evaluation succeeds without a live DB
ENV DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/app_db
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/drizzle.config.json ./drizzle.config.json
COPY --from=builder /app/src/db/schema.ts ./src/db/schema.ts

EXPOSE 3000
CMD ["npm", "run", "start"]
