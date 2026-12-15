#!/usr/bin/env bash
# The Linux gate: the jobs of .github/workflows/ci.yml in Docker, as a non-root user, on a clean copy of the
# working tree (tracked and untracked files, nothing that .gitignore leaves out). Run it once before a
# release commit. Docker has to be running already. Coverage and the full Playwright matrix are measured here
# and in CI only.
#
#   bash scripts/gate.sh                  every stage
#   bash scripts/gate.sh backend e2e      only the stages named: backend, frontend, e2e
#   bash scripts/gate.sh e2e-small [-- tests/e2e/a.spec.ts ...]
#                                         not part of the gate: the local Playwright run (npm run test:e2e:small,
#                                         phone and desktop in dark), of the spec files given after -- or of all
#   bash scripts/gate.sh e2e-update       not part of the gate: takes the pictures of ui-states.spec.ts again in
#                                         this container, on every project of the matrix, and copies the ones that
#                                         changed (and new ones) into frontend/tests/e2e/ui-states.spec.ts-snapshots;
#                                         CI runs its Playwright jobs in the same image, so the pixels are the same
set -euo pipefail
cd "$(dirname "$0")/.."

declare -A HOME_OF=([backend]=/home/runner [frontend]=/home/node [e2e]=/home/pwuser [e2e-small]=/home/pwuser [e2e-update]=/home/pwuser)
declare -A TARGET=([backend]=backend [frontend]=frontend [e2e]=e2e [e2e-small]=e2e [e2e-update]=e2e)
declare -A STEPS=(
  [backend]="ruff check . && ruff format --check . && pytest -q --cov"
  [frontend]="npm run build && npm run test:coverage"
  [e2e]="npm run test:e2e"
  [e2e-small]="npm run test:e2e:small --"
  # the test output goes to stderr: stdout carries the pictures out of the container, as a tar
  [e2e-update]="npx playwright test ui-states --grep @looks --update-snapshots=changed 1>&2 && tar -cf - tests/e2e/ui-states.spec.ts-snapshots"
)

stages=()
while [ $# -gt 0 ] && [ "$1" != "--" ]; do stages+=("$1"); shift; done
[ $# -eq 0 ] || { shift; [ $# -eq 0 ] || STEPS[e2e-small]+=$(printf ' %q' "$@"); }
[ ${#stages[@]} -gt 0 ] || stages=(backend frontend e2e)
for stage in "${stages[@]}"; do
  [ -n "${STEPS[$stage]:-}" ] || { echo "unknown stage: $stage (backend, frontend, e2e, e2e-small, e2e-update)" >&2; exit 2; }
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
  MSYS_NO_PATHCONV=1 docker build -q -f docker/gate.Dockerfile --target "${TARGET[$stage]}" -t "asm-gate-${TARGET[$stage]}" . >/dev/null
  run() {
    git -c core.autocrlf=false archive --format=tar "$tree" |
      MSYS_NO_PATHCONV=1 docker run --rm -i --ipc=host "asm-gate-${TARGET[$stage]}" \
        sh -ec "tar -xf - -C ${HOME_OF[$stage]}/work && ${STEPS[$stage]}"
  }
  if [ "$stage" = e2e-update ]; then run | tar -xf - -C frontend; else run; fi
done
echo "== gate: passed (${stages[*]})"
