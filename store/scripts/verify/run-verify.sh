#!/usr/bin/env bash
# 实机 UI 自检：启动应用（带 CDP 端口）→ 执行断言 → 收尾
#
# ⚠️ 关键约束：CDP 端口只在启动它的那条命令的网络命名空间内监听，
#    因此「启动 → sleep → 探测 → 收尾」必须在**同一条命令**内完成。
#    拆成两条命令会 ECONNREFUSED。这是本脚本存在的唯一理由。
#
# 前置：仓库已执行过 npm run build（产出 out/）
#
# 用法：
#   bash store/scripts/verify/run-verify.sh              # 跑全部检查
#   bash store/scripts/verify/run-verify.sh version      # 只跑某一项
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
CHECK="${1:-all}"

unset ELECTRON_RUN_AS_NODE
unset ELECTRON_OVERRIDE_DIST_PATH

if [ ! -f "$REPO/out/main/index.js" ]; then
  echo "✗ 缺少构建产物 out/main/index.js，请先执行：npm run build"
  exit 1
fi

echo "▸ 启动应用（electron + out/ 构建产物，带 CDP 端口 9222）"
cd "$REPO" || exit 1
./node_modules/electron/dist/electron.exe . --remote-debugging-port=9222 > /tmp/cnx-verify.log 2>&1 &
APP_PID=$!

# 等窗口与渲染层就绪（Electron 冷启动 + 首屏渲染，实测 15s 足够）
sleep 15

echo "▸ 执行 UI 断言（$CHECK）"
cd "$HERE" || exit 1
node ui-check.mjs "$CHECK"
RC=$?

echo "▸ 收尾：结束应用"
taskkill //F //IM "electron.exe" > /dev/null 2>&1
sleep 1
exit $RC
