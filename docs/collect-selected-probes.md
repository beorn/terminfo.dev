# Collect selected probes

Run these commands from the source repository root with its declared dependencies available.
Choose a private output directory outside `content/`; collection retains evidence privately.

Before a round that measures apps, run `bun run watch-releases --latest` in a full checkout. It names the apps with a newer stable version than the one we show, so the round measures the version people have now.

The existing dispatcher accepts canonical context IDs and exact probe IDs as JSON arrays:

```sh
bun scripts/release1-collection.ts --collect --development --output "$HOME/.terminfo-dev/selected" --contexts '["xtermjs/headless"]' --probe-ids '["sgr.bold"]'
```

Use `--plan` to inspect context names and routes. Headless contexts use `backend/headless`; native contexts use `terminal/os`.
Omit a filter to use the existing full schedule. An explicit `[]` schedules no work for that filter.
Unknown or duplicate probe IDs report an input error. Family names are not expressions: expand them to exact registry IDs before collecting.

To inspect empty-selection behavior without starting a worker:

```sh
bun scripts/release1-collection.ts --collect --development --output "$HOME/.terminfo-dev/selected-empty" --contexts '["xtermjs/headless"]' --probe-ids '[]'
```

The printed pass directory contains `pass.json`, which is the sole authority for which `rawRun` was graded (every reader resolves through `contexts[].rawRun` and refuses by name when it is missing; pre-measure seed drafts live under `first-pass/` for forensics, outside the pass output set: headless `first-pass/<engine>.draft.json`, App and mux `first-pass/<kind>-<id>-<os>[.<supplement>].draft.json`). Its `selection` names the resolved inputs and its context rows point through `rawRun` to the original run or draft.
For each selected context, the draft records `rawReplies["collector.selection"]` before dispatch.
Decode that JSON string to read `ids`; decode `rawReplies["collector.collectionAttempt"]` to read the typed outcome.
The same draft names where the schedule came from (#45070): `rawReplies["collector.selectionSource"]` is
`cohort` (the suite's own list for the subject kind) or `explicit` (a handed id list), and an explicit list
also records `rawReplies["collector.cohortMissingIds"]`, the cohort ids it omitted by name. A stored run from
before this field existed reads source `unknown`; it is never inferred to be a full cohort. The owned-app ssh
runner also writes the launcher's exact argv beside the run as `probe-argv.json`.

| Outcome     | Meaning                                                                          |
| ----------- | -------------------------------------------------------------------------------- |
| `empty`     | Explicit selection scheduled nothing; no start or measured identity is invented. |
| `started`   | Actual collection started; an interrupted record may retain this checkpoint.     |
| `completed` | Collection returned; rows with a result not yet decided may remain.              |
| `failed`    | Original error retained; a pre-start refusal has no invented start.              |
| `cancelled` | Cancellation retained with its original diagnostic.                              |

Draft initialization retains every catalogue position as unattempted, with no decided result.
Only emitted results have a top-level `ProbeResult.attempt` with scope `probe` or `collection`; a selected but unreached position keeps scope `none`.
An unsuccessful attempt does not refresh an older result's date or review.
Each capture retains its own run ID and evidence.

The `complete` field still describes the whole required set of contexts and probes; selecting a subset does not make that set complete.
Use the existing private report with explicit pass inputs to inspect composed results. The same selectors constrain hosted macOS and Windows work: only the selected workflow jobs start, and each collector receives the resolved probe IDs.

Hosted workflow transport uses the existing `context_matrix` and `probe_ids` inputs. Both workflow defaults are empty (`{"include":[]}` and `[]`) and fail fast before anything is installed if omitted, and Windows `windows_input` defaults to `false`. The hosted app list lives in `scripts/release1-collection.ts`; the dispatcher always sends explicit `context_matrix` and `probe_ids` (`null` for unfiltered collection, preserving macOS bundle paths) and explicitly passes `windows_input=true` for Windows dispatches (leaving `conhost_input` and `conhost_clipboard` off). Empty context or probe arrays return before dispatch. Selected hosted inline collectors receive the existing `--probe-ids` JSON argument; null selection leaves their command arguments unchanged. The Linux container keeps `TERMINFO_PROBE_IDS` because its collector runs `test --serve`.

For a detached source checkout, pass `--source-ref <name>` to use an existing published hosted branch or tag. Its remote branch commit or peeled tag commit must equal the measured source revision before dispatch; a mismatch or missing ref retains a named failure without starting or retrying a workflow. The native workflow SHA and ref name are checked again after dispatch. No ref is created. Omit this option to retain the current named-branch behavior. The exported `collectPass` accepts the same optional ref as its fourth argument.

Direct manual workflow dispatch can supply rows outside the default matrix. Each row keeps its own job name; an absent macOS bundle fails the existing launch. A standalone job does not become a coordinator capture: only IDs named by `capture_run_ids` can enter that coordinator's retained drafts. Keep the selected row IDs, capture run IDs and source revision together when inspecting workflow artifacts.

The private macOS cohort collects one context at a time and retains the hosted collector's
active-run skip. The typed cohort input gives each workflow run its own concurrency group.
A foreign dispatch that races preflight can overlap on a separate runner. Each workflow keeps
its own artifacts and cancellation state.

When a hosted collector fails without canonical `run.json`, the delegated draft remains as
failure evidence. An attempt counts as execution when a collector record has a start and matches
the source, suite, run and selection. The job-start marker shows workflow activity. A nonzero
collector exit records the failing code and log path.

The workflow receipt records `executionSeconds` as completed job time minus start time for that
run attempt, even when the watcher reports failure. Billing, CPU time, memory and end-to-end
elapsed time are separate measurements. A skipped job or invalid interval leaves timing
unavailable with a reason. A timing-query failure leaves artifact retrieval in place.
[Hosted receipt and artifact reader](../scripts/release1-collection.ts)

The private scoreboard accepts explicit raw captures and pass files or directories. It preserves
pass identities, uses the canonical selected-results reader, and checks local `origin/live` for
publication evidence. [Scoreboard reader](../packages/admin/src/report.ts)

Required resources remain the existing suite, catalogue, source and route runtime dependencies.
Missing resources and route failures keep their named diagnostics and retained private draft; they never select a fallback subset.

See the [probe-system model](https://github.com/beorn/terminfo.dev/blob/main/packages/probe-defs/README.md#collector-routes-and-persistence) for collector and writer ownership.
