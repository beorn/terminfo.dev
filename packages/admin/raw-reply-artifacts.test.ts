/**
 * #39385: large rawReplies strings move to content-addressed text snapshots and read back byte for byte.
 *
 * @failure  a stored run reads back with a changed, empty or silently missing raw reply, or its sha256 changes
 * @level    l1
 * @consumer #39385 terminfo place and the corpus loader: the 108 MB tmux 3.8 Linux run for #34566, read in a default
 *           work environment that leaves content/artifacts out (#39414)
 * @testonly none
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import {
  RAW_REPLY_ARTIFACT_MIN_BYTES,
  RAW_REPLY_DIR,
  externalizeRawReplies,
  rawReplyArtifactReference,
  resolveRawReplyArtifacts,
} from "./raw-reply-artifacts.ts"
import { readStoredRunText } from "./corpus-placement.ts"

const big = (seed: string) => `${seed}\u001b[2J "quoted" \\ ${"x".repeat(RAW_REPLY_ARTIFACT_MIN_BYTES)}`

function runText(rawReplies: Record<string, string>, indent: number | undefined = 2): string {
  return JSON.stringify({ schemaVersion: 4, runId: "r1", rawReplies, results: [{ note: "small" }] }, null, indent)
}

function store(text: string) {
  const stored = externalizeRawReplies("run.json", text)
  const files = new Map(stored.artifacts.map(({ sha256, bytes }) => [sha256, bytes]))
  return { stored, read: (sha: string) => files.get(sha), files }
}

test("each large literal moves out and the run reads back byte-identical, with the same sha256", () => {
  for (const indent of [2, undefined]) {
    const text = runText({ "a.callLog": big("a"), "b.callbackResponse": big("b"), small: "kept inline" }, indent)
    const { stored, read } = store(text)
    expect(stored.artifacts).toHaveLength(2)
    expect(stored.text.length).toBeLessThan(text.length / 10)
    const parsed = JSON.parse(stored.text) as { rawReplies: Record<string, unknown> }
    expect(parsed.rawReplies.small).toBe("kept inline")
    expect(parsed.rawReplies["a.callLog"]).toEqual(JSON.parse(rawReplyArtifactReference(stored.artifacts[0]!.sha256)))
    const restored = resolveRawReplyArtifacts("run.json", stored.text, read)
    expect(restored).toBe(text)
    const sha = (s: string) => createHash("sha256").update(s).digest("hex")
    expect(sha(restored)).toBe(sha(text))
  }
})

test("a string at or under the threshold, and a run with nothing large, are left exactly as they were", () => {
  const text = runText({ small: "y".repeat(100) })
  const { stored } = store(text)
  expect(stored.artifacts).toEqual([])
  expect(stored.text).toBe(text)
  expect(resolveRawReplyArtifacts("run.json", text, () => undefined)).toBe(text)
})

test("identical large strings share one artifact", () => {
  const same = big("same")
  const { stored, read } = store(runText({ one: same, two: same }))
  expect(stored.artifacts).toHaveLength(1)
  expect(resolveRawReplyArtifacts("run.json", stored.text, read)).toBe(runText({ one: same, two: same }))
})

test("a missing artifact is refused by name, never read as an empty string", () => {
  const { stored } = store(runText({ big: big("m") }))
  const sha = stored.artifacts[0]!.sha256
  expect(() => resolveRawReplyArtifacts("/c/run.json", stored.text, () => undefined)).toThrow(
    `/c/run.json: rawReplies artifact ${sha}.txt is missing`,
  )
})

test("an artifact whose bytes do not hash to its name is refused", () => {
  const { stored } = store(runText({ big: big("h") }))
  const sha = stored.artifacts[0]!.sha256
  expect(() => resolveRawReplyArtifacts("run.json", stored.text, () => Buffer.from('"changed"'))).toThrow(
    `rawReplies artifact ${sha}.txt hashes to`,
  )
})

test("a stored run reads from content/raw-replies with no content/artifacts, as a default work environment has it (#39414)", () => {
  const dir = mkdtempSync(join(tmpdir(), "raw-replies-"))
  try {
    const text = runText({ "a.callLog": big("a") })
    const stored = externalizeRawReplies("run.json", text)
    mkdirSync(join(dir, "probes-mux"))
    mkdirSync(join(dir, RAW_REPLY_DIR))
    for (const { sha256, bytes } of stored.artifacts) writeFileSync(join(dir, RAW_REPLY_DIR, `${sha256}.txt`), bytes)
    writeFileSync(join(dir, "probes-mux", "run.json"), stored.text)
    expect(existsSync(join(dir, "artifacts"))).toBe(false)
    expect(readStoredRunText(join(dir, "probes-mux", "run.json"), dir)).toBe(text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
