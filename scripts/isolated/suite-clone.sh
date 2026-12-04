#!/usr/bin/env bash
# A fresh, seeded replica clone for one verification suite (#403). Usage:
#   scripts/isolated/suite-clone.sh suite_context
#   SUITE_REPLICA=suite_context npx tsx scripts/verify/context.ts
# The clone is made from the gate's candidate (post plus this branch's migrations, built by `scripts/gate/run.ts`), so
# run a gate once first if the branch has new migrations. Local socket only; it never reaches production.
set -euo pipefail
name="${1:?usage: suite-clone.sh <database name>}"
case "$name" in suite_*) ;; *) echo "suite-clone: the name must start with suite_" >&2; exit 2 ;; esac
socket="${ISOLATED_PG_SOCKET:-/tmp/pgs}"
port="${ISOLATED_PG_PORT:-55432}"
from="${SUITE_TEMPLATE:-gate_cand}"
psql -h "$socket" -p "$port" -U postgres -qX -v ON_ERROR_STOP=1 \
  -c "drop database if exists \"$name\"" -c "create database \"$name\" template \"$from\""
psql -h "$socket" -p "$port" -U postgres -qX -v ON_ERROR_STOP=1 -d "$name" \
  -f "$(dirname "$0")/suite-seed.sql"
echo "$name: cloned from $from and seeded"
