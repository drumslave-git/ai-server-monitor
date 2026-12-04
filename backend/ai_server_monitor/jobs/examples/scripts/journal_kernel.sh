#!/bin/bash
# Kernel warnings and errors since the previous run: out-of-memory kills, disk and hardware errors, crashed programs.
# param JOURNAL_WINDOW=1h How far back to read when there is no previous run (journalctl --since, e.g. 1h or 30min)
# param REPEAT_WARN=5 Warn when the same kernel message repeats this many times in the window
# param CRIT_PATTERN=Out.of.memory|oom-kill|Killed.process|I/O.error|EXT4-fs.error|XFS.*[Ee]rror|Buffer.I/O|Remounting.filesystem.read-only|Machine.check|mce:|EDAC|ata[0-9.]+:.*(error|exception|failed)|segfault Extended regex, case-insensitive, of kernel messages that are critical (a dot matches a space)
export LC_ALL=C
set -u
: "${JOURNAL_WINDOW:=1h}" "${REPEAT_WARN:=5}"
: "${CRIT_PATTERN:=Out.of.memory|oom-kill|Killed.process|I/O.error|EXT4-fs.error|XFS.*[Ee]rror|Buffer.I/O|Remounting.filesystem.read-only|Machine.check|mce:|EDAC|ata[0-9.]+:.*(error|exception|failed)|segfault}"

LABEL=KERNEL S=0 DATA="" FIND="" PERF=""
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

raw=$(journalctl -k -p warning "--since=$since" --no-pager -o short-iso 2>&1) || unknown "journalctl failed: $(printf '%s\n' "$raw" | head -1)"
lines=$(printf '%s\n' "$raw" | grep -E '^[0-9][0-9][0-9][0-9]-')
total=$(printf '%s\n' "$lines" | grep -c .)
by_message=$(printf '%s\n' "$lines" | grep . | sed -E 's/^[^ ]+ [^ ]+ kernel: //' | sort | uniq -c | sort -rn)
distinct=$(printf '%s\n' "$by_message" | grep -c .)
top=$(printf '%s\n' "$by_message" | awk 'NR == 1 { print $1 + 0 }')
: "${top:=0}"

crit=0
while read -r count text; do
  [ -n "$text" ] || continue
  if printf '%s\n' "$text" | grep -qiE -- "$CRIT_PATTERN"; then
    crit=$((crit + 1))
    fnd CRITICAL "kernel: $text ($count times $span)"
    ev "$count $text"
  elif [ "$count" -ge "$REPEAT_WARN" ]; then
    fnd WARNING "kernel message repeated $count times $span: $text"
    ev "$count $text"
  fi
done < <(printf '%s\n' "$by_message")

dat "kernel warnings and errors $span: $total ($distinct distinct messages)"
if [ "$total" -gt 0 ]; then
  dat "by message (count, message; top 15):"
  dat "$(printf '%s\n' "$by_message" | head -15)"
  dat "latest (time, host, message):"
  dat "$(printf '%s\n' "$lines" | tail -15)"
fi

perf "'kernel_warnings'=$total;;;0;"
perf "'distinct'=$distinct;;;0;"
perf "'critical_messages'=$crit;;;0;"
perf "'top_repeat'=$top;$REPEAT_WARN;;0;"
finish "$total kernel warnings $span ($distinct distinct, $crit critical)"
