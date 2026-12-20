#!/usr/bin/env bash
# dsh body 隔离容器端到端验收编排（手工显式入口，不入 npm test）。
#
# 流程：脚本位置定位仓根 → 白名单复制 adapters 及实际相对 import 闭包打包 →
# 经 stdin 把 tar 传入隔离容器（无卷、无端口、无外网）→ 容器内以全新临时
# HOME/DSH_HOME 生成合成存档、离线 link 安装 adapters/dsh-cli、Python PTY 字节驱动
# 真实 `dsh body` 执行验收清单 → 结果 JSON 以分隔符回传，宿主机汇总。
# 结束后清理本次临时目录（E2E_KEEP=1 可保留供排查）；可重复执行，中文与空格路径安全。
# 规程：不复制真实凭据、正式存档或 Web 原始日志进出容器；证据只留退出码与合成数据对照。

set -euo pipefail

IMAGE="runzhliu/deepseek-harness:0.2.1-rc.2-r1"

# 从脚本位置定位仓根：adapters/dsh-cli/verify/run-e2e.sh → 上三级。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

if [ ! -f "$ROOT/adapters/dsh-cli/index.js" ] || [ ! -f "$ROOT/adapters/body-console/src/commands.js" ]; then
  echo "run-e2e: 仓根定位失败或 adapters 不完整：$ROOT" >&2
  exit 2
fi

# 前置检查：镜像必须本机已存在（禁联网拉取）；docker 可用。
if ! command -v docker >/dev/null 2>&1; then
  echo "run-e2e: 未找到 docker 命令" >&2
  exit 2
fi
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "run-e2e: 本机缺少隔离镜像 $IMAGE（按规程 --pull=never，需预先准备）" >&2
  exit 2
fi

mkdir -p /tmp/dsh-body
WORK="$(mktemp -d /tmp/dsh-body/dsh-cli-e2e.XXXXXX)"

cleanup() {
  if [ "${E2E_KEEP:-0}" = "1" ]; then
    echo "run-e2e: E2E_KEEP=1，保留临时目录 $WORK" >&2
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT

echo "run-e2e: 仓根 $ROOT"
echo "run-e2e: 临时目录 $WORK"

# 白名单负载：adapters（两个适配器全部源码/测试/verify）+ 实际 import 闭包。
# 闭包来源：gateway/checkpoint.js ← snapshot-read.js；multibody.js ← locate.js；
# ui/core/catalog.js ← commands.js/app.js；json-safe.js 与 lib/* 为 checkpoint 链传递依赖；
# gateway/build-info.js、gateway/migration.js 经 checkpoint 引入，gateway/state-owner.js 经 multibody 引入；
# lib/food-presets.json 由 lib/food-catalog.js 在模块加载期读盘。
# 不含 organs/、ui/standalone、openclaw、docs、test（根）、.git、任何真实存档或凭据。
PAYLOAD_PATHS=(
  package.json
  multibody.js
  json-safe.js
  ui/core/catalog.js
  gateway/checkpoint.js
  gateway/actions.js
  gateway/config.js
  gateway/sexual-cues.js
  gateway/build-info.js
  gateway/migration.js
  gateway/state-owner.js
  lib/parameters.js
  lib/body-files.js
  lib/thermal-profile.js
  lib/fluid-injection.js
  lib/food-catalog.js
  lib/intake.js
  lib/module-features.js
  lib/food-presets.json
  adapters
)

(
  cd "$ROOT"
  tar --owner=0 --group=0 --numeric-owner -cf "$WORK/payload.tar" "${PAYLOAD_PATHS[@]}"
)
echo "run-e2e: 负载 $(wc -c < "$WORK/payload.tar") 字节"

# 容器内编排脚本：解包 → 全新 HOME/DSH_HOME → 播种合成存档 → link 安装 → PTY 驱动验收。
# 全部产物在容器 /tmp/e2e 下，随 --rm 容器销毁；results.json 以分隔符行回传。
read -r -d '' INNER <<'INNER_EOF' || true
set -eu
mkdir -p /tmp/app /tmp/e2e/home /tmp/e2e/dshhome /tmp/e2e/evidence
cd /tmp/app
tar -ixf -
export HOME=/tmp/e2e/home
export DSH_HOME=/tmp/e2e/dshhome
cd /tmp/e2e
if python3 /tmp/app/adapters/dsh-cli/verify/pty-driver.py --workdir /tmp/e2e --results /tmp/e2e/results.json --source /tmp/app; then
  RC=0
else
  RC=$?
fi
# 防御性清理：web 输出日志不得随结果导出（pty-driver 已删，这里兜底）
rm -f /tmp/e2e/web-output.log 2>/dev/null || true
echo "===E2E-RESULTS-BEGIN==="
cat /tmp/e2e/results.json 2>/dev/null || echo '{"schema":"dsh-body-cli-e2e-results/1","totals":{"pass":0,"fail":1,"blocked":0,"count":0},"checks":[{"id":"ORCH","title":"驱动器未产出结果","status":"fail","detail":"pty-driver 异常终止","evidence":{}}]}'
echo ""
echo "===E2E-RESULTS-END==="
exit "$RC"
INNER_EOF

echo "run-e2e: 启动隔离容器（--network none --cap-drop ALL --user 1000:1000）"
set +e
docker run --rm -i --pull=never --network none --cap-drop ALL \
  --security-opt no-new-privileges --user 1000:1000 \
  --entrypoint sh "$IMAGE" -c "$INNER" \
  < "$WORK/payload.tar" > "$WORK/container-output.txt" 2>&1
CONTAINER_RC=$?
set -e

# 提取结果 JSON
sed -n '/^===E2E-RESULTS-BEGIN===$/,/^===E2E-RESULTS-END===$/p' "$WORK/container-output.txt" \
  | sed '1d;$d' > "$WORK/results.json" || true

if [ ! -s "$WORK/results.json" ]; then
  echo "run-e2e: 容器未回传结果（rc=$CONTAINER_RC），输出尾部：" >&2
  tail -30 "$WORK/container-output.txt" >&2 || true
  exit 1
fi

# 宿主机汇总表：只呈现状态、必要时长与合成对照，不导出任何原始日志。
python3 - "$WORK/results.json" <<'PYEOF'
import json
import sys

with open(sys.argv[1], encoding='utf-8') as fh:
    data = json.load(fh)
print()
print('检查项  状态      耗时(s)  摘要')
print('------  --------  -------  ----')
for check in data.get('checks', []):
    duration = check.get('evidence', {}).get('durationSec', '-')
    print(f"{check['id']:<7} {check['status']:<9} {duration!s:<8} {check['title']}")
    detail = check.get('detail') or ''
    if detail:
        print(f'        └ {detail[:150]}')
totals = data.get('totals', {})
print()
print(f"汇总: pass {totals.get('pass', 0)} / fail {totals.get('fail', 0)} / blocked {totals.get('blocked', 0)}")
PYEOF

SUMMARY_RC=0
python3 - "$WORK/results.json" <<'PYEOF' || SUMMARY_RC=1
import json
import sys

with open(sys.argv[1], encoding='utf-8') as fh:
    data = json.load(fh)
totals = data.get('totals', {})
sys.exit(0 if totals.get('fail', 1) == 0 and totals.get('pass', 0) > 0 else 1)
PYEOF

# 保留一份结果副本路径提示（默认随 cleanup 删除；E2E_KEEP=1 时保留）
if [ "$SUMMARY_RC" -ne 0 ] || [ "$CONTAINER_RC" -ne 0 ]; then
  echo "run-e2e: 存在失败项（summary=$SUMMARY_RC container=$CONTAINER_RC）。失败排查可重跑：E2E_KEEP=1 bash $0" >&2
  echo "run-e2e: 容器输出尾部：" >&2
  tail -20 "$WORK/container-output.txt" >&2 || true
  exit 1
fi

echo "run-e2e: 端到端验收全部通过"
