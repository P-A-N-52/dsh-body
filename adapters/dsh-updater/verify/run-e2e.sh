#!/usr/bin/env bash
# dsh-updater 真实 DSH 宿主隔离容器端到端验收（手工显式入口，不入 npm test）。
#
# 流程：脚本位置定位仓根 → 白名单打包 package.json files 运行时与 adapters/ →
# 经 stdin 传入无网络、无卷、无端口发布的隔离容器 → 容器内以全新 HOME/DSH_HOME
# 运行 e2e-driver.mjs 实测 E01~E11 → 仅通过分隔符回传结构化结果 JSON。
# 规程：不触碰现网容器与宿主机用户存档/凭据；原始 web 日志只留容器 /tmp/e2e，
# 退出前删除。结束后清理本次宿主机临时目录（E2E_KEEP=1 保留供排查）。

set -euo pipefail

PREFERRED_IMAGE="ghcr.io/runzhliu/deepseek-harness:0.2.2-rc.5-r1"
FALLBACK_IMAGE="runzhliu/deepseek-harness:0.2.1-rc.2-r1"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

if [ ! -f "$ROOT/adapters/dsh-updater/index.js" ] \
  || [ ! -f "$ROOT/adapters/dsh-updater/verify/e2e-driver.mjs" ] \
  || [ ! -f "$ROOT/adapters/body-console/src/updater-client.js" ]; then
  echo "run-e2e: 仓根定位失败或验收套件不完整：$ROOT" >&2
  exit 2
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "run-e2e: 未找到 docker 命令" >&2
  exit 2
fi

IMAGE=""
if docker image inspect "$PREFERRED_IMAGE" >/dev/null 2>&1; then
  IMAGE="$PREFERRED_IMAGE"
elif docker image inspect "$FALLBACK_IMAGE" >/dev/null 2>&1; then
  IMAGE="$FALLBACK_IMAGE"
else
  echo "run-e2e: 本机缺少隔离镜像 $PREFERRED_IMAGE 与 $FALLBACK_IMAGE（按规程 --pull=never）" >&2
  exit 2
fi

mkdir -p /tmp/dsh-body
WORK="$(mktemp -d /tmp/dsh-body/dsh-updater-e2e.XXXXXX)"

cleanup() {
  if [ "${E2E_KEEP:-0}" = "1" ]; then
    echo "run-e2e: E2E_KEEP=1，保留宿主机临时目录 $WORK" >&2
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT

echo "run-e2e: 仓根 $ROOT"
echo "run-e2e: 镜像 $IMAGE"
echo "run-e2e: 临时目录 $WORK"

# 运行时白名单：对照 package.json files 与 tools/sync-openclaw-plugin.mjs RUNTIME_FILES，
# 外加 adapters/ 与 docs/examples 建档示例。不含 .git、真实存档、凭据或宿主机状态。
PAYLOAD_PATHS=(
  package.json
  index.js
  openclaw
  openclaw.plugin.json
  multibody.js
  gateway.js
  gateway
  json-safe.js
  tools.js
  tools/create-body.mjs
  tools/view-server.mjs
  tools/sync-openclaw-plugin.mjs
  tools/sync-weather.mjs
  action-translator.js
  notifications.js
  body-modules.json
  body-modules.female.json
  body-modules.male.json
  organs
  lib
  startup
  ui/core
  ui/standalone
  docs/examples/body-create.example.json
  docs/examples/body-create.injection.example.json
  cordis.patch.yml
  adapters
)

(
  cd "$ROOT"
  tar --owner=0 --group=0 --numeric-owner \
    --exclude='.git' --exclude='.beads' --exclude='.tower' --exclude='.superpowers' --exclude='.worktrees' \
    --exclude='node_modules' --exclude='organs/*/references' --exclude='organs/*/*/references' --exclude='*.pdf' \
    -cf "$WORK/payload.tar" "${PAYLOAD_PATHS[@]}"
)
echo "run-e2e: 负载 $(wc -c < "$WORK/payload.tar") 字节"

# 容器内：解包 → 全新 HOME/DSH_HOME → 驱动器实测 → 清理原始日志 → 回传结果 JSON。
read -r -d '' INNER <<'INNER_EOF' || true
set -eu
mkdir -p /tmp/app /tmp/e2e/home /tmp/e2e/dshhome /tmp/e2e/evidence /tmp/e2e/tmp
cd /tmp/app
tar -ixf -
export HOME=/tmp/e2e/home
export DSH_HOME=/tmp/e2e/dshhome
export TMPDIR=/tmp/e2e/tmp
cd /tmp/e2e
if node /tmp/app/adapters/dsh-updater/verify/e2e-driver.mjs \
  --workdir /tmp/e2e --results /tmp/e2e/results.json --source /tmp/app; then
  RC=0
else
  RC=$?
fi
rm -f /tmp/e2e/web-output*.log /tmp/e2e/web-output.log /tmp/e2e/freeze-control.json /tmp/e2e/freeze-ack.json 2>/dev/null || true
echo "===E2E-RESULTS-BEGIN==="
cat /tmp/e2e/results.json 2>/dev/null || echo '{"schema":"dsh-body-updater-e2e-results/1","totals":{"pass":0,"fail":1,"blocked":0,"count":1},"checks":[{"id":"ORCH","title":"驱动器未产出结果","status":"fail","detail":"e2e-driver 异常终止","evidence":{}}]}'
echo ""
echo "===E2E-RESULTS-END==="
exit "$RC"
INNER_EOF

echo "run-e2e: 启动隔离容器（--pull=never --network none --cap-drop ALL --user 1000:1000）"
set +e
docker run --rm -i --pull=never --network none --cap-drop ALL \
  --security-opt no-new-privileges --user 1000:1000 \
  --entrypoint sh "$IMAGE" -c "$INNER" \
  < "$WORK/payload.tar" > "$WORK/container-output.txt" 2>&1
CONTAINER_RC=$?
set -e

sed -n '/^===E2E-RESULTS-BEGIN===$/,/^===E2E-RESULTS-END===$/p' "$WORK/container-output.txt" \
  | sed '1d;$d' > "$WORK/results.json" || true

if [ ! -s "$WORK/results.json" ]; then
  echo "run-e2e: 容器未回传结果（rc=$CONTAINER_RC），输出尾部：" >&2
  tail -30 "$WORK/container-output.txt" >&2 || true
  exit 1
fi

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
        print(f'        └ {detail[:220]}')
totals = data.get('totals', {})
print()
print(f"汇总: pass {totals.get('pass', 0)} / fail {totals.get('fail', 0)} / blocked {totals.get('blocked', 0)}")
PYEOF

SUMMARY_RC=0
python3 - "$WORK/results.json" "$CONTAINER_RC" <<'PYEOF' || SUMMARY_RC=1
import json
import sys

with open(sys.argv[1], encoding='utf-8') as fh:
    data = json.load(fh)
container_rc = int(sys.argv[2])
totals = data.get('totals', {})
checks = {check.get('id'): check.get('status') for check in data.get('checks', [])}
required = [f'E{i:02d}' for i in range(1, 12)]
all_pass = all(checks.get(cid) == 'pass' for cid in required)
ok = (
    container_rc == 0
    and totals.get('fail', 1) == 0
    and totals.get('blocked', 1) == 0
    and totals.get('pass', 0) > 0
    and all_pass
)
sys.exit(0 if ok else 1)
PYEOF

if [ "$SUMMARY_RC" -ne 0 ] || [ "$CONTAINER_RC" -ne 0 ]; then
  echo "run-e2e: 存在失败或未覆盖项（summary=$SUMMARY_RC container=$CONTAINER_RC）。失败排查可重跑：E2E_KEEP=1 bash $0" >&2
  echo "run-e2e: 容器输出尾部：" >&2
  tail -40 "$WORK/container-output.txt" >&2 || true
  exit 1
fi

echo "run-e2e: E01~E11 端到端验收全部通过"
