# Image for the certificate service (port 4002). Build context is the repo root so packages/shared is included.
# The first four steps are identical in every service Dockerfile, so Docker builds them once and reuses them.
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
WORKDIR /app/services/certificate
EXPOSE 4002
# Node runs the TypeScript directly; tsx is loaded as a loader, so there is no build step.
CMD ["node", "--import", "tsx", "src/index.ts"]
