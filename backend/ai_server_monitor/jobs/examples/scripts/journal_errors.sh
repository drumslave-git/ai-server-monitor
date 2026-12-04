#!/bin/bash
# Errors that services logged to the system journal since the previous run (kernel messages and logins have their own checks).
# param JOURNAL_WINDOW=1h How far back to read when there is no previous run (journalctl --since, e.g. 1h or 30min)
# param REPEAT_WARN=10 Warn when one error message repeats this many times in the window
# param RATELIMIT_WARN=100 Messages about rate limiting and suppressed messages are a warning above this many occurrences, else info
export LC_ALL=C
set -u
: "${JOURNAL_WINDOW:=1h}" "${REPEAT_WARN:=10}" "${RATELIMIT_WARN:=100}"

LABEL=JOURNAL S=0 DATA="" FIND="" PERF=""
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

raw=$(journalctl -p err "--since=$since" --no-pager -o short-iso 2>&1) || unknown "journalctl failed: $(printf '%s\n' "$raw" | head -1)"
errs=$(printf '%s\n' "$raw" | grep -E '^[0-9][0-9][0-9][0-9]-' | grep -v ' kernel: ')
total=$(printf '%s\n' "$errs" | grep -c .)
by_message=$(printf '%s\n' "$errs" | grep . | sed -E 's/^[^ ]+ [^ ]+ //; s/\[[0-9]+\]:/:/' | sort | uniq -c | sort -rn)
distinct=$(printf '%s\n' "$by_message" | grep -c .)
top=$(printf '%s\n' "$by_message" | awk 'NR == 1 { print $1 + 0 }')
: "${top:=0}"

limited=$(journalctl "--since=$since" --no-pager -o cat 2>/dev/null |
  grep -E 'callbacks suppressed|rate.?limit|Suppressed [0-9]+ messages' | sed -E 's/[0-9]+/N/g' | sort | uniq -c | sort -rn | head -5)
limited_total=$(printf '%s\n' "$limited" | awk '{ s += $1 } END { print s + 0 }')

dat "errors $span: $total ($distinct distinct messages)"
if [ "$total" -gt 0 ]; then
  dat "errors by message (count, unit: message; top 20):"
  dat "$(printf '%s\n' "$by_message" | head -20)"
  dat "latest errors (time, host, unit: message):"
  dat "$(printf '%s\n' "$errs" | tail -25)"
fi
if [ -n "$limited" ]; then
  dat "rate-limited messages (count, message with numbers as N):"
  dat "$limited"
fi

while read -r count text; do
  [ -n "$text" ] || continue
  if [ "$count" -ge "$REPEAT_WARN" ]; then
    fnd WARNING "repeated $count times: $text"
    ev "$count $text"
  fi
done < <(printf '%s\n' "$by_message")
while read -r count text; do
  [ -n "$text" ] || continue
  if [ "$count" -gt "$RATELIMIT_WARN" ]; then
    fnd WARNING "Messages rate-limited or suppressed ($count times $span): $text"
  else
    fnd INFO "Messages rate-limited or suppressed ($count times $span): $text"
  fi
  ev "$count $text"
done < <(printf '%s\n' "$limited")

perf "'errors'=$total;;;0;"
perf "'distinct_errors'=$distinct;;;0;"
perf "'top_repeat'=$top;$REPEAT_WARN;;0;"
perf "'rate_limited'=$limited_total;;;0;"
finish "$total errors $span ($distinct distinct)"
