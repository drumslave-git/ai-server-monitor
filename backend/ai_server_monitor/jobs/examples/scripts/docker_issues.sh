#!/bin/bash
# Trouble inside the containers: error lines in their logs, restarts and out-of-memory kills.
# param RESTARTS_WARN=0 Warn when a container has been restarted more than this many times (Docker counts from when the container was created)
# param ERRORS_WARN=10 Warn when a container logged at least this many error lines since the previous run
# param LOG_WINDOW=1h How far back to read the logs when there is no previous run (docker logs --since, e.g. 1h or 30m)
# param ERROR_PATTERN=error|fatal|panic|exception Extended regex, case-insensitive, that marks a log line as an error
export LC_ALL=C
set -u
: "${RESTARTS_WARN:=0}" "${ERRORS_WARN:=10}" "${LOG_WINDOW:=1h}" "${ERROR_PATTERN:=error|fatal|panic|exception}"

LABEL="DOCKER ISSUES" S=0 DATA="" FIND="" PERF=""
fnd() { case "$1" in CRITICAL) [ "$S" -lt 2 ] && S=2 ;; WARNING) [ "$S" -lt 1 ] && S=1 ;; esac; FIND+="$1: $2"$'\n'; }
ev() { local t=$1; t=${t%$'\n'}; [ -n "$t" ] && FIND+="$(printf '%s\n' "$t" | sed 's/^/  /')"$'\n'; }
dat() { local t=$1; t=${t%$'\n'}; [ -n "$t" ] && DATA+="$(printf '%s\n' "$t" | sed 's/^/  /')"$'\n'; }
perf() { PERF+="${PERF:+ }$1"; }
finish() {
  local words=(OK WARNING CRITICAL)
  printf '%s %s - %s' "$LABEL" "${words[$S]}" "$1"
  [ -n "$PERF" ] && printf ' | %s' "$PERF"
  printf '\n'
  printf '%s%s' "$DATA" "$FIND" | sed 's/|/¦/g'
  exit "$S"
}
unknown() { printf '%s UNKNOWN - %s\n' "$LABEL" "$1"; printf '  %s\n' "$1"; exit 3; }

command -v docker >/dev/null 2>&1 || unknown "the docker CLI is not installed on this host"
idlist=$(docker ps -aq 2>&1) || unknown "docker does not answer: $(printf '%s\n' "$idlist" | head -1)"
mapfile -t ids < <(printf '%s\n' "$idlist" | grep .)
since=${ASM_SINCE:-}
[ -n "$since" ] || since=$LOG_WINDOW

total=${#ids[@]} restarted=0 oom=0
if [ "$total" -gt 0 ]; then
  inspected=$(docker inspect --format '{{.Name}} restarts={{.RestartCount}} oom_killed={{.State.OOMKilled}} exit={{.State.ExitCode}}' "${ids[@]}" 2>&1) ||
    unknown "docker inspect failed: $(printf '%s\n' "$inspected" | head -1)"
  dat "restarts, OOM kills and exit codes of $total containers:"
  dat "$inspected"
  while read -r name r o e; do
    [ -n "$name" ] || continue
    name=${name#/}
    restarts=${r#restarts=} killed=${o#oom_killed=}
    case "$restarts" in '' | *[!0-9]*) restarts=0 ;; esac
    if [ "$killed" = true ]; then
      oom=$((oom + 1))
      fnd CRITICAL "$name was killed for lack of memory"
      ev "/$name restarts=$restarts oom_killed=$killed $e"
    fi
    if [ "$restarts" -gt 0 ]; then restarted=$((restarted + 1)); fi
    if [ "$restarts" -gt "$RESTARTS_WARN" ]; then
      fnd WARNING "$name was restarted $restarts times"
      ev "/$name restarts=$restarts oom_killed=$killed $e"
    fi
  done < <(printf '%s\n' "$inspected")
fi

checked=0 with_errors=0 error_lines=0 counts=""
while IFS= read -r c; do
  [ -n "$c" ] || continue
  checked=$((checked + 1))
  matched=$(docker logs --since "$since" "$c" 2>&1 | grep -iE -- "$ERROR_PATTERN")
  [ -n "$matched" ] || continue
  n=$(printf '%s\n' "$matched" | grep -c .)
  with_errors=$((with_errors + 1))
  error_lines=$((error_lines + n))
  counts+="$n $c"$'\n'
  if [ "$n" -ge "$ERRORS_WARN" ]; then
    fnd WARNING "$c logged $n error lines"
    ev "$(printf '%s\n' "$matched" | tail -5)"
  fi
done < <(docker ps --format '{{.Names}}' 2>/dev/null)

dat "error lines per running container since $since ($checked containers read, $with_errors with errors, $error_lines lines):"
if [ -n "$counts" ]; then
  dat "$(printf '%s' "$counts" | sort -rn | head -10)"
else
  dat "no error lines"
fi

perf "'restarted'=$restarted;;;0;"
perf "'oom_killed'=$oom;;0;0;"
perf "'containers_with_errors'=$with_errors;;;0;"
perf "'error_lines'=$error_lines;;;0;"
finish "$restarted of $total containers restarted, $oom OOM kills, $with_errors containers log errors"
