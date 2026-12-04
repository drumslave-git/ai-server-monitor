#!/bin/bash
# Containers that are not running as they should: unhealthy, restarting, exited with an error, paused or dead.
# param CRITICAL_NAMES= Extended regex of container names whose trouble is critical, not a warning (for example ^(postgres|traefik)). Empty: nothing is critical.
# param EXITED_HOURS=168 A container that exited with a non-zero code this many hours ago or less is a warning; older ones are only listed
export LC_ALL=C
set -u
: "${CRITICAL_NAMES:=}" "${EXITED_HOURS:=168}"

LABEL=DOCKER S=0 DATA="" FIND="" PERF=""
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
listing=$(docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Image}}' 2>&1) || unknown "docker does not answer: $(printf '%s\n' "$listing" | head -1)"

sev() {
  if [ -n "$CRITICAL_NAMES" ] && [[ $1 =~ $CRITICAL_NAMES ]]; then echo CRITICAL; else echo WARNING; fi
}
hours_ago() {
  awk -v s="$1" 'BEGIN {
    n = 1; if (match(s, /^[0-9]+/)) n = substr(s, RSTART, RLENGTH) + 0
    if (s ~ /second/) h = 0
    else if (s ~ /minute/) h = n / 60
    else if (s ~ /hour/) h = n
    else if (s ~ /day/) h = n * 24
    else if (s ~ /week/) h = n * 168
    else if (s ~ /month/) h = n * 720
    else if (s ~ /year/) h = n * 8760
    else h = 0
    printf "%d", h }'
}

exited_re='^Exited \(([0-9]+)\) (.*) ago'
up=0 unhealthy=0 restarting=0 exited=0 other=0 created=0 exited0=0
upnames="" created_lines="" old_lines="" exited0_names=""
while IFS=$'\t' read -r name status image; do
  [ -n "$name" ] || continue
  line="$name  $status  $image"
  if [[ $status == *"(unhealthy)"* ]]; then
    unhealthy=$((unhealthy + 1))
    fnd "$(sev "$name")" "$name is unhealthy"
    ev "$line"
  elif [[ $status == Restarting* ]]; then
    restarting=$((restarting + 1))
    fnd "$(sev "$name")" "$name is restarting"
    ev "$line"
  elif [[ $status == "Exited (0)"* ]]; then
    exited0=$((exited0 + 1))
    exited0_names+="${exited0_names:+, }$name"
    if [ "$(sev "$name")" = CRITICAL ]; then
      fnd CRITICAL "$name is down (exited with code 0)"
      ev "$line"
    fi
  elif [[ $status == Exited* ]]; then
    exited=$((exited + 1))
    ago=""
    [[ $status =~ $exited_re ]] && ago=${BASH_REMATCH[2]}
    hrs=$(hours_ago "$ago")
    if [ "$(sev "$name")" = CRITICAL ]; then
      fnd CRITICAL "$name is down (exited with an error)"
      ev "$line"
    elif [ "$hrs" -le "$EXITED_HOURS" ]; then
      fnd WARNING "$name exited with an error"
      ev "$line"
    else
      old_lines+="$line"$'\n'
    fi
  elif [[ $status == Created* ]]; then
    created=$((created + 1))
    created_lines+="$line"$'\n'
    if [ "$(sev "$name")" = CRITICAL ]; then
      fnd CRITICAL "$name was created but never started"
      ev "$line"
    fi
  elif [[ $status == Up* && $status != *"(Paused)"* ]]; then
    up=$((up + 1))
    upnames+="${upnames:+, }$name"
  else
    other=$((other + 1))
    fnd "$(sev "$name")" "$name is neither running nor stopped cleanly (paused, dead or being removed)"
    ev "$line"
  fi
done < <(printf '%s\n' "$listing")

dat "counts: $up up, $unhealthy unhealthy, $restarting restarting, $exited exited non-zero, $other other, $created created, $exited0 exited 0"
dat "running: ${upnames:-none}"
[ -n "$exited0_names" ] && dat "exited with code 0 (one-off tasks): $exited0_names"
if [ -n "$old_lines" ]; then
  fnd INFO "Exited with an error more than $EXITED_HOURS hours ago ($(printf '%s' "$old_lines" | grep -c .))"
  ev "$old_lines"
fi
if [ -n "$created_lines" ]; then
  fnd INFO "Created but never started ($created)"
  ev "$created_lines"
fi

perf "'running'=$up;;;0;"
perf "'unhealthy'=$unhealthy;;;0;"
perf "'restarting'=$restarting;;;0;"
perf "'exited_nonzero'=$exited;;;0;"
perf "'other'=$other;;;0;"
perf "'created'=$created;;;0;"
perf "'exited_zero'=$exited0;;;0;"
finish "$up running, $unhealthy unhealthy, $restarting restarting, $exited exited with an error"
