# Pick the outer terminal's placed record that really decided the rows of this version
# (#44173, @cpo/term 74be4607 — Kitty 0.51.1, Screen run 64ab7114).
#
# A hand-picked test list decides only the tests it names: the run it produced carries every row, with the
# ones it did not select standing at probe-todo. So "explicit" may not stand in for the record as a whole,
# however new it is — f492edd0 (1 test, Dec 23) must not outrank 9b85b93a (269 tests, same day).
# Two Nov-26 records carry no selectionSource at all and name 2 tests each, so the guard cannot lean on the
# source word alone: a record whose selection names fewer than a hundred tests is a follow-up, not a run.
# Among what is left the newest wins, and the file cites that run's own recordPath and runId.
#
# With nothing left the file says so, in the same {missing: ...} shape the caller already writes when no
# record matches the version at all: an empty statuses map would read as "every row unsupported".
def namesAtLeast($n): ((.rawReplies["collector.selection"] // "") | tostring | split(",") | length) >= $n;
[inputs | . + {recordPath: (input_filename | ltrimstr($root))}]
| map(select((.rawReplies["collector.selectionSource"] // "") != "explicit"))
| map(select(namesAtLeast(100)))
| max_by(.measuredAt)
| if . == null then
    {missing: "no placed outer-terminal record of this version selected and decided a full run; every record is a hand-picked follow-up"}
  else
    {id: .subject.id,
     version: .subject.version,
     os: .subject.os,
     recordPath,
     recordRunId: .runId,
     selectionSource: (.rawReplies["collector.selectionSource"] // null),
     statuses: ([.results[] | {key: .featureId, value: .status}] | from_entries)}
  end
