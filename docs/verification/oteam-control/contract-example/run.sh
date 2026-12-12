#!/usr/bin/env bash
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
src=$(cd "$here/../../../../octop-bot" && pwd -P)
tsc="$src/dashboard/node_modules/.bin/tsc"
if [[ ! -x "$tsc" || ! -x "$src/.venv/bin/pytest" ]]; then
  echo "请先准备仓内 .venv 与 dashboard/node_modules 依赖。" >&2
  exit 1
fi

scratch=$(mktemp -d -t oteam-contract.XXXXXXXX)
cd "$scratch"
echo "证据目录 $PWD"
unset OCTOP_TEST_DATABASE_URL DATABASE_URL PGHOST PYTHONOPTIMIZE PYTEST_ADDOPTS NODE_OPTIONS
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
export NO_PROXY=127.0.0.1,localhost
export UV_PROJECT="$src" UV_PROJECT_ENVIRONMENT="$src/.venv" UV_OFFLINE=1 UV_NO_SYNC=1
export UV_CACHE_DIR="$PWD/uv-cache" UV_PYTHON_DOWNLOADS=never
export PYTHONPATH="$src/src:$src" PYTHONDONTWRITEBYTECODE=1 PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
export OCTOP_HOME="$PWD/octop-home" TMPDIR="$PWD/scratch"
mkdir -p "$OCTOP_HOME" "$TMPDIR"

{
  git -C "$src" rev-parse HEAD
  node --version
  uv run --frozen python --version
  "$tsc" --version
  for side in frontend backend; do
    git init --quiet --template= --initial-branch=qa "$side"
  done
  uv run --frozen python "$here/generate.py"
  "$tsc" --strict --noEmitOnError --target ES2022 --module commonjs --newLine lf \
    --outDir build frontend/transition.ts
  shasum -a 256 -c "$here/reviewed.sha256"
  uv run --frozen pytest -q -p no:cacheprovider --rootdir="$PWD/backend" backend/test_transition.py
  uv run --frozen python "$here/loopback.py"
  shasum -a 256 frontend/transition.ts backend/transition.py backend/test_transition.py \
    build/transition.js bundle.json results.json > SHA256SUMS
  shasum -a 256 -c SHA256SUMS
} 2>&1 | tee evidence.log
