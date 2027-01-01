/**
 * Sweep all stored Git run records for the features touched in a diff (or an explicit list), using `git ls-tree`
 * and `git cat-file` without needing `content/probes-*` checked out on disk (#34529 Piece 75).
 *
 * Run before each hand-in:
 *   bun scripts/sweep-real-records.ts --base <commit>
 *   bun scripts/sweep-real-records.ts --features device.tertiary-da,extensions.clipboard-paste
 *   bun scripts/sweep-real-records.ts --all --shard 0/4
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { runTraceFacts } from "@terminfo/run-parser"
import { currentTrace } from "../docs/data/run-trace.ts"

const REPO_ROOT = resolve(import.meta.dirname, "..")
const MAX_BLOB_BYTES = 60_000_000

function git(args: readonly string[]): string {
  const res = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim()}`)
  return res.stdout
}

function parseArgs(argv: readonly string[]) {
  let base: string | undefined
  let features: string[] | undefined
  let all = false
  let part = 0
  let of = 1
  let ref = "HEAD"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--base" && argv[i + 1]) base = argv[++i]
    else if (arg === "--features" && argv[i + 1]) features = argv[++i]!.split(",").map((s) => s.trim()).filter(Boolean)
    else if (arg === "--all") all = true
    else if (arg === "--ref" && argv[i + 1]) ref = argv[++i]!
    else if (arg === "--shard" && argv[i + 1]) {
      const [p, total] = argv[++i]!.split("/").map(Number)
      if (!Number.isInteger(p) || !Number.isInteger(total) || total < 1 || p < 0 || p >= total) {
        throw new Error(`invalid --shard value: ${argv[i]}`)
      }
      part = p
      of = total
    }
  }
  return { base, features, all, part, of, ref }
}

function featuresInDiff(base: string): Set<string> {
  const catalog = JSON.parse(readFileSync(resolve(REPO_ROOT, "content/features.json"), "utf8")) as Record<string, unknown>
  const known = new Set(Object.keys(catalog))
  const diff = git(["diff", "--unified=0", base, "--", "docs/", "packages/", "content/features.json"])
  const found = new Set<string>()
  for (const match of diff.matchAll(/\b([a-z][a-z0-9-]*\.[a-z0-9.-]+)\b/g)) {
    const id = match[1]!
    if (known.has(id)) found.add(id)
  }
  return found
}

const opts = parseArgs(process.argv.slice(2))
const targetIds = opts.all
  ? undefined
  : opts.features
    ? new Set(opts.features)
    : opts.base
      ? featuresInDiff(opts.base)
      : undefined

if (!opts.all && (!targetIds || targetIds.size === 0)) {
  console.log("No feature IDs selected. Pass --base <commit>, --features id1,id2, or --all.")
  process.exit(0)
}

const t0 = performance.now()
const files = git(["ls-tree", "-r", "-l", opts.ref, "content/probes-apps", "content/probes-libs", "content/probes-mux"])
  .trim()
  .split("\n")
  .map((l) => l.split(/\s+/))
  .filter((l) => l[4]?.endsWith(".json") && Number(l[3]) < MAX_BLOB_BYTES)
  .filter((_, index) => index % opts.of === opts.part)

const rawReplyOids = new Map(
  git(["ls-tree", "-r", opts.ref, "content/raw-replies"])
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(/\s+/)
      return [parts[3]!.split("/").pop()!.split(".")[0]!, parts[2]!] as const
    }),
)

const groups = new Map<string, string[]>()
const failures: string[] = []
let checkedRows = 0

for (const [, , oid, , path] of files) {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(git(["cat-file", "blob", oid!])) as Record<string, unknown>
  } catch {
    failures.push(`UNREADABLE\t${path}`)
    continue
  }
  const results = Array.isArray(raw.results) ? (raw.results as Array<{ featureId: string; status: string }>) : []
  const matching = results.filter(
    (r) => (targetIds === undefined || targetIds.has(r.featureId)) && (r.status === "supported" || r.status === "unsupported"),
  )
  if (matching.length === 0) continue

  const rawReplies = (raw.rawReplies ?? {}) as Record<string, unknown>
  for (const r of matching) {
    for (const [key, val] of Object.entries(rawReplies)) {
      if (key !== r.featureId && !key.startsWith(`${r.featureId}.`)) continue
      if (val && typeof val === "object" && "artifact" in val && typeof (val as { artifact?: unknown }).artifact === "string") {
        const aOid = rawReplyOids.get((val as { artifact: string }).artifact)
        if (aOid) {
          const literal = git(["cat-file", "blob", aOid])
          if (!literal.startsWith('"') || !literal.endsWith('"')) {
            failures.push(`BAD_ARTIFACT\t${path}\t${key}`)
          } else {
            rawReplies[key] = JSON.parse(literal) as string
          }
        } else failures.push(`NO_ARTIFACT\t${path}\t${key}`)
      }
    }
    checkedRows++
    let words: string
    try {
      const cell = currentTrace({
        ...raw,
        sha256: "0".repeat(64),
        runId: String(raw.runId ?? "trial"),
        schemaVersion: 4,
        results: [r],
        readRaw: () => runTraceFacts(raw),
      } as never)?.document.featureResults[r.featureId]
      words = cell ? JSON.stringify(cell.evidence) : "no public result"
    } catch (error) {
      words = `THROWS ${(error as Error).message.slice(0, 220)}`
      failures.push(`${r.featureId}\t${path}\t${words}`)
    }
    const key = `${r.featureId}\t${r.status}\t${words.replace(/\d+/g, "#").slice(0, 300)}`
    groups.set(key, [...(groups.get(key) ?? []), path!.split("/").pop()!])
  }
}

for (const [k, v] of [...groups.entries()].sort()) {
  console.log(`${v.length}\t${k}\t${v[0]}`)
}
const secs = ((performance.now() - t0) / 1000).toFixed(2)
console.log(
  `\nSwept ${files.length} blobs (${checkedRows} decided rows across ${targetIds ? targetIds.size : "all"} feature(s)) in ${secs}s; failures=${failures.length}`,
)
if (failures.length > 0) {
  for (const line of failures.slice(0, 30)) console.error("FAIL:", line)
  process.exit(1)
}
