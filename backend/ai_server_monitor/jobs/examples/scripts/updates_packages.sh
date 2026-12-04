#!/bin/bash
# Pending package updates on a Debian or Ubuntu host, and how old the package lists are.
# param LISTS_CRIT_DAYS=30 Critical when the package lists were updated more than this many days ago
export LC_ALL=C
set -u
: "${LISTS_CRIT_DAYS:=30}"

LABEL=UPDATES S=0 DATA="" FIND="" PERF=""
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

command -v apt >/dev/null 2>&1 || unknown "apt is not installed on this host (this check is for Debian and Ubuntu)"
upgradable=$(apt list --upgradable 2>/dev/null | grep -v '^Listing')
security=$(printf '%s\n' "$upgradable" | grep -i security)
total=$(printf '%s\n' "$upgradable" | grep -c .)
nsecurity=$(printf '%s\n' "$security" | grep -c .)

age_days="" listed=""
if cache=$(stat -c '%Y %y' /var/cache/apt/pkgcache.bin 2>/dev/null) && [ -n "$cache" ]; then
  epoch=${cache%% *}
  listed=${cache#* }
  age_days=$(awk -v n="$(date +%s)" -v m="$epoch" 'BEGIN { printf "%d", (n - m) / 86400 }')
fi

dat "upgradable: $total, security: $nsecurity"
if [ "$total" -gt 0 ]; then
  dat "upgradable packages: $(printf '%s\n' "$upgradable" | sed 's#/.*##' | paste -sd, - | sed 's/,/, /g')"
fi
if [ -n "$age_days" ]; then
  dat "package lists updated: $listed ($age_days days ago)"
else
  dat "package lists updated: unknown (/var/cache/apt/pkgcache.bin not readable)"
  fnd INFO "Age of the package lists is unknown"
fi

if [ -n "$age_days" ] && [ "$age_days" -gt "$LISTS_CRIT_DAYS" ]; then
  fnd CRITICAL "package lists are $age_days days old (more than $LISTS_CRIT_DAYS)"
  ev "pkgcache.bin modified $listed"
fi
if [ "$nsecurity" -gt 0 ]; then
  fnd WARNING "$nsecurity security updates pending"
  ev "$(printf '%s\n' "$security" | head -30)"
fi

perf "'upgradable'=$total;;;0;"
perf "'security'=$nsecurity;0;;0;"
[ -n "$age_days" ] && perf "'lists_age_days'=$age_days;;$LISTS_CRIT_DAYS;0;"
text="$total updates pending, $nsecurity security"
[ -n "$age_days" ] && text+=", package lists $age_days days old"
finish "$text"
