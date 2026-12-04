#!/bin/bash
# Whether the server needs a reboot after updates, since when, and which packages asked for it.
# param REBOOT_CRIT_DAYS=14 Critical when a reboot has been required for more than this many days
export LC_ALL=C
set -u
: "${REBOOT_CRIT_DAYS:=14}"

LABEL=REBOOT S=0 DATA="" FIND="" PERF=""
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

up_text=$(uptime -p 2>/dev/null)
up_days=$(cat /proc/uptime 2>/dev/null | awk '{ printf "%.1f", $1 / 86400 }')
dat "uptime: ${up_text:-unknown}"

if required=$(stat -c '%Y %y' /run/reboot-required 2>/dev/null) && [ -n "$required" ]; then
  epoch=${required%% *}
  since=${required#* }
  days=$(awk -v n="$(date +%s)" -v m="$epoch" 'BEGIN { printf "%d", (n - m) / 86400 }')
  pkgs=$(cat /run/reboot-required.pkgs 2>/dev/null | sort -u)
  dat "reboot required since $since ($days days ago)"
  dat "packages that asked for it: $(printf '%s\n' "$pkgs" | paste -sd, - | sed 's/,/, /g')"
  if [ "$days" -gt "$REBOOT_CRIT_DAYS" ]; then
    fnd CRITICAL "a reboot has been required for $days days (more than $REBOOT_CRIT_DAYS)"
  else
    fnd WARNING "a reboot is required (since $since)"
  fi
  ev "/run/reboot-required: $since"
  ev "$pkgs"
  perf "'reboot_required'=1;0;;0;1"
  perf "'reboot_days'=$days;;$REBOOT_CRIT_DAYS;0;"
  text="reboot required for $days days"
else
  dat "no reboot required (/run/reboot-required does not exist)"
  perf "'reboot_required'=0;0;;0;1"
  text="no reboot required"
fi
[ -n "$up_days" ] && perf "'uptime_days'=$up_days;;;0;"
finish "$text, ${up_text:-uptime unknown}"
