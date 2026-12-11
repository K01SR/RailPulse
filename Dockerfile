FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/package.json
COPY packages/cli/package.json packages/cli/package.json
RUN npm ci
COPY tsconfig.json ./
COPY packages packages
COPY services services
COPY apps apps
RUN npm run build
USER node
EXPOSE 4000
CMD ["node","--import","tsx","services/main.ts"]
