# Multi-stage Docker build for Netconf Tool
# Build context: repo root (E:\code\zcode\netconf)
# Build: docker build -f netconfSub/Dockerfile -t registry.example.com:8080/library/netconf-tool:latest .

# ---- Stage 1: Build frontend with Node.js ----
FROM registry.example.com:8080/library/node:20-alpine AS builder

WORKDIR /app

# Copy package files (from repo-root context)
COPY netconfSub/package*.json ./
COPY netconfSub/backend/package*.json ./backend/
COPY netconfSub/frontend/package*.json ./frontend/

# Install dependencies
RUN npm ci && \
    cd backend && npm ci && \
    cd ../frontend && npm ci

# Copy source code
COPY netconfSub/backend ./backend
COPY netconfSub/frontend ./frontend

# Build frontend and prepare backend
RUN cd frontend && npm run build && \
    rm -rf ../backend/dist && cp -r dist ../backend/

# ---- Stage 2: Production image with Node.js + Python ----
FROM registry.example.com:8080/library/node:20-alpine AS production

# Install Python 3 + pip (for yang-xml-gen worker)
RUN apk add --no-cache python3 py3-pip

# Copy yang-xml-gen Python project and install it
COPY yang-xml-gen /yang-xml-gen
RUN pip3 install /yang-xml-gen --no-cache-dir --break-system-packages

# Copy backend (with built frontend) from builder
WORKDIR /app
COPY --from=builder /app/backend ./

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S netconf -u 1001

# Fix ownership: app dir + yang-xml-gen (including models, writable for fetched schemas)
RUN chown -R netconf:nodejs /app && \
    chown -R netconf:nodejs /yang-xml-gen

# Models directory (also writable for dynamic YANG schema fetching)
# The Node.js Client.js resolves this path as:
#   __dirname (/app/src/plugins/yanggen/) up 5 levels -> /
#   then /yang-xml-gen/models
ENV YANG_GEN_MODELS_DIR=/yang-xml-gen/models

# Switch to non-root user
USER netconf

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --spider http://localhost:3001/health || exit 1

CMD ["node", "index.js"]
