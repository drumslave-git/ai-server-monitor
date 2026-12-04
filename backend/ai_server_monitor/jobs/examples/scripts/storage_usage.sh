#!/bin/bash
# Disk space and inodes of the host's real filesystems, with the biggest directories of any that fill up.
# param SPACE_WARN=85 Warn when a filesystem's space or inodes are this percent used or more
# param SPACE_CRIT=95 Critical when a filesystem's space or inodes are this percent used or more
# param ROOT_FREE_GB_CRIT=5 Critical when the root filesystem has less than this many GB free
# param EXCLUDE= Mount points to skip, separated by spaces
export LC_ALL=C
set -u
: "${SPACE_WARN:=85}" "${SPACE_CRIT:=95}" "${ROOT_FREE_GB_CRIT:=5}" "${EXCLUDE:=}"

LABEL=STORAGE S=0 DATA="" FIND="" PERF=""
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
lt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 < b + 0) }'; }

command -v df >/dev/null 2>&1 || unknown "df is not installed on this host"
skip=(-x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs)
space=$(df -PhT "${skip[@]}" 2>&1) || unknown "df failed: $(printf '%s\n' "$space" | head -1)"
inodes=$(df -PiT "${skip[@]}" 2>/dev/null)

# one row per filesystem: mount, type, size, used, avail, percent, avail in GB, the df line
rows=$(printf '%s\n' "$space" | awk -v ex="$EXCLUDE" '
  BEGIN { n = split(ex, e, " "); for (i = 1; i <= n; i++) skip[e[i]] = 1 }
  NR > 1 && NF >= 7 {
    mount = $7; for (i = 8; i <= NF; i++) mount = mount " " $i
    if (mount in skip) next
    v = $5 + 0; u = substr($5, length($5))
    if (u == "K") v = v / 1048576; else if (u == "M") v = v / 1024; else if (u == "T") v = v * 1024
    else if (u == "P") v = v * 1048576; else if (u != "G") v = v / 1073741824
    p = $6; sub(/%/, "", p)
    printf "%s\t%s\t%s\t%s\t%s\t%s\t%.2f\t%s\n", mount, $2, $3, $4, $5, p, v, $0
  }')
irows=$(printf '%s\n' "$inodes" | awk -v ex="$EXCLUDE" '
  BEGIN { n = split(ex, e, " "); for (i = 1; i <= n; i++) skip[e[i]] = 1 }
  NR > 1 && NF >= 7 {
    mount = $7; for (i = 8; i <= NF; i++) mount = mount " " $i
    if (mount in skip) next
    p = $6; sub(/%/, "", p)
    printf "%s\t%s\t%s\n", mount, p, $0
  }')

count=0 worst=0
table=""
while IFS=$'\t' read -r mount type size used avail pct availgb line; do
  [ -n "$mount" ] || continue
  count=$((count + 1))
  ipct=$(printf '%s\n' "$irows" | awk -F'\t' -v m="$mount" '$1 == m { print $2; exit }')
  case "$ipct" in '' | *[!0-9.]*) ipct_text=n/a ipct="" ;; *) ipct_text="$ipct%" ;; esac
  table+="$mount  $type  size $size  used $used  free $avail  space $pct%  inodes $ipct_text"$'\n'
  quoted=${mount//\'/\'\'}
  perf "'$quoted'=$pct%;$SPACE_WARN;$SPACE_CRIT;0;100"
  [ -n "$ipct" ] && perf "'$quoted inodes'=$ipct%;$SPACE_WARN;$SPACE_CRIT;0;100"
  if ge "$pct" "$worst"; then worst=$pct; fi
  big=""
  if ge "$pct" "$SPACE_CRIT"; then
    fnd CRITICAL "$mount is $pct% full ($avail free)"
    big=1
  elif ge "$pct" "$SPACE_WARN"; then
    fnd WARNING "$mount is $pct% full ($avail free)"
    big=1
  fi
  if [ -n "$big" ]; then
    ev "$line"
    ev "biggest directories of $mount (size, path):"
    ev "$(du -xh --max-depth=1 "$mount" 2>/dev/null | sort -h | tail -6 | sed '$d')"
  fi
  if [ "$mount" = "/" ] && lt "$availgb" "$ROOT_FREE_GB_CRIT"; then
    fnd CRITICAL "/ has only $avail free (less than $ROOT_FREE_GB_CRIT GB)"
    ev "$line"
  fi
  if [ -n "$ipct" ]; then
    if ge "$ipct" "$SPACE_CRIT"; then
      fnd CRITICAL "$mount has $ipct% of its inodes used"
      ev "$(printf '%s\n' "$irows" | awk -F'\t' -v m="$mount" '$1 == m { print $3; exit }')"
    elif ge "$ipct" "$SPACE_WARN"; then
      fnd WARNING "$mount has $ipct% of its inodes used"
      ev "$(printf '%s\n' "$irows" | awk -F'\t' -v m="$mount" '$1 == m { print $3; exit }')"
    fi
  fi
done < <(printf '%s\n' "$rows")

dat "$count filesystems (mount, type, size, used, free, space used, inodes used):"
dat "$table"
[ "$count" -eq 0 ] && dat "no real filesystems found"
finish "$count filesystems, fullest at $worst%"
