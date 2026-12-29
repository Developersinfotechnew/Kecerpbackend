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

# App Runner keeps the container's root filesystem read-only at runtime — only
# /tmp, /var/cache, /var/log and any EFS volume are writable. The default
# UPLOAD_DIR (relative `uploads`) resolves into the read-only /app, so
# mkdir/appendFile there throw and every DSR image upload 500s ("Something
# went wrong"). Default to a /tmp dir, which is writable in every App Runner
# container.
#
# The runtime user (App Runner's non-root uid, or root) is not the image's
# build user, so /tmp/uploads must be world-writable to be usable at runtime.
# 1777 (world-writable + sticky) mirrors /tmp itself: any uid can create a
# file, none can delete a stranger's.
#
# Trade-off: /tmp is ephemeral — files vanish on the next build or scale event
# and their signed download URLs then 404. To persist uploads, mount an EFS
# volume in App Runner and set UPLOAD_DIR to that mount path, or move storage
# to S3.
ENV UPLOAD_DIR=/tmp/uploads
RUN mkdir -p /tmp/uploads && chmod 1777 /tmp/uploads

# App Runner sets PORT automatically; the env module falls back to 4000 locally.
EXPOSE 4000
CMD ["node", "dist/server.js"]
