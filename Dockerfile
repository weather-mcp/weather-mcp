# The Weather MCP server as a container image: stdio by default, `node dist/http.js` for the HTTP entry.
#
# Base image: node:24-alpine, the official Node.js image.
#   Upstream:   https://github.com/nodejs/docker-node (MIT)
#   Registry:   Docker Hub `node`, the one the project's README names
#   Activity:   8,600 stars, 7.7 billion pulls, last push 2026-12-10, not archived
#   Checked:    2026-12-12
#   Chosen over slim (61 MB more), Node 26 (LTS only since late 2026) and distroless (no shell).
# Dependabot moves both digests (.github/dependabot.yml); keep them equal.

FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
 && mkdir -m 700 -p /state/.weather-mcp

# The final stage only copies, so an arm64 image needs no emulator.
# No VOLUME, HEALTHCHECK or EXPOSE: the default command serves no port and a VOLUME leaves an unnamed volume behind each run.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
ENV NODE_ENV=production \
    WEATHER_HTTP_HOST=0.0.0.0 \
    HOME=/home/node
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY LICENSE README.md ./
COPY --from=build --chown=node:node /state/ /home/node/

ARG VERSION=unknown
ARG REVISION=unknown
LABEL org.opencontainers.image.title="weather-mcp" \
      org.opencontainers.image.description="Weather MCP server: forecasts, alerts and more from NOAA, Open-Meteo and other keyless public sources" \
      org.opencontainers.image.source="https://github.com/weather-mcp/weather-mcp" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      io.modelcontextprotocol.server.name="io.github.dgahagan/weather-mcp"

USER node
CMD ["node", "dist/index.js"]
