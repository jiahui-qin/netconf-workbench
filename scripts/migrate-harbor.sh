#!/usr/bin/env bash
# 在已部署 netconf-tool 的服务器上执行：停旧容器 -> 拉新镜像 -> 原配置启动
set -euo pipefail

REGISTRY="${HARBOR_REGISTRY:-registry.example.com:8080}"
IMAGE="$REGISTRY/library/netconf-workbench:latest"

# 先拉新镜像；失败时旧容器不受影响
docker pull "$IMAGE"

# 停止并移除旧容器
docker stop netconf-tool 2>/dev/null || true
docker rm netconf-tool 2>/dev/null || true
docker rm -f netconf-workbench 2>/dev/null || true

# 沿用原来的端口、环境变量和数据挂载
docker run -d \
  --name netconf-workbench \
  --restart unless-stopped \
  -p 3001:3001 \
  -e NODE_ENV=production \
  -e PORT=3001 \
  -e NETCONF_DATA_DIR=/app/data \
  -e YANG_GEN_MODELS_DIR=/yang-xml-gen/models \
  -v /root/netconf-tool/data:/app/data \
  -v /root/netconf-tool/yang-models-devices:/yang-xml-gen/models/devices \
  "$IMAGE"

sleep 3
if ! curl -fsS http://127.0.0.1:3001/health; then
  echo
  docker logs --tail 50 netconf-workbench
  exit 1
fi
echo
docker ps --filter name=^/netconf-workbench$
