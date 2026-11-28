# Image for the frontend (port 5173): the Vite dev server (simple for a demo; production would serve the built files).
# Same first steps as the service images (whole repo + npm ci), so Docker reuses that layer.
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
WORKDIR /app/frontend
EXPOSE 5173
CMD ["node", "/app/node_modules/vite/bin/vite.js", "--host", "0.0.0.0", "--port", "5173"]
