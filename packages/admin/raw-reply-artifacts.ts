/**
 * Large raw replies stored as content-addressed text snapshots (#39385, @cto GO cd362ce2).
 *
 * A placed run keeps every rawReplies string inline except those whose JSON literal is longer than
 * RAW_REPLY_ARTIFACT_MIN_BYTES: placement moves that literal's exact bytes into `artifacts/<sha256>.txt` and leaves
 * the reference form `{"artifact":"<sha256>"}` in its place. Reading a stored run puts every literal back before
 * anything parses it, so the resolved text is byte-identical to the collected run and its sha256 is unchanged.
 *
 * The reference token cannot occur inside a JSON string (its quotes would be escaped there), so a plain textual
 * substitution is exact. Placement proves the round trip on every run it writes.
 */
import { createHash } from "node:crypto"

/** A rawReplies string whose JSON literal is longer than this moves to an artifact; shorter ones stay inline. */
export const RAW_REPLY_ARTIFACT_MIN_BYTES = 256 * 1024

const REFERENCE = /\{"artifact":"([0-9a-f]{64})"\}/g
const REFERENCE_PREFIX = '{"artifact":"'

/** The reference form a stored run carries in place of an externalized literal. */
export function rawReplyArtifactReference(sha256: string): string {
  return `{"artifact":"${sha256}"}`
}

/** True for a rawReplies value that is an unresolved reference: the shape parseRun names when it refuses one. */
export function isRawReplyArtifactReference(value: unknown): value is { artifact: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    typeof (value as { artifact?: unknown }).artifact === "string"
  )
}

export interface ExternalizedRun {
  /** The run text to store, with each large literal replaced by its reference. */
  text: string
  /** Each externalized literal: its sha256 (also its file stem) and its exact UTF-8 bytes. */
  artifacts: Array<{ sha256: string; bytes: Buffer }>
}

/**
 * Move every top-level rawReplies literal over the threshold out of `text`. A literal whose exact bytes cannot be
 * found exactly once after its key stays inline, and the round-trip check refuses anything that would not restore
 * the original bytes. `text` must already have passed parseRun.
 */
export function externalizeRawReplies(path: string, text: string): ExternalizedRun {
  const run = JSON.parse(text) as { rawReplies?: Record<string, unknown> }
  const artifacts = new Map<string, Buffer>()
  let stored = text
  for (const [key, value] of Object.entries(run.rawReplies ?? {})) {
    if (typeof value !== "string") continue
    const literal = JSON.stringify(value)
    if (Buffer.byteLength(literal, "utf8") <= RAW_REPLY_ARTIFACT_MIN_BYTES) continue
    const keyJson = JSON.stringify(key)
    const at = uniqueEntry(stored, keyJson, literal)
    if (at === null) continue
    const sha256 = createHash("sha256").update(literal, "utf8").digest("hex")
    artifacts.set(sha256, Buffer.from(literal, "utf8"))
    stored = stored.slice(0, at.start) + rawReplyArtifactReference(sha256) + stored.slice(at.end)
  }
  const result = { text: stored, artifacts: [...artifacts].map(([sha256, bytes]) => ({ sha256, bytes })) }
  const restored = resolveRawReplyArtifacts(path, result.text, (sha) => artifacts.get(sha))
  if (restored !== text) {
    throw new Error(
      `${path}: moving large rawReplies to artifacts did not restore the run byte for byte; nothing placed`,
    )
  }
  return result
}

/** The span of `literal` in `text` when `"key":<ws>literal` occurs exactly once, otherwise null. */
function uniqueEntry(text: string, keyJson: string, literal: string): { start: number; end: number } | null {
  let found: { start: number; end: number } | null = null
  for (const separator of [": ", ":"]) {
    const needle = keyJson + separator + literal
    const first = text.indexOf(needle)
    if (first === -1) continue
    if (found !== null || text.indexOf(needle, first + 1) !== -1) return null
    const start = first + keyJson.length + separator.length
    found = { start, end: start + literal.length }
  }
  return found
}

/**
 * Put every externalized literal back. A missing artifact or one whose bytes do not hash to its name is refused by
 * name; nothing is ever replaced with an empty string. A run with no reference is returned unchanged.
 */
export function resolveRawReplyArtifacts(
  path: string,
  text: string,
  readArtifact: (sha256: string) => Uint8Array | undefined,
): string {
  if (!text.includes(REFERENCE_PREFIX)) return text
  return text.replace(REFERENCE, (_token, sha256: string) => {
    const bytes = readArtifact(sha256)
    if (bytes === undefined) {
      throw new Error(`${path}: rawReplies artifact ${sha256}.txt is missing; the run cannot be read without it`)
    }
    const actual = createHash("sha256").update(bytes).digest("hex")
    if (actual !== sha256) {
      throw new Error(`${path}: rawReplies artifact ${sha256}.txt hashes to ${actual}; refusing a changed artifact`)
    }
    const literal = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    if (!literal.startsWith('"') || !literal.endsWith('"')) {
      throw new Error(`${path}: rawReplies artifact ${sha256}.txt is not a JSON string literal`)
    }
    return literal
  })
}
