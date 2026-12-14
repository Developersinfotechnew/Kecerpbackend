# KEC ERP backend — multi-stage build for AWS App Runner.
# Stage 1 compiles TypeScript; stage 2 runs production-only Node.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# App Runner sets PORT automatically; the env module falls back to 4000 locally.
EXPOSE 4000
CMD ["node", "dist/server.js"]
