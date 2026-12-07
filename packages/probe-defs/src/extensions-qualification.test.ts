/**
 * @failure OSC prefix echoes, capability flags, and later cursor replies were accepted as extension support.
 * @level l0
 * @consumer App and headless extension observations used by the unified selector.
 * @testonly none
 */
import { expect, test } from "vitest"
import { inputProbes } from "./input.ts"
import { extensionsProbes } from "./extensions.ts"
import { deviceProbes } from "./device.ts"
import { replayTermProbeSource } from "./testing/group-harness.ts"
import { ADAPTER_SOURCE_AUDITS, NO_SAME_PATH_CONTROL, isDeclaredUntestable } from "./helpers.ts"
import type { HeadlessRuntimeIdentity, TermProbeSource, LibProbeSource } from "./types.ts"

// Callback intent is distinct from producer formatting: malformed bytes must never opt into
// silence evidence. Existing reply qualification cases did not inspect that execution contract.
test.each([
  ["extensions.osc17-highlight-bg", "OSC", "\x1b]17;broken\x07"],
  ["extensions.sixel-da1", "DA1", "\x1b[?broken"],
  ["extensions.sixel-geometry-report", "Sixel geometry", "\x1b[?2;brokenS"],
] as const)("%s marks only an empty raw reply", async (id, kind, malformed) => {
  const definition = callback(id)
  for (const raw of ["", malformed, "unrelated output"]) {
    const query = async (_sequence: string, pattern: RegExp) => ({
      match: pattern.exec(raw),
      reason: "timeout" as const,
      raw,
      rawBase64: Buffer.from(raw).toString("base64"),
    })
    const results = [
      definition.lib!({ feedCapture: () => raw } as unknown as LibProbeSource),
      await definition.term!({ queryOutcome: query, queryWithSentinelOutcome: query } as unknown as TermProbeSource),
    ]
    for (const result of results) {
      expect(result.tests).toMatchObject([{ id: "criterion", status: "probe-invalid" }])
      expect(result.assertions).toBeUndefined()
      if (raw === "") {
        expect(result).toHaveProperty("replyFailureTestIds", ["criterion"])
      } else {
        expect(result).not.toHaveProperty("replyFailureTestIds")
        expect(result.tests?.[0]?.reason).toBe(`Malformed ${kind} reply: ${JSON.stringify(raw)}`)
        expect(result.observation?.reason).toBe("invalid-reply")
      }
    }
  }
})

function callback(id: string) {
  const definition = extensionsProbes.find((item) => item.id === id)
  if (!definition?.lib || !definition.term) throw new Error(`missing extension callback ${id}`)
  return definition
}

const xtermOscIdentity = {
  kind: "js",
  runtimeFormat: "js",
  engineVersion: "6.0.0",
  adapterVersion: "0.10.2",
  termlessRevision: "9f0d4a5cbbeb2b7d9263ef7e07699df16a1cafc7",
  adapterSources: [
    { path: "packages/xtermjs/src/index.ts", blobOid: "550e10110ec2baaf326d2958319b03ee8208feba" },
    { path: "packages/xtermjs/src/backend.ts", blobOid: "72dc827b2026af7736de722f7ff986a04f3fe883" },
  ],
  resolvedPath: "node_modules/.bun/@xterm+headless@6.0.0/node_modules/@xterm/headless/lib-headless/xterm-headless.js",
  integrity: {
    kind: "registry",
    lockIntegrity: "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==",
  },
} as const

const auditedArtifacts: readonly HeadlessRuntimeIdentity[] = [
  {
    kind: "native",
    engineVersion: "0.26.0",
    adapterVersion: "0.10.2",
    termlessRevision: "2f73fc28027b7d483e504e08edc64d1837935816",
    loadedBinary: {
      path: "/relocated/alacritty.node",
      sha256: "9839e138d9e6f13e84adc3022f67964f0451e2e6416294952e22286412994f61",
    },
    provenance: {
      sha256: "9839e138d9e6f13e84adc3022f67964f0451e2e6416294952e22286412994f61",
      sourceCommit: "2f73fc28027b7d483e504e08edc64d1837935816",
      buildHash: "343c00e0db2bed851505ada4645b7b667ab78a0485a4ca71f9eaa4e5d8dead39",
      lockSha256: "1f89f2579b7d786a116d8fefb8267c4af076bd3a3893adcf14b00c4466740497",
      toolchain: "retained build receipt",
    },
    adapterSources: [
      { path: "packages/alacritty/src/index.ts", blobOid: "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05" },
      { path: "packages/alacritty/src/backend.ts", blobOid: "27b78b1264cd5d2ed72705ba36c9735b29e874c5" },
      { path: "packages/alacritty/native/src/lib.rs", blobOid: "1779ff4f042f7f285ab3d396da039408b492be10" },
      { path: "src/load-native.ts", blobOid: "34e142550085450ab02138184626716ad0d6b546" },
    ],
  },
  {
    kind: "js",
    runtimeFormat: "wasm",
    engineVersion: "0.3.3",
    adapterVersion: "0.10.2",
    termlessRevision: "f8d2aeb7a7a30f0215fd628bbbb1f1e5cd0a91be",
    resolvedPath: "/relocated/libvterm/index.ts",
    integrity: {
      kind: "source",
      repository: "git@github.com:beorn/termless.git",
      revision: "f8d2aeb7a7a30f0215fd628bbbb1f1e5cd0a91be",
      treeOid: "changed-wrapper-tree",
      cleanTree: true,
    },
    loadedBinary: {
      path: "/relocated/libvterm.wasm",
      sha256: "3d67045bb43c5e4081c70dc58088af8f735416c20df2d7843d765e5aad8ef62a",
    },
    adapterSources: [
      { path: "packages/libvterm/src/index.ts", blobOid: "2b4708b1081e701b99893ca055ded781dc46cf25" },
      { path: "packages/libvterm/src/backend.ts", blobOid: "eb513ccd443e30c7a869a8ba41f8126e1c0ddf00" },
      { path: "packages/libvterm/src/wasm-bindings.ts", blobOid: "2bbd4d5cf59b8d53db8f5c0329d2ed7853c43e45" },
      { path: "packages/libvterm/wasm/libvterm.js", blobOid: "1e784be87614ab924b96844009919b7c21ce150e" },
    ],
  },
]

// #32246 (@cto 9fad23d7): a former source-negative OSC site feeds its stimulus and an X sentinel and keeps both, but
// no control in this run shows the same path can report the effect, so the cell is PROBE TODO for every identity. No
// audit table, source citation or negative assertion may turn the rendered sentinel into a verdict.
const formerSourceNegativeOsc = [
  ["extensions.osc9-progress", "\x1b]9;4;1;50\x07"],
  ["extensions.osc22-pointer", "\x1b]22;pointer\x07"],
  ["extensions.osc176-app-id", "\x1b]176;terminfo-test\x07"],
  ["extensions.osc440-audio", "\x1b]440;bell.wav\x07"],
  ["extensions.osc555-flash", "\x1b]555\x07"],
  ["extensions.osc666-termprop", "\x1b]666;test-prop=value\x07"],
  ["extensions.osc710-font-normal", "\x1b]710;monospace\x07"],
  ["extensions.osc777-notify", "\x1b]777;notify;test;body\x07"],
  ["extensions.osc3008-context", "\x1b]3008;type=test\x07"],
] as const

test.each(formerSourceNegativeOsc)(
  "%s records PROBE TODO with its stimulus and sentinel for every identity",
  (id, sequence) => {
    const fed = `\x1b[1;1H\x1b[2K${sequence}X`
    for (const runtimeIdentity of [undefined, xtermOscIdentity, ...auditedArtifacts]) {
      for (const char of ["X", "?"]) {
        const writes: string[] = []
        const result = callback(id).lib!({
          runtimeIdentity,
          capabilities: { extensions: new Set() },
          feed: (bytes: string) => void writes.push(bytes),
          getCell: () => ({ char }),
          randomUUID: () => globalThis.crypto.randomUUID(),
        } as unknown as LibProbeSource)
        expect(writes).toEqual([fed])
        expect(result).toEqual({
          pass: false,
          response: JSON.stringify({ fed, sentinel: { char } }),
          note: NO_SAME_PATH_CONTROL,
          notTested: { reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL },
        })
      }
    }
  },
)

// Adapter getter absence does not prove public-library interface absence. OSC7 and notifications
// retain their observable review; iTerm2 images keep their separately authorized declaration.
test.each(["extensions.notifications", "extensions.osc7-cwd", "extensions.iterm2-images"])(
  "%s without a state reader uses its authorized library disposition for every identity",
  (id) => {
    for (const runtimeIdentity of [undefined, xtermOscIdentity, ...auditedArtifacts]) {
      for (const declared of [false, true]) {
        const fed: string[] = []
        const result = callback(id).lib!({
          runtimeIdentity,
          capabilities: { extensions: new Set(declared ? ["osc7", "osc9", "iterm2Images"] : []) },
          feed: (data: string) => void fed.push(data),
          getCell: () => ({ char: "X" }),
          randomUUID: () => globalThis.crypto.randomUUID(),
        } as unknown as LibProbeSource)
        expect(result.criterionBranch).toBe("headless-observable-review")
        expect(result.tests).toMatchObject([
          id === "extensions.iterm2-images"
            ? { id: "declared-untestable", status: "untestable" }
            : { id: "review", status: "probe-todo" },
        ])
        if (id === "extensions.osc7-cwd") {
          expect(result.tests?.[0]?.reason).toMatch(/working-directory metadata delivery/)
        }
        expect(result.assertions).toBeUndefined()
        expect(result.observation).toBeUndefined()
        expect(fed).toEqual([])
      }
    }
  },
)

// #32225/#32246: without Sixel storage the cell keeps the observable review for every identity; storage alone never
// reads as a negative or a pass (CTO a44f1c74).
test("sixel keeps the observable review with or without Sixel storage and never a negative", () => {
  const sixel = callback("extensions.sixel").lib!
  for (const runtimeIdentity of [undefined, xtermOscIdentity, ...auditedArtifacts]) {
    const fed: string[] = []
    const inert = sixel({
      runtimeIdentity,
      capabilities: { extensions: new Set(), sixel: false },
      feed: (data: string) => void fed.push(data),
      getCell: () => ({ char: "X" }),
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(inert.criterionBranch).toBe("headless-observable-review")
    expect(inert.assertions).toBeUndefined()
    expect(fed).toEqual([])
    const images: { data: string; row: number; col: number }[] = []
    const supporting = sixel({
      runtimeIdentity,
      capabilities: { extensions: new Set(), sixel: true },
      feed: (data: string) => {
        const match = /\x1bPq(.*)\x1b\\/.exec(data)
        if (match) images.push({ data: match[1]!, row: 0, col: 0 })
      },
      getCell: () => ({ char: "X" }),
      getSixelImages: () => [...images],
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(supporting.criterionBranch).toBe("headless-observable-review")
    expect(supporting.assertions).toBeUndefined()
  }
})

test("library TERM_FEATURES is one per-kind result, the same with or without a source audit entry", () => {
  const definition = deviceProbes.find((entry) => entry.id === "device.term-features")!
  const audited = definition.lib!({ runtimeIdentity: auditedArtifacts[0] } as unknown as LibProbeSource)
  const unaudited = definition.lib!({
    runtimeIdentity: { ...auditedArtifacts[0]!, adapterSources: [] },
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(unaudited).toEqual(audited)
  expect(definition.lib!({} as unknown as LibProbeSource)).toEqual(audited)
  // Declared Untestable for every library (operator Nov 4 16:55).
  expect(audited.criterionBranch).toBe("headless-observable-review")
  expect(audited.tests).toMatchObject([{ id: "declared-untestable", status: "untestable" }])
  expect(audited.notTested?.noObservable).toMatch(/no application child/)
})

test("OSC 8 missing-observer review excludes adapter locators and global revisions", () => {
  const identity = structuredClone(auditedArtifacts[1]!)
  identity.adapterSources = []
  const source = (runtimeIdentity: HeadlessRuntimeIdentity) =>
    ({
      runtimeIdentity,
      feed: () => undefined,
      getCell: (_row: number, col: number) => ({ char: "ALINKZ"[col] }),
      capabilities: { extensions: new Set() },
    }) as unknown as LibProbeSource
  const result = callback("extensions.osc8").lib!(source(identity))
  expect(result.criterionBranch).toBe("headless-observable-review")
  const relocated = structuredClone(identity)
  relocated.termlessRevision = "different-global-revision"
  if (relocated.kind === "js") relocated.resolvedPath = "/relocated/wrapper.ts"
  if (relocated.kind === "native" || relocated.runtimeFormat === "wasm") {
    relocated.loadedBinary.path = "/relocated/engine"
  }
  expect(callback("extensions.osc8").lib!(source(relocated))).toEqual(result)
})

// The initial/default query is silent; indexed painted cells are an independent palette witness.
function indexedPalette(
  options: {
    ignoresReset?: boolean
    ignoresSeed?: boolean
    resolvedAtPaint?: boolean
    collision?: boolean
    after?: "third" | "missing" | "contradiction"
    invalidDefault?: boolean
    invalidSeed?: boolean
    badGlyph?: "D" | "S" | "F"
    missingDefault?: boolean
    invalidFresh?: boolean
    fail?: "setter" | "getter" | "cleanup" | "getter+cleanup"
    sentinel?: boolean
    queryAfterSeed?: boolean
  } = {},
) {
  const original = options.collision ? { r: 170, g: 187, b: 204 } : { r: 29, g: 31, b: 33 }
  const seed = { r: 170, g: 187, b: 204 }
  let current = original
  let reset = false
  const cells = new Map<number, { char: string; fg: typeof original }>()
  const writes: string[] = []
  const feed = (bytes: string) => {
    writes.push(bytes)
    const painted = /\x1b\[1;(\d+)H\x1b\[38;5;0m([DSF])/.exec(bytes)
    if (painted) cells.set(Number(painted[1]) - 1, { char: painted[2]!, fg: current })
    if (bytes === "\x1b]4;0;rgb:aa/bb/cc\x07") {
      if (options.fail === "setter") throw new Error("palette setter failed")
      if (!options.ignoresSeed) current = seed
    }
    if (bytes === "\x1b]104;0\x07") {
      if (options.fail === "cleanup" || options.fail === "getter+cleanup") throw new Error("palette cleanup failed")
      reset = true
      if (!options.ignoresReset) current = original
      if (options.after === "third") current = { r: 7, g: 8, b: 9 }
      if (options.after === "contradiction") current = seed
    }
  }
  const source = {
    feed,
    feedCapture: (bytes: string) => {
      feed(bytes)
      return bytes === "\x1b]4;0;?\x07" && ((!reset && current === seed) || (reset && options.queryAfterSeed))
        ? "\x1b]4;0;rgb:aaaa/bbbb/cccc\x07"
        : ""
    },
    getCell: (_row: number, col: number) => {
      const cell = cells.get(col)
      if (cell?.char === "S" && !reset && (options.fail === "getter" || options.fail === "getter+cleanup")) {
        throw new Error("palette getter failed")
      }
      if (
        !cell ||
        (cell.char === "F" && options.after === "missing") ||
        (cell.char === "D" && options.missingDefault)
      ) {
        return { char: "", fg: null, bg: null }
      }
      const invalid =
        (cell.char === "D" && options.invalidDefault) ||
        (cell.char === "S" && !reset && options.invalidSeed) ||
        (cell.char === "F" && options.invalidFresh)
      const fg =
        options.after === "contradiction" && reset && cell.char === "S"
          ? original
          : options.resolvedAtPaint
            ? cell.fg
            : current
      return {
        ...cell,
        char: options.badGlyph === cell.char ? "?" : cell.char,
        fg: invalid ? { r: NaN, g: 0, b: 0 } : fg,
        bg: null,
      }
    },
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource
  if (options.sentinel) {
    source.queryWithSentinelOutcome = () => ({
      match: null,
      reason: "sentinel",
      raw: "\x1b[?1;2c",
      rawBase64: Buffer.from("\x1b[?1;2c").toString("base64"),
      sentinel: { atMs: 1, graceMs: 250 },
    })
  }
  return { source, writes }
}

test.each([
  [{}, "supported"],
  [{ resolvedAtPaint: true }, "supported"],
  [{ ignoresReset: true }, "unsupported"],
  [{ sentinel: true }, "supported"],
] as const)("OSC104 uses a freshly painted indexed cell to decide reset: %j", (options, outcome) => {
  const result = callback("extensions.osc104-reset-palette").lib!(indexedPalette(options).source)
  expect(result.observation).toMatchObject({ outcome, assertionType: "buffer_state" })
  expect(result.assertions).toMatchObject([{ kind: outcome === "supported" ? "positive" : "negative" }])
  const state = JSON.parse(result.response!)
  expect(state).toMatchObject({ cells: { before: { char: "D" }, seeded: { char: "S" }, fresh: { char: "F" } } })
  if ("sentinel" in options) {
    expect(state).toMatchObject({ initialSentinel: { raw: "\x1b[?1;2c", sentinel: { atMs: 1, graceMs: 250 } } })
  }
  if ("resolvedAtPaint" in options) expect(result.observation?.note).toContain("resolved at paint")
})

// The reset effect needs its own answered set-and-verify control. DA1 alone proves transport.
function silentHostSlot(code: 10 | 11 | 12 | 13 | 14, seeded: string, restored: string) {
  const replies = [seeded, restored]
  return {
    feed() {},
    feedCapture: (write: string) => (write === `\x1b]${code};?\x07` ? (replies.shift() ?? "") : ""),
    queryWithSentinelOutcome: () => ({
      match: null,
      reason: "sentinel",
      raw: "\x1b[?1;2c",
      rawBase64: Buffer.from("\x1b[?1;2c").toString("base64"),
      sentinel: { atMs: 1, graceMs: 250 },
    }),
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource
}

test.each([10, 11, 12] as const)("OSC %i reset reviews a verified control instead of the initial sentinel", (code) => {
  const source = silentHostSlot(code, `\x1b]${code};rgb:aaaa/bbbb/cccc\x07`, `\x1b]${code};rgb:1111/2222/3333\x07`)
  const result = callback(`extensions.osc${code + 100}-reset-${{ 10: "fg", 11: "bg", 12: "cursor" }[code]}`).lib!(
    source,
  )
  expect(result.tests).toMatchObject([{ id: "review", status: "probe-todo" }])
  expect(JSON.stringify(result)).toContain("reset produced neither the baseline nor the verified seed")
})

test.each([10, 11, 12] as const)("OSC %i reset declares absent setup after qualified silent set-and-verify", (code) => {
  const source = silentHostSlot(code, "", "")
  const result = callback(`extensions.osc${code + 100}-reset-${{ 10: "fg", 11: "bg", 12: "cursor" }[code]}`).lib!(
    source,
  )
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(isDeclaredUntestable(result)).toBe(true)
  expect(result.assertions).toBeUndefined()
  const retained = JSON.parse(result.response!) as { body: string }
  expect(JSON.parse(retained.body)).toMatchObject({
    query: `\x1b]${code};?\x07`,
    originalRaw: "",
    controls: [
      { write: `\x1b]${code};rgb:aa/bb/cc\x07`, response: "" },
      { write: `\x1b]${code};?\x07`, response: "" },
      { write: `\x1b]${code + 100}\x07`, response: "" },
      { write: `\x1b]${code};?\x07`, response: "" },
    ],
  })
})

test.each([10, 11, 12] as const)(
  "OSC %i reset can be negative when answered readback retains the verified seed",
  (code) => {
    const seed = `\x1b]${code};rgb:aaaa/bbbb/cccc\x07`
    const result = callback(`extensions.osc${code + 100}-reset-${{ 10: "fg", 11: "bg", 12: "cursor" }[code]}`).lib!(
      silentHostSlot(code, seed, seed),
    )
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(result.assertions).toMatchObject([{ kind: "negative" }])
  },
)

test("OSC104 retains silent-query controls and unqualified cell readings without a negative", () => {
  const result = callback("extensions.osc104-reset-palette").lib!(
    indexedPalette({ sentinel: true, ignoresSeed: true }).source,
  )
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.tests).toMatchObject([{ id: "review", status: "probe-todo" }])
  expect(result.assertions).toBeUndefined()
  const state = JSON.parse(result.response!)
  expect(state).toMatchObject({
    cells: {
      before: { char: "D", fg: { r: 29, g: 31, b: 33 } },
      seeded: { char: "S", fg: { r: 29, g: 31, b: 33 } },
    },
    initialSentinel: { sentinel: { graceMs: 250 } },
  })
})

// Each entry is an authorized effect-readback regression, not the query feature itself (#32324).
// App graphics transmit's two controlled windows are covered by the CTO87a56285 decision table below.
test.each([
  "extensions.kitty-graphics.display",
  "extensions.osc104-reset-palette",
  "extensions.osc110-reset-fg",
  "extensions.osc111-reset-bg",
  "extensions.osc112-reset-cursor",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
])("%s never treats an unanswered effect readback plus DA1 as an app negative", async (id) => {
  const source = silentHostSlot(10, "", "")
  const result = await callback(id).term!({
    randomUUID: () => globalThis.crypto.randomUUID(),
    write: source.feed,
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) =>
      source.queryWithSentinelOutcome!(sequence, pattern),
  } as unknown as TermProbeSource)
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.assertions).toBeUndefined()
  expect(
    result.notTested?.reason === "no-semantic-observable" || result.tests?.some((t) => t.status === "probe-todo"),
  ).toBe(true)
})

test.each([
  "extensions.kitty-graphics.display",
  "extensions.kitty-graphics.transmit",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc30001-color-stack-push",
  "extensions.osc30101-color-stack-pop",
])("%s requires its own answered effect reader before a library negative", (id) => {
  const result = callback(id).lib!(silentHostSlot(10, "", ""))
  expect(result.pass).toBe(false)
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.assertions).toBeUndefined()
  expect(
    result.notTested?.reason === "no-semantic-observable" || result.tests?.some((t) => t.status === "probe-todo"),
  ).toBe(true)
})

test.each([
  { collision: true },
  { ignoresSeed: true },
  { invalidDefault: true },
  { invalidSeed: true },
  { badGlyph: "D" },
  { badGlyph: "S" },
  { badGlyph: "F" },
  { missingDefault: true },
  { invalidFresh: true },
  { after: "third" },
  { after: "missing" },
  { after: "contradiction" },
  { queryAfterSeed: true },
] as const)("OSC104 cannot grade an unqualified or contradictory indexed reading: %j", (options) => {
  const result = callback("extensions.osc104-reset-palette").lib!(indexedPalette(options).source)
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.assertions).toBeUndefined()
  expect(result.response).toContain('"cells"')
  expect(result.criterionBranch).toBe("color-readback-review")
  expect(result.tests).toMatchObject([{ id: "review", status: "probe-todo" }])
})

test.each(["setter", "getter", "cleanup", "getter+cleanup"] as const)(
  "OSC104 preserves operational %s errors and reset cleanup",
  (fail) => {
    const fixture = indexedPalette({ fail })
    expect(() => callback("extensions.osc104-reset-palette").lib!(fixture.source)).toThrow(
      fail === "getter+cleanup" ? AggregateError : /palette .* failed/,
    )
    expect(fixture.writes).toContain("\x1b]104;0\x07")
    if (fail === "getter+cleanup") {
      try {
        callback("extensions.osc104-reset-palette").lib!(indexedPalette({ fail }).source)
      } catch (error) {
        expect(error).toBeInstanceOf(AggregateError)
        expect((error as AggregateError).errors.map((cause: Error) => cause.message)).toEqual([
          "palette getter failed",
          "palette cleanup failed",
        ])
      }
    }
  },
)

test("OSC 10 needs a complete matching foreground-color reply in both collectors", async () => {
  const definition = callback("extensions.osc10-fg-color")
  const frame = "\x1b]10;rgb:ffff/0000/0000\x07"
  const headless = (raw: string) => definition.lib!({ feedCapture: () => raw } as unknown as LibProbeSource)
  const app = (raw: string) =>
    definition.term!({
      queryWithSentinelOutcome: async (_query: string, pattern: RegExp) => ({
        match: pattern.exec(raw),
        reason: pattern.test(raw) ? "reply" : "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      }),
    } as unknown as TermProbeSource)
  for (const result of [headless(frame), await app(frame)]) {
    expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
    expect(result.response).toBe(frame)
    expect(result.assertions).toMatchObject([{ kind: "positive", observed: frame }])
  }
  for (const result of [headless("\x1b]10;"), await app("\x1b]10;")]) {
    expect(result.observation?.outcome).toBe("inconclusive")
    expect(result.assertions).toBeUndefined()
  }
})

test("a truecolor declaration without two calibrated RGB cell samples is inconclusive", () => {
  const definition = callback("extensions.truecolor")
  const result = definition.lib!({
    capabilities: { truecolor: true },
    feed: () => undefined,
    getCell: () => ({ char: "X", fg: null, bg: null }),
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(result.observation).toMatchObject({ outcome: "inconclusive", assertionType: "buffer_state" })
  expect(result.assertions).toBeUndefined()
  expect(result.observation?.note).toContain("SGR 38;2;255;128;0 (semicolon form)")
  expect(result.observation?.note).toContain("SGR 38;2;17;97;201 (semicolon form)")
})

// #30701 (@cto ruling C): a framed fixture whose RGB targets read no color is a measured ignore while
// the SGR 31/34 controls are distinct. When the controls show no color either there is no same-path control, so the
// cell is PROBE TODO (#32246), never a source-negative review.
test("extensions.truecolor qualifies RGB samples and retains their encoding on unresolved paths", () => {
  const definition = callback("extensions.truecolor")
  type Color = { r: number; g: number; b: number } | null
  const run = (controls: readonly Color[], targets: readonly Color[] = [null, null]) =>
    definition.lib!({
      feed: () => undefined,
      getCell: (_row: number, col: number) => ({
        char: ["C", "A", "B", "X", "Y"][col] ?? "",
        fg: [null, ...controls, ...targets][col] ?? null,
        bg: null,
      }),
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
  const ignored = run([
    { r: 128, g: 0, b: 0 },
    { r: 0, g: 0, b: 128 },
  ])
  expect(ignored.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
  expect(ignored.observation?.note).toContain("SGR 38;2;255;128;0 (semicolon form)")
  expect(ignored.observation?.note).toContain("SGR 38;2;17;97;201 (semicolon form)")
  const monochrome = run([null, null])
  expect(monochrome.notTested?.reason).toBe("no-semantic-observable")
  expect(monochrome.notTested?.noObservable).toContain(NO_SAME_PATH_CONTROL)
  expect(monochrome.notTested?.noObservable).toContain("SGR 38;2;255;128;0 (semicolon form)")
  expect(monochrome.notTested?.noObservable).toContain("SGR 38;2;17;97;201 (semicolon form)")
  expect(monochrome.criterionBranch).toBeUndefined()
  expect(monochrome.tests).toBeUndefined()
  expect(monochrome.observation).toBeUndefined()
  expect(monochrome.assertions).toBeUndefined()
  const primary = { r: 255, g: 128, b: 0 }
  const secondary = { r: 17, g: 97, b: 201 }
  const red = { r: 128, g: 0, b: 0 }
  const blue = { r: 0, g: 0, b: 128 }
  for (const [controls, targets, outcome] of [
    [[red, blue], [primary, secondary], "supported"],
    [[red, blue], [red, blue], "unsupported"],
    [[red, primary], [primary, secondary], "inconclusive"],
    [[null, blue], [red, blue], "inconclusive"],
  ] as const) {
    const result = run(controls, targets)
    expect(result.observation?.outcome).toBe(outcome)
    for (const text of [result.note, result.observation?.note]) {
      expect(text).toContain("SGR 38;2;255;128;0 (semicolon form)")
      expect(text).toContain("SGR 38;2;17;97;201 (semicolon form)")
      expect(text).toContain("secondary contrasting library sample")
    }
  }
})

// #33104 (@cto a7fb82cc): the state read decides where the terminal answers one; with a capture the
// row runs sgr.fg.truecolor's own pixel arm, covered in sgr-colour-region.test.ts. This run has no capture.
test("extensions.truecolor decides from its DECRQSS state read where the terminal answers one", async () => {
  const definition = callback("extensions.truecolor")
  const sgrQuery = "\x1bP$qm\x1b\\"
  const answering = (raw: string) =>
    replayTermProbeSource(new Map([[sgrQuery, { sequence: sgrQuery, match: null, reason: "reply", raw }]]))
  const supported = await definition.term!(answering("\x1bP1$r0;38;2;255;128;0m\x1b\\"))
  expect(supported.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  // A reported RGB selector with a different value is an observed negative; an absent selector
  // without this run proving setup cannot establish a negative.
  const unsupported = await definition.term!(answering("\x1bP1$r0;38;2;0;0;255m\x1b\\"))
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  const unqualified = await definition.term!(answering("\x1bP1$r0m\x1b\\"))
  expect(unqualified.notTested).toEqual({
    reason: "no-semantic-observable",
    noObservable: `Selected SGR 38;2;255;128;0 (semicolon form); ${NO_SAME_PATH_CONTROL}`,
  })
  expect(unqualified.observation).toBeUndefined()
  // The no-readback path must paint the same primary RGB as the readback path; cursor
  // success, failure and silence must all retain which encoding this row attempted.
  for (const col of [null, 2, 7]) {
    const writes: string[] = []
    const silent = await definition.term!(
      replayTermProbeSource(new Map(), {
        write: (bytes) => writes.push(bytes),
        queryCursorPosition: async () => (col === null ? null : { row: 1, col }),
      }),
    )
    expect(writes).toContain("\x1b[38;2;255;128;0mX\x1b[0m")
    expect(writes).not.toContain("\x1b[38;2;255;0;128mX\x1b[0m")
    expect(silent.observation).toBeUndefined()
    expect(silent.tests).toMatchObject([expect.objectContaining({ status: "probe-todo" })])
    for (const text of [silent.note, silent.tests?.[0]?.reason]) {
      expect(text).toContain("SGR 38;2;255;128;0 (semicolon form)")
      expect(text).toContain("SGR 38;2;17;97;201 (semicolon form)")
      expect(text).toContain("secondary contrasting library sample")
    }
  }
})

test("a later DA1 reply does not establish an OSC 104 palette reset", () => {
  const definition = callback("extensions.osc104-reset-palette")
  const result = definition.lib!({
    feed: () => undefined,
    feedCapture: () => "\x1b[?1;2c",
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(result.observation?.outcome).toBe("inconclusive")
  expect(result.assertions).toBeUndefined()
})

const directReplies = [
  ["extensions.osc10-fg-color", "\x1b]10;rgb:ffff/0000/0000\x07"],
  ["extensions.osc11-bg-color", "\x1b]11;rgb:0000/ffff/0000\x07"],
  ["extensions.osc12-cursor-color", "\x1b]12;rgb:0000/0000/ffff\x07"],
  ["extensions.osc17-highlight-bg", "\x1b]17;rgb:ffff/ffff/0000\x07"],
  ["extensions.osc19-highlight-fg", "\x1b]19;rgb:ffff/0000/ffff\x07"],
  ["extensions.osc4-palette", "\x1b]4;0;rgb:ffff/0000/0000\x07"],
  ["extensions.osc5-special-color", "\x1b]5;0;rgb:ffff/0000/0000\x07"],
  ["extensions.osc1337-cellsize", "\x1b]1337;ReportCellSize=12;8\x07"],
  // 27915: iTerm2's newer height;width;scale form, as WezTerm 0-unstable-2026-09-17 sends it.
  ["extensions.osc1337-cellsize", "\x1b]1337;ReportCellSize=16.5;7.5;1.3\x1b\\"],
  // Vendor request contracts: iTerm2 feature reporting uses Capabilities (not RequestCapabilities),
  // and urxvt requests its version only when OSC 702's Pt is ?. These are independent wire expectations.
  ["extensions.osc1337-capabilities", "\x1b]1337;Capabilities=alpha\x07", "\x1b]1337;Capabilities\x07"],
  ["extensions.osc7770-font-size", "\x1b]7770;14\x07"],
  ["extensions.osc7777-font-window-size", "\x1b]7777;14\x07"],
  ["extensions.osc701-locale", "\x1b]701;en_US.UTF-8\x07"],
  ["extensions.osc702-version", "\x1b]702;rxvt-unicode;rxvt;9;31\x07", "\x1b]702;?\x07"],
  ["extensions.osc776-cell-size", "\x1b]776;8;16;2\x07"],
  ["extensions.sixel-da1", "\x1b[?1;4c"],
] as const

test.each(directReplies)("%s requires a complete, bound reply", async (id, frame, expectedQuery?: string) => {
  const definition = callback(id)
  const run = async (raw: string) => {
    const libraryWrites: string[] = []
    const terminalWrites: string[] = []
    const headless = definition.lib!({
      feedCapture: (sequence: string) => {
        libraryWrites.push(sequence)
        return raw
      },
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    const query = async (sequence: string, pattern: RegExp) => {
      terminalWrites.push(sequence)
      return {
        match: pattern.exec(raw),
        reason: pattern.test(raw) ? ("reply" as const) : ("sentinel" as const),
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      }
    }
    const app = await definition.term!({
      queryWithSentinelOutcome: query,
      queryOutcome: query,
    } as unknown as TermProbeSource)
    if (expectedQuery) {
      expect({ library: libraryWrites, terminal: terminalWrites }, `${id}: emitted requests`).toEqual({
        library: [expectedQuery],
        terminal: [expectedQuery],
      })
    }
    return [headless, app]
  }
  for (const result of await run(frame)) {
    expect(result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
    expect(result.response, id).toBe(frame)
    expect(result.assertions, id).toMatchObject([{ kind: "positive", observed: frame }])
  }
  for (const result of await run(frame.slice(0, -1))) {
    expect(result.observation?.outcome, id).toBe("inconclusive")
    expect(result.assertions, id).toBeUndefined()
  }
  if (id === "extensions.osc776-cell-size") {
    // #32246: the library arm keeps a complete all-zero reply PROBE TODO (no same-path control); the app arm and
    // partially zero replies stay invalid-reply.
    const zero = "\x1b]776;0;0;0\x1b\\"
    const [zeroHeadless] = await run(zero)
    expect(zeroHeadless).toEqual({
      pass: false,
      response: JSON.stringify({ query: "\x1b]776\x07", raw: zero }),
      note: NO_SAME_PATH_CONTROL,
      notTested: { reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL },
    })
    for (const raw of [zero, "\x1b]776;0;16;2\x07", "\x1b]776;8;0;2\x07"] as const) {
      for (const result of (await run(raw)).slice(raw === zero ? 1 : 0)) {
        expect(result.pass, `${id}: ${raw}`).toBe(false)
        expect(result.response, `${id}: ${raw}`).toBe(raw)
        expect(result.observation, `${id}: ${raw}`).toMatchObject({
          outcome: "inconclusive",
          reason: "invalid-reply",
          assertionType: "query_reply",
        })
        expect(result.assertions, `${id}: ${raw}`).toBeUndefined()
      }
    }
    for (const result of await run("\x1b]776;8;16;0\x07")) {
      expect(result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
      expect(result.response, id).toBe("\x1b]776;8;16;0\x07")
    }
  }
  if (id === "extensions.sixel-da1") {
    // Kitty 0.49.1 replies with a trailing empty DA1 parameter.
    for (const [raw, outcome] of [
      ["\x1b[?62;52;c", "unsupported"],
      ["\x1b[?62;4;52;c", "supported"],
    ] as const) {
      for (const result of await run(raw)) {
        expect(result.observation).toMatchObject({ outcome, assertionType: "query_reply" })
        expect(result.response).toBe(raw)
        expect(result.assertions).toMatchObject([
          { kind: outcome === "supported" ? "positive" : "negative", observed: raw },
        ])
      }
      for (const result of await run(raw.slice(0, -1))) {
        expect(result.observation?.outcome).toBe("inconclusive")
        expect(result.assertions).toBeUndefined()
      }
    }
  }
  if (frame.includes("rgb:")) {
    for (const payload of ["?", "red", "rgb:zz/00/00", "rgb:fffff/00/00"]) {
      for (const result of await run(frame.replace(/rgb:[^\x07]+/, payload))) {
        expect(result.observation?.outcome, `${id}: ${payload}`).toBe("inconclusive")
        expect(result.assertions, id).toBeUndefined()
      }
    }
  }
  if (id === "extensions.osc17-highlight-bg" || id === "extensions.osc19-highlight-fg") {
    const silent = definition.lib!({
      runtimeIdentity: xtermOscIdentity,
      feedCapture: () => "",
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    // Total silence with no same-path control is PROBE TODO on every library engine (@cto batch7 A-F4).
    expect(silent.notTested).toEqual({ reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL })
    expect(silent.tests).toBeUndefined()
  }
})

test("OSC 702 accepts complete 4-field vendor version frames and keeps query echoes, malformed, partial, and unmatched replies inconclusive", async () => {
  const definition = callback("extensions.osc702-version")
  const runBoth = async (raw: string) => {
    const query = (_sequence: string, pattern: RegExp) => ({
      match: pattern.exec(raw),
      reason: pattern.test(raw) ? ("reply" as const) : ("sentinel" as const),
      raw,
      rawBase64: Buffer.from(raw).toString("base64"),
    })
    const headlessCapture = definition.lib!({ feedCapture: () => raw } as unknown as LibProbeSource)
    const headlessSentinel = definition.lib!({ queryWithSentinelOutcome: query } as unknown as LibProbeSource)
    const terminal = await definition.term!({
      queryWithSentinelOutcome: async (seq: string, pat: RegExp) => query(seq, pat),
      queryOutcome: async (seq: string, pat: RegExp) => query(seq, pat),
    } as unknown as TermProbeSource)
    return [headlessCapture, headlessSentinel, terminal]
  }

  for (const raw of [
    "\x1b]702;rxvt-unicode;rxvt;9;31\x07",
    "\x1b]702;rxvt-unicode;urxvt;7;4\x1b\\",
    "\x1b]702;vterm.js;vterm;0;2\x1b\\",
  ] as const) {
    for (const result of await runBoth(raw)) {
      expect(result.pass, raw).toBe(true)
      expect(result.response, raw).toBe(raw)
      expect(result.observation, raw).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
      expect(result.assertions, raw).toMatchObject([{ kind: "positive", observed: raw }])
    }
  }

  for (const raw of [
    "\x1b]702;?\x07",
    "\x1b]702;?\x1b\\",
    "\x1b]702;rxvt-1\x07",
    "\x1b]702;rxvt-unicode;rxvt\x07",
    "\x1b]702;rxvt-unicode;rxvt;9\x07",
    "\x1b]702;rxvt-unicode;rxvt;9;\x07",
    "\x1b]702;rxvt-unicode;rxvt;nine;31\x07",
    "\x1b]702;rxvt-unicode;rxvt;9;x\x07",
    "\x1b]702;;rxvt;9;31\x07",
    "\x1b]702;rxvt-unicode;;9;31\x07",
    "\x1b]702;rxvt-unicode;rxvt;9;31;extra\x07",
    "\x1b]702;rxvt-unicode;rxvt;9;31",
  ] as const) {
    for (const result of await runBoth(raw)) {
      expect(result.pass, raw).toBe(false)
      expect(result.response, raw).toBe(raw)
      expect(result.observation, raw).toMatchObject({
        outcome: "inconclusive",
        reason: "invalid-reply",
        assertionType: "query_reply",
      })
      expect(result.assertions, raw).toBeUndefined()
    }
  }

  for (const raw of ["\x1b]701;en_US.UTF-8\x07", "\x1b[?1;2c"] as const) {
    for (const result of await runBoth(raw)) {
      expect(result.pass, raw).toBe(false)
      expect(result.response, raw).toBe(raw)
      expect(result.observation, raw).toMatchObject({
        outcome: "inconclusive",
        reason: "invalid-reply",
        assertionType: "query_reply",
      })
      expect(result.assertions, raw).toBeUndefined()
    }
  }
})

test.each([
  ["extensions.osc104-reset-palette", "4;0"],
  ["extensions.osc110-reset-fg", "10"],
  ["extensions.osc111-reset-bg", "11"],
  ["extensions.osc112-reset-cursor", "12"],
  ["extensions.osc113-reset-pointer-fg", "13"],
  ["extensions.osc114-reset-pointer-bg", "14"],
] as const)("%s requires a changed color before a restored color can qualify", (id, code) => {
  const definition = callback(id)
  const color = (value: string) => `\x1b]${code};rgb:${value}\x07`
  const run = (replies: string[]) => {
    const feed: string[] = []
    const result = definition.lib!({
      feed: (sequence: string) => {
        feed.push(sequence)
      },
      feedCapture: () => replies.shift() ?? "",
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    return { result, feed }
  }
  const original = color("00/00/00")
  const changed = color("aa/bb/cc")
  const restored = run([original, changed, original])
  expect(restored.result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  expect(restored.result.assertions, id).toMatchObject([{ kind: "positive" }])
  expect(restored.feed.length, id).toBe(2)
  const notRestored = run([original, changed, color("12/34/56")])
  expect(notRestored.result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  expect(notRestored.result.assertions, id).toMatchObject([{ kind: "negative" }])
  // 27932 / Terminal.app 1225b26b: query replies, SET is ignored, original rgb comes back.
  const setIgnored = run([original, original, original])
  expect(setIgnored.result.observation, id).toMatchObject({
    outcome: "unsupported",
    assertionType: "query_reply",
    note: "OSC set did not change the queried color",
  })
  expect(setIgnored.result.assertions, id).toMatchObject([{ kind: "negative" }])
  const noControl = run([original, "", original])
  expect(noControl.result.observation?.outcome, id).toBe("inconclusive")
  expect(noControl.result.assertions, id).toBeUndefined()
})

test.each(["extensions.osc710-font-normal", "extensions.osc2-title", "extensions.osc9-progress"] as const)(
  "app %s leaves state untouched when no effect readback exists",
  async (id) => {
    const definition = extensionsProbes.find((item) => item.id === id)
    if (!definition?.term) throw new Error(`missing app extension callback ${id}`)
    const writes: string[] = []
    const result = await definition.term({
      write: (bytes: string) => {
        writes.push(bytes)
      },
      queryCursorPosition: async () => {
        throw new Error("unmeasured CPR must not run")
      },
    } as unknown as TermProbeSource)
    expect(writes, id).toEqual([])
    expect(result.observation, id).toBeUndefined()
    expect(result.tests, id).toMatchObject([
      expect.objectContaining({ status: "probe-todo", reason: expect.any(String) }),
    ])
    expect(result.assertions, id).toBeUndefined()
  },
)

// 27832: the reset features mutate and read back. The collector runs this exchange only with a
// verified disposable-ownership receipt; the callback itself grades the measured four legs.
const appResetProbes = [
  ["extensions.osc104-reset-palette", 4, 104, 0],
  ["extensions.osc110-reset-fg", 10, 110, undefined],
  ["extensions.osc111-reset-bg", 11, 111, undefined],
  ["extensions.osc112-reset-cursor", 12, 112, undefined],
  ["extensions.osc113-reset-pointer-fg", 13, 113, undefined],
  ["extensions.osc114-reset-pointer-bg", 14, 114, undefined],
] as const

// Direct state decides only after a distinct seed; query-only tests cannot detect a constant getter,
// cross-slot mutation, or missing retention of nullable engine defaults.
test.each([
  ["extensions.osc110-reset-fg", 10, 110, "fg"],
  ["extensions.osc111-reset-bg", 11, 111, "bg"],
  ["extensions.osc112-reset-cursor", 12, 112, "cursor"],
] as const)("%s qualifies only controlled direct default-color restoration", (id, setCode, resetCode, slot) => {
  type Colors = {
    fg: { r: number; g: number; b: number } | null
    bg: { r: number; g: number; b: number } | null
    cursor: { r: number; g: number; b: number } | null
  }
  const baseline: Colors = { fg: null, bg: { r: 1, g: 2, b: 3 }, cursor: { r: 4, g: 5, b: 6 } }
  const seed = { r: 170, g: 187, b: 204 }
  const seeded = { ...baseline, [slot]: seed }
  const writesExpected = [`\x1b]${setCode};rgb:aa/bb/cc\x07`, `\x1b]${resetCode}\x07`]
  const run = (readings: Array<Colors | Error>) => {
    const writes: string[] = []
    const result = callback(id).lib!({
      getDefaultColors() {
        const value = readings.shift()
        if (value instanceof Error) throw value
        if (!value) throw new Error("unexpected extra default-color read")
        return value
      },
      feed: (bytes: string) => {
        writes.push(bytes)
      },
      feedCapture: () => {
        throw new Error("direct default-color arm must not query")
      },
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    return { result, writes }
  }
  const positive = run([baseline, seeded, baseline])
  expect(positive.result.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })
  expect(positive.writes).toEqual(writesExpected)
  const state = JSON.parse(positive.result.response!)
  expect(state).toMatchObject({ baseline, seeded, restored: baseline, writes: writesExpected, seed })
  expect(positive.result.assertions).toMatchObject([
    { kind: "positive", assertionType: "buffer_state", observed: positive.result.response },
  ])
  const unset = { fg: null, bg: null, cursor: null }
  const restoredUnset = run([unset, { ...unset, [slot]: seed }, unset])
  expect(restoredUnset.result.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })
  expect(JSON.parse(restoredUnset.result.response!)).toMatchObject({
    baseline: unset,
    restored: unset,
    writes: writesExpected,
  })
  const negative = run([baseline, seeded, seeded])
  expect(negative.result.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
  expect(negative.result.assertions).toMatchObject([{ kind: "negative", observed: negative.result.response }])
  const other = slot === "fg" ? "bg" : "fg"
  for (const readings of [
    [baseline, baseline, baseline],
    [baseline, { ...seeded, [other]: seed }, baseline],
    [baseline, seeded, { ...baseline, [other]: seed }],
    [baseline, seeded, { ...baseline, [slot]: { r: 7, g: 8, b: 9 } }],
    [baseline, new Error("seed read failed"), baseline],
    [baseline, seeded, new Error("reset read failed")],
    [new Error("baseline read failed")],
    [
      { fg: null, bg: null, cursor: null },
      { fg: null, bg: null, cursor: null },
      { fg: null, bg: null, cursor: null },
    ],
  ]) {
    const expectedErrors = readings
      .filter((reading): reading is Error => reading instanceof Error)
      .map((error) => error.message)
    const expectedWrites = readings[0] instanceof Error ? [] : writesExpected
    const reviewed = run(readings)
    expect(reviewed.result.criterionBranch).toBe("color-readback-review")
    expect(reviewed.result.tests).toEqual([
      {
        id: "review",
        status: "probe-todo",
        reason: `${reviewed.result.notTested!.noObservable}, so this run cannot decide it`,
      },
    ])
    expect(reviewed.result.observation).toBeUndefined()
    expect(reviewed.result.assertions).toBeUndefined()
    expect(JSON.parse(reviewed.result.response!)).toMatchObject({ writes: expectedWrites, errors: expectedErrors })
  }
  const collision = { ...baseline, [slot]: seed }
  const distinct = { r: 18, g: 52, b: 86 }
  const collisionResult = run([collision, { ...collision, [slot]: distinct }, collision])
  expect(collisionResult.result.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })
  expect(collisionResult.writes).toEqual([`\x1b]${setCode};rgb:12/34/56\x07`, writesExpected[1]])
})

test.each([
  ["extensions.osc113-reset-pointer-fg", 13, 113],
  ["extensions.osc114-reset-pointer-bg", 14, 114],
] as const)(
  "%s keeps empty initial pointer-color readback with getDefaultColors PROBE TODO without inventing slots or writes",
  (id, setCode, resetCode) => {
    const query = `\x1b]${setCode};?\x07`
    const defaultColors = { fg: null, bg: { r: 1, g: 2, b: 3 }, cursor: { r: 4, g: 5, b: 6 } }
    const writes: string[] = []
    const queries: string[] = []
    const result = callback(id).lib!({
      getDefaultColors: () => defaultColors,
      feed: (bytes: string) => {
        writes.push(bytes)
      },
      feedCapture: (bytes: string) => {
        queries.push(bytes)
        return ""
      },
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(queries).toEqual([query])
    expect(writes).toEqual([])
    // #32246: default-color readback has no pointer slot, so the reset is PROBE TODO with its own cause (@cto batch8 5).
    expect(result.criterionBranch).toBeUndefined()
    expect(result.notTested).toEqual({
      reason: "no-semantic-observable",
      noObservable: `Open: our test cannot read the mouse pointer colour (OSC ${setCode}). On this library it can only read text, background and cursor colours.`,
    })
    expect(result.tests).toBeUndefined()
    expect(result.observation).toBeUndefined()
    expect(result.assertions).toBeUndefined()
    expect(JSON.parse(result.response!)).toEqual({
      query,
      originalRaw: "",
      defaultColors,
    })

    expect(() =>
      callback(id).lib!({
        getDefaultColors: () => {
          throw new Error("default-color getter boom")
        },
        feed: () => {},
        feedCapture: () => "",
        randomUUID: () => globalThis.crypto.randomUUID(),
      } as unknown as LibProbeSource),
    ).toThrow("default-color getter boom")

    const withoutGetter = callback(id).lib!({
      feed: () => {},
      feedCapture: () => "",
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(withoutGetter.criterionBranch).toBe("color-readback-review")
  },
)

test.each(appResetProbes)(
  "app %s reads the colour, sets it, reads the change, resets, and reads the restoration",
  async (id, setCode, resetCode, index) => {
    const definition = callback(id)
    // The collector's gate is the disposable receipt; the declaration is what makes it apply.
    expect(definition.termNeedsDisposable, id).toBe(true)
    const indexPart = index === undefined ? "" : `${index};`
    const rgb = (hex: string) => `\x1b]${setCode};${indexPart}rgb:${hex}\x07`
    const run = async (replies: string[], qualified = true) => {
      const writes: string[] = []
      const queue = [...replies]
      const exchange = async (_sequence: string, pattern: RegExp) => {
        const raw = queue.shift() ?? ""
        return {
          match: pattern.exec(raw),
          reason: pattern.test(raw) ? ("reply" as const) : ("sentinel" as const),
          raw,
          rawBase64: Buffer.from(raw).toString("base64"),
          ...(qualified && { sentinel: { atMs: 9, graceMs: 250 } }),
        }
      }
      const result = await definition.term!({
        write: (bytes: string) => {
          writes.push(bytes)
        },
        queryWithSentinelOutcome: exchange,
      } as unknown as TermProbeSource)
      return { result, writes }
    }
    const reset = `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`
    const restored = await run([rgb("0000/0000/0000"), rgb("aa/bb/cc"), rgb("0000/0000/0000")])
    expect(restored.result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
    expect(restored.result.assertions, id).toMatchObject([{ kind: "positive" }])
    expect(restored.writes, id).toEqual([`\x1b]${setCode};${indexPart}rgb:aa/bb/cc\x07`, reset])
    // 34532: the failed reset is followed by a proved put-back of the starting colour.
    const notRestored = await run([rgb("0000/0000/0000"), rgb("aa/bb/cc"), rgb("12/34/56"), rgb("0000/0000/0000")])
    expect(notRestored.result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(notRestored.result.assertions, id).toMatchObject([{ kind: "negative" }])
    // 27932 specimen: Terminal.app answers OSC 13/14 queries and ignores SET (run 1225b26b).
    const setIgnored = await run([rgb("0000/0000/0000"), rgb("0000/0000/0000"), rgb("0000/0000/0000")])
    expect(setIgnored.result.observation, id).toMatchObject({
      outcome: "unsupported",
      assertionType: "query_reply",
      note: "OSC set did not change the queried color",
    })
    expect(setIgnored.result.assertions, id).toMatchObject([{ kind: "negative" }])
    const noControl = await run([rgb("0000/0000/0000"), "", "", rgb("0000/0000/0000")])
    expect(noControl.result.observation?.outcome, id).toBe("inconclusive")
    expect(noControl.result.assertions, id).toBeUndefined()
    // 34532: a seed whose put-back cannot be read back fails the cell by name (collector failure path).
    await expect(run([rgb("0000/0000/0000"), ""]), id).rejects.toThrow(`${id}: cleanup could not restore`)
    const noReply = await run([])
    expect(noReply.writes, id).toEqual([])
    expect(noReply.result.observation, id).toBeUndefined()
    expect(noReply.result.notTested?.reason, id).toBe("no-semantic-observable")
    expect(noReply.result.notTested?.noObservable, id).toContain("reset itself stays unseen")
    expect(noReply.result.assertions, id).toBeUndefined()
    // #31743: the retained Cursor run3345649c answered DA1, not OSC13/14.
    // Missing colour setup differs from a missing control; the other reset families keep their route.
    const controlledSilence = await run(["\x1b[?1;2c"])
    const pointer = setCode === 13 || setCode === 14
    expect(isDeclaredUntestable(controlledSilence.result), id).toBe(pointer)
    if (pointer) {
      expect(controlledSilence.result.tests).toMatchObject([
        { id: "declared-untestable", status: "untestable", reason: expect.stringContaining("no setup") },
      ])
      expect(controlledSilence.result.tests?.[0]?.reason).toContain("this app")
    }
    expect(isDeclaredUntestable((await run(["malformed\x1b[?1;2c"])).result), id).toBe(false)
    expect(isDeclaredUntestable((await run(["\x1b[?1;2c"], false)).result), id).toBe(false)
  },
)

// 34532: Screen Linux run 2026-11-17T11:36Z. OSC 111 left the seeded aa/bb/cc background in
// place, so every later frame was painted on it and refused the calibrated anchor. The probe owns
// its seed: when the reset does not restore, it writes the colour it read back and proves it.
test.each(appResetProbes)(
  "app %s puts back the colour it read when its reset does not, and refuses by name if it cannot",
  async (id, setCode, resetCode, index) => {
    const definition = callback(id)
    const indexPart = index === undefined ? "" : `${index};`
    const rgb = (hex: string) => `\x1b]${setCode};${indexPart}rgb:${hex}\x07`
    const seed = `\x1b]${setCode};${indexPart}rgb:aa/bb/cc\x07`
    const reset = `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`
    const putBack = `\x1b]${setCode};${indexPart}rgb:0000/0000/0000\x07`
    const run = async (replies: Array<string | Error>, failingWrite?: string) => {
      const writes: string[] = []
      const queue = [...replies]
      const exchange = async (_sequence: string, pattern: RegExp) => {
        const next = queue.shift() ?? ""
        if (next instanceof Error) throw next
        return {
          match: pattern.exec(next),
          reason: pattern.test(next) ? ("reply" as const) : ("sentinel" as const),
          raw: next,
          rawBase64: Buffer.from(next).toString("base64"),
          sentinel: { atMs: 9, graceMs: 250 },
        }
      }
      const source = {
        write: (bytes: string) => {
          writes.push(bytes)
          if (bytes === failingWrite) throw new Error("pty write lost")
        },
        queryWithSentinelOutcome: exchange,
      } as unknown as TermProbeSource
      try {
        return { result: await definition.term!(source), writes, error: undefined }
      } catch (error) {
        return { result: undefined, writes, error }
      }
    }
    const black = rgb("0000/0000/0000")

    // Reset failed, put-back proved: the grade is the reset's own (unsupported), and the next row starts on black.
    const leaked = await run([black, rgb("aa/bb/cc"), rgb("aa/bb/cc"), black])
    expect(leaked.error, id).toBeUndefined()
    expect(leaked.result?.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(leaked.writes, id).toEqual([seed, reset, putBack])

    // A put-back the terminal does not confirm is a cleanup failure naming the cell, never a grade.
    const stuck = await run([black, rgb("aa/bb/cc"), rgb("aa/bb/cc"), rgb("aa/bb/cc")])
    expect(stuck.result, id).toBeUndefined()
    expect(String(stuck.error), id).toContain(id)
    expect(String(stuck.error), id).toContain("rgb:0000/0000/0000")
    // The collector's existing run-stop channel (unified.ts) keys on this name.
    expect((stuck.error as Error).name, id).toBe("MutationRestoreRefused")
    expect(stuck.writes, id).toEqual([seed, reset, putBack])

    // A read that throws after the seed still puts the colour back before the error leaves.
    const thrown = await run([black, new Error("capture lost"), black])
    expect(String(thrown.error), id).toContain("capture lost")
    expect(thrown.writes, id).toEqual([seed, putBack])

    // 34558 (@cto 1aa54f2f): a put-back whose own write or read throws after a completed failed reset
    // is unproved cleanup too, so it carries the run-stop name, the cell, the start colour and the cause.
    for (const [label, replies, failingWrite, cause] of [
      ["write", [black, rgb("aa/bb/cc"), rgb("aa/bb/cc")], putBack, "pty write lost"],
      ["read", [black, rgb("aa/bb/cc"), rgb("aa/bb/cc"), new Error("readback lost")], undefined, "readback lost"],
    ] as const) {
      const failed = await run([...replies], failingWrite)
      expect(failed.result, `${id} put-back ${label}`).toBeUndefined()
      expect((failed.error as Error).name, `${id} put-back ${label}`).toBe("MutationRestoreRefused")
      expect(String(failed.error), `${id} put-back ${label}`).toContain(id)
      expect(String(failed.error), `${id} put-back ${label}`).toContain("rgb:0000/0000/0000")
      expect(
        (failed.error as AggregateError).errors.map((error: unknown) => String(error)),
        `${id} put-back ${label}`,
      ).toContainEqual(expect.stringContaining(cause))
      expect(failed.writes, `${id} put-back ${label}`).toEqual([seed, reset, putBack])
    }

    // A reset that restores needs no put-back.
    const restored = await run([black, rgb("aa/bb/cc"), black])
    expect(restored.writes, id).toEqual([seed, reset])
  },
)

const appOnlyEffects = [
  "extensions.osc777-notify",
  "extensions.osc666-termprop",
  "extensions.osc3008-context",
  "extensions.osc176-app-id",
  "extensions.osc555-flash",
  "extensions.osc440-audio",
] as const

test.each(appOnlyEffects)("%s cursor replies do not prove the advertised effect", async (id) => {
  const definition = extensionsProbes.find((item) => item.id === id)
  if (!definition?.term) throw new Error(`missing app-only extension callback ${id}`)

  const position = { row: 3, col: 1 }
  const run = (cursor: typeof position | null) =>
    definition.term!({
      write: () => undefined,
      queryCursorPosition: async () => cursor,
    } as unknown as TermProbeSource)

  const answered = await run(position)
  expect(answered.pass, id).toBe(false)
  if (id === "extensions.osc777-notify") {
    // Delivery now needs the owned bus observer; CPR cannot substitute for that service.
    expect(answered.tests).toMatchObject([
      { status: "probe-todo", reason: "No owned desktop notification observer for OSC 777" },
    ])
    expect(answered.observation).toBeUndefined()
    expect(answered.response).toBeUndefined()
    expect(await run(null)).toEqual(answered)
    return
  }
  if (id === "extensions.osc555-flash") {
    // Flash now uses owned pixels; neither an answered nor a silent CPR supplies that reader.
    expect(answered.tests).toEqual([
      expect.objectContaining({
        status: "probe-todo",
        reason: expect.stringContaining("no owned whole-window pixel capture"),
      }),
    ])
    expect(answered.observation).toBeUndefined()
    expect(await run(null)).toEqual(answered)
    return
  }
  expect(answered.response, id).toBe("3;1")
  expect(answered.observation, id).toBeUndefined()
  expect(answered.criterionBranch, id).toBe("headless-observable-review")
  expect(answered.notTested, id).toMatchObject({ reason: "no-semantic-observable" })
  expect(answered.tests, id).toContainEqual(
    expect.objectContaining({
      id: "review",
      status: "probe-todo",
      reason: expect.stringMatching(/^Cursor response does not measure /),
    }),
  )
  expect(answered.assertions, id).toBeUndefined()

  const silent = await run(null)
  expect(silent.pass, id).toBe(false)
  expect(silent.response, id).toBeUndefined()
  expect(silent.observation, id).toBeUndefined()
  expect(silent.tests, id).toMatchObject([
    expect.objectContaining({ status: "probe-invalid", reason: expect.any(String) }),
  ])
  expect(silent.assertions, id).toBeUndefined()
})

test("a DA1 sentinel with no OSC reply is a measured negative; a late reply grades by the reply", async () => {
  const definition = callback("extensions.osc10-fg-color")
  const da1 = "\x1b[?1;2c"
  const frame = "\x1b]10;rgb:ffff/0000/0000\x07"
  const app = (raw: string, sentinel?: { atMs: number; graceMs: number }) =>
    definition.term!({
      queryWithSentinelOutcome: async (_query: string, pattern: RegExp) => ({
        match: pattern.exec(raw),
        reason: pattern.test(raw) ? "reply" : "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        ...(sentinel && { sentinel }),
      }),
    } as unknown as TermProbeSource)

  const silent = await app(da1, { atMs: 7, graceMs: 250 })
  expect(silent.observation).toMatchObject({
    outcome: "inconclusive",
    reason: "fenced-silence",
    assertionType: "query_reply",
    note: "DA1 answered at +7ms; no reply through the 250 ms window",
  })
  expect(silent.assertions).toMatchObject([
    { kind: "negative", observed: "DA1 answered at +7ms; no reply through the 250 ms window" },
  ])

  const late = await app(da1 + frame, { atMs: 7, graceMs: 250 })
  expect(late.observation).toMatchObject({
    outcome: "supported",
    assertionType: "query_reply",
    note: "reply after sentinel",
  })
  expect(late.assertions).toMatchObject([{ kind: "positive", observed: frame }])

  // Without the measured ordering an engine or simulated capture carries, silence stays unknown; the
  // ordering note is the only thing the measurement adds to a reply the site already matched.
  const unmeasured = await app(da1)
  expect(unmeasured.observation?.outcome).toBe("inconclusive")
  expect(unmeasured.assertions).toBeUndefined()
  const unmeasuredLate = await app(da1 + frame)
  expect(unmeasuredLate.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  expect(unmeasuredLate.observation?.note).toBeUndefined()

  // A partial frame after DA1 is the terminal answering badly, not a silent terminal.
  const partial = await app(da1 + "\x1b]10;", { atMs: 7, graceMs: 250 })
  expect(partial.observation?.outcome).toBe("inconclusive")
  expect(partial.assertions).toBeUndefined()
})

test("the unanswered-query choke point grades a measured sentinel and never a timeout", async () => {
  const definition = callback("extensions.osc21-kitty-color")
  const context = (reply: Record<string, unknown>) =>
    definition.term!({ queryWithSentinelOutcome: async () => reply } as unknown as TermProbeSource)

  const silent = await context({
    match: null,
    reason: "sentinel",
    raw: "\x1b[?1;2c",
    rawBase64: Buffer.from("\x1b[?1;2c").toString("base64"),
    sentinel: { atMs: 5, graceMs: 250 },
  })
  expect(silent.observation).toMatchObject({
    outcome: "inconclusive",
    reason: "fenced-silence",
    assertionType: "query_reply",
    note: "DA1 answered at +5ms; no reply through the 250 ms window",
  })
  expect(silent.assertions).toMatchObject([
    { kind: "negative", observed: "DA1 answered at +5ms; no reply through the 250 ms window" },
  ])

  // A timeout never answered DA1 at all, so it cannot be a sentinel negative.
  const timedOut = await context({ match: null, reason: "timeout", raw: "", rawBase64: "" })
  expect(timedOut.observation).toBeUndefined()
  expect(timedOut.tests).toMatchObject([
    expect.objectContaining({ status: "probe-invalid", reason: "No OSC 21 reply; color rendering was not tested" }),
  ])
  expect(timedOut.assertions).toBeUndefined()
})

// 27914: xterm answers the item-2 read with CSI ? 2 ; 3 S — the documented failure
// reply, which omits the value (ctlseqs: "XTSMGRAPHICS ... return failure status if
// the terminal is not configured to support the corresponding ... SIXEL feature").
// Demanding a third parameter graded that failure as a malformed geometry.
// 32569: status 3 is the terminal's own report on this exact query, and a report comes before no setup, so it reads
// Unsupported with the reply retained (@cto third-table ruling 2026-11-06). Statuses 1 and 2 name an error in the
// item or action this probe sent, so they stay PROBE INVALID.
test("XTSMGRAPHICS failure is a documented status, not a malformed geometry", async () => {
  const definition = callback("extensions.sixel-geometry-report")
  const headless = (raw: string) => definition.lib!({ feedCapture: () => raw } as unknown as LibProbeSource)
  const app = (raw: string) =>
    definition.term!({
      queryWithSentinelOutcome: async (_query: string, pattern: RegExp) => ({
        match: pattern.exec(raw),
        reason: pattern.test(raw) ? "reply" : "sentinel",
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      }),
    } as unknown as TermProbeSource)
  const failure = "\x1b[?2;3S"
  for (const result of [headless(failure), await app(failure)]) {
    expect(result.response).toBe(failure)
    expect(result.pass).toBe(false)
    expect(result.observation).toMatchObject({
      outcome: "unsupported",
      note: "Sixel geometry query reported protocol status 3 (failure): Sixel is off in this launch",
    })
    expect(result.assertions).toEqual([
      expect.objectContaining({ assertionType: "query_reply", kind: "negative", observed: failure }),
    ])
  }
  for (const status of [1, 2]) {
    const error = `\x1b[?2;${status}S`
    for (const result of [headless(error), await app(error)]) {
      expect(result.observation).toMatchObject({
        outcome: "inconclusive",
        note: `Sixel geometry query reported protocol status ${status}`,
      })
      expect(result.assertions).toBeUndefined()
    }
  }
  const success = "\x1b[?2;0;800;528S"
  for (const result of [headless(success), await app(success)]) {
    expect(result.observation).toMatchObject({
      outcome: "supported",
      note: "Current Sixel geometry reported as 800×528 pixels",
    })
  }
  const malformed = headless("\x1b[?2;S")
  expect(malformed.observation).toMatchObject({ outcome: "inconclusive", reason: "invalid-reply" })
})

/**
 * 27915: kitty graphics control data is an unordered comma-separated key=value list. WezTerm answers an allocation
 * with `I=<number>,i=<id>` where kitty writes `i=<id>,I=<number>`; both are the same reply.
 */
function kittyTransfer(id: string, allocation: (imageNumber: number) => string) {
  const definition = callback(id)
  const answer = (sequence: string): string => {
    const imageNumber = /I=(\d+)/.exec(sequence)?.[1]
    if (imageNumber !== undefined) return allocation(Number(imageNumber))
    return /a=p,i=2,/.test(sequence) ? "\x1b_Gi=2;OK\x1b\\" : ""
  }
  const headless = () =>
    definition.lib!({
      feed: () => undefined,
      feedCapture: answer,
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
  const app = () =>
    definition.term!({
      queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
        const raw = `${answer(sequence)}\x1b[?65;4;6;18;22;52c`
        return {
          match: pattern.exec(raw),
          reason: pattern.test(raw) ? ("reply" as const) : ("sentinel" as const),
          raw,
          rawBase64: Buffer.from(raw).toString("base64"),
        }
      },
      randomUUID: () => globalThis.crypto.randomUUID(),
      write: () => undefined,
    } as unknown as TermProbeSource)
  return { app, headless }
}

test.each([
  ["kitty's order", (imageNumber: number) => `\x1b_Gi=2,I=${imageNumber};OK\x1b\\`],
  ["WezTerm's order", (imageNumber: number) => `\x1b_GI=${imageNumber},i=2;OK\x1b\\`],
] as const)(
  "kitty transmit and display accept the allocation reply in %s, in both collectors",
  async (_order, reply) => {
    for (const id of ["extensions.kitty-graphics.transmit", "extensions.kitty-graphics.display"]) {
      const { app, headless } = kittyTransfer(id, reply)
      for (const result of [headless(), await app()]) {
        expect(result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
        expect(result.assertions, id).toMatchObject([{ kind: "positive" }])
      }
    }
  },
)

test("an answered allocation with silent placement leaves the display effect undecided", async () => {
  // 27915: WezTerm acknowledges the transfer and places silently; DA1 answers and no a=p reply comes in the window.
  const definition = callback("extensions.kitty-graphics.display")
  const result = await definition.term!({
    randomUUID: () => globalThis.crypto.randomUUID(),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
      const imageNumber = /I=(\d+)/.exec(sequence)?.[1]
      const raw = `${imageNumber === undefined ? "" : `\x1b_GI=${imageNumber},i=2;OK\x1b\\`}\x1b[?65;4;6;18;22;52c`
      const match = pattern.exec(raw)
      return {
        match,
        reason: match ? ("reply" as const) : ("sentinel" as const),
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
        ...(match ? {} : { sentinel: { atMs: 3, graceMs: 250 } }),
      }
    },
    write: () => undefined,
  } as unknown as TermProbeSource)
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.notTested?.reason).toBe("no-semantic-observable")
  expect(result.assertions).toBeUndefined()
  expect(JSON.stringify(result)).not.toMatch(/does not display/u)
})

test("a kitty allocation reply that echoes another image number does not qualify", async () => {
  for (const id of ["extensions.kitty-graphics.transmit", "extensions.kitty-graphics.display"]) {
    const { app, headless } = kittyTransfer(id, (imageNumber) => `\x1b_GI=${imageNumber + 1},i=2;OK\x1b\\`)
    for (const result of [headless(), await app()]) {
      expect(result.observation?.outcome, id).not.toBe("supported")
      expect(result.assertions, id).toBeUndefined()
    }
  }
})

test("an explicit graphics refusal decides transmit and leaves display with no setup", async () => {
  // CTO 8be19f1f: vterm answers the canonical graphics query with ENOTSUP in the same run, while
  // DA1 still answers. A refusal is an answer, so it decides the row; silence alone never does.
  const refused = (sequence: string, pattern: RegExp) => {
    const imageNumber = /I=(\d+)/.exec(sequence)?.[1] ?? "0"
    const raw = `\x1b_Gi=${imageNumber};ENOTSUP\x1b\\\x1b[?62;22c`
    return {
      match: pattern.exec(raw),
      reason: "sentinel" as const,
      raw,
      rawBase64: Buffer.from(raw).toString("base64"),
      sentinel: { atMs: 3, graceMs: 250 },
    }
  }
  const transmit = callback("extensions.kitty-graphics.transmit")
  const transmitResult = await transmit.term!({
    randomUUID: () => globalThis.crypto.randomUUID(),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => refused(sequence, pattern),
    write: () => undefined,
  } as unknown as TermProbeSource)
  expect(transmitResult.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  expect(transmitResult.note).toBe("library refused the canonical graphics query: ENOTSUP")
  expect(transmitResult.assertions).toMatchObject([{ kind: "negative" }])

  const display = callback("extensions.kitty-graphics.display")
  const displayResult = await display.term!({
    randomUUID: () => globalThis.crypto.randomUUID(),
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => refused(sequence, pattern),
    write: () => undefined,
  } as unknown as TermProbeSource)
  expect(displayResult.tests?.[0]).toMatchObject({ status: "untestable" })
  expect(displayResult.tests?.[0]?.reason).toMatch(/^Untestable \(no setup\): .*transmit.*refused.*ENOTSUP/u)
  expect(JSON.stringify(displayResult)).not.toMatch(/no image allocation readback/iu)
})

// CTO 87a56285: App negatives need the row's own transfer AND canonical-query windows.
// Existing allocation/refusal cases do not cover a terminal that answers only DA1 in both windows.
test.each([
  ["sentinel", "sentinel", true],
  ["sentinel", "reply", false],
  ["sentinel", "refusal", false],
  ["sentinel", "timeout", false],
  ["timeout", "sentinel", false],
  ["partial", "sentinel", false],
  ["sentinel", "partial", false],
] as const)(
  "App graphics transfer=%s/query=%s decides only two controlled silent windows",
  async (transfer, query, negative) => {
    for (const display of [false, true]) {
      const windows: string[] = []
      const result = await callback(`extensions.kitty-graphics.${display ? "display" : "transmit"}`).term!(
        replayTermProbeSource(new Map(), {
          queryWithSentinelOutcome: async (sequence, pattern) => {
            windows.push(sequence)
            const kind = sequence.includes("a=q") ? query : transfer
            const raw =
              kind === "refusal"
                ? "\x1b_Gi=31;ENOTSUP\x1b\\"
                : kind === "reply"
                  ? "\x1b_Gi=31;OK\x1b\\"
                  : kind === "timeout"
                    ? ""
                    : `${"\x1b[?62;22c"}${kind === "partial" ? "\x1b_Gi=31;" : ""}`
            return {
              match: kind === "reply" || kind === "refusal" ? pattern.exec(raw) : null,
              reason: kind === "timeout" ? "timeout" : kind === "reply" || kind === "refusal" ? "reply" : "sentinel",
              raw,
              rawBase64: Buffer.from(raw).toString("base64"),
              ...(kind === "sentinel" || kind === "partial" ? { sentinel: { atMs: 3, graceMs: 250 } } : {}),
            }
          },
        }),
      )
      if (negative) {
        expect(windows).toHaveLength(2)
        expect(windows[0]).toContain("a=t")
        expect(windows[1]).toContain("a=q")
        if (display) {
          expect(result.tests?.[0]).toMatchObject({ status: "untestable" })
          expect(result.tests?.[0]?.reason).toMatch(/^Untestable \(no setup\): .*transmit/u)
          expect(JSON.stringify(result)).not.toMatch(/does not display/u)
        } else {
          expect(result.observation).toMatchObject({
            outcome: "inconclusive",
            reason: "fenced-silence",
            assertionType: "query_reply",
          })
          expect(result.assertions).toMatchObject([{ kind: "negative" }, { kind: "negative" }])
          expect(JSON.parse(result.response!)).toMatchObject({
            transfer: { raw: "\x1b[?62;22c" },
            query: { raw: "\x1b[?62;22c" },
          })
        }
      } else {
        expect(result.observation?.outcome).not.toBe("unsupported")
        expect(result.observation?.outcome).not.toBe("supported")
        expect(result.assertions).toBeUndefined()
        expect(result.tests?.some((row) => row.status === "untestable")).not.toBe(true)
      }
    }
  },
)

test.each(["sentinel", "timeout"] as const)(
  "the library arm asks its canonical graphics question whether the silence reads as a %s",
  async (reason) => {
    // 32473: ghostty-native's natural run 2026-11-06T08-34 met the timeout shape in pass 1 and the sentinel
    // shape in passes 2-3, so the query count differed across fresh-instance passes and both image cells graded
    // probe-invalid. The count must not depend on which silence the collector reports.
    const asked: string[] = []
    const source = {
      queryWithSentinelOutcome: (sequence: string, _pattern: RegExp) => {
        asked.push(sequence)
        return reason === "sentinel"
          ? {
              match: null,
              reason: "sentinel" as const,
              raw: "\x1b[?62;22c",
              rawBase64: Buffer.from("\x1b[?62;22c").toString("base64"),
              sentinel: { atMs: 3, graceMs: 250 },
            }
          : { match: null, reason: "timeout" as const, raw: "", rawBase64: "" }
      },
      write: () => undefined,
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource
    const result = callback("extensions.kitty-graphics.transmit").lib!(source)
    expect(asked.filter((sequence) => sequence.includes("a=q"))).toHaveLength(1)
    expect(result.observation?.outcome).not.toBe("unsupported")
  },
)

// 31377: the refusal specimen is retained run772ff2a6/suite9cc61ebe4417, including its DA1 window.
// A correlated refusal proves recognition but does not accept the canonical direct RGB query.
test.each([
  ["OK", "\x1b_Gi=31;OK\x1b\\", "supported", "OK"],
  ["retained vterm refusal", "\x1b_Gi=31;ENOTSUP\x1b\\\x1b[?62;4c", "unsupported", "ENOTSUP"],
  ["another printable error", "\x1b_Gi=31;EIO: image unavailable\x1b\\", "unsupported", "EIO: image unavailable"],
  ["wrong image ID", "\x1b_Gi=32;ENOTSUP\x1b\\", null, null],
  ["control byte", "\x1b_Gi=31;ENO\x00TSUP\x1b\\", null, null],
  ["non-ASCII message", "\x1b_Gi=31;E\u0100\x1b\\", null, null],
  ["partial frame", "\x1b_Gi=31;ENOTSUP", null, null],
  ["no reply", "", null, null],
] as const)("the canonical Kitty query grades %s consistently in both arms", async (_label, raw, outcome, message) => {
  const definition = callback("extensions.kitty-graphics")
  const query = (_sequence: string, pattern: RegExp) => ({
    match: pattern.exec(raw),
    reason: "sentinel" as const,
    raw,
    rawBase64: Buffer.from(raw).toString("base64"),
  })
  const results = [
    definition.lib!({ feedCapture: () => raw } as unknown as LibProbeSource),
    definition.lib!({ queryWithSentinelOutcome: query } as unknown as LibProbeSource),
    await definition.term!({
      queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => query(sequence, pattern),
    } as unknown as TermProbeSource),
  ]
  for (const result of results) {
    expect(result.response).toBe(raw)
    if (outcome === null) {
      expect(result.observation?.outcome).not.toBe("supported")
      expect(result.observation?.outcome).not.toBe("unsupported")
      expect(result.assertions).toBeUndefined()
    } else {
      expect(result.observation).toMatchObject({ outcome, assertionType: "query_reply" })
      expect(result.assertions).toMatchObject([{ kind: outcome === "supported" ? "positive" : "negative" }])
      expect(JSON.parse(result.assertions![0]!.note!)).toEqual({ protocolRecognized: true, message })
    }
  }
})

// The five captured-text wrappers must preserve malformed Unicode instead of throwing during encoding.
// Keyboard detection and image allocation must succeed first so their later wrappers are actually reached.
test.each([
  ["keyboard", "extensions.kitty-keyboard"],
  ["allocation", "extensions.kitty-graphics.transmit"],
  ["placement", "extensions.kitty-graphics.display"],
  ["foreground", "extensions.osc21-kitty-color"],
  ["query", "extensions.kitty-graphics"],
] as const)("captured-text normalization preserves malformed Unicode for %s", (kind, id) => {
  const raw = "\x1b_Gi=31;E\u0100\x1b\\"
  const writes: string[] = []
  const result = callback(id).lib!({
    feed: (sequence: string) => writes.push(sequence),
    feedCapture: (sequence: string) => {
      if (kind === "keyboard" && sequence === "\x1b[?u\x1b[c") return "\x1b[?1u\x1b[?62;4c"
      if (kind === "placement" && sequence.includes("a=t")) {
        const imageNumber = /I=(\d+)/.exec(sequence)?.[1]
        if (!imageNumber) throw new Error("placement fixture requires an image allocation request")
        return `\x1b_Gi=2,I=${imageNumber};OK\x1b\\`
      }
      return raw
    },
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(result.response).toBe(raw)
  expect(result.observation).toMatchObject({ outcome: "inconclusive", assertionType: "query_reply" })
  expect(result.assertions).toBeUndefined()
  if (kind === "keyboard") expect(writes).toContain("\x1b[<u")
  if (kind === "placement") expect(writes).toContain("\x1b_Ga=d,d=I,i=2,q=2\x1b\\")
})

/**
 * A terminal that models one highlight-colour slot: OSC 17/19 set it, OSC 117/119 reset it to the
 * colour it held at run start, and a query reports it. `ignoresReset` models a terminal that consumes
 * the reset without restoring the slot.
 */
function highlightTerminal(
  setCode: number,
  resetCode: number,
  initial: string,
  ignoresReset = false,
  ignoresSet = false,
) {
  let colour = initial
  const writes: string[] = []
  const queries: string[] = []
  const ctx = {
    rows: 24,
    cols: 80,
    write: (bytes: string) => {
      writes.push(bytes)
      const set = new RegExp(`\\x1b\\]${setCode};rgb:([0-9a-f]{1,4}/[0-9a-f]{1,4}/[0-9a-f]{1,4})\\x07`, "i").exec(bytes)
      if (set?.[1] && !ignoresSet) colour = set[1]
      if (!ignoresReset && bytes === `\x1b]${resetCode}\x07`) colour = initial
    },
    queryWithSentinelOutcome: async (_sequence: string, pattern: RegExp) => {
      queries.push(_sequence)
      const raw = `\x1b]${setCode};rgb:${colour}\x07`
      return {
        match: pattern.exec(raw),
        reason: "reply" as const,
        raw,
        rawBase64: Buffer.from(raw).toString("base64"),
      }
    },
    queryCursorPosition: async () => null,
    query: async () => null,
    queryWithSentinel: async () => null,
    queryOutcome: async () => ({ match: null, reason: "timeout" as const, raw: "", rawBase64: "" }),
    queryMode: async () => null,
    measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }) as const,
  } as unknown as TermProbeSource
  const lib = {
    feed: ctx.write,
    feedCapture: (bytes: string) => {
      ctx.write(bytes)
      queries.push(bytes)
      return bytes === `\x1b]${setCode};?\x07` ? `\x1b]${setCode};rgb:${colour}\x07` : ""
    },
    getCell: () => ({ char: "X" }),
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource
  return { ctx, lib, writes, queries, colour: () => colour }
}

test.each([
  ["extensions.osc117-reset-highlight-bg", 17, 117],
  ["extensions.osc119-reset-highlight-fg", 19, 119],
] as const)("%s decides the reset against the initial colour it read first", async (id, setCode, resetCode) => {
  const definition = callback(id)
  // It mutates the slot, so the collector's disposable-receipt classification applies — the same one
  // the OSC 10-14 reset probes carry. A query-only arm would bypass the ownership admission.
  expect(definition.termWrites).toBeUndefined()
  expect(definition.termNeedsDisposable).toBe(true)
  const honest = highlightTerminal(setCode, resetCode, "1111/2222/3333")
  const supported = await definition.term!(honest.ctx)
  expect(supported.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
  // The initial colour is asked for first, and the run leaves the slot as it found it.
  expect(honest.queries[0]).toBe(`\x1b]${setCode};?\x07`)
  expect(honest.colour()).toBe("1111/2222/3333")

  // A terminal that consumes the reset without restoring the slot is a measured negative.
  const ignoring = highlightTerminal(setCode, resetCode, "1111/2222/3333", true)
  const unsupported = await definition.term!(ignoring.ctx)
  expect(unsupported.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  // The honest terminal restores the slot with its own reset, which would hide a missing finally.
  // This one leaves the test colour behind unless the run restores what it found.
  expect(ignoring.colour()).toBe("1111/2222/3333")

  // No initial reading means nothing to compare a reset against: inconclusive, never a verdict.
  const silent = await definition.term!(replayTermProbeSource(new Map()))
  expect(silent.observation).toBeUndefined()
  expect(silent.tests).toMatchObject([expect.objectContaining({ status: "probe-invalid", reason: expect.any(String) })])

  // Preserve the actual read outcome at all three stages: nullable parsing alone
  // cannot distinguish silence from malformed or sentinel bytes, including after a set.
  for (const stage of [0, 1, 2]) {
    for (const raw of ["", "malformed", "\x1b[?1;2c"]) {
      const fixture = highlightTerminal(setCode, resetCode, "1111/2222/3333")
      let reads = 0
      const result = await definition.term!({
        ...fixture.ctx,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          if (reads++ !== stage) return fixture.ctx.queryWithSentinelOutcome(sequence, pattern)
          return {
            raw,
            rawBase64: btoa(raw),
            match: pattern.exec(raw),
            reason: raw === "\x1b[?1;2c" ? "sentinel" : "timeout",
            ...(raw === "\x1b[?1;2c" && { sentinel: { atMs: 7, graceMs: 250 } }),
          }
        },
      })
      expect(result.observation).toBeUndefined()
      // A completed DA1 control with no initial colour establishes missing setup,
      // while timeout or malformed data still cannot establish a working apparatus.
      const missingBaseline = stage === 0 && raw === "\x1b[?1;2c"
      if (!missingBaseline) expect(result.note).toBeUndefined()
      expect(result.tests?.[0]?.status).toBe(missingBaseline ? "untestable" : "probe-invalid")
      expect(isDeclaredUntestable(result)).toBe(missingBaseline)
      expect(result.tests?.[0]?.reason).toContain(
        missingBaseline
          ? `Untestable (no setup): OSC ${setCode} colour setup does not work on this app, so this command has nothing to act on.`
          : ["initial highlight colour is unknown", "known colour was not read back", "did not answer after"][stage]!,
      )
      if (raw === "") expect(result).toHaveProperty("replyFailureTestIds", ["criterion"])
      else expect(result).not.toHaveProperty("replyFailureTestIds")
      expect(fixture.colour()).toBe("1111/2222/3333")
      if (stage > 0) expect(fixture.writes.at(-1)).toBe(`\x1b]${setCode};rgb:1111/2222/3333\x07`)
    }
  }

  // A terminal that starts on the default test colour still needs an observed change: a fixed set
  // colour would let both readings agree while the reset was ignored.
  const collisionIgnoring = highlightTerminal(setCode, resetCode, "3030/6060/9090", true)
  const collisionUnsupported = await definition.term!(collisionIgnoring.ctx)
  expect(collisionUnsupported.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  expect(collisionIgnoring.colour()).toBe("3030/6060/9090")

  const collisionHonest = highlightTerminal(setCode, resetCode, "3030/6060/9090")
  const collisionSupported = await definition.term!(collisionHonest.ctx)
  expect(collisionSupported.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
})

test.each([
  ["extensions.osc117-reset-highlight-bg", 17, 117],
  ["extensions.osc119-reset-highlight-fg", 19, 119],
] as const)("%s grades the headless reset only after a distinct verified change", (id, setCode, resetCode) => {
  const definition = callback(id)
  expect(definition.libAssertionType).toBeUndefined() // #28801: measured reply and source-review routes differ.
  for (const ignoresReset of [false, true]) {
    const fixture = highlightTerminal(setCode, resetCode, "1111/2222/3333", ignoresReset)
    const result = definition.lib!(fixture.lib)
    expect(result.observation).toMatchObject({
      outcome: ignoresReset ? "unsupported" : "supported",
      assertionType: "query_reply",
    })
    expect(fixture.queries[0]).toBe(`\x1b]${setCode};?\x07`)
    expect(fixture.colour()).toBe("1111/2222/3333")
  }
  for (const fixture of [
    highlightTerminal(setCode, resetCode, ""),
    highlightTerminal(setCode, resetCode, "1111/2222/3333", false, true),
  ]) {
    const result = definition.lib!(fixture.lib)
    expect(result.observation?.outcome).not.toBe("supported")
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(result.tests ?? result.observation).toBeDefined()
  }
  const silent = highlightTerminal(setCode, resetCode, "")
  const result = definition.lib!({
    ...silent.lib,
    queryWithSentinelOutcome: () => ({
      match: null,
      reason: "sentinel",
      raw: "\x1b[?1;2c",
      rawBase64: btoa("\x1b[?1;2c"),
      sentinel: { atMs: 0, graceMs: 250 },
    }),
  })
  expect(result.observation).toBeUndefined()
  expect(result.tests).toMatchObject([
    {
      id: "declared-untestable",
      status: "untestable",
      reason: `Untestable (no setup): OSC ${setCode} colour setup does not work on this library, so this command has nothing to act on.`,
    },
  ])
})

// Phase 2b refines #32246: qualified silence declares no setup; missing control
// stays Open. Malformed replies stay PROBE INVALID and measured colours decide.
test.each([
  ["extensions.osc117-reset-highlight-bg", 17, 117],
  ["extensions.osc119-reset-highlight-fg", 19, 119],
] as const)(
  "%s distinguishes absent setup from missing control without overriding real replies",
  (id, setCode, resetCode) => {
    const definition = callback(id)
    const query = `\x1b]${setCode};?\x07`
    for (const runtimeIdentity of [undefined, xtermOscIdentity, geometryRuntime, ...auditedArtifacts]) {
      for (const mode of ["silent", "sentinel", "malformed"] as const) {
        const calls: string[] = []
        const result = definition.lib!({
          runtimeIdentity,
          feedCapture: (bytes: string) => {
            calls.push(bytes)
            return mode === "malformed" ? "unparsed colour reply" : ""
          },
          ...(mode === "sentinel" && {
            queryWithSentinelOutcome: (bytes: string) => {
              calls.push(bytes)
              return {
                match: null,
                reason: "sentinel",
                raw: "\x1b[?1;2c",
                rawBase64: btoa("\x1b[?1;2c"),
                sentinel: { atMs: 0, graceMs: 250 },
              }
            },
          }),
          feed: (bytes: string) => calls.push(bytes),
          getCell: () => ({ char: "X" }),
          randomUUID: () => globalThis.crypto.randomUUID(),
        } as unknown as LibProbeSource)
        expect(calls).toEqual([query])
        expect(result.observation).toBeUndefined()
        expect(result.assertions).toBeUndefined()
        if (mode === "sentinel") {
          expect(isDeclaredUntestable(result)).toBe(true)
          continue
        }
        expect(result.criterionBranch).toBeUndefined()
        if (mode === "silent") {
          expect(result).toEqual({
            pass: false,
            response: JSON.stringify({ query, originalRaw: "" }),
            note: NO_SAME_PATH_CONTROL,
            notTested: { reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL },
          })
          continue
        }
        expect(result.notTested).toBeUndefined()
        expect(result.tests).toEqual([
          {
            id: "criterion",
            status: "probe-invalid",
            reason: `OSC ${setCode} initial highlight colour was not read back, so OSC ${resetCode} cannot be compared with it`,
          },
        ])
      }
      // A measured colour decides, including a genuine reset negative.
      for (const ignoresReset of [false, true]) {
        const fixture = highlightTerminal(setCode, resetCode, "1111/2222/3333", ignoresReset)
        const result = definition.lib!({ ...fixture.lib, runtimeIdentity } as unknown as LibProbeSource)
        expect(result.criterionBranch).toBeUndefined()
        expect(result.observation).toMatchObject({
          outcome: ignoresReset ? "unsupported" : "supported",
          assertionType: "query_reply",
        })
        expect(fixture.queries[0]).toBe(query)
        expect(fixture.writes.some((bytes) => bytes.includes("\x1b[2K"))).toBe(false)
      }
    }
  },
)

// A vterm-shaped identity: #32246 makes the zero-geometry outcome independent of it.
const geometryRuntime = {
  kind: "js",
  adapterVersion: "0.10.2",
  termlessRevision: "a871f0e580e1b02fb5dbb7ed854f6de623e7858e",
  resolvedPath: "vendor/vterm/packages/vterm/src/index.ts",
  integrity: {
    kind: "source",
    repository: "git@github.com:beorn/vterm.git",
    revision: "67dd3960746766ed47e2bb4b2ced6503a78549cc",
    treeOid: "e9d67d4b4ba7cb4caf0d0824b3b272c10e4b229e",
    cleanTree: true,
  },
  runtimeFormat: "js",
  engineVersion: "0.10.1",
} as const
const geometryReplies = [
  {
    id: "extensions.osc1337-cellsize",
    query: "\x1b]1337;ReportCellSize\x07",
    raw: "\u001b]1337;ReportCellSize=0;0\u001b\\\u001b[?62;4c",
    positive: "\u001b]1337;ReportCellSize=12;6\u001b\\",
  },
  {
    id: "extensions.osc776-cell-size",
    query: "\x1b]776\x07",
    raw: "\u001b]776;0;0;0\u001b\\\u001b[?62;4c",
    positive: "\u001b]776;8;16;0\u001b\\",
  },
] as const

// #32246: a complete zero geometry reply has no same-path control in this run, so it is PROBE TODO with its query and
// raw bytes for every identity (no source tree audit or citation decides it); any other reply keeps its reply grading.
test.each(geometryReplies)("$id keeps a complete zero geometry reply PROBE TODO for every identity", (row) => {
  const { id, query, raw, positive } = row
  const identities = [
    undefined,
    geometryRuntime,
    { ...geometryRuntime, resolvedPath: "foreign/index.ts" },
    { ...geometryRuntime, integrity: { ...geometryRuntime.integrity, treeOid: "f".repeat(40), cleanTree: false } },
    ...auditedArtifacts,
  ]
  for (const runtimeIdentity of identities) {
    const ctx = { feedCapture: () => raw, runtimeIdentity } as unknown as LibProbeSource
    expect(callback(id).lib!(ctx)).toEqual({
      pass: false,
      response: JSON.stringify({ query, raw }),
      note: NO_SAME_PATH_CONTROL,
      notTested: { reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL },
    })
  }
  // Silence is PROBE TODO for lack of a control (@cto batch7 A-F4); a partial or foreign reply keeps its reading.
  const silent = callback(id).lib!({
    feedCapture: () => "",
    runtimeIdentity: geometryRuntime,
    randomUUID: () => globalThis.crypto.randomUUID(),
  } as unknown as LibProbeSource)
  expect(silent.notTested?.noObservable).toBe(NO_SAME_PATH_CONTROL)
  for (const reply of [raw.slice(0, 4), "foreign", raw + "foreign", "foreign" + raw]) {
    const ctx = { feedCapture: () => reply, runtimeIdentity: geometryRuntime } as unknown as LibProbeSource
    const result = callback(id).lib!(ctx)
    expect(result.notTested, JSON.stringify(reply)).toBeUndefined()
    expect(result.observation?.outcome, JSON.stringify(reply)).not.toBe("supported")
  }
  const ctx = { feedCapture: () => positive, runtimeIdentity: geometryRuntime } as unknown as LibProbeSource
  expect(callback(id).lib!(ctx).observation?.outcome).toBe("supported")
})

// #32476 (NC-R3b + routes-16 row 5): on the audited vterm 0.13.1 engine identity, complete 0;0 and 0;0;0 cell-size
// replies with a same-run DA1 control grade unsupported; without DA1 or on a drifted identity they stay PROBE TODO.
test.each(geometryReplies)(
  "$id grades vterm 0.13.1 zero cell-size reply with same-run DA1 control unsupported",
  ({ id, raw }) => {
    const vterm0131Runtime = {
      ...geometryRuntime,
      engineVersion: "0.13.1",
      integrity: {
        ...geometryRuntime.integrity,
        revision: "7b39f49e8a6bc03ce695c5ab7c143c2cc7379eb0",
        treeOid: "3d58d29a8265aafd928e0736dde6723e2bac2007",
        sharedTreeOid: "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
        cleanTree: true,
      },
    } as const
    const ctx = {
      backendName: "vterm",
      feedCapture: () => raw,
      runtimeIdentity: vterm0131Runtime,
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource
    const result = callback(id).lib!(ctx)
    expect(result.pass).toBe(false)
    expect(result.notTested).toBeUndefined()
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(result.assertions).toMatchObject([{ assertionType: "query_reply", kind: "negative", observed: raw }])

    const withoutDa1 = raw.replace(/\x1b\[\?[0-9;]+c$/, "")
    const noControl = callback(id).lib!({
      backendName: "vterm",
      feedCapture: () => withoutDa1,
      runtimeIdentity: vterm0131Runtime,
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(noControl.notTested?.reason).toBe("no-semantic-observable")
    expect(noControl.observation).toBeUndefined()
  },
)

// #31398/#32246: without an icon-label reader, OSC 1 keeps the original stimulus and title state as PROBE TODO for every
// identity; no source citation reads the title change as a negative.
test("OSC 1 without an icon-label reader keeps the stimulus and title state as PROBE TODO for every identity", () => {
  for (const runtimeIdentity of [undefined, xtermOscIdentity, ...auditedArtifacts]) {
    const writes: string[] = []
    let title = "original"
    const result = callback("extensions.osc1-icon").lib!({
      runtimeIdentity,
      getTitle: () => title,
      feed: (bytes: string) => {
        writes.push(bytes)
        title = "after"
      },
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(writes).toEqual(["\x1b]1;test-icon\x07"])
    expect(result).toEqual({
      pass: false,
      response: JSON.stringify({ before: "original", after: "after" }),
      note: NO_SAME_PATH_CONTROL,
      notTested: { reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL },
    })
  }
})

// The native engines retain legacy encoding for unhandled 1015/1016. Shared encoder bytes cannot grade either
// feature. Without an engine DECRQM control the cell stays PROBE TODO for every identity (#32246).
test.each(["alacritty", "vt100-rust"])("%s absent mouse encodings stay PROBE TODO for every identity", (engine) => {
  for (const id of ["input.pixel-mouse", "input.urxvt-mouse"]) {
    const definition = inputProbes.find((entry) => entry.id === id)!
    for (const runtimeIdentity of [undefined, ...auditedArtifacts]) {
      let tracking = false
      const feeds: string[] = []
      const ctx = {
        kind: "live",
        backendName: engine,
        runtimeIdentity,
        capabilities: { extensions: new Set(["mouse-encoding"]) },
        feed(text: string) {
          feeds.push(text)
          if (text.endsWith("l")) tracking = false
          if (text.includes("?1000h")) tracking = true
        },
        getMode: () => tracking,
        feedCapture: () => "",
        encodeMouse: () => (tracking ? new TextEncoder().encode("\x1b[M %#") : null),
        randomUUID: () => globalThis.crypto.randomUUID(),
      } as unknown as LibProbeSource
      const result = definition.lib!(ctx)
      expect(result.pass, id).toBe(false)
      expect(result.observation, id).toBeUndefined()
      expect(result.assertions, id).toBeUndefined()
      expect(result.criterionBranch, id).toBeUndefined()
      expect(result.notTested, id).toEqual({ reason: "no-semantic-observable", noObservable: NO_SAME_PATH_CONTROL })
      expect(tracking, id).toBe(false)
      if (engine === "alacritty") {
        expect(feeds.at(-1), id).toBe(`\x1b[?1006;${id === "input.pixel-mouse" ? 1016 : 1015}l`)
        expect(JSON.parse(result.response!), id).toMatchObject({ controlReset: "", controlSet: "", targetAfter: "" })
        continue
      }
      expect(feeds.at(-1), id).toBe("\x1b[?9;1000;1002;1003;1005;1006;1015;1016l")
      expect(JSON.parse(result.response!), id).toMatchObject({
        report: "\x1b[M %#",
        negativeControl: null,
        tracking: true,
      })
    }
  }
})

// Same six registered arms: native absence changes only1015/1016, never engine-native Xterm/Ghostty.
test.each(["xtermjs", "ghostty", "alacritty", "vt100-rust"])("%s keeps the other mouse encoding criteria", (engine) => {
  const rows = [
    ["input.pixel-mouse", "\x1b[<0;41;25M"],
    ["input.urxvt-mouse", "\x1b[32;5;3M"],
    ["input.x10-mouse", "\x1b[M %#"],
    ["input.button-event-mouse", "\x1b[<32;5;3M"],
    ["input.xtest-click", "\x1b[<0;5;3M"],
    ["input.xtest-wheel", "\x1b[<64;5;3M"],
  ]
  for (const [id, report] of rows) {
    if ((engine === "alacritty" || engine === "vt100-rust") && /(?:pixel|urxvt)-mouse/.test(id!)) continue
    let tracking = false
    const feeds: string[] = []
    const result = inputProbes.find((entry) => entry.id === id)!.lib!({
      kind: "live",
      backendName: engine,
      capabilities: { extensions: new Set(["mouse-encoding"]) },
      feed(text: string) {
        feeds.push(text)
        tracking = !text.endsWith("l")
      },
      getMode: () => tracking,
      encodeMouse: () => (tracking ? new TextEncoder().encode(report) : null),
      randomUUID: () => globalThis.crypto.randomUUID(),
    } as unknown as LibProbeSource)
    expect(result.pass, id).toBe(true)
    expect(result.observation, id).toEqual({ outcome: "supported", assertionType: "input_bytes" })
    expect(result.assertions?.[0]?.kind, id).toBe("positive")
    expect(JSON.parse(result.response!), id).toEqual({ tracking: true, negativeControl: null, report })
    expect(tracking, id).toBe(false)
    expect(feeds.at(-1), id).toContain("1015;1016l")
  }
})
