FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
ARG FAIRSHARE_BUILD_SHA
RUN FAIRSHARE_BUILD_SHA=$FAIRSHARE_BUILD_SHA npm run build:local

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
COPY public ./public
COPY migrations ./migrations
USER node
CMD ["node", "dist/server.js"]
