#!/bin/bash
# CPU and memory of every running container, and the disk space Docker uses.
# param MEM_WARN=90 Warn when a container uses more than this percent of its memory limit
export LC_ALL=C
set -u
: "${MEM_WARN:=90}"

LABEL="DOCKER RESOURCES" S=0 DATA="" FIND="" PERF=""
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
stats=$(docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}' 2>&1) ||
  unknown "docker does not answer: $(printf '%s\n' "$stats" | head -1)"

# cpu%, mem%, name, usage: numbers first so that sort can order them
rows=$(printf '%s\n' "$stats" | awk -F'\t' 'NF >= 4 { c = $2; m = $4; sub(/%/, "", c); sub(/%/, "", m); printf "%.2f\t%.2f\t%s\t%s\n", c, m, $1, $3 }')
# shellcheck disable=SC2016  # awk program, the dollars are awk fields
shape='BEGIN { FS = "\t" } { printf "%s  cpu %s%%  memory %s%% (%s)\n", $3, $1, $2, $4 }'
containers=$(printf '%s\n' "$rows" | grep -c .)
above=$(printf '%s\n' "$rows" | awk -F'\t' -v w="$MEM_WARN" 'NF && $2 + 0 > w + 0 { n++ } END { print n + 0 }')
cpu_total=$(printf '%s\n' "$rows" | awk -F'\t' 'NF { s += $1 } END { printf "%.1f", s }')
cpu_max=$(printf '%s\n' "$rows" | awk -F'\t' 'NF && $1 + 0 > m { m = $1 + 0 } END { printf "%.1f", m }')
mem_max=$(printf '%s\n' "$rows" | awk -F'\t' 'NF && $2 + 0 > m { m = $2 + 0 } END { printf "%.1f", m }')

dat "counts: $containers containers, $above above $MEM_WARN% of their memory limit"
dat "by CPU (top 10):"
dat "$(printf '%s\n' "$rows" | sort -t $'\t' -k1,1gr | head -10 | awk "$shape")"
dat "by memory % of the limit (top 10):"
dat "$(printf '%s\n' "$rows" | sort -t $'\t' -k2,2gr | head -10 | awk "$shape")"
if sysdf=$(docker system df 2>&1); then
  dat "docker system df:"
  dat "$sysdf"
else
  dat "docker system df failed: $(printf '%s\n' "$sysdf" | head -1)"
fi

if [ "$above" -gt 0 ]; then
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name=${line%%$'\t'*}
    fnd WARNING "$name uses more than $MEM_WARN% of its memory limit"
    ev "${line//$'\t'/  }"
  done < <(printf '%s\n' "$stats" | awk -F'\t' -v w="$MEM_WARN" 'NF >= 4 { m = $4; sub(/%/, "", m); if (m + 0 > w + 0) print }')
fi

perf "'containers'=$containers;;;0;"
perf "'cpu_total'=$cpu_total%;;;0;"
perf "'cpu_max'=$cpu_max%;;;0;"
perf "'mem_max'=$mem_max%;$MEM_WARN;;0;100"
perf "'above_mem_limit'=$above;;;0;"
finish "$containers containers, $above above $MEM_WARN% of their memory limit, CPU total $cpu_total%"
