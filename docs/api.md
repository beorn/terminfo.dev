---
outline: [2, 3]
---

# API

## Current results

**`GET /api/v3/data.json`** returns the current decided results. Composed contexts retain cells from original stored schema-4 runs.

[View current data](/api/v3/data.json) · [Frozen v1](/api/v1/data.json)

| Field                    | Meaning                                                                        |
| ------------------------ | ------------------------------------------------------------------------------ |
| `version`                | Public API version, `3`                                                        |
| `generated`              | Latest original source measurement time across contexts; empty with no sources |
| `features`, `catalogIds` | Catalog metadata; each run also records its own exact frozen `catalogIds`      |
| `contextCount`           | Number of composed contexts                                                    |
| `contexts`               | Exact context keys mapped to composed context summaries                        |
| `versions`, `history`    | Retained stored schema-4 run references                                        |
| `methodology`            | Status, score, completion and historical endpoint explanations                 |
| `message`                | Explicit no-current explanation when `contextCount` is zero                    |

A context includes its physical `subject` (without a version), `catalogIds`, `featureResults`, `sources`, `contributingRunIds`, `attempts`, counts, score and completion. Its subject may be absent for an unmeasured pre-start attempt. A context has no single run ID, version, suite or run hash.

Each `featureResults[featureId]` retains `origin: { runId, resultId }`, `measuredAt`, `suiteId` and `suiteRelation`. Resolve its original receipt as `context.sources[cell.origin.runId]`. Each source retains its own subject version, source revision, suite, run ID/hash, catalog IDs, counts, score, completion, trace receipt and verified run-document URL/hash. `versions` and `history` reference these original immutable run documents; they do not contain composed results.

Each public attempt is flat: `runId`, optional recorded `startedAt` and `noOutputIds`. Private selection, outcome and error objects remain in the canonical private projection. A later attempt without output does not replace an earlier measured cell.

Each feature cell also carries `sourceComparison: { state, reason }`, where `state` is `current`, `changed` or `unknown`.
It compares recorded per-probe execution and catalogue-criterion identities with current source, independently of the original whole-suite label.
Historical records missing execution facts remain unknown; their support verdicts are preserved.

`runtimeComparison: { state, detail }` reports `match`, `differs` or `unknown` separately.
An explicit target also carries its receipt path and checksum as `target`; public reads select no target and report that in `detail`.
Equal Bun versions alone cannot establish a full runtime match. Runtime uncertainty or mismatch does not change source freshness or support counts.

## Published statuses {#five-recorded-statuses}

| Value         | Display label | Meaning                                                                                      |
| ------------- | ------------- | -------------------------------------------------------------------------------------------- |
| `supported`   | Supported     | The recorded criterion was satisfied                                                         |
| `unsupported` | Unsupported   | The functioning test obtained the defined negative result                                    |
| `untestable`  | Untestable    | Decided by an explicit declared reason (passed to the app, no way, no setup, or no observer) |
| `app-only`    | App only      | Feature requires an app window; published on library cells outside the graded denominator    |

A result we haven't decided is left blank: it is absent from every published document, and the site shows "—".

Each published run has at most one result per catalog ID; an undecided one is absent. The stored run itself is not changed.

A composed `featureResults[featureId]` also carries `strength` and `conflictingProbes`. A cell whose probes disagree is not decided, so it is absent too, and the context is not complete.

A context may carry `reopened`: a map from feature ID to one sentence saying why that feature's earlier result was withdrawn. The feature is absent from `featureResults` until it is measured again.

`score.supported` counts the Supported results; `score.all` is the number of graded features (264 for a current 273-row run). A context is **tested** for a feature when it has a decided result for it, so tested is `supported + unsupported + untestable` from its `counts`, and the site shows "S supported · T of 264 tested".

A context's `complete` is true when every graded feature has a decided result. Completion does not imply full support.

An absent current context cannot count as complete.

## No current results

An all-history corpus is a valid migration state. The v3 response contains catalog metadata, `contextCount: 0`, `contexts: {}`, and an explicit message:

> No current sealed runs; historical results remain available.

It does not invent a current score or a completed cohort. Historical results remain readable through the frozen v1 endpoint.

## Read a result

```javascript
const data = await fetch("https://terminfo.dev/api/v3/data.json").then((r) => r.json())
if (data.contextCount === 0) console.log(data.message)

for (const [contextKey, context] of Object.entries(data.contexts)) {
  const cell = context.featureResults["sgr.fg.truecolor"]
  const source = cell && context.sources[cell.origin.runId]
  console.log(contextKey, cell?.status, context.score, context.complete)
  if (source) {
    const originalRun = await fetch(new URL(source.url, "https://terminfo.dev")).then((r) => r.json())
    console.log(source.subject.version, source.measuredAt, originalRun.runId)
  }
}
```

A missing context means there is no selected composed context. A missing cell has no retained result; an original run may also lack a feature outside its frozen catalog. Neither absence means Unsupported.

## Evidence and publication

Status recording, measured identity and evidence publication are separate facts. A support review does not automatically authorize publishing captured bytes.

Each result's `presentation` says whether evidence is unreviewed, withdrawn or presented. Presented evidence points to `/api/v3/evidence/<runSha256>.json#<featureId>` and carries the SHA-256 receipt of that run's evidence document. Per-run evidence documents carry `version: 4`, bumped from per-cell `version: 3` because the document shape changed to `cells[featureId]`.

Each run's evidence document keys its approved cells under `cells[featureId]` and retains the stored result plus original expected/observed assertions, raw reply and frame references. Text snapshots and screenshots retain their own hashes.

Free-form execution reasons and captured diagnostics pass the existing presentation review boundary. A summary without that approval does not expose the private collector note or capture.

Each contributing original source carries `trace`: the URL and the **public trace digest** (the SHA-256 of the served trace bytes) of its trace document, `/api/v3/traces/<run sha256>.json`. The document names the run's SHA-256, its recorded identity, and holds every decided result without a presentation decision, keyed by feature ID under `featureResults[featureId]`; a result we haven't decided is absent, so the public trace digest covers exactly what is served:

- the outcome or status, the assertion type and a reason code;
- `evidence`: one or two plain sentences on what the test observed, worded at build time from the stored record. Every Supported, Unsupported and Untestable result has them; a result we haven't decided has none;
- the bytes the probe wrote, and each query's sequence and reason;
- a headless engine's parser state;
- each assertion's kind and expected text.

A live terminal's reply (a query's `match`) appears only when it fits a shape its feature declares: a numeric or other control report, an XTVERSION name and version, an XTGETTCAP or XTGETXRES name and value with no path, or text the test itself sent (its clipboard nonce, a title it set). Any other reply is left out, and the sentences describe it by its size. An assertion's `observed` appears for a headless engine, and for a live terminal only where its feature declares that shape (the reverse-wrap cursor reports). Notes, actions, diagnostics, captures, raw read windows, process ids, tty names and paths never appear in a trace.

A card for a cell derived from its parent cites the parent's entry, which is what decided it. A cell declared untestable by review cites its review: its `reason` states it, and its trace has no entry for it.

## Frozen v1 {#historical-v1-and-v2}

**`GET /api/v1/data.json`** is frozen. Frozen 2026-10-22, not updated; current data /api/v3/data.json. The bytes stay exactly as they are and are no longer generated.

It preserves the released historical yes/no projection and its historical score semantics. It omits entries without a recorded Supported or Unsupported value rather than treating them as false. No new-contract status is converted into a historical boolean.

Historical v1 scores keep their original denominator: recorded yes/no results. They must not be compared with the v3 Supported/all score as if the bases were equal.

The frozen SVG badges remain at their released URLs, stay embeddable at `https://terminfo.dev/api/v1/badges/<slug>.svg`, and visibly say Historical:

```markdown
![Historical terminfo.dev result](https://terminfo.dev/api/v1/badges/ghostty.svg)
```

Use v3 composed context status, score and completion for current comparisons. Historical records cannot discharge the fresh current-source qualification requirement.
