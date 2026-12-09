# Stage 1: Build
FROM node:20-alpine@sha256:df07c86ee68d21a1c3f41b5d089c78b314331d219eb721c3967638562b9e33b2 AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .
ARG VITE_BASE_URL=./
ENV VITE_BASE_URL=${VITE_BASE_URL}
RUN npm run build

# Stage 2: Non-root read-only static runtime
FROM nginxinc/nginx-unprivileged:1.27-alpine@sha256:36258c9b04a0655d73eb333f01d07a1a272f5ec4a7d5d6741f7216b850927cb4

COPY --chown=101:101 --from=builder /app/dist /usr/share/nginx/html
COPY --chown=101:101 nginx.conf /etc/nginx/conf.d/default.conf

USER 101
EXPOSE 3030

CMD ["nginx", "-g", "daemon off;"]
