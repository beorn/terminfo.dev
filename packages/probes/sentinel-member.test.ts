/**
 * @failure A headless engine that is alive but silent on a query stays inconclusive forever, or an unproven engine, a changed executing declaration, bytes ahead of the DA1 answer or a late reply becomes a measured negative, or a read where DA1 answered is labelled a timeout, or a refused late reply loses what was read.
 * @level l1
 * @consumer The headless collector's sentinel member, its G1 listener and executing adapter reply-delivery declarations (#30554, @cto verdicts 452bc032 and 67840412).
 * @reach Builds the production context and batch from headless-batch.ts over real Termless backends and runs real probe arms from @terminfo/probe-defs through it, beside each arm's live twin fed the same outcomes; where a case needs a reply no engine gives on demand, the engine's replies are scripted behind the real backend.
 * @testonly none
 */
/* oxlint-disable typescript/no-deprecated -- Exercise the production TerminalBackend adapter boundary. */
import type { TerminalBackend } from "@termless/core"
import { resolve as resolveLibvterm } from "@termless/libvterm"
import { createVt100Backend } from "@termless/vt100"
import { createVt220Backend } from "@termless/vt220"
import { createVtermBackend } from "@termless/vterm"
import { createXtermBackend } from "@termless/xtermjs"
import { fakeProbeResult } from "@terminfo/probe-defs/testing/fake-probe-result"
import { validateObservationOutcome } from "@terminfo/run-parser"
import {
  ALL_PROBES,
  fencedSilenceStatus,
  initializeRunDraft,
  isFencedSilence,
  type CallbackHostRecipeCause,
  type HostGap,
  type ProbeDefinition,
  type TermProbeSource,
  type TerminalQueryOutcome,
} from "@terminfo/probe-defs"
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
import { collectBatch, createLibProbeSource, feedCapture, type ProvenReplyPath } from "./headless-batch.ts"
import type { HeadlessProbeRuntime } from "./headless-identity.ts"
import * as runtimeIdentityOwner from "./headless-identity.ts"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath, pathToFileURL } from "node:url"
import { OWNED_LAYOUT } from "./fixtures/owned-layout.fixture.ts"

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const DA1_QUERY = "\x1b[c"
const DA1 = "\x1b[?1;2c"
const CPR = /\x1b\[(\d+);(\d+)R/
const XTVERSION = /\x1bP>\|([^\x1b]*)\x1b\\/

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function scriptedRuntimeFixture() {
  const root = mkdtempSync(join(tmpdir(), "terminfo-scripted-replies-"))
  const entry = join(root, "index.mjs")
  const source = `
    import { createXtermBackend } from ${JSON.stringify(import.meta.resolve("@termless/xtermjs"))};
    export function create(script, declaration) {
      const backend = createXtermBackend();
      backend.capabilities.extensions.add("reply-delivery");
      Object.defineProperty(backend, "replyDelivery", { configurable: true, value: declaration });
      backend.getAdapterSources = () => declaration.adapterSources;
      const feed = backend.feed.bind(backend);
      if (script) backend.feed = bytes => {
        const text = new TextDecoder().decode(bytes);
        // The actual engine answers the collector's fresh CUP+CPR controls.
        if (text.endsWith(String.fromCharCode(27) + "[6n")) { feed(bytes); return; }
        const reply = script(text);
        if (reply) backend.onResponse?.(new TextEncoder().encode(reply));
      };
      return backend;
    }
  `
  writeFileSync(entry, source)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@terminfo/scripted-reply-fixture" }))
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
    if (result.status !== 0) throw new Error(`Scripted fixture Git failed: ${result.stderr}`)
    return result.stdout.trim()
  }
  git("init", "-q")
  git("add", "package.json", "index.mjs")
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "scripted reply fixture")
  const lock = spawnSync(
    "bun",
    [
      "-e",
      `process.stdout.write(JSON.stringify(Bun.JSONC.parse(await Bun.file(${JSON.stringify(fileURLToPath(new URL("../../bun.lock", import.meta.url)))}).text()).packages["@xterm/headless"]))`,
    ],
    { encoding: "utf8" },
  )
  if (lock.status !== 0) throw new Error(`Engine lock fixture failed: ${lock.stderr}`)
  const [engine, , , lockIntegrity] = JSON.parse(lock.stdout) as [string, unknown, unknown, string]
  if (!lockIntegrity.startsWith("sha512-")) throw new Error("Owning lock has no xterm registry integrity")
  const declaration = {
    boundary: "feed-and-getCursor" as const,
    adapterSources: [{ path: "index.mjs", blobOid: git("hash-object", entry) }],
    engine: { kind: "registry" as const, lockIntegrity },
  }
  const runtime: HeadlessProbeRuntime = {
    adapterPath: entry,
    adapterPackage: "@terminfo/scripted-reply-fixture",
    adapterType: "js",
    identity: {
      kind: "js",
      runtimeFormat: "js",
      adapterVersion: "unit-fixture",
      engineVersion: engine.slice(engine.lastIndexOf("@") + 1),
      termlessRevision: git("rev-parse", "HEAD"),
      adapterSources: declaration.adapterSources,
      resolvedPath: "node_modules/@xterm/headless",
      integrity: { kind: "registry", lockIntegrity },
    },
  }
  const loaded = (await import(/* @vite-ignore */ pathToFileURL(entry).href)) as {
    create: (script: ((text: string) => string) | undefined, declaration: unknown) => TerminalBackend
  }
  runtimeIdentityOwner.verifyAdapterSources("scripted-reply-fixture", runtime)
  return {
    runtime,
    declaration,
    create: (script?: (text: string) => string) => loaded.create(script, declaration),
    destroy: () => rmSync(root, { recursive: true, force: true }),
  }
}

let fixture: Awaited<ReturnType<typeof scriptedRuntimeFixture>>
beforeAll(async () => {
  fixture = await scriptedRuntimeFixture()
})
beforeEach(() => {
  vi.spyOn(runtimeIdentityOwner, "headlessRuntimeIdentity").mockResolvedValue(fixture.runtime.identity)
})
afterAll(() => fixture?.destroy())

function proven(onSentinel: () => void = () => {}): ProvenReplyPath {
  return { graceMs: 250, onSentinel }
}

/**
 * A real xterm.js backend whose engine replies come from a script: each feed answers synchronously with
 * the bytes the script returns for it, so a case can stage a reply no engine gives on demand.
 */
function scripted(script: (text: string) => string): TerminalBackend {
  const backend = createXtermBackend()
  vi.spyOn(backend, "feed").mockImplementation((bytes: Uint8Array) => {
    const reply = script(decoder.decode(bytes))
    if (reply) backend.onResponse?.(encoder.encode(reply))
  })
  return backend
}

function sourceOf(backend: TerminalBackend, path?: ProvenReplyPath) {
  backend.init({ cols: 80, rows: 24 })
  return createLibProbeSource(backend, path, undefined, undefined)
}

const base64 = (raw: string) => Buffer.from(raw).toString("base64")

test("an unproven context has no sentinel member", () => {
  expect(sourceOf(scripted(() => "")).queryWithSentinelOutcome).toBeUndefined()
})

test("a proven engine that answers DA1 and nothing else gives live's sentinel outcome and facts", () => {
  const onSentinel = vi.fn()
  const captures: Array<{ query: string; response: string; error: string | null }> = []
  const backend = scripted((text) => (text === DA1_QUERY ? DA1 : ""))
  backend.init({ cols: 80, rows: 24 })
  const ctx = createLibProbeSource(backend, proven(onSentinel), undefined, captures)
  expect(ctx.queryWithSentinelOutcome?.("\x1b[>q", XTVERSION)).toStrictEqual({
    match: null,
    reason: "sentinel",
    raw: DA1,
    rawBase64: base64(DA1),
    sentinel: { atMs: expect.any(Number), graceMs: 250 },
  })
  expect(onSentinel).toHaveBeenCalledOnce()
  expect(captures).toStrictEqual([
    { query: "\x1b[>q", response: "", error: null },
    { query: DA1_QUERY, response: DA1, error: null },
  ])
  const previous = backend.onResponse
  vi.mocked(backend.feed).mockImplementation(() => {
    backend.onResponse?.(encoder.encode("partial"))
    throw new Error("feed interrupted")
  })
  expect(() => ctx.feedCapture("\x1b]10;?\x07")).toThrow("feed interrupted")
  expect(captures.at(-1)).toStrictEqual({
    query: "\x1b]10;?\x07",
    response: "partial",
    error: "feed interrupted",
  })
  expect(backend.onResponse).toBe(previous)
})

test.each([
  {
    name: "a reply ahead of the DA1 answer",
    query: "\x1b[3;7R",
    answer: DA1,
    reason: "reply",
    match: ["\x1b[3;7R", "3", "7"],
  },
  {
    name: "a reply the engine defers to the next feed",
    query: "",
    answer: `\x1b[3;7R${DA1}`,
    reason: "reply",
    match: ["\x1b[3;7R", "3", "7"],
  },
  {
    name: "a reply split across the two captures",
    query: "\x1b[3;",
    answer: `7R${DA1}`,
    reason: "reply",
    match: ["\x1b[3;7R", "3", "7"],
  },
  { name: "a DA1-shaped reply while DA1 never answers", query: DA1, answer: "", reason: "timeout", match: null },
  {
    name: "a DA1-shaped reply and a reply while DA1 never answers",
    query: `${DA1}\x1b[3;7R`,
    answer: "",
    reason: "reply",
    match: ["\x1b[3;7R", "3", "7"],
  },
  {
    name: "a DA2 answer is not taken for DA1",
    query: "",
    answer: "\x1b[>1;10;0c",
    reason: "timeout",
    match: null,
  },
  { name: "no DA1 answer at all", query: "", answer: "", reason: "timeout", match: null },
])("$name gives no sentinel outcome and no facts", ({ query, answer, reason, match }) => {
  const onSentinel = vi.fn()
  const ctx = sourceOf(
    scripted((text) => (text === DA1_QUERY ? answer : query)),
    proven(onSentinel),
  )
  const raw = query + answer
  expect(ctx.queryWithSentinelOutcome?.("\x1b[6n", CPR)).toStrictEqual({ match, reason, raw, rawBase64: base64(raw) })
  expect(onSentinel).not.toHaveBeenCalled()
})

test.each([
  { name: "unmatched bytes, then DA1", query: "\x1b]11;rgb:0000/0000/0000\x1b\\", answer: DA1 },
  { name: "a DA1-shaped reply to the query itself, then DA1", query: DA1, answer: DA1 },
  { name: "unmatched bytes ahead of the answer in DA1's own capture", query: "", answer: `x${DA1}` },
])("$name gives live's sentinel outcome and facts", ({ query, answer }) => {
  const onSentinel = vi.fn()
  const ctx = sourceOf(
    scripted((text) => (text === DA1_QUERY ? answer : query)),
    proven(onSentinel),
  )
  const raw = query + answer
  expect(ctx.queryWithSentinelOutcome?.("\x1b[6n", CPR)).toStrictEqual({
    match: null,
    reason: "sentinel",
    raw,
    rawBase64: base64(raw),
    sentinel: { atMs: expect.any(Number), graceMs: 250 },
  })
  expect(onSentinel).toHaveBeenCalledOnce()
})

test.each([
  { name: "a reply after the DA1 answer", query: "" },
  { name: "a reply after unmatched bytes and the DA1 answer", query: "\x1b]11;rgb:0000/0000/0000\x1b\\" },
])("$name decides a probe result from the reply and carries the sentinel facts", ({ query }) => {
  const onSentinel = vi.fn()
  const answer = `${DA1}\x1b[3;7R`
  const ctx = sourceOf(
    scripted((text) => (text === DA1_QUERY ? answer : query)),
    proven(onSentinel),
  )
  expect(ctx.queryWithSentinelOutcome?.("\x1b[6n", CPR)).toStrictEqual({
    match: ["\x1b[3;7R", "3", "7"],
    reason: "reply",
    raw: query + answer,
    rawBase64: base64(query + answer),
    sentinel: { atMs: expect.any(Number), graceMs: 250 },
  })
  expect(onSentinel).not.toHaveBeenCalled()
})

test("a silent or unmatched query with a DA1-shaped pattern cannot match the terminator capture's DA1, while a query-capture DA1 reply still matches (#31844)", () => {
  const da1Pattern = /\x1b\[\?([0-9;]+)c/
  for (const queryReply of ["", "x"]) {
    const onSentinel = vi.fn()
    const ctx = sourceOf(
      scripted((text) => (text === DA1_QUERY ? DA1 : queryReply)),
      proven(onSentinel),
    )
    const raw = queryReply + DA1
    expect(ctx.queryWithSentinelOutcome?.("\x1b[999999n", da1Pattern)).toStrictEqual({
      match: null,
      reason: "sentinel",
      raw,
      rawBase64: base64(raw),
      sentinel: { atMs: expect.any(Number), graceMs: 250 },
    })
    expect(onSentinel).toHaveBeenCalledOnce()
  }

  for (const queryReply of [DA1, "\x1b[?62;4c"]) {
    let call = 0
    const onSentinel = vi.fn()
    const ctx = sourceOf(
      scripted(() => (call++ === 0 ? queryReply : DA1)),
      proven(onSentinel),
    )
    const raw = queryReply + DA1
    expect(ctx.queryWithSentinelOutcome?.("\x1b[c", da1Pattern)).toStrictEqual({
      match: [queryReply, queryReply.slice(3, -1)],
      reason: "reply",
      raw,
      rawBase64: base64(raw),
    })
    expect(onSentinel).not.toHaveBeenCalled()
  }

  const realSilentSentinel = vi.fn()
  const realSilentCtx = sourceOf(createXtermBackend(), proven(realSilentSentinel))
  expect(realSilentCtx.queryWithSentinelOutcome?.("\x1b[999999n", da1Pattern)).toStrictEqual({
    match: null,
    reason: "sentinel",
    raw: DA1,
    rawBase64: base64(DA1),
    sentinel: { atMs: expect.any(Number), graceMs: 250 },
  })
  expect(realSilentSentinel).toHaveBeenCalledOnce()

  const realGenuineSentinel = vi.fn()
  const realGenuineCtx = sourceOf(createXtermBackend(), proven(realGenuineSentinel))
  expect(realGenuineCtx.queryWithSentinelOutcome?.("\x1b[c", da1Pattern)).toStrictEqual({
    match: [DA1, "1;2"],
    reason: "reply",
    raw: `${DA1}${DA1}`,
    rawBase64: base64(`${DA1}${DA1}`),
  })
  expect(realGenuineSentinel).not.toHaveBeenCalled()
})

test("a reply an adapter makes after the whole feed stays a reply because DA1 has a capture of its own", () => {
  const winops = "\x1b[4;408;640t"
  const backend = scripted((text) => {
    if (text === DA1_QUERY) return DA1
    if (text === "\x1b[14t") return winops
    return text === `\x1b[14t${DA1_QUERY}` ? `${DA1}${winops}` : ""
  })
  const ctx = sourceOf(backend, proven())
  const together = feedCapture(backend, `\x1b[14t${DA1_QUERY}`, undefined)
  expect(together.indexOf(winops)).toBeGreaterThan(together.indexOf(DA1))
  const outcome = ctx.queryWithSentinelOutcome?.("\x1b[14t", /\x1b\[4;(\d+);(\d+)t/)
  expect(outcome).toMatchObject({ reason: "reply", raw: `${winops}${DA1}` })
  expect(outcome?.sentinel).toBeUndefined()
})

const engines: Record<string, () => Promise<TerminalBackend>> = {
  xtermjs: async () => createXtermBackend(),
  vt100: async () => createVt100Backend(),
  vt220: async () => createVt220Backend(),
  vterm: async () => createVtermBackend(),
  libvterm: resolveLibvterm,
}

test.each([
  ["xtermjs", "\x1b[?1;2c"],
  ["vt100", "\x1b[?1;2c"],
  ["vt220", "\x1b[?62;1;2;6;7;8;9c"],
  ["vterm", "\x1b[?62;4c"],
  ["libvterm", "\x1b[?1;2c"],
])("%s answers DA1 through feedCapture", async (name, answer) => {
  const create = engines[name]
  if (!create) throw new Error(`no engine factory for ${name}`)
  const backend = await create()
  backend.init({ cols: 80, rows: 24 })
  try {
    expect(feedCapture(backend, DA1_QUERY, undefined)).toBe(answer)
  } finally {
    backend.destroy()
  }
})

function definitionOf(id: string): ProbeDefinition {
  const definition = ALL_PROBES.find((candidate) => candidate.id === id)
  if (!definition) throw new Error(`no probe definition ${id}`)
  return definition
}

test.runIf(OWNED_LAYOUT).each([
  ["vt100", "\x1b[?1;2c"],
  ["vt220", "\x1b[?62;1;2;6;7;8;9c"],
])("%s mode callbacks retain real CSI controls without promoting silent DECRQM", async (name, answer) => {
  const create = engines[name]
  if (!create) throw new Error(`no engine factory for ${name}`)
  for (const [feature, number] of [
    ["alt-scroll-1007", 1007],
    ["bracketed-paste", 2004],
    ["color-scheme-reporting", 2031],
    ["focus-tracking", 1004],
    ["mouse-all", 1003],
    ["mouse-sgr", 1006],
    ["mouse-tracking", 1000],
    ["synchronized-output", 2026],
    ["utf8-mouse-1005", 1005],
  ] as const) {
    const id = `modes.${feature}`
    const lib = definitionOf(id).lib
    if (!lib) throw new Error(`no library callback for ${id}`)
    const backend = await create()
    backend.init({ cols: 80, rows: 24 })
    try {
      const captures: Array<{ query: string; response: string; error: string | null }> = []
      const result = lib(createLibProbeSource(backend, proven(), undefined, captures))
      const targets = captures.filter((capture) => capture.query !== DA1_QUERY)
      const controls = captures.filter((capture) => capture.query === DA1_QUERY)
      expect(targets.length, id).toBeGreaterThan(0)
      expect(
        targets.every((capture) => capture.query === `\x1b[?${number}$p`),
        id,
      ).toBe(true)
      expect(
        targets.every((capture) => capture.response === "" && capture.error === null),
        id,
      ).toBe(true)
      expect(controls, id).toHaveLength(targets.length)
      expect(
        controls.every((capture) => capture.response === answer && capture.error === null),
        id,
      ).toBe(true)
      expect(result.pass, id).toBe(false)
      expect(result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
      expect(JSON.parse(result.response!), id).toMatchObject({
        unhandled: { target: { kind: "csi", code: `?${number}h` } },
      })
      expect(result.response, id).toContain(JSON.stringify(answer).slice(1, -1))
    } finally {
      backend.destroy()
    }
  }
})

function armsOf(id: string) {
  const { lib, term } = definitionOf(id)
  if (!lib || !term) throw new Error(`${id} has no headless and live arm pair`)
  return { lib, term }
}

/** A proven context that keeps every outcome its sentinel member gave, in order. */
function recordingSource(script: (text: string) => string) {
  const ctx = sourceOf(scripted(script), proven())
  const member = ctx.queryWithSentinelOutcome?.bind(ctx)
  if (!member) throw new Error("a proven context has the sentinel member")
  const outcomes: TerminalQueryOutcome[] = []
  ctx.queryWithSentinelOutcome = (sequence, pattern) => {
    const outcome = member(sequence, pattern)
    outcomes.push(outcome)
    return outcome
  }
  return { ctx, outcomes }
}

/** A live context whose sentinel queries answer, in order, with the outcomes a headless arm was given. */
function replayingLive(outcomes: readonly TerminalQueryOutcome[]): TermProbeSource {
  const queue = [...outcomes]
  const refused = (what: string) => async (): Promise<never> => {
    throw new Error(`the live arm asked for ${what}`)
  }
  return {
    kind: "live",
    cols: 80,
    rows: 24,
    write: () => {},
    queryCursorPosition: refused("a cursor report"),
    measureRenderedWidth: refused("a width"),
    query: refused("a raw query"),
    queryWithSentinel: refused("a sentinel match"),
    queryOutcome: refused("a direct query"),
    queryWithSentinelOutcome: async () => {
      const next = queue.shift()
      if (!next) throw new Error("the live arm asked for more sentinel queries than the headless arm made")
      return next
    },
    queryMode: refused("a mode"),
    randomUUID: () => globalThis.crypto.randomUUID(),
  }
}

interface ArmCase {
  id: string
  when: string
  /** The engine's reply to each query; anything unnamed is silent. DA1 always answers. */
  replies: Readonly<Record<string, string>>
  outcome: "unsupported" | "inconclusive" | "probe-invalid" | "probe-todo"
}

const ARM_CASES: ArmCase[] = [
  { id: "extensions.osc0-icon-title", when: "silent", replies: {}, outcome: "probe-todo" },
  { id: "device.xtversion", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "device.xtwinops-20", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "device.decrqss", when: "silent", replies: {}, outcome: "unsupported" },
  {
    id: "device.decrqss",
    when: "after an SGR refusal",
    replies: { "\x1bP$qm\x1b\\": "\x1bP0$r\x1b\\" },
    outcome: "inconclusive",
  },
  { id: "extensions.osc17-highlight-bg", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "extensions.osc1337-cellsize", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "extensions.sixel-geometry-report", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "extensions.osc21-kitty-color", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "extensions.kitty-graphics", when: "silent", replies: {}, outcome: "unsupported" },
  { id: "extensions.kitty-graphics.transmit", when: "silent", replies: {}, outcome: "unsupported" },
]

test.each(ARM_CASES)(
  "$id, $when: the proven headless arm retains its criterion outcome and missing observations",
  async ({ id, replies, outcome }) => {
    const { lib, term } = armsOf(id)
    const { ctx, outcomes } = recordingSource((text) => (text === DA1_QUERY ? DA1 : (replies[text] ?? "")))
    // Hide the icon reader while retaining the real title reader: title success alone cannot prove OSC 0.
    const queryOnly = <T extends { getIconLabel?: unknown }>(source: T): T => {
      delete source.getIconLabel
      return source
    }
    const headless = lib(queryOnly(ctx))
    expect(outcomes.length, id).toBeGreaterThan(0)
    if (outcome === "probe-todo") {
      expect(headless.observation, id).toBeUndefined()
      expect(headless.assertions, id).toBeUndefined()
      expect(headless.notTested, id).toMatchObject({
        reason: "no-semantic-observable",
        noObservable: expect.any(String),
      })
      const live = await term(replayingLive(outcomes))
      expect(headless.notTested?.noObservable).toContain("icon name")
      expect(live.tests).toContainEqual(expect.objectContaining({ status: "probe-todo" }))
      const plain = lib(queryOnly(sourceOf(scripted(() => ""))))
      expect(plain.observation, id).toBeUndefined()
      expect(plain.notTested?.reason, id).toBe("no-semantic-observable")
      return
    }
    if (outcome === "probe-invalid") {
      expect(headless.tests, id).toMatchObject([{ status: outcome }])
      expect(headless.replyFailureTestIds, id).toEqual(["criterion"])
      expect(headless.observation, id).toBeUndefined()
    } else {
      const graded = isFencedSilence(headless.observation) ? fencedSilenceStatus() : headless.observation?.outcome
      expect(graded, id).toBe(outcome)
    }
    if (outcome === "unsupported") {
      expect(headless.observation?.note, id).toMatch(/^DA1 answered at \+\d+ms; no reply through the \d+ ms window$/)
    }
    if (id === "extensions.kitty-graphics.transmit") {
      expect(outcomes).toMatchObject([{ reason: "sentinel" }, { reason: "sentinel" }])
      expect(headless.assertions).toMatchObject([{ kind: "negative" }, { kind: "negative" }])
    }
    expect(headless).toStrictEqual(await term(replayingLive(outcomes)))
    const plain = lib(queryOnly(sourceOf(scripted((text) => replies[text] ?? ""))))
    if (Object.keys(replies).length === 0) {
      expect(plain.observation, id).toBeUndefined()
      expect(plain.tests, id).toContainEqual(
        expect.objectContaining({
          status: "probe-invalid",
          reason:
            id === "extensions.kitty-graphics.transmit" ? expect.stringContaining("allocation") : expect.any(String),
        }),
      )
    } else {
      expect(plain.observation, id).toBeUndefined()
      expect(plain.tests, id).toContainEqual(
        expect.objectContaining({
          id: "criterion",
          status: "probe-invalid",
          reason: expect.stringContaining("SGR refused; DECSTBM unanswered; DECRQSS facility still speaks"),
        }),
      )
    }
  },
)

test.each(["", "\x1b]5;0;rgb:1234/5678/abcd\x07"])("OSC 5 separates the colour reply from silence: %j", async (raw) => {
  const { lib, term } = armsOf("extensions.osc5-special-color")
  const { ctx, outcomes } = recordingSource((text) => (text === DA1_QUERY ? DA1 : raw))
  const result = lib(ctx)
  if (raw) {
    expect(result.observation?.outcome).toBe("supported")
  } else {
    expect(result.observation).toBeUndefined()
    expect(result.notTested?.noObservable).toContain("bold colour")
  }
  expect(await term(replayingLive(outcomes))).toStrictEqual(result)
})

test.each([["\x1b[?62;4c"], ["\x1b[?62;1c"], [""]])(
  "Sixel geometry reads status 3 as Unsupported whichever way DA1 answers (#44175 14): %j",
  async (da1) => {
    const { lib, term } = armsOf("extensions.sixel-geometry-report")
    const { ctx, outcomes } = recordingSource((text) => (text === DA1_QUERY ? da1 : "\x1b[?2;3S"))
    const result = lib(ctx)
    expect(result.note).toContain("terminal refused the geometry read")
    expect(result.observation?.outcome).toBe("unsupported")
    expect(
      await term({
        ...replayingLive(outcomes),
        async queryOutcome(query, pattern) {
          expect(query).toBe(DA1_QUERY)
          return { raw: da1, rawBase64: base64(da1), match: pattern.exec(da1), reason: "reply" }
        },
      }),
    ).toStrictEqual(result)
  },
)

test.each([
  { id: "device.xtversion", query: "\x1b[>0q", reply: "\x1b]11;rgb:0000/0000/0000\x1b\\" },
  { id: "device.tertiary-da", query: "\x1b[=c", reply: DA1 },
])("$id: bytes ahead of the DA1 answer give a no-response result, as live does", async ({ id, query, reply }) => {
  const { lib, term } = armsOf(id)
  const { ctx, outcomes } = recordingSource((text) => (text === DA1_QUERY ? DA1 : text === query ? reply : ""))
  const headless = lib(ctx)
  expect(
    outcomes.map((outcome) => outcome.reason),
    id,
  ).toStrictEqual(["sentinel"])
  expect(headless.observation, id).toStrictEqual({
    outcome: "inconclusive",
    reason: "no-response",
    assertionType: "query_reply",
  })
  const live = replayingLive(outcomes)
  const asked: string[] = []
  if (id === "device.tertiary-da") {
    // Two DA1 answers in a row may be the app's own answer to CSI = c, so live asks a status report (CSI 5 n) first
    // (#34529). Here that stays silent, so nothing is proven and the result stays the headless one.
    live.queryOutcome = async (sequence) => {
      asked.push(sequence)
      return { raw: "", match: null, elapsedMs: 250, reason: "timeout" }
    }
  }
  expect(headless).toStrictEqual(await term(live))
  expect(asked).toEqual(id === "device.tertiary-da" ? ["\x1b[5n"] : [])
})

test("extensions.kitty-keyboard: once detection answers, a silent flags query records the same probe result as live", async () => {
  const { lib, term } = armsOf("extensions.kitty-keyboard")
  const detection = `\x1b[?0u${DA1}`
  const fed: string[] = []
  const { ctx, outcomes } = recordingSource((text) => {
    fed.push(text)
    if (text === "\x1b[?u\x1b[c") return detection
    return text === DA1_QUERY ? DA1 : ""
  })
  const headless = lib(ctx)
  // Detection stays the DA1-qualified capture both collectors already share; the flags query takes the member.
  expect(fed).toEqual(["\x1b[?u\x1b[c", "\x1b[>1u", "\x1b[?u", DA1_QUERY, "\x1b[<u"])
  expect(headless.observation).toMatchObject({
    outcome: "inconclusive",
    reason: "fenced-silence",
    note: expect.stringMatching(/^DA1 answered at \+\d+ms; no reply through the \d+ ms window$/),
  })
  const answered: TerminalQueryOutcome = {
    match: ["\x1b[?0u", "0"],
    reason: "reply",
    raw: detection,
    rawBase64: base64(detection),
  }
  expect(headless).toStrictEqual(await term(replayingLive([answered, ...outcomes])))
})

const IMAGE_ID = "7"
const KITTY_DETECTION = `\x1b[?0u${DA1}`

/** An engine that stores the OSC 21 foreground color it is given and reports it when asked. */
function osc21Engine(): (text: string) => string {
  let color = "rgb:ffff/ffff/ffff"
  return (text) => {
    const given = /^\x1b\]21;foreground=([^?\x1b]*)\x1b\\$/.exec(text)?.[1]
    if (given !== undefined) color = given
    return text === "\x1b]21;foreground=?\x1b\\" ? `\x1b]21;foreground=${color}\x1b\\` : ""
  }
}

/** One case per string-matched query site: the engine answers, and DA1 answers after it. */
const ANSWERED_CASES: {
  id: string
  reply: (text: string) => string
  liveFirst?: TerminalQueryOutcome[]
  /** The headless arm does more than the live arm, so the two results are not compared. */
  noLiveTwin?: true
  /** The live replay can store a flag but has no input route to press a key. */
  noResult?: string
  /** What only the live record says about its host. */
  liveHostGap?: HostGap
}[] = [
  {
    id: "extensions.kitty-keyboard",
    reply: (text) => (text === "\x1b[?u\x1b[c" ? KITTY_DETECTION : text === "\x1b[?u" ? "\x1b[?1u" : ""),
    // The headless arm detects by capture; live detects through its sentinel query, so live sees one outcome more.
    liveFirst: [
      { match: ["\x1b[?0u", "0"], reason: "reply", raw: KITTY_DETECTION, rawBase64: base64(KITTY_DETECTION) },
    ],
    // xterm.js leaves encoding to the app. The live replay has no key route.
    noResult: "The terminal stored the setting; no key was pressed.",
    liveHostGap: "no-owned-input-route",
  },
  {
    id: "extensions.kitty-graphics",
    reply: (text) => (text.startsWith("\x1b_Gi=31,") ? "\x1b_Gi=31;OK\x1b\\" : ""),
  },
  {
    id: "extensions.kitty-graphics.transmit",
    reply: (text) => {
      const number = /^\x1b_Ga=t,.*,I=(\d+);/.exec(text)?.[1]
      return number ? `\x1b_Gi=${IMAGE_ID},I=${number};OK\x1b\\` : ""
    },
  },
  {
    id: "extensions.kitty-graphics.display",
    reply: (text) => {
      const number = /^\x1b_Ga=t,.*,I=(\d+);/.exec(text)?.[1]
      if (number) return `\x1b_Gi=${IMAGE_ID},I=${number};OK\x1b\\`
      return text.startsWith(`\x1b_Ga=p,i=${IMAGE_ID},`) ? `\x1b_Gi=${IMAGE_ID};OK\x1b\\` : ""
    },
  },
  // The headless arm sets a color and asks again (#44175); live only asks. The last question's window is the result.
  { id: "extensions.osc21-kitty-color", reply: osc21Engine(), noLiveTwin: true },
]

test.each(ANSWERED_CASES)(
  "$id: an answered string-matched query keeps the whole read window, DA1 answer included, as live does",
  async ({ id, reply, liveFirst = [], noLiveTwin, noResult, liveHostGap }) => {
    // Both arms draw the same image number, so the live twin can take the headless arm's allocation outcome.
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("0000002a-0000-4000-8000-000000000000")
    const { lib, term } = armsOf(id)
    const { ctx, outcomes } = recordingSource((text) => (text === DA1_QUERY ? DA1 : reply(text)))
    const headless = lib(ctx)
    const graded = outcomes.at(-1)
    const frame = graded?.match?.[0]
    if (!graded || !frame) throw new Error(`${id}: the member gave no answered outcome`)
    // The probe reads only the frame; the result records everything the read window held.
    expect(graded.raw, id).toBe(`${frame}${DA1}`)
    if (noResult !== undefined) {
      expect(headless.tests?.[0]).toMatchObject({
        status: "untestable",
        reason: expect.stringContaining("@xterm/headless"),
      })
      expect(JSON.parse(headless.response!)).toMatchObject({ flagsReply: graded.raw, keyEncoderAvailable: false })
    } else {
      expect(headless.observation?.outcome, id).toBe("supported")
      expect(headless.response, id).toBe(graded.raw)
    }
    if (noLiveTwin) return
    const { hostGap, ...live } = await term(replayingLive([...liveFirst, ...outcomes]))
    expect(hostGap, id).toBe(liveHostGap)
    if (noResult !== undefined) {
      expect(live.notTested?.noObservable).toBe(noResult)
      expect(live.response).toBe(graded.raw)
    } else expect(headless).toStrictEqual(live)
  },
)

test("G1: a silent proven engine publishes the sentinel negative once the grace window stays quiet", async () => {
  vi.stubEnv("TERMINFO_SENTINEL_GRACE_MS", "40")
  // collectBatch names each probe on stderr, and the root test setup refuses a test's output.
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const definition = definitionOf("device.xtversion")
  const lib = definition.lib!
  // Explanation wording must not decide whether the collector establishes fresh CPR controls (#32629).
  const explanation = "Control answered; the query remained silent through the measured window"
  const batch = await collectBatch(
    async () => fixture.create((text) => (text === DA1_QUERY ? DA1 : "")),
    "xtermjs",
    [
      {
        ...definition,
        lib: (ctx) => {
          const result = lib(ctx)
          if (!result.observation) throw new Error("The real XTVERSION arm did not retain an observation")
          return { ...result, observation: { ...result.observation, note: explanation } }
        },
      },
    ],
    undefined,
    undefined,
    fixture.runtime,
  )
  expect(batch.observations).toStrictEqual([
    {
      featureId: "device.xtversion",
      outcome: "inconclusive",
      reason: "fenced-silence",
      assertionType: "query_reply",
      note: explanation,
      rawReplyRef: "device.xtversion",
    },
  ])
  // The marked observation must survive the actual parser, and the recorder grades it Unsupported (#33165).
  const recorded = JSON.parse(JSON.stringify(batch.observations[0])) as Record<string, unknown>
  validateObservationOutcome(recorded, "sentinel negative observation", "device.xtversion", 4)
  expect(batch.results.find((result) => result.featureId === "device.xtversion")?.status).toBe("unsupported")
  expect(batch.assertions).toMatchObject([
    {
      kind: "negative",
      expected: "complete XTVERSION DCS >| printable name/version ST",
      observed: expect.stringMatching(/^DA1 answered at \+\d+ms; no reply through the 40 ms window$/),
    },
    {
      kind: "negative",
      expected: "complete XTVERSION DCS >| printable name/version ST",
      observed: expect.stringMatching(/^CPR brackets answered at \+\d+ms; no reply at control; no grace wait$/),
    },
  ])
})

test("G1: a byte the engine sends after the callback voids the negative as a collector error and keeps both reads", async () => {
  vi.stubEnv("TERMINFO_SENTINEL_GRACE_MS", "40")
  // collectBatch names each probe on stderr, and the root test setup refuses a test's output.
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const batch = await collectBatch(
    async () => {
      const backend = fixture.create((text) => {
        if (text !== DA1_QUERY) return ""
        setTimeout(() => backend.onResponse?.(encoder.encode("\x1bP>|late\x1b\\")), 5)
        return DA1
      })
      return backend
    },
    "xtermjs",
    [definitionOf("device.xtversion")],
    undefined,
    undefined,
    fixture.runtime,
  )
  expect(batch.observations).toEqual([])
  expect(batch.ungradedDiagnostics["device.xtversion"]).toMatchObject({
    kind: "collector-error",
    message: expect.stringMatching(
      /^headless xtermjs probe device\.xtversion: late reply after sentinel: 10 bytes "\\u001bP>\|late\\u001b\\\\" at \+\d+ms; refused observation\(outcome=inconclusive, reason=fenced-silence, assertionType=query_reply, .*\) and assertion\(kind=negative, .*\)$/,
    ),
  })
  expect(batch.results.find((result) => result.featureId === "device.xtversion")).toMatchObject({
    status: "probe-invalid",
    rawReplyRef: "device.xtversion",
    reason: expect.stringContaining("late reply after sentinel"),
  })
  expect(batch.assertions).toStrictEqual([])
  // The refusal keeps what was observed: the on-time read window, and the late bytes beside it.
  expect(batch.rawReplies).toMatchObject({
    "collector.replyPath": expect.any(String),
    "device.xtversion": DA1,
    "device.xtversion.late": "\x1bP>|late\x1b\\",
  })
})

// #30576: comparer tests cannot catch a collector that reuses preflight qualification for a
// different initialized callback instance, or forwards capabilities.version as measured identity.
// Retain measured identity once and each instance's control decision; legacy
// delivery metadata changes do not qualify or withhold the measured path.
test("qualifies each initialized callback instance and forwards the measured runtime identity", async () => {
  const progress = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const runtime = fixture.runtime
  const members: boolean[] = []
  const identities: unknown[] = []
  let instance = 0
  const lifecycle: string[] = []
  vi.mocked(runtimeIdentityOwner.headlessRuntimeIdentity).mockImplementation(async () => {
    lifecycle.push("measure")
    return structuredClone(runtime.identity)
  })
  const batch = await collectBatch(
    async () => {
      const value = fixture.create()
      const index = instance++
      const init = value.init.bind(value)
      vi.spyOn(value, "init").mockImplementation((options) => {
        init(options)
        lifecycle.push("init")
        if (index === 3) value.capabilities.extensions.delete("reply-delivery")
        if (index === 4) Object.defineProperty(value, "replyDelivery", { value: undefined })
      })
      return value
    },
    "xtermjs",
    ["declared", "declared-again", "absent", "changed"].map<ProbeDefinition>((id) => ({
      id,
      term: null,
      lib: (ctx) => {
        members.push(typeof ctx.queryWithSentinelOutcome === "function")
        identities.push(ctx.runtimeIdentity)
        return fakeProbeResult()
      },
    })),
    undefined,
    undefined,
    runtime,
  )
  expect(instance).toBe(5)
  expect(lifecycle).toEqual(["init", "init", "measure", "init", "measure", "init", "measure", "init", "measure"])
  expect(runtimeIdentityOwner.headlessRuntimeIdentity).toHaveBeenCalledTimes(4)
  expect(runtimeIdentityOwner.headlessRuntimeIdentity).toHaveBeenCalledWith("xtermjs", runtime.adapterPackage, "js")
  expect(members).toEqual([true, true, true, true, true, true, true, true])
  expect(identities).toEqual([
    runtime.identity,
    runtime.identity,
    runtime.identity,
    runtime.identity,
    runtime.identity,
    runtime.identity,
    runtime.identity,
    runtime.identity,
  ])
  expect(JSON.parse(batch.rawReplies["collector.replyPath"]!)).toStrictEqual({
    backend: "xtermjs",
    runtimeIdentity: runtime.identity,
    decisions: {
      declared: { member: true, reason: expect.any(String), runtimeIdentity: runtime.identity },
      "declared-again": { member: true, reason: expect.any(String), runtimeIdentity: runtime.identity },
      absent: { member: true, reason: "same-run CPR path control answered", runtimeIdentity: runtime.identity },
      changed: { member: true, reason: "same-run CPR path control answered", runtimeIdentity: runtime.identity },
    },
  })
  expect(progress.mock.calls.map(([chunk]) => String(chunk))).toEqual([
    "headless xtermjs probe declared\n",
    "headless xtermjs probe declared-again\n",
    "headless xtermjs probe absent\n",
    "headless xtermjs probe changed\n",
  ])
})

// N3: preflight custody cannot authorize changed or unreadable executing-instance custody.
test.each(["changed", "unavailable"] as const)(
  "refuses a %s initialized instance identity before the callback",
  async (mode) => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true)
    const measured = { ...fixture.runtime.identity, engineVersion: "different-instance" }
    const measure = vi.mocked(runtimeIdentityOwner.headlessRuntimeIdentity)
    if (mode === "changed") measure.mockResolvedValue(measured)
    else measure.mockRejectedValue(new Error("instance identity unavailable"))
    const value = fixture.create()
    const destroy = vi.spyOn(value, "destroy")
    const callback = vi.fn(() => fakeProbeResult())
    const batch = await collectBatch(
      async () => value,
      "xtermjs",
      [{ id: "instance", term: null, lib: callback }],
      undefined,
      undefined,
      fixture.runtime,
    )
    expect(measure).toHaveBeenCalledOnce()
    expect(callback).not.toHaveBeenCalled()
    expect(destroy).toHaveBeenCalledTimes(2)
    expect(batch.results[0]).toMatchObject({
      status: "probe-invalid",
      reason: expect.stringContaining(
        mode === "changed" ? "instance identity differs" : "instance identity unavailable",
      ),
    })
    if (mode === "changed") {
      expect(JSON.parse(batch.rawReplies["collector.replyPath"]!)).toMatchObject({
        decisions: { instance: { member: false, runtimeIdentity: measured } },
      })
    }
  },
)

// Same adapter/version/capabilities without the independent measurement cannot qualify.
// H1/H2/H4/H6: explicit native-input unit fixture; no actual native engine qualification.
test.each([
  ...(["observed", "source-audited", "unimplemented", "missing", "error", "withheld"] as const).map((mode) => ({
    backendName: "alacritty",
    mode,
  })),
  { backendName: "ghostty-native", mode: "unrecorded" as const },
  { backendName: "vt100-rust", mode: "unrecorded" as const },
])("retains existing host custody scope for $backendName / $mode", async ({ backendName, mode }) => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  if (mode === "withheld") vi.stubEnv("TERMINFO_SENTINEL_GRACE_MS", "40")
  const query = "\x1b]10;?\x07",
    artifact = "a".repeat(64),
    id = "host.fixture"
  const runtime: HeadlessProbeRuntime = {
    ...fixture.runtime,
    adapterType: "native",
    identity: {
      kind: "native",
      engineVersion: "fixture",
      adapterVersion: "fixture",
      termlessRevision: fixture.runtime.identity.termlessRevision,
      adapterSources: fixture.declaration.adapterSources,
      loadedBinary: { path: "fixture.node", sha256: artifact },
      provenance: {
        sha256: artifact,
        sourceCommit: "3".repeat(40),
        buildHash: "b".repeat(64),
        toolchain: "fixture",
        lockSha256: "c".repeat(64),
      },
    },
  }
  vi.mocked(runtimeIdentityOwner.headlessRuntimeIdentity).mockResolvedValue(runtime.identity)
  const draft = initializeRunDraft({
    source: { kind: "live" },
    runId: "host-run",
    sourceRevision: "1".repeat(40),
    intendedSubject: { kind: "lib", id: backendName },
    manifest: {
      schemaVersion: 4,
      probeHash: "host-suite",
      adapterVersion: "4",
      catalogIds: [id],
      probes: { term: [], mux: [], lib: [id] },
    },
  })
  draft.rawReplies["collector.collectionAttempt"] = JSON.stringify({
    hostInputs: { "foreground-rgb": "not-supplied" },
  })
  const checkpoints: string[] = []
  const batch = await collectBatch(
    async () => {
      const backend = fixture.create((text) => {
        if (mode !== "withheld" || text !== DA1_QUERY) return ""
        setTimeout(() => backend.onResponse?.(encoder.encode("late-native-reply")), 5)
        return DA1
      })
      return backend
    },
    backendName,
    [
      {
        id,
        term: null,
        libHostRecipes: [{ recipe: "color-request", query, missing: ["foreground-rgb"] }],
        lib: (ctx) => {
          expect(ctx.feedCapture(query)).toBe("")
          if (mode === "error") throw new Error("original callback error")
          if (mode === "withheld") {
            expect(ctx.queryWithSentinelOutcome).toBeUndefined()
          }
          const cause: CallbackHostRecipeCause =
            mode === "observed" || mode === "withheld"
              ? { recipe: "color-request", cause: { kind: "observed", missing: "foreground-rgb", query } }
              : {
                  recipe: "color-request",
                  cause: {
                    kind: mode === "unimplemented" ? mode : "source-audited",
                    missing: "foreground-rgb",
                    artifactSha256: artifact,
                    sourceCitation: "fixture native colour request source",
                  },
                }
          return {
            ...fakeProbeResult(),
            ...(mode !== "missing" && { hostRecipeCauses: [cause] }),
          }
        },
      },
    ],
    draft,
    (batch) => {
      const record = batch.rawReplies[`collector.hostRecipes.${id}`]
      if (record !== undefined) checkpoints.push(record)
    },
    runtime,
  )
  const retained = JSON.parse(batch.rawReplies[`collector.hostRecipes.${id}`] ?? "null")
  if (mode === "unrecorded") {
    expect(retained).toBeNull()
    const replyPath = JSON.parse(batch.rawReplies["collector.replyPath"]!) as { decisions: Record<string, unknown> }
    const decision = replyPath.decisions[id]
    expect(decision).toMatchObject({ member: false, runtimeIdentity: { kind: "native" } })
    expect(decision).not.toHaveProperty("hostRecipes")
    expect(batch.ungradedDiagnostics[id]).toBeUndefined()
    return
  }
  expect(retained).toMatchObject({
    runId: draft.runId,
    captures: [{ query, response: "", error: null }],
  })
  expect(checkpoints.at(-1)).toBe(batch.rawReplies[`collector.hostRecipes.${id}`])
  // Rule A: a native host recipe owns its cause; CPR never grants it a negative-reply member.
  // Keeping this fixture's DA1-triggered late reply would expose accidental member leakage.
  if (mode === "withheld") {
    expect(JSON.parse(batch.rawReplies["collector.replyPath"]!)).toMatchObject({
      decisions: { [id]: { member: false } },
    })
    expect(batch.ungradedDiagnostics[id]).toBeUndefined()
    expect(batch.rawReplies[`${id}.late`]).toBeUndefined()
    expect(retained).toMatchObject({
      causes: [{ cause: { kind: "observed", eventRef: `collector.hostRecipes.${id}` } }],
    })
    return
  }
  if (mode === "missing" || mode === "error") {
    expect(batch.results[0]).toMatchObject({ status: "probe-invalid" })
    expect(batch.ungradedDiagnostics[id]).toMatchObject({
      message: expect.stringContaining(mode === "error" ? "original callback error" : "missing cause"),
    })
  } else {
    expect(batch.ungradedDiagnostics[id]).toBeUndefined()
    expect(retained).toMatchObject({
      causes: [
        {
          recipe: "color-request",
          cause: {
            kind: mode,
            runId: draft.runId,
            ...(mode === "observed"
              ? { eventRef: `collector.hostRecipes.${id}` }
              : mode === "source-audited"
                ? { citation: { inputRecordRef: "collector.collectionAttempt", input: "foreground-rgb" } }
                : { artifactSha256: artifact }),
          },
        },
      ],
    })
    // A no-reply-path cause cites only its source: no declared host input stands behind it.
    if (mode === "unimplemented") {
      expect((retained as { causes: [{ cause: { citation: unknown } }] }).causes[0].cause.citation).toEqual({
        sourceLocation: "fixture native colour request source",
      })
    }
  }
})

test("same-run control grants the member without inventing a measured runtime identity", async () => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
  const seen: unknown[] = []
  const batch = await collectBatch(async () => fixture.create(), "xtermjs", [
    {
      id: "unmeasured",
      term: null,
      lib: (ctx) => {
        seen.push(ctx.queryWithSentinelOutcome, ctx.runtimeIdentity)
        return fakeProbeResult()
      },
    },
  ])
  expect(seen).toEqual([expect.any(Function), undefined, expect.any(Function), undefined])
  expect(JSON.parse(batch.rawReplies["collector.replyPath"]!)).toMatchObject({
    backend: "xtermjs",
    decisions: {
      unmeasured: { member: true, reason: "same-run CPR path control answered" },
    },
  })
})
