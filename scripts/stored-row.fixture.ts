/**
 * Load one stored feature row directly from Git via `git cat-file` (#34529 Piece 75).
 *
 * Works in any worktree without `content/probes-*` checked out on disk and never reads the archive folder.
 * Preloading a batch of paths with `preloadStoredRuns` uses one `git cat-file --batch` call so dozens of
 * real-record checks finish in well under 3 seconds.
 */
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { runTraceFacts } from "@terminfo/run-parser"
import type { EvidenceFacts, StoredEvidence } from "../docs/data/evidence-messages.ts"
import { currentTrace, evidenceFactsForRow } from "../docs/data/run-trace.ts"
import type { CurrentSelectedVersion } from "../docs/data/selected-results.ts"

const REPO_ROOT = resolve(import.meta.dirname, "..")
const GIT_RUN_PATH = /^content\/probes-(?:apps|libs|mux)\/[A-Za-z0-9._+-]+\.json$/

interface CachedRun {
  readonly raw: Record<string, unknown>
  readonly resolvedArtifacts: Set<string>
}

const runCache = new Map<string, CachedRun>()
const rawReplyOids = new Map<string, Map<string, string>>()

function gitStdout(args: readonly string[], input?: string): Buffer {
  const res = spawnSync("git", args, {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024,
    ...(input !== undefined && { input }),
  })
  if (res.status !== 0) {
    const err = res.stderr?.toString("utf8").trim() || `exit ${String(res.status)}`
    throw new Error(`git ${args.join(" ")} failed: ${err}`)
  }
  return res.stdout
}

function catFileBatch(specs: readonly string[]): Map<string, string> {
  if (specs.length === 0) return new Map()
  const unique = [...new Set(specs)]
  const out = gitStdout(["cat-file", "--batch"], `${unique.join("\n")}\n`)
  const result = new Map<string, string>()
  let offset = 0
  for (const spec of unique) {
    const nl = out.indexOf(10, offset)
    if (nl === -1) throw new Error(`git cat-file --batch truncated before ${spec}`)
    const header = out.subarray(offset, nl).toString("utf8")
    if (header.endsWith(" missing")) {
      throw new Error(`stored Git blob not found: ${spec}`)
    }
    const parts = header.split(" ")
    const size = Number(parts[2])
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`unexpected git cat-file header for ${spec}: ${header}`)
    }
    const body = out.subarray(nl + 1, nl + 1 + size).toString("utf8")
    result.set(spec, body)
    offset = nl + 1 + size + 1
  }
  return result
}

function rawReplyIndex(ref: string): Map<string, string> {
  const existing = rawReplyOids.get(ref)
  if (existing) return existing
  const text = gitStdout(["ls-tree", "-r", ref, "content/raw-replies"]).toString("utf8").trim()
  const map = new Map<string, string>()
  if (text.length > 0) {
    for (const line of text.split("\n")) {
      const parts = line.split(/\s+/)
      const oid = parts[2]
      const file = parts[3]?.split("/").pop()
      const sha = file?.split(".")[0]
      if (oid && sha) map.set(sha, oid)
    }
  }
  rawReplyOids.set(ref, map)
  return map
}

function assertGitRunPath(gitPath: string): void {
  if (!GIT_RUN_PATH.test(gitPath)) {
    throw new Error(`storedRow requires a Git path under content/probes-{apps,libs,mux}/*.json, got: ${gitPath}`)
  }
}

/** Preload many stored run blobs (and any externalized raw-reply artifacts for listed features) in two batched Git calls. */
export function preloadStoredRuns(entries: ReadonlyArray<readonly [gitPath: string, featureId: string]>, ref = "HEAD"): void {
  const missingSpecs: string[] = []
  const specToKey = new Map<string, string>()
  for (const [gitPath] of entries) {
    assertGitRunPath(gitPath)
    const key = `${ref}:${gitPath}`
    if (!runCache.has(key)) {
      missingSpecs.push(key)
      specToKey.set(key, key)
    }
  }
  if (missingSpecs.length > 0) {
    const blobs = catFileBatch(missingSpecs)
    for (const [spec, text] of blobs) {
      runCache.set(specToKey.get(spec)!, {
        raw: JSON.parse(text) as Record<string, unknown>,
        resolvedArtifacts: new Set(),
      })
    }
  }
  // Batch-resolve any externalized rawReplies artifacts needed by the requested features.
  const artifactOids: string[] = []
  const pending: Array<{ cached: CachedRun; replyKey: string; oid: string }> = []
  for (const [gitPath, featureId] of entries) {
    const cached = runCache.get(`${ref}:${gitPath}`)!
    const rawReplies = cached.raw.rawReplies as Record<string, unknown> | undefined
    if (!rawReplies) continue
    for (const [replyKey, value] of Object.entries(rawReplies)) {
      if (replyKey !== featureId && !replyKey.startsWith(`${featureId}.`)) continue
      if (cached.resolvedArtifacts.has(replyKey)) continue
      if (value && typeof value === "object" && "artifact" in value && typeof (value as { artifact?: unknown }).artifact === "string") {
        const sha = (value as { artifact: string }).artifact
        const oid = rawReplyIndex(ref).get(sha)
        if (!oid) throw new Error(`${ref}:${gitPath} ${replyKey}: missing raw-reply artifact ${sha} in Git`)
        artifactOids.push(oid)
        pending.push({ cached, replyKey, oid })
      } else {
        cached.resolvedArtifacts.add(replyKey)
      }
    }
  }
  if (artifactOids.length > 0) {
    const resolved = catFileBatch(artifactOids)
    for (const { cached, replyKey, oid } of pending) {
      const literal = resolved.get(oid)!
      if (!literal.startsWith('"') || !literal.endsWith('"')) {
        throw new Error(`raw-reply artifact ${oid} (${replyKey}) is not a JSON string literal`)
      }
      ;(cached.raw.rawReplies as Record<string, unknown>)[replyKey] = JSON.parse(literal) as string
      cached.resolvedArtifacts.add(replyKey)
    }
  }
}

export interface LoadedStoredRow {
  readonly gitPath: string
  readonly featureId: string
  readonly version: CurrentSelectedVersion
  readonly evidence: StoredEvidence
  readonly facts: EvidenceFacts
  readonly sentences: readonly string[]
  readonly traceCell: () => NonNullable<ReturnType<typeof currentTrace>>["document"]["featureResults"][string]
}

/**
 * Load one real stored feature row from Git (`ref:gitPath`) and run it through `evidenceFactsForRow`.
 * Refuses non-Git paths and resolves externalized raw-reply artifacts directly from `content/raw-replies/`.
 */
export function storedRow(gitPath: string, featureId: string, ref = "HEAD"): LoadedStoredRow {
  preloadStoredRuns([[gitPath, featureId]], ref)
  const cached = runCache.get(`${ref}:${gitPath}`)!
  const raw = cached.raw
  const results = Array.isArray(raw.results) ? raw.results : []
  const row = results.find((r: unknown) => typeof r === "object" && r !== null && (r as { featureId?: unknown }).featureId === featureId)
  if (!row) throw new Error(`${ref}:${gitPath}: has no result for ${featureId}`)
  const version = {
    ...raw,
    sha256: "0".repeat(64),
    schemaVersion: 4,
    results: [row],
    readRaw: () => runTraceFacts(raw),
  } as unknown as CurrentSelectedVersion
  const { evidence, facts, sentences } = evidenceFactsForRow(version, featureId)
  return {
    gitPath,
    featureId,
    version,
    evidence,
    facts,
    sentences,
    traceCell: () => {
      const traced = currentTrace(version)
      const cell = traced?.document.featureResults[featureId]
      if (!cell) throw new Error(`${ref}:${gitPath} ${featureId}: currentTrace produced no public cell`)
      return cell
    },
  }
}

/** Reading key identifying which reader branch of `EvidenceFacts` / `ScreenDetail` a stored record reached. */
export function readingKeyOf(facts: EvidenceFacts): string {
  if (facts.kind === "app-state") return `app-state:${facts.read}`
  if ((facts.kind === "screen" || facts.kind === "text-readback") && facts.detail) {
    return `screen-detail:${facts.detail.kind}`
  }
  return facts.kind
}
