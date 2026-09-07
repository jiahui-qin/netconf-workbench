#!/bin/sh
# docker-entrypoint.sh —— 持久化目录初始化 + 权限降级
#
# docker-compose 用 bind mount 把宿主机目录挂到容器里持久化设备凭据与
# 按设备隔离的 YANG 模型缓存。bind mount 的宿主机目录默认归 root，
# 非 root 进程（netconf, uid 1001）写不进去。这里以 root 身份确保目录
# 存在并改属主，再用 su-exec 切到 netconf 跑主进程。
#
# 持久化的两份东西：
#   1. devices.json（明文设备凭据）—— $NETCONF_DATA_DIR
#   2. models/devices/<id>/  —— 设备私有 YANG 模型 overlay（共享标准库
#      随镜像，不持久化）
set -e

DATA_DIR="${NETCONF_DATA_DIR:-/app/data}"
MODELS_DIR="${YANG_GEN_MODELS_DIR:-/yang-xml-gen/models}"
MODELS_DEVICES_DIR="$MODELS_DIR/devices"

mkdir -p "$DATA_DIR" "$MODELS_DEVICES_DIR"

if [ "$(id -u)" = "0" ]; then
  # root 启动：修正持久化目录属主，再降权运行
  chown -R 1001:1001 "$DATA_DIR" "$MODELS_DEVICES_DIR"
  exec su-exec netconf:nodejs node index.js
else
  # 已是非 root（例如 docker run --user 1001）：直接跑
  exec node index.js
fi
