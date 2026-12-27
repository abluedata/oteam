#!/bin/zsh
set -eu
cd "${0:A:h}"
P="$PWD"
O="${OTEAM_BOT:-$P/../..}"
[[ -x "$O/.venv/bin/python" && -x "$O/dashboard/node_modules/.bin/vitest" ]] || { echo '请先安装开发分支的后端和前端依赖，并设置 OTEAM_BOT。'; exit 1; }
./build.sh
uv run --no-sync python -m unittest
cd "$O/dashboard"
./node_modules/.bin/vitest run src/components/BrowserWorkspace/ src/pages/Chat/components/ChatDockPanel.ego.test.tsx src/hooks/useEgoBrowser.test.ts --maxWorkers=2
cd "$O"
echo '正在临时 Oteam 中验证官方 Skill、本机 ego-lite、多助手转交和人工接管…'
scratch=$(mktemp -d)
trap 'rm -f "$scratch/check"; rmdir "$scratch"' EXIT
rc=0
PYTHONPATH="$O:$P" .venv/bin/python -P "$P/verify_oteam.py" > "$scratch/check" 2>&1 || rc=$?
grep -E '^PASS|^HTTP|^.*Error:' "$scratch/check" | tail -12 || true
if (( rc )); then echo '验收失败，请参照开发说明排查。'; exit $rc; fi
echo '面板和本机浏览器联调通过。'
