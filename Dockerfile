# Image utilisée par Railway pour construire et lancer l'appli.
FROM node:22-alpine
RUN apk add --no-cache openssl
RUN npm install -g pnpm@12.29.0

WORKDIR /app

# Dépendances d'abord (mise en cache), dev comprises car le build a besoin de Vite.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY extensions ./extensions
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm exec prisma generate && pnpm run build

ENV NODE_ENV=production
EXPOSE 3000

# Applique les migrations Prisma puis démarre le serveur (Railway fournit PORT).
CMD ["pnpm", "run", "docker-start"]
