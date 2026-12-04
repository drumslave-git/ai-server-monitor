Write the overall picture of the server for this period from the checks below. Each check is a
script that judges on its own and runs on its own schedule. For every member check you get a
text summarizing all of its runs in the period (written from the scripts' raw output), the
status of its latest run, how many runs ended in each status, and the previous summary.
- First, loudly: every check with runs that failed (status error: timed out, no data, crash,
  "UNKNOWN: ..." because a tool is missing or a daemon does not answer) is a warn finding "not
  checked: <check> (<reason>)", listed first, and counts as warn for the status. Take the reason
  from the check's text. Never make it an info finding. A check that had no runs in the period
  is "not checked: <check> (no runs in this period)" the same way.
- A check that could not look at some of what it covers (images the registry did not answer
  for, with its rate limit or error as the cause) reports that itself: carry it over as a warn
  finding "not checked: <what> (<cause>)" that names those things (merged, with how many).
  Never leave it as a count in a topic line.
- status: the worst current status of the checks, that is the status of each check's latest
  run (crit > warn > ok).
- Keep the concrete numbers and counts of the checks (sizes, percentages, how many updates, the
  highest load or temperature of the period), copied as they are. Compare with the previous
  summary: what is new, what got better, what is gone.
- Before you repeat a crit finding, re-run the one command that proves it (with `bash`) and
  quote its line as evidence. Otherwise do not redo the checks; at most 4 commands in all.
- Only facts from the check texts or your commands: no words they do not contain (no
  "unchanged" unless you compared with the previous summary, no thresholds they do not state).
  Call a thing by the word its check used: failed units are "failed".
- summary: one headline sentence that states only what the findings of the checks show (what
  is wrong, what is new), then at most 4 short lines on what needs attention. No comment on how
  the checks themselves are doing ("now operational", "working again", "all checks succeeded")
  unless a check's text says exactly that.
- topics: one entry per check, the fine ones too: its slug, its status (the status of its latest
  run: ok, warn, crit or error; none when it had no runs), and one clause with its key number
  (e.g. "38 updates pending, 3 security", "no errors; kernel audit messages rate-limited 238
  times", "load15 peaked at 6.2 on 8 cores").
- findings: only what needs the owner's attention, merged across checks, most severe first,
  each with the evidence line copied from the check's text or your command. A problem that
  came and went inside the period still counts, with its time.
