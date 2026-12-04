#!/bin/bash
# Logins and failed login attempts since the previous run (SSH, sudo, su).
# param JOURNAL_WINDOW=1h How far back to read when there is no previous run (journalctl --since, e.g. 1h or 30min)
# param FAIL_WARN=5 Warn when one address or one user name has this many failed attempts in the window
# param FAIL_CRIT=10 Critical when a login succeeded from an address with this many failed attempts in the window
export LC_ALL=C
set -u
: "${JOURNAL_WINDOW:=1h}" "${FAIL_WARN:=5}" "${FAIL_CRIT:=10}"

LABEL=LOGINS S=0 DATA="" FIND="" PERF=""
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
if [ -n "${ASM_SINCE:-}" ]; then since="@$ASM_SINCE"; span="since the previous run"; else since="-$JOURNAL_WINDOW"; span="in the last $JOURNAL_WINDOW"; fi

# facility 4 = auth, 10 = authpriv: where sshd, sudo and su log
raw=$(journalctl "--since=$since" --no-pager -o short-iso SYSLOG_FACILITY=4 SYSLOG_FACILITY=10 2>&1) ||
  unknown "journalctl failed: $(printf '%s\n' "$raw" | head -1)"
auth=$(printf '%s\n' "$raw" | grep -E '^[0-9][0-9][0-9][0-9]-')
failed=$(printf '%s\n' "$auth" | grep -iE 'failed|invalid user|authentication failure|not in sudoers')
logins=$(printf '%s\n' "$auth" | grep -iE 'Accepted (password|publickey)|session opened for user root')
nfailed=$(printf '%s\n' "$failed" | grep -c .)
nlogins=$(printf '%s\n' "$logins" | grep -c .)

addr_of() { sed -nE 's/.*(from |rhost=)([0-9a-fA-F:.]+).*/\2/p' | grep -E '[.:]'; }
by_ip=$(printf '%s\n' "$failed" | addr_of | sort | uniq -c | sort -rn)
by_user=$(printf '%s\n' "$failed" |
  sed -nE 's/.*(Failed [a-z-]+ for (invalid user )?|[Ii]nvalid user |user=)([A-Za-z0-9._-]+).*/\3/p' | sort | uniq -c | sort -rn)
by_message=$(printf '%s\n' "$failed" | grep . | sed -E 's/^[^ ]+ [^ ]+ //; s/port [0-9]+//; s/\[[0-9]+\]:/:/' | sort | uniq -c | sort -rn)
top_ip=$(printf '%s\n' "$by_ip" | awk 'NR == 1 { print $1 + 0 }')
: "${top_ip:=0}"

dat "failed attempts $span: $nfailed, successful logins: $nlogins"
if [ "$nfailed" -gt 0 ]; then
  dat "failed attempts by message (count, message; top 15):"
  dat "$(printf '%s\n' "$by_message" | head -15)"
  dat "failed attempts by address (count, address; top 10):"
  dat "$(printf '%s\n' "$by_ip" | head -10)"
  dat "failed attempts by user name (count, user; top 10):"
  dat "$(printf '%s\n' "$by_user" | head -10)"
fi
if [ "$nlogins" -gt 0 ]; then
  dat "successful logins (time, host, message; last 15):"
  dat "$(printf '%s\n' "$logins" | tail -15)"
fi

while read -r count ip; do
  [ -n "$ip" ] || continue
  if [ "$count" -ge "$FAIL_WARN" ]; then
    fnd WARNING "$count failed login attempts from $ip $span"
    ev "$(printf '%s\n' "$failed" | grep -F -- "$ip" | tail -3)"
  fi
done < <(printf '%s\n' "$by_ip")
while read -r count user; do
  [ -n "$user" ] || continue
  if [ "$count" -ge "$FAIL_WARN" ]; then
    fnd WARNING "$count failed login attempts for user $user $span"
    ev "$(printf '%s\n' "$failed" | grep -F -- "$user" | tail -3)"
  fi
done < <(printf '%s\n' "$by_user")
sudoers=$(printf '%s\n' "$failed" | grep -i 'not in sudoers')
if [ -n "$sudoers" ]; then
  fnd WARNING "sudo refused: user not in sudoers ($(printf '%s\n' "$sudoers" | grep -c .) times $span)"
  ev "$(printf '%s\n' "$sudoers" | tail -3)"
fi
while IFS= read -r line; do
  [ -n "$line" ] || continue
  ip=$(printf '%s\n' "$line" | addr_of | tail -1)
  [ -n "$ip" ] || continue
  n=$(printf '%s\n' "$by_ip" | awk -v ip="$ip" '$2 == ip { print $1 + 0 }')
  if [ -n "$n" ] && [ "$n" -ge "$FAIL_CRIT" ]; then
    fnd CRITICAL "successful login from $ip, which failed $n times $span"
    ev "$line"
    ev "$(printf '%s\n' "$failed" | grep -F -- "$ip" | tail -2)"
  fi
done < <(printf '%s\n' "$logins")

perf "'failed_attempts'=$nfailed;;;0;"
perf "'top_address_failures'=$top_ip;$FAIL_WARN;$FAIL_CRIT;0;"
perf "'successful_logins'=$nlogins;;;0;"
finish "$nfailed failed attempts, $nlogins successful logins $span"
