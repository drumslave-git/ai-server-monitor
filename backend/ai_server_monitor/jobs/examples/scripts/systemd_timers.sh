#!/bin/bash
# Whether the systemd timers ran, and whether the services they start failed.
# param TIMER_WINDOW=24h How far back to look for failed runs (journalctl --since, e.g. 24h)
# param TIMER_STALE_DAYS=14 Warn when a persistent timer last ran more than this many days ago
export LC_ALL=C
set -u
: "${TIMER_WINDOW:=24h}" "${TIMER_STALE_DAYS:=14}"

LABEL="SYSTEMD TIMERS" S=0 DATA="" FIND="" PERF=""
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

command -v journalctl >/dev/null 2>&1 || unknown "journalctl is not installed on this host"
now=$(date +%s)

# shellcheck disable=SC2012  # ls of two fixed directories, names are unit files
timers=$(ls /etc/systemd/system/timers.target.wants/ /usr/lib/systemd/system/timers.target.wants/ 2>/dev/null | sed -n '/[.]timer$/p' | sort -u)
ntimers=$(printf '%s\n' "$timers" | grep -c .)
stamps=$(stat -c '%Y %n' /var/lib/systemd/timers/stamp-* 2>/dev/null)
raw=$(journalctl _PID=1 -p warning "--since=-$TIMER_WINDOW" --no-pager -o short-iso 2>&1) ||
  unknown "journalctl failed: $(printf '%s\n' "$raw" | head -1)"
failed=$(printf '%s\n' "$raw" | grep -E '^[0-9][0-9][0-9][0-9]-' | grep -i 'failed with result')
nfailed=$(printf '%s\n' "$failed" | grep -c .)

stale=0 oldest=0
ages=""
while read -r mtime path; do
  [ -n "$path" ] || continue
  timer=${path##*/stamp-}
  days=$(awk -v n="$now" -v m="$mtime" 'BEGIN { printf "%d", (n - m) / 86400 }')
  ages+="$timer  last ran $days days ago"$'\n'
  if [ "$days" -gt "$oldest" ]; then oldest=$days; fi
  if [ "$days" -gt "$TIMER_STALE_DAYS" ]; then
    stale=$((stale + 1))
    fnd WARNING "timer $timer last ran $days days ago (more than $TIMER_STALE_DAYS)"
    ev "$mtime $path"
  fi
done < <(printf '%s\n' "$stamps")

units=$(printf '%s\n' "$failed" | sed -nE 's/.* ([^ ]+[.]service): Failed with result.*/\1/p' | sort | uniq -c | sort -rn)
while read -r count unit; do
  [ -n "$unit" ] || continue
  fnd WARNING "$unit failed $count times in the last $TIMER_WINDOW"
  ev "$(printf '%s\n' "$failed" | grep -F -- "$unit" | tail -3)"
done < <(printf '%s\n' "$units")
if [ "$nfailed" -gt 0 ] && [ -z "$units" ]; then
  fnd WARNING "$nfailed failed runs in the last $TIMER_WINDOW"
  ev "$(printf '%s\n' "$failed" | tail -5)"
fi

dat "enabled timers ($ntimers): $(printf '%s\n' "$timers" | paste -sd, - | sed 's/,/, /g')"
if [ -n "$ages" ]; then
  dat "persistent timers (last run):"
  dat "$ages"
else
  dat "no persistent timer stamps found"
fi
dat "failed runs in the last $TIMER_WINDOW: $nfailed"

perf "'timers_enabled'=$ntimers;;;0;"
perf "'failed_runs'=$nfailed;;;0;"
perf "'oldest_run_days'=$oldest;$TIMER_STALE_DAYS;;0;"
finish "$ntimers timers enabled, $nfailed failed runs in the last $TIMER_WINDOW, $stale stale"
