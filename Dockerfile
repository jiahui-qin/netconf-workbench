# Multi-stage Docker build for NETCONF Workbench
# Build context: parent directory containing netconf-workbench/ and yang-xml-gen/
# Build: docker build -f netconf-workbench/Dockerfile -t netconf-workbench:latest .

# Node base image; override with --build-arg NODE_IMAGE=<mirror>/library/node:20-alpine if needed
ARG NODE_IMAGE=node:20-alpine

# ---- Stage 1: Build frontend with Node.js ----
FROM ${NODE_IMAGE} AS builder

WORKDIR /app

# Copy package files (from repo-root context)
COPY netconf-workbench/package*.json ./
COPY netconf-workbench/backend/package*.json ./backend/
COPY netconf-workbench/frontend/package*.json ./frontend/

# Install dependencies
RUN npm ci && \
    cd backend && npm ci && \
    cd ../frontend && npm ci

# Copy source code
COPY netconf-workbench/backend ./backend
COPY netconf-workbench/frontend ./frontend

# Build frontend and prepare backend
RUN cd frontend && npm run build && \
    rm -rf ../backend/dist && cp -r dist ../backend/

# ---- Stage 2: Production image with Node.js + Python ----
FROM ${NODE_IMAGE} AS production

# Install Python 3 + pip (for yang-xml-gen worker) and su-exec (privilege drop
# in docker-entrypoint.sh: fix bind-mounted host dirs as root, then run app
# as non-root netconf).
RUN apk add --no-cache python3 py3-pip su-exec

# Copy yang-xml-gen Python project and install it
COPY yang-xml-gen /yang-xml-gen
RUN pip3 install /yang-xml-gen --no-cache-dir --break-system-packages

# Copy backend (with built frontend) from builder
WORKDIR /app
COPY --from=builder /app/backend ./

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S netconf -u 1001

# Fix ownership of in-image copies (app + shared IETF/IANA model library).
# Bind-mounted host dirs are re-owned by docker-entrypoint.sh at start time.
RUN chown -R netconf:nodejs /app && \
    chown -R netconf:nodejs /yang-xml-gen

# Models directory (writable for dynamic YANG schema fetching).
# The Node.js Client.js resolves this path as:
#   __dirname (/app/src/plugins/yanggen/) up 5 levels -> /
#   then /yang-xml-gen/models
# docker-compose bind-mounts ./yang-models-devices -> /yang-xml-gen/models/devices
# so per-device overlays survive container recreation; the shared standard library
# stays in the image.
ENV YANG_GEN_MODELS_DIR=/yang-xml-gen/models

# Persistent data dir (devices.json). docker-compose bind-mounts a host dir here.
ENV NETCONF_DATA_DIR=/app/data

# Entrypoint: fix ownership of bind mounts as root, then drop to netconf.
COPY netconf-workbench/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# No USER directive here — the entrypoint drops privileges after chown'ing mounts.

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --spider http://localhost:3001/health || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
