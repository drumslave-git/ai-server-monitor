#!/bin/bash
# Failed systemd units and the state of the system, with the reason each unit failed.
# param ESSENTIAL_UNITS=^(ssh|sshd|networking|systemd-networkd|NetworkManager|docker|containerd|cron)[.]service$|[.]mount$ Extended regex of unit names whose failure is critical, not a warning (ssh, networking, docker, cron, mounts)
export LC_ALL=C
set -u
: "${ESSENTIAL_UNITS:=^(ssh|sshd|networking|systemd-networkd|NetworkManager|docker|containerd|cron)[.]service\$|[.]mount\$}"

LABEL=SYSTEMD S=0 DATA="" FIND="" PERF=""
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

method="" state="" failed=""
if command -v varlinkctl >/dev/null 2>&1 &&
  describe=$(varlinkctl call /run/systemd/io.systemd.Manager io.systemd.Manager.Describe '{}' 2>/dev/null); then
  method=varlink
  state=$(printf '%s\n' "$describe" | grep -oE '"SystemState":"[^"]*"' | cut -d'"' -f4)
  units=$(varlinkctl call --more /run/systemd/io.systemd.Manager io.systemd.Unit.List '{}' 2>/dev/null)
  failed=$(printf '%s\n' "$units" | grep '"ActiveState":"failed"' | grep -oE '"ID":"[^"]*"' | cut -d'"' -f4)
elif command -v systemctl >/dev/null 2>&1 &&
  listed=$(systemctl list-units --failed --plain --no-legend --no-pager 2>/dev/null); then
  method=systemctl
  state=$(systemctl is-system-running 2>/dev/null)
  failed=$(printf '%s\n' "$listed" | awk 'NF { print $1 }')
else
  unknown "cannot ask systemd: varlinkctl and systemctl are missing or do not answer"
fi
count=$(printf '%s\n' "$failed" | grep -c .)

dat "system state: ${state:-unknown} (asked with $method), failed units: $count"
[ -n "$failed" ] && dat "failed: $(printf '%s\n' "$failed" | paste -sd, - | sed 's/,/, /g')"

while IFS= read -r unit; do
  [ -n "$unit" ] || continue
  log=""
  if command -v journalctl >/dev/null 2>&1; then
    log=$(journalctl -u "$unit" -n 15 --no-pager -o short-iso 2>/dev/null | grep -v '^-- ')
  fi
  why=$(printf '%s\n' "$log" | grep -iE 'error|fail|denied|exit-code' | tail -3)
  [ -n "$why" ] || why=$(printf '%s\n' "$log" | tail -3)
  [ -n "$why" ] || why="no journal lines for $unit"
  if [[ $unit =~ $ESSENTIAL_UNITS ]]; then
    fnd CRITICAL "$unit failed"
  else
    fnd WARNING "$unit failed"
  fi
  ev "$why"
done < <(printf '%s\n' "$failed")

if [ "$count" -eq 0 ] && [ "$state" = degraded ]; then
  fnd WARNING "the system state is degraded but no failed unit was found"
elif [ -n "$state" ] && [ "$state" != running ] && [ "$state" != degraded ]; then
  fnd INFO "the system state is $state"
fi

perf "'failed_units'=$count;;;0;"
finish "system ${state:-state unknown}, $count failed units"
