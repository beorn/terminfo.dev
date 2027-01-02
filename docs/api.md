---
outline: [2, 3]
---

# API

Everything the site shows, as JSON. No key is needed.

## Current results

**`GET /api/v3/data.json`** has the results, grouped by setup. A setup is one terminal, on one system, with one configuration.

[View current data](/api/v3/data.json) · [Frozen v1](/api/v1/data.json)

| Field | Meaning |
| --- | --- |
| `version` | `3` |
| `generated` | Time of the newest test among the runs used |
| `features`, `catalogIds` | The features we test |
| `contexts` | The setups, each under its own key |
| `contextCount` | Number of setups |
| `versions`, `history` | The single runs, with the address of each |
| `undecidableSetups` | Setups of which we can't say which is the current one |
| `methodology` | What the counts mean |
| `message` | Only if `contextCount` is 0: why there is nothing |

## A setup

| Field | Meaning |
| --- | --- |
| `subject` | Terminal, system and configuration. The version is in `sources`, because runs of several versions can be involved |
| `standing` | `current`, `older setup`, or `older version` (a newer version of the same program has results on the same system). For a comparison, use `current` only |
| `featureResults` | One entry for each decided feature |
| `sources` | The runs behind the results, by run number |
| `score` | `supported` out of `all` features that count here |
| `complete` | `true` if every feature that counts has a result. That doesn't mean that all are Supported |
| `appOnlyIds` | Features that only an app can show; they don't count for a library |
| `noResult`, `noResultDetail` | Why a feature has no result |
| `reopened` | Results we took back, with the reason |

A feature that is missing in `featureResults` has no result now. That says nothing about support. An older run can still contain an earlier result for it, from an older version of the program or of our tests.

## A result

| Field | Meaning |
| --- | --- |
| `status` | One of the four values below |
| `origin` | `runId` and `resultId`: which run, and which test in it. For a result made of others, `resultId` names the test that decided |
| `measuredAt` | When that test ran |
| `assertionType` | What the test looked at, see [How to read a result](/how-it-works/how-to-read-a-result#assertion-types) |
| `reason` | For some results, why |
| `sourceComparison` | Has the test changed since? `current`, `changed` or `unknown` |
| `runtimeComparison` | Did the test program run on the same runtime? `match`, `differs` or `unknown` |

### Status {#five-recorded-statuses}

| Value | On the site | Meaning |
| --- | --- | --- |
| `supported` | Supported | It passed our test |
| `unsupported` | Unsupported | It failed our test, or a part the test needs |
| `untestable` | Untestable | Our setup can't tell |
| `app-only` | App only | Only an app can show it, so a library isn't counted on it |

A feature without a decision has no entry here, and the site says "No result yet".

## Read a result

```javascript
const site = "https://terminfo.dev"
const data = await fetch(`${site}/api/v3/data.json`).then((r) => r.json())

for (const context of Object.values(data.contexts)) {
  if (context.standing !== "current") continue
  const cell = context.featureResults["sgr.fg.truecolor"]
  const run = cell && context.sources[cell.origin.runId]
  console.log(context.subject.id, context.subject.os, run?.subject.version, cell?.status ?? "no result")
}
```

## The evidence for a result

Each run in `sources` has a `trace` with an address, `/api/v3/traces/<run sha256>.json`. In that file, `featureResults[origin.resultId]` has what the test recorded. Which fields are there depends on the test:

- `evidence`: one or two sentences on what the test saw
- `events`, or `writes` and `queries`: the bytes we sent and the questions we asked, in order
- `assertions`: what was expected and, where we publish it, what was observed
- `captures`: pictures of the terminal's text area, or text read from the screen, with address and SHA-256
- `parserState`: for a library, the state it reported

We leave out answers that could contain something private; `evidence` then only gives their size. For an App only result the trace can have no entry; its `reason` is in `featureResults`.

`url` in the same place leads to the published copy of the run. `documentSha256` is the checksum of that copy, `sha256` the one of the original file.

## Frozen v1 {#historical-v1-and-v2}

**`GET /api/v1/data.json`** doesn't change any more since October 22, 2026. Don't use it for a comparison today.

Its `score.pct` is `score.pass` out of `score.total`, in percent. `score.total` leaves out missing results, but v3's `score.all` includes them, so the two can't be compared.

The old badges stay at `https://terminfo.dev/api/v1/badges/<slug>.svg`. The picture doesn't say that it is old, so please write it beside it:

```markdown
![Ghostty on terminfo.dev, October 2026](https://terminfo.dev/api/v1/badges/ghostty.svg) (October 2026)
```
