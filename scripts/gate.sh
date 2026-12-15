#!/usr/bin/env bash
# The Linux gate: the jobs of .github/workflows/ci.yml in Docker, as a non-root user, on a clean copy of the
# working tree (tracked and untracked files, nothing that .gitignore leaves out). Run it once before a
# release commit. Docker has to be running already.
#
#   bash scripts/gate.sh                  every stage
#   bash scripts/gate.sh backend e2e      only the stages named: backend, frontend, e2e
set -euo pipefail
cd "$(dirname "$0")/.."

declare -A HOME_OF=([backend]=/home/runner [frontend]=/home/node [e2e]=/home/pwuser)
declare -A STEPS=(
  [backend]="ruff check . && ruff format --check . && pytest -q"
  [frontend]="npm run build && npm run test:coverage"
  [e2e]="npm run test:e2e"
)

stages=("$@")
[ ${#stages[@]} -gt 0 ] || stages=(backend frontend e2e)
for stage in "${stages[@]}"; do
  [ -n "${STEPS[$stage]:-}" ] || { echo "unknown stage: $stage (backend, frontend, e2e)" >&2; exit 2; }
done

# The working tree as a git tree, made through a throwaway index: the files arrive as a checkout on the
# runner would have them (LF line endings, the modes git records), with deleted files left out.
export GIT_INDEX_FILE=.git/gate-index.$$
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
cp .git/index "$GIT_INDEX_FILE"
git add -A
tree=$(git write-tree)

for stage in "${stages[@]}"; do
  echo "== gate: $stage"
  MSYS_NO_PATHCONV=1 docker build -q -f docker/gate.Dockerfile --target "$stage" -t "asm-gate-$stage" . >/dev/null
  git -c core.autocrlf=false archive --format=tar "$tree" |
    MSYS_NO_PATHCONV=1 docker run --rm -i --ipc=host "asm-gate-$stage" \
      sh -ec "tar -xf - -C ${HOME_OF[$stage]}/work && ${STEPS[$stage]}"
done
echo "== gate: passed (${stages[*]})"
