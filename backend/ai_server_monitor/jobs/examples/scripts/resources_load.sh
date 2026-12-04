#!/bin/bash
# CPU load, memory, swap and temperatures of this host, and the processes that use the most.
# param LOAD_WARN=1 Warn when the 15-minute load is at least this many times the number of cores
# param LOAD_CRIT=2 Critical when the 15-minute load is above this many times the number of cores
# param MEM_WARN=10 Warn when less than this percent of memory is available
# param MEM_CRIT=3 Critical when less than this percent of memory is available
# param SWAP_WARN=50 Warn when more than this percent of swap is used
# param TEMP_WARN=85 Warn when a sensor reads this many degrees C or more
# param TEMP_CRIT=95 Critical when a sensor reads this many degrees C or more
export LC_ALL=C
set -u
: "${LOAD_WARN:=1}" "${LOAD_CRIT:=2}" "${MEM_WARN:=10}" "${MEM_CRIT:=3}"
: "${SWAP_WARN:=50}" "${TEMP_WARN:=85}" "${TEMP_CRIT:=95}"

LABEL=LOAD S=0 DATA="" FIND="" PERF=""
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
ge() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 >= b + 0) }'; }
gt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 > b + 0) }'; }
lt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 < b + 0) }'; }

for tool in nproc free ps awk; do
  command -v "$tool" >/dev/null 2>&1 || unknown "$tool is not installed on this host"
done

cores=$(nproc 2>/dev/null)
case "$cores" in '' | *[!0-9]*) cores=1 ;; esac
loadavg=$(cat /proc/loadavg 2>/dev/null) || unknown "cannot read /proc/loadavg"
read -r l1 l5 l15 tasks _ <<<"$loadavg"
load_warn=$(awk -v c="$cores" -v r="$LOAD_WARN" 'BEGIN { printf "%.2f", c * r }')
load_crit=$(awk -v c="$cores" -v r="$LOAD_CRIT" 'BEGIN { printf "%.2f", c * r }')

freeout=$(free -m 2>/dev/null) || unknown "free failed"
mem_total=$(printf '%s\n' "$freeout" | awk '/^Mem:/ { print $2 + 0 }')
mem_avail=$(printf '%s\n' "$freeout" | awk '/^Mem:/ { print (NF >= 7 ? $7 : $4) + 0 }')
swap_total=$(printf '%s\n' "$freeout" | awk '/^Swap:/ { print $2 + 0 }')
swap_used=$(printf '%s\n' "$freeout" | awk '/^Swap:/ { print $3 + 0 }')
: "${mem_total:=0}" "${mem_avail:=0}" "${swap_total:=0}" "${swap_used:=0}"
avail_pct=$(awk -v t="$mem_total" -v a="$mem_avail" 'BEGIN { printf "%.1f", (t > 0 ? a * 100 / t : 0) }')
used_pct=$(awk -v p="$avail_pct" 'BEGIN { printf "%.1f", 100 - p }')
swap_pct=$(awk -v t="$swap_total" -v u="$swap_used" 'BEGIN { printf "%.1f", (t > 0 ? u * 100 / t : 0) }')
mem_warn_used=$(awk -v w="$MEM_WARN" 'BEGIN { printf "%.1f", 100 - w }')
mem_crit_used=$(awk -v w="$MEM_CRIT" 'BEGIN { printf "%.1f", 100 - w }')

temps() {
  if command -v sensors >/dev/null 2>&1; then
    sensors 2>/dev/null | awk -F: '/°C/ { n = $1; v = $2; sub(/°C.*/, "", v); gsub(/[+ ]/, "", v); if (v ~ /^-?[0-9.]+$/) printf "%s %s\n", n, v }'
  fi
}
readings=$(temps)
if [ -z "$readings" ]; then
  readings=$(for z in /sys/class/thermal/thermal_zone*; do
    [ -r "$z/temp" ] || continue
    printf '%s %s\n' "$(cat "$z/type" 2>/dev/null)" "$(cat "$z/temp" 2>/dev/null)"
  done | awk 'NF >= 2 && $NF ~ /^-?[0-9]+$/ { v = $NF / 1000; $NF = ""; sub(/ +$/, ""); printf "%s %.1f\n", $0, v }')
fi
tmax=$(printf '%s\n' "$readings" | awk 'NF { v = $NF + 0; if (!s || v > m) { m = v; s = 1 } } END { if (s) printf "%.1f", m }')

dat "load: $l1 $l5 $l15 (1, 5, 15 minutes) on $cores cores, running/total tasks $tasks"
dat "memory MB: total $mem_total, available $mem_avail ($avail_pct%), swap total $swap_total, used $swap_used ($swap_pct%)"
dat "top by CPU (pid user command %cpu %mem):"
dat "$(ps -eo pid,user,comm,%cpu,%mem --sort=-%cpu 2>/dev/null | head -6 | tail -n +2)"
dat "top by memory (pid user command %cpu %mem):"
dat "$(ps -eo pid,user,comm,%cpu,%mem --sort=-%mem 2>/dev/null | head -6 | tail -n +2)"
if [ -n "$readings" ]; then
  dat "temperatures (degrees C):"
  dat "$readings"
else
  dat "temperatures: no sensors on this host"
fi

if gt "$l15" "$load_crit"; then
  fnd CRITICAL "load is above $LOAD_CRIT times the cores ($l15 on $cores cores)"
  ev "/proc/loadavg: $loadavg"
elif ge "$l15" "$load_warn"; then
  fnd WARNING "load is $LOAD_WARN to $LOAD_CRIT times the cores ($l15 on $cores cores)"
  ev "/proc/loadavg: $loadavg"
fi
if lt "$avail_pct" "$MEM_CRIT"; then
  fnd CRITICAL "only $avail_pct% of memory is available"
  ev "$(printf '%s\n' "$freeout" | grep '^Mem:')"
elif lt "$avail_pct" "$MEM_WARN"; then
  fnd WARNING "only $avail_pct% of memory is available"
  ev "$(printf '%s\n' "$freeout" | grep '^Mem:')"
fi
if gt "$swap_pct" "$SWAP_WARN"; then
  fnd WARNING "swap is $swap_pct% used"
  ev "$(printf '%s\n' "$freeout" | grep '^Swap:')"
fi
while IFS= read -r line; do
  [ -n "$line" ] || continue
  case "${line%% *}" in
    C) fnd CRITICAL "temperature at $TEMP_CRIT C or more: ${line#? }" ;;
    W) fnd WARNING "temperature at $TEMP_WARN C or more: ${line#? }" ;;
  esac
done < <(printf '%s\n' "$readings" | awk -v w="$TEMP_WARN" -v c="$TEMP_CRIT" 'NF { v = $NF + 0; if (v >= c + 0) print "C " $0; else if (v >= w + 0) print "W " $0 }')

perf "'load1'=$l1;;;0;"
perf "'load5'=$l5;;;0;"
perf "'load15'=$l15;$load_warn;$load_crit;0;"
perf "'mem_used'=$used_pct%;$mem_warn_used;$mem_crit_used;0;100"
perf "'swap_used'=$swap_pct%;$SWAP_WARN;;0;100"
[ -n "$tmax" ] && perf "'temp_max_c'=$tmax;$TEMP_WARN;$TEMP_CRIT;;"
text="load15 $l15 on $cores cores, memory $avail_pct% available, swap $swap_pct% used"
[ -n "$tmax" ] && text+=", hottest sensor $tmax C"
finish "$text"
