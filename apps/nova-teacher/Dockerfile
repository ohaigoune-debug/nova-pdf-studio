# NOVA Teacher — حاوية مستقلة عن المنصة وعن Nova Agent
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S nova && adduser -S nova -G nova
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER nova
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8791/health || exit 1
CMD ["node", "dist/main.js"]
