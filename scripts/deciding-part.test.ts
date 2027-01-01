import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { buildCardModel } from "../docs/.vitepress/theme/card-explain.ts"
import { decodePngBytes } from "../docs/data/crop-png.ts"
import { colorResetPictures, currentTrace, decidingPart, textTurnedInvisible } from "../docs/data/run-trace.ts"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { readStored } from "../packages/admin/stored-files.ts"

const frames = (...labels: string[]) => labels.map((label) => ({ label })) as never

describe("the part that decided a result tested in parts", () => {
  it("is the part the reason names, not a part whose name begins the same way", () => {
    const result = {
      frames: frames("modes.x: a", "modes.x retention: b", "modes.x retention-late: c"),
      reason: "modes.x retention: nothing kept",
    }
    expect(decidingPart(result)).toEqual({ prefix: "modes.x retention", name: "retention", index: 1, of: 3 })
  })
  it("is none for one part or a reason naming none, unless a supported feature is named after one of its parts", () => {
    expect(decidingPart({ frames: frames("modes.x: a", "modes.x: b"), reason: "modes.x: no" })).toBeUndefined()
    expect(
      decidingPart({ frames: frames("modes.x: a", "modes.x retention: b"), reason: "the screen did not change" }),
    ).toBeUndefined()
    expect(
      decidingPart({
        featureId: "modes.altscreen-47",
        status: "supported",
        frames: frames("modes.altscreen-47: a", "modes.altscreen-47 retention: b"),
      }),
    ).toMatchObject({ name: "", index: 0, of: 2 })
    expect(
      decidingPart({
        featureId: "modes.altscreen-1047",
        status: "supported",
        frames: frames("modes.altscreen-1047: a", "modes.altscreen-1047 clear-on-exit: b"),
      }),
    ).toMatchObject({ name: "clear-on-exit", index: 1, of: 2 })
  })
})

// The first round of these tests passes in a terminal that keeps only one saved value; the last one decides, and the
// card showed the first (page review of Dec 28, #45888). Labels of Kitty 0.51.1 on Linux and WezTerm on the Mac.
describe("a save that only its last round decides", () => {
  const labels = {
    "modes.xtsave": ["modes.xtsave: a", "modes.xtsave restore test: b", "modes.xtsave overwrite test: c"],
    "modes.xtpushsgr": [
      "modes.xtpushsgr: a",
      "modes.xtpushsgr PUSH fixture (earlier contrast): b",
      "modes.xtpushsgr PUSH fixture (persisted contrast): c",
    ],
    "modes.xtpushcolors": [
      "modes.xtpushcolors: a",
      "modes.xtpushcolors PUSH fixture (earlier contrast): b",
      "modes.xtpushcolors PUSH fixture (persisted contrast): c",
    ],
  }
  it("shows the last round, passed or failed", () => {
    for (const [featureId, names] of Object.entries(labels))
      for (const status of ["supported", "unsupported"] as const)
        expect(decidingPart({ featureId, status, frames: frames(...names) }), `${featureId} ${status}`).toMatchObject({
          index: 2,
          of: 3,
        })
  })
  it("keeps the round a reason names", () => {
    expect(
      decidingPart({
        featureId: "modes.xtsave",
        status: "unsupported",
        frames: frames(...labels["modes.xtsave"]),
        reason: "modes.xtsave restore test: the mode stayed off",
      }),
    ).toMatchObject({ index: 1 })
  })
})

describe("a style reset between a save and the next text", () => {
  const steps = (featureId: string, declaredSequence: string, writes: string[]) =>
    buildCardModel({
      status: "supported",
      featureId,
      featureName: featureId,
      shortSubjectName: "xterm",
      declaredSequence,
      exchange: { events: writes.map((sequence) => ({ kind: "write", sequence })) },
      captures: { observed: { url: "/a.png" }, expected: { url: "/b.png" } },
    } as never).steps.map((step) => step.words)

  it("is a step of the card: without it the saved style would still be on", () => {
    const save = ["\x1b[1m", "\x1b[3m", "\x1b[#{", "\x1b[0m", "X", "\x1b[#}", "\x1b[3;4H", "Y", "\x1b[0m"]
    expect(steps("modes.xtpushsgr", "ESC [ # {", save)).toEqual([
      "Turn on bold",
      "Turn on italic",
      "Push text attributes",
      "Reset text style",
      "Print text",
      "Pop text attributes",
      "Print text",
    ])
  })
  it("stays out where no style was on or no text follows", () => {
    const plain = ["\x1b[0m", "X", "\x1b[#{", "\x1b[0m", "Y", "\x1b[0m"]
    expect(steps("modes.xtpushsgr", "ESC [ # {", plain)).not.toContain("Reset text style")
  })
})

describe("a reverse video that hides the text", () => {
  type Reading = { background: string; inkColour: string; inkCount: number; contrast: number }
  const result = (before: Reading, after: Reading, status = "unsupported") =>
    ({
      featureId: "modes.reverse-video",
      status,
      frames: [
        { label: "modes.reverse-video: pre-edit seed — paint witness", rendering: before },
        { label: "modes.reverse-video: post-sequence target — paint witness", rendering: after },
      ].map((frame) => ({ kind: "pixels", role: "target", ref: `sha256:${"a".repeat(64)}`, ...frame })),
    }) as never
  // cmux 0.65.2 on macOS, run 000e67d5b1bdd52b347145776fa17c93.
  const readable = { background: "#feffff", inkColour: "#222222", inkCount: 54, contrast: 221 }
  const gone = { background: "#feffff", inkColour: "#ffffff", inkCount: 1, contrast: 1 }

  it("is read off the character below the tested cells, only where it was readable before and the background stayed", () => {
    expect(textTurnedInvisible(result(readable, gone))).toBe(true)
    // Alacritty 0.17.0 on Linux, run aab171986f72f0b734a9763552827bd2: nothing swaps, and the text stays readable.
    expect(
      textTurnedInvisible(
        result(
          { background: "#181818", inkColour: "#787878", inkCount: 67, contrast: 96 },
          { background: "#181818", inkColour: "#959595", inkCount: 43, contrast: 125 },
        ),
      ),
    ).toBe(false)
    expect(textTurnedInvisible(result({ ...readable, contrast: 39 }, gone))).toBe(false)
    expect(textTurnedInvisible(result({ ...readable, inkCount: 15 }, gone))).toBe(false)
    expect(textTurnedInvisible(result(readable, { ...gone, background: "#222222" }))).toBe(false)
    expect(textTurnedInvisible(result(readable, gone, "supported"))).toBe(false)
  })

  it("is what the card says, instead of the general sentence", () => {
    const observed = { url: "a.png", sha256: "a".repeat(64), width: 100, height: 24 }
    const card = (textInvisible?: true) =>
      buildCardModel({
        status: "unsupported",
        featureId: "modes.reverse-video",
        featureName: "Reverse video (DECSCNM)",
        subjectKind: "term",
        assertionType: "screenshot",
        captures: { observed, ...(textInvisible && { textInvisible }) },
      })
    expect(card(true).verdict?.text).toContain(
      "The background stays; a digit we print below takes its color, so you can’t see it",
    )
    expect(card().verdict?.text).toContain("Empty cells don’t look like reversed text")
  })
})

describe("a color reset decided by pictures (#45920)", () => {
  const content = join(import.meta.dirname, "..", "content")
  const run = JSON.parse(
    readStoredRunText(
      join(content, "probes-apps/conhost-10.0.26100.34029-windows-713f41901c50bccf6d87fd715fc80545.json"),
      content,
    ),
  )
  const row = (id: string) => run.results.find((result: { featureId: string }) => result.featureId === id)

  it("shows the color from before the set as Expected and the picture the result names as Actual", () => {
    for (const [id, before, after] of [
      ["extensions.osc104-reset-palette", "sha256:32555f2c", "sha256:fa8c5d27"],
      ["extensions.osc110-reset-fg", "sha256:25c535b8", "sha256:1e0f75b2"],
    ] as const) {
      const pictures = colorResetPictures(row(id))
      expect([pictures?.expected.ref.slice(0, 15), pictures?.target.ref.slice(0, 15)]).toEqual([before, after])
      // The blue contrast sample and the made-up command's picture are the two it must never show.
      expect(pictures?.expected.label).toMatch(/: pre-edit seed$/)
      expect(pictures?.target.regionDigest).not.toBe(pictures?.expected.regionDigest)
    }
  })

  it("puts those two pictures on the card", () => {
    for (const id of ["extensions.osc104-reset-palette", "extensions.osc110-reset-fg"]) {
      const trace = currentTrace({
        ...run,
        sha256: "0".repeat(64),
        results: [row(id)],
        readRaw: () => ({ rawReplies: run.rawReplies, assertions: run.assertions, identity: run.identity }),
        readArtifact: (ref: string) => readStored(join(content, "artifacts", `${ref.replace("sha256:", "")}.png`))!,
      } as never)
      const captures = trace?.document.featureResults[id]?.captures
      const blues = [captures?.expected, captures?.observed].map((image) => {
        const png = decodePngBytes(readFileSync(trace!.captures.get(image!.url)!))
        return Math.max(...png.rgba.filter((_, i) => i % 4 === 2))
      })
      // The text before the set is brighter than the set color #123456; the contrast sample's blue is 255.
      expect(blues[0]).toBeGreaterThan(blues[1]!)
      expect(blues[0]).toBeLessThan(255)
    }
  })

  it("leaves every other test, and a reset without its three captures, to the usual rule", () => {
    const reset = row("extensions.osc104-reset-palette")
    expect(colorResetPictures({ ...reset, featureId: "extensions.osc4-palette" })).toBeUndefined()
    expect(colorResetPictures({ ...reset, screenshotRef: undefined })).toBeUndefined()
    expect(colorResetPictures({ ...reset, frames: reset.frames.slice(0, 11) })).toBeUndefined()
  })
})
