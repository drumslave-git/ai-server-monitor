#!/bin/bash
# Load, video memory and temperature of every NVIDIA GPU. A host without NVIDIA tools is fine.
# param GPU_TEMP_WARN=85 Warn when a GPU reads this many degrees C or more
# param GPU_TEMP_CRIT=95 Critical when a GPU reads this many degrees C or more
export LC_ALL=C
set -u
: "${GPU_TEMP_WARN:=85}" "${GPU_TEMP_CRIT:=95}"

LABEL=GPU S=0 DATA="" FIND="" PERF=""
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

if ! command -v nvidia-smi >/dev/null 2>&1; then
  dat "no NVIDIA GPU tools on this host (nvidia-smi is not installed)"
  fnd INFO "No GPU found (nvidia-smi is not installed)"
  finish "no NVIDIA GPU tools on this host"
fi

csv=$(nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>&1)
rc=$?
if [ "$rc" -ne 0 ]; then
  unknown "nvidia-smi failed: $(printf '%s\n' "$csv" | head -1)"
fi
if [ -z "$csv" ]; then
  dat "nvidia-smi is installed but lists no GPU"
  fnd INFO "nvidia-smi lists no GPU"
  finish "no GPU listed by nvidia-smi"
fi

count=0
text=""
while IFS=',' read -r idx name util used total temp; do
  idx=${idx//[[:space:]]/}
  name=${name#"${name%%[![:space:]]*}"}
  util=${util//[[:space:]]/} used=${used//[[:space:]]/} total=${total//[[:space:]]/} temp=${temp//[[:space:]]/}
  [ -n "$idx" ] || continue
  count=$((count + 1))
  dat "GPU $idx $name: load $util%, memory $used of $total MiB, temperature $temp C"
  perf "'gpu${idx}_temp_c'=$temp;$GPU_TEMP_WARN;$GPU_TEMP_CRIT;;"
  perf "'gpu${idx}_load'=$util%;;;0;100"
  perf "'gpu${idx}_mem_used'=${used}MB;;;0;$total"
  text+="${text:+, }GPU $idx $temp C, load $util%"
  case "$temp" in
    '' | *[!0-9.]*) ;;
    *)
      if awk -v a="$temp" -v b="$GPU_TEMP_CRIT" 'BEGIN { exit !(a + 0 >= b + 0) }'; then
        fnd CRITICAL "GPU $idx ($name) is at $temp C (limit $GPU_TEMP_CRIT C)"
        ev "$idx,$name,$util,$used,$total,$temp"
      elif awk -v a="$temp" -v b="$GPU_TEMP_WARN" 'BEGIN { exit !(a + 0 >= b + 0) }'; then
        fnd WARNING "GPU $idx ($name) is at $temp C (limit $GPU_TEMP_WARN C)"
        ev "$idx,$name,$util,$used,$total,$temp"
      fi
      ;;
  esac
done < <(printf '%s\n' "$csv")

finish "$count GPU, $text"
