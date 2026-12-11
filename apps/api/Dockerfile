FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm install --workspace=apps/api --workspace=packages/shared
COPY apps/api apps/api
COPY packages/shared packages/shared
RUN npm run build --workspace=packages/shared
RUN npm run build --workspace=apps/api

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/api/package.json ./apps/api/package.json
COPY --from=build /repo/packages/shared ./packages/shared
WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["node", "dist/index.js"]
