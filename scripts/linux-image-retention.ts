/**
 * Run from this checkout after a complete collection. Supply all related raw/run-receipt.json paths,
 * including the old and newest complete runs. Review the list, then repeat with --apply TOKEN.
 * Apply records the protected run in its sibling prep/retention-keep.json. Retain this file with the
 * raw capture. Without that record, an existing keep tag cannot be replaced. No automatic invocation.
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { parseArgs } from "node:util"
import { bindReceiptToRun, parseDisposableReceipt } from "../packages/terminfo.dev/src/disposable-receipt.ts"
// These pre-label IDs remain under independent custody even if retagged (#45486).
import legacy from "./linux-legacy-images.json"

const usage = "bun scripts/linux-image-retention.ts [--json] [--apply TOKEN] <raw/run-receipt.json> ..."
const imageId = /^sha256:[a-f0-9]{64}$/
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex")
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).trim()
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
function requireFact(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Error(why)
}

// Docker uses nanoseconds, whereas the host receipt uses whole seconds. Never round a later use down.
function instant(value: unknown) {
  requireFact(typeof value === "string", "missing UTC time")
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value)
  requireFact(
    m && Date.parse(value) > 0 && new Date(value).toISOString().slice(0, 19) === m[1],
    "invalid UTC time " + String(value),
  )
  return m[1] + "." + (m[2] ?? "").padEnd(9, "0") + "Z"
}
function readRun(path: string) {
  requireFact(basename(path) === "run-receipt.json", usage)
  const raw = dirname(path)
  const bytes = readFileSync(path, "utf8")
  const receipt = parseDisposableReceipt(bytes)
  const r = JSON.parse(bytes)
  requireFact(
    receipt.kind === "linux-xvfb-container" && imageId.test(r.runtime.imageId),
    "expected a Linux Docker image ID",
  )
  function bound(name: string, sha: string) {
    const data = readFileSync(join(raw, name))
    requireFact(digest(data) === sha, name + " digest mismatch")
    return JSON.parse(data.toString())
  }
  const host = bound("host-measured.json", r.receiptInputs.hostSha256)
  const container = bound("container-receipt.json", r.receiptInputs.containerSha256)
  const run = bound("v3-run.draft.json", r.probeRun.sha256)
  const capture = bound("v3-capture.json", container.probeRun.sha256)
  requireFact(
    [host, container, container.probeRun, capture, r.probeRun, run].every((x) => x.runId === receipt.runId) &&
      host.runtime.imageId === r.runtime.imageId &&
      host.preset === r.preset &&
      run.schemaVersion === 4 &&
      capture.schemaVersion === 4 &&
      run.source.kind === "live" &&
      run.rawReplies["collector.httpResponseSha256"] === container.probeRun.sha256,
    "run identity, capture or image differs from the completion receipt",
  )
  bindReceiptToRun(receipt, run.subject, path)
  bindReceiptToRun(parseDisposableReceipt(JSON.stringify(host)), run.subject, path)
  const app = host.sourceArtifact.target.id
  const mux = run.subject.kind === "mux" ? run.subject.id : ""
  requireFact(
    /^(kitty|wezterm|xterm|ghostty|alacritty)$/.test(app) &&
      run.subject.os === "linux" &&
      (mux
        ? /^(tmux|screen|herdr|zellij)$/.test(mux) && run.subject.outerTerminal === app
        : run.subject.kind === "term" && run.subject.id === app),
    "unsupported app or multiplexer identity",
  )
  const measured = instant(run.measuredAt)
  const collected = instant(host.collectedAt)
  requireFact(measured >= collected && Date.parse(measured) <= Date.now(), "invalid capture time")
  // The launcher omits selectedIDs on a complete run. The collector also records the cohort.
  const full =
    ![r, host, container].some((x) => x.selectedIDs != null) && run.rawReplies["collector.selectionSource"] === "cohort"
  return {
    path,
    id: String(host.runtime.imageId),
    app,
    preset: String(host.preset),
    keep: "terminfo-keep:" + app + (mux ? "-" + mux : ""),
    measured,
    full,
    collected,
    receiptHash: digest(bytes),
    runnerHash: String(host.runnerArtifact.frozenRunnerSha256),
    note: join(raw, "../prep/retention-keep.json"),
    runId: receipt.runId,
  }
}
type Run = ReturnType<typeof readRun>

function inspect(id: string) {
  const [row] = JSON.parse(docker("image", "inspect", id))
  requireFact(row.Id === id && Array.isArray(row.RepoTags), "wrong image or missing tags")
  return row
}
function managed(row: ReturnType<typeof inspect>, run: Run) {
  // The launcher canonicalizes the parent at :1925, exclusively creates the run directory
  // at :1942–45, and passes the same bundle path to Nix build and eval at :2012 and :2023.
  // The bound host image ID identifies its immutable labels, even across different roots.
  const root = realpathSync(join(dirname(run.path), ".."))
  const bundle = join(root, "prep/bundle")
  const labels = row.Config?.Labels
  requireFact(
    basename(root) === run.runId &&
      realpathSync(bundle) === bundle &&
      labels?.["org.hallohuman.terminfo.bundle-path-sha256"] === digest(bundle) &&
      digest(readFileSync(join(bundle, "index.js"))) === run.runnerHash,
    "missing or mismatched capture bundle or image path label",
  )
  requireFact(
    !legacy.includes(run.id) &&
      labels?.["org.hallohuman.terminfo.managed"] === "1" &&
      labels["org.hallohuman.terminfo." + run.app + ".preset"] === run.preset,
    "missing managed or matching preset label",
  )
}
// Keep the run-specific witness outside the raw receipt. If the write is interrupted,
// the live tag has no matching witness and cannot be moved by an older receipt.
function witness(run: Run, tagged: string) {
  return JSON.stringify({ runId: run.runId, receiptSha256: run.receiptHash, imageId: run.id, tag: run.keep, tagged })
}
function witnessed(run: Run, tagged: string) {
  return existsSync(run.note) && readFileSync(run.note, "utf8") === witness(run, tagged)
}
function keeper(group: Run[], id: string) {
  const row = inspect(id)
  const tagged = instant(row.Metadata?.LastTagTime)
  const prior = group.find((r) => r.id === id && witnessed(r, tagged))
  requireFact(prior && row.RepoTags.includes(prior.keep), "cannot prove which run holds the keep tag on " + id)
  managed(row, prior)
  return prior
}
function beforeMove(latest: Run, group: Run[], previous?: string) {
  const target = inspect(latest.id)
  managed(target, latest)
  if (previous) {
    const prior = keeper(group, previous)
    if (prior.runId === latest.runId && prior.id === latest.id) return
    requireFact(prior.measured < latest.measured && previous !== latest.id, "keep run is newer or shared")
  }
  requireFact(
    !existsSync(latest.note) && instant(target.Metadata?.LastTagTime) <= latest.collected,
    "unproved use of the proposed keep image",
  )
}
function candidate(run: Run) {
  const row = inspect(run.id)
  managed(row, run)
  const [tag] = row.RepoTags
  requireFact(
    row.RepoTags.length === 1 &&
      typeof tag === "string" &&
      tag.startsWith("terminfo-" + run.app + "-probe:") &&
      /^[0-9abcdfghijklmnpqrsvwxyz]{32}$/.test(tag.split(":")[1]!) &&
      tag.split(":").length === 2,
    "held, shared or non-hash tag",
  )
  const tagged = instant(row.Metadata?.LastTagTime)
  requireFact(tagged <= run.collected, "later image use after the host observation")
  requireFact(Date.now() - Date.parse(tagged) > 48 * 3600_000, "within 48 hours")
  requireFact(!docker("ps", "--all", "--quiet", "--filter", "ancestor=" + run.id), "used by a container")
  return tag
}

function inventory() {
  const output = docker(
    "image",
    "ls",
    "--no-trunc",
    "--format",
    "{{.ID}} {{.Repository}}:{{.Tag}}",
    "--filter",
    "reference=terminfo-*",
  )
  const tags = new Map<string, string>()
  for (const line of output ? output.split("\n") : []) {
    const [id, tag] = line.split(" ")
    requireFact(id && imageId.test(id) && tag && !tags.has(tag), "ambiguous Docker inventory line " + line)
    tags.set(tag, id)
  }
  return tags
}

// A missing older receipt must not let a partial history move a keep tag backwards.
function planFor(runs: Run[]) {
  const tags = inventory()
  const ids = new Set(tags.values())
  const winners = new Map<string, Run>()
  const moves: { tag: string; id: string; previous?: string; runId: string }[] = []
  const kept: { id: string; reason: string }[] = []
  const remove: { id: string; tag: string; keep: string; newer: string }[] = []
  for (const key of new Set(runs.map((r) => r.keep))) {
    const group = runs.filter((r) => r.keep === key && r.full).sort((a, b) => b.measured.localeCompare(a.measured))
    const [latest, next] = group
    if (!latest || latest.measured === next?.measured) continue
    const previous = tags.get(key)
    if (previous && (legacy.includes(previous) || !group.some((r) => r.id === previous))) continue
    if (legacy.includes(latest.id) || !ids.has(latest.id)) continue
    try {
      beforeMove(latest, group, previous)
    } catch (error) {
      console.error(latest.id + " kept: " + reason(error))
      continue
    }
    winners.set(key, latest)
    if (previous !== latest.id) moves.push({ tag: key, id: latest.id, previous, runId: latest.runId })
  }
  for (const id of [...new Set([...ids, ...runs.map((r) => r.id)])].sort()) {
    try {
      requireFact(!legacy.includes(id), "legacy image reserved for separate review")
      const matches = runs.filter((r) => r.id === id)
      const [run] = matches
      requireFact(run && matches.length === 1, run ? "shared by multiple runs" : "no completed receipt supplied")
      requireFact(run.full, "partial capture")
      const newer = winners.get(run.keep)
      requireFact(
        newer && newer.id !== id && newer.measured > run.measured,
        "newest or no verifiable successor for " + run.keep,
      )
      requireFact(ids.has(id), "absent from Docker inventory")
      const tag = candidate(run)
      requireFact(tags.get(tag) === id, "Docker inventory changed")
      remove.push({ id, tag, keep: run.keep, newer: newer.id })
    } catch (error) {
      kept.push({ id, reason: reason(error) })
    }
  }
  return { receipts: runs.map((r) => r.path), moves, remove, kept }
}
function storage() {
  const rows = docker("system", "df", "--format", "{{.Type}} {{.Size}}")
  const size = rows.match(/^Images\s+(\S+)/m)?.[1]
  requireFact(size, "docker system df did not report Images")
  return size
}
function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { json: { type: "boolean" }, apply: { type: "string" }, help: { type: "boolean" } },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  requireFact(positionals.length, usage)
  requireFact(
    legacy.length === 22 && new Set(legacy).size === 22 && legacy.every((x) => imageId.test(x)),
    "linux-legacy-images.json must name all 22 distinct legacy images",
  )
  const runs = positionals.map((path) => {
    try {
      return readRun(path)
    } catch (error) {
      throw new Error(path + " — " + reason(error))
    }
  })
  const plan = planFor(runs)
  const token = digest(JSON.stringify([runs, plan.moves, plan.remove]))
  const lines = [
    "Docker terminfo-* against " + runs.length + " receipts",
    ...plan.moves.map((m) => "keep " + m.tag + " -> " + m.id),
    ...plan.kept.map((k) => "kept " + k.id + " — " + k.reason),
    ...plan.remove.map((r) => "remove " + r.id + " " + r.tag + " superseded by " + r.newer),
    plan.remove.length + " removal candidates",
  ]
  if (values.apply === undefined) {
    console.log(
      values.json
        ? JSON.stringify({ ...plan, token })
        : [...lines, "Review, then repeat with --apply " + token].join("\n"),
    )
    return
  }
  requireFact(values.apply === token, "plan changed or wrong token, list again before applying")
  console.error(lines.join("\n"))
  const before = storage()
  for (const move of plan.moves) {
    requireFact(inventory().get(move.tag) === move.previous, "keep tag changed, list again")
    const group = runs.filter((r) => r.keep === move.tag && r.full)
    const latest = group.find((r) => r.runId === move.runId && r.id === move.id)!
    beforeMove(latest, group, move.previous)
    docker("image", "tag", move.id, move.tag)
    requireFact(inventory().get(move.tag) === move.id, "Docker did not retain " + move.tag + " on " + move.id)
    const tagged = instant(inspect(move.id).Metadata?.LastTagTime)
    writeFileSync(latest.note, witness(latest, tagged), { flag: "wx", mode: 0o600 })
    keeper(group, move.id)
  }
  let removed = 0
  for (const item of plan.remove) {
    try {
      const run = runs.find((r) => r.id === item.id)!
      requireFact(inventory().get(item.keep) === item.newer, "successor keep tag missing or changed")
      const winner = keeper(
        runs.filter((r) => r.full && r.keep === item.keep),
        item.newer,
      )
      requireFact(winner.measured > run.measured, "successor no longer newer")
      requireFact(candidate(run) === item.tag, "candidate changed")
      docker("image", "rm", "--no-prune", item.id)
      removed++
    } catch (error) {
      console.error(item.id + " retention removal refused — " + reason(error))
      process.exitCode = 1
    }
  }
  let after = "unknown"
  try {
    after = storage()
  } catch (error) {
    console.error("Docker system df failed after removal — " + reason(error))
    process.exitCode = 1
  }
  const observed = "storage delta observed, rounded by Docker: " + before + " -> " + after
  console.log(
    values.json ? JSON.stringify({ ...plan, removed, observed }) : "removed " + removed + " probe images, " + observed,
  )
}
try {
  main()
} catch (error) {
  console.error("Linux image retention failed — " + reason(error))
  process.exitCode = 1
}
