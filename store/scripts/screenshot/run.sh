#!/usr/bin/env bash
# 商店截图实拍：启动应用（带 CDP 端口）→ 逐页截图 → 收尾
#
# 关键约束：CDP 端口只在启动它的那条命令的网络命名空间内监听，
# 因此「启动 → sleep → 探测 → 收尾」必须在同一条命令内完成，
# 拆成两条命令会导致 ECONNREFUSED。
#
# 前置：仓库已执行过 npm run build（产出 out/），且本机已配置至少一个
#       云存储账号（否则文件列表页会是空状态，截图说服力不足）。
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"

unset ELECTRON_RUN_AS_NODE
unset ELECTRON_OVERRIDE_DIST_PATH

if [ ! -f "$REPO/out/main/index.js" ]; then
  echo "✗ 缺少构建产物 out/main/index.js，请先执行：npm run build"
  exit 1
fi

echo "▸ 启动应用（electron + out/ 构建产物，带 CDP 端口）"
cd "$REPO" || exit 1
./node_modules/electron/dist/electron.exe . --remote-debugging-port=9222 > /tmp/cnx-shots.log 2>&1 &
APP_PID=$!

# 等窗口与渲染层就绪
sleep 18

echo "▸ CDP 截图"
cd "$HERE" || exit 1
node capture.mjs
RC=$?

echo "▸ 收尾：结束应用"
taskkill //F //IM "electron.exe" > /dev/null 2>&1
sleep 1
exit $RC
