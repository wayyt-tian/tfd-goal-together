ARG BUILDPLATFORM=linux/amd64
ARG TARGETPLATFORM=linux/amd64
FROM --platform=$BUILDPLATFORM node:24-alpine AS build-tools
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
RUN cp "node_modules/@esbuild/linux-$(node -p process.arch)/bin/esbuild" /native-esbuild

FROM --platform=$TARGETPLATFORM node:24-alpine
ARG ALPINE_MIRROR=https://dl-cdn.alpinelinux.org/alpine
RUN sed -i "s|https://dl-cdn.alpinelinux.org/alpine|${ALPINE_MIRROR}|g" /etc/apk/repositories \
    && apk add --no-cache postgresql16-client python3
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY web ./web
COPY assets ./assets
COPY tests ./tests
COPY scripts ./scripts
COPY tools ./tools
COPY vite.config.mjs ./
ARG GODEBUG
ARG GOMAXPROCS
COPY --from=build-tools /native-esbuild /usr/local/libexec/esbuild
ENV ESBUILD_BINARY_PATH=/usr/local/libexec/esbuild
CMD ["npm", "test"]
