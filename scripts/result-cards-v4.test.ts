/**
 * @failure Result card v12 formatting regresses to misleading test sequences, repeats terminal names in answers,
 *   leaks setup bytes / DA1 fences into the card, omits cropped screen/text-cell captures or leaks window chrome
 *   outside the calibrated terminal cell grid, leaves any uncovered kind blank, or misses invalid capture files
 *   in check-private-leak (#38269).
 * @level l1
 * @consumer terminfo.dev result cards, cropped screenshot & text-cell pipeline, check-private-leak
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { proveRedCard } from "../docs/.vitepress/theme/card-proof.ts"
import { describe, expect, it } from "vitest"
import {
  cropDecodedPng,
  cropReadCellsFromDecoded,
  cropTerminalGridFromDecoded,
  decodePngBytes,
  describeCellRegion,
  encodeRgbaPng,
} from "../docs/data/crop-png.ts"
import {
  buildCardModel,
  reverseWrapNamesItsFailure,
  cursorRestoreNamesItsFailure,
  marginPrintCarriesTheMark,
  reverseWrapNamesItsWidth,
  modeQuestionSaysWhatItNeeded,
  imageQueryExpectedHasNoReplyCode,
  mouseClickNamesItsOwnClick,
  variationSelectorNamesItsFailure,
  muxForwardingNamesItsFailure,
  muxTokenPassedOnNamesItsFailure,
  notificationNamesItsDelivery,
  picturePlaceholderNamesItsFailure,
  columnSwitchNamesItsWidth,
  kittyKeyReportNamesItsDelivery,
  csiUNamesItsCommand,
  imageQueryNamesNoReply,
  sixelIdNamesItsReply,
  modifyOtherKeysNamesItsPlainKey,
  tabNamesItsMissedStop,
  resetColorNamesItsSamePicture,
  kittyKeyArrived,
  x10MouseShowsItsCommand,
  modeStateNamesItsMode,
  EFFECT_SHOWS_AT,
  effectStepIndex,
  judgedStepIndex,
  type CardStepRow,
  runSentence,
  osc66NamesItsAnsweredRead,
  altScrollNamesItsFailure,
  wheelSaysWhatItSent,
  osc1IconNamesItsFailure,
  osc0IconTitleNamesItsFailure,
  decsaceNamesItsFailure,
  codeNoteSaidElsewhere,
  expectedCaptureFor,
  expectedVisualSpecimen,
  explainReplyCommand,
  explainSentCommand,
  methodWord,
  testedMethodOf,
  UNSHOWN_SCREENSHOT_NOTE,
  unshownScreenshotNote,
  methodDetailsTextFor,
  unreviewedScreenshotDetails,
  shortTerminalName,
  splitRawCommands,
  truncateCode,
  vendorExtensionOrigin,
  whoLineParts,
} from "../docs/.vitepress/theme/card-explain.ts"
import { RUN_SENTENCES } from "../docs/data/run-sentences.ts"
import { validateMeasuredCard, validateUntestableCard } from "./validate-style5-cards.ts"
import { formatControlBytes, readCellTrace } from "../docs/data/evidence-reader.ts"
import { evidenceFacts, evidenceSentences, type StoredEvidence } from "../docs/data/evidence-messages.ts"
import { parseRun, parseSuiteManifest } from "@terminfo/run-parser"
import { loadFeatures } from "@terminfo/catalog"
import { ALL_PROBES, ASSERTION_TYPES } from "@terminfo/probe-defs"
import { compatibilitySubjects, joinedAppCells, loadCurrentResults } from "../docs/data/current-results.ts"
import { publicResults } from "../docs/data/public-results.ts"
import {
  CODE_SIZES,
  chooseCodeSize,
  fitCodeLayout,
  type CodeNeed,
  type CodeSize,
} from "../docs/.vitepress/theme/code-fit.ts"
import { publicCommand, publicFeatureIds, publicSpecUrl, withPublicNames } from "../docs/data/public-features.ts"
import { NOT_TESTED } from "../docs/data/not-tested.ts"
import { supportNote } from "../docs/data/row-note.ts"
import { projectResults, readVerifiedArtifact } from "../docs/data/selected-results.ts"
import { readStoredRunText } from "../packages/admin/corpus-placement.ts"
import { readStored, storedRuns } from "../packages/admin/stored-files.ts"
import {
  classifyUntestableCause,
  currentTrace,
  extractAppLogLine,
  extractClipboardReadNonce,
  type CurrentTraceDocument,
} from "../docs/data/run-trace.ts"
import { scanDist } from "./check-private-leak.ts"
import { asListed, meansOf, supportedMeans } from "../docs/data/supported-means.ts"
import { decidedShare, subjectTooltip } from "../docs/data/measured-soon.ts"

const root = join(import.meta.dirname, "..")
const contentDir = join(root, "content")

describe("crop-png — pure-TS PNG cropping strictly inside calibrated terminal grid (#38269 item 5)", () => {
  it("round-trips RGBA PNGs and clamps read-cell crops strictly inside the terminal cell grid", () => {
    const w = 100
    const h = 80
    const rgba = Buffer.alloc(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        rgba[i] = x < 10 || y < 20 ? 255 : 10
        rgba[i + 1] = y >= 20 ? 120 : 0
        rgba[i + 2] = 40
        rgba[i + 3] = 255
      }
    }
    const encoded = encodeRgbaPng(w, h, rgba)
    const decoded = decodePngBytes(encoded)
    expect(decoded.width).toBe(w)
    expect(decoded.height).toBe(h)

    const cellCrop = { origin: { x: 10, y: 20 }, cell: { width: 10, height: 10 }, grid: { columns: 8, rows: 5 } }
    const readCrop = cropReadCellsFromDecoded(decoded, { x: 0, y: 5, width: 30, height: 25 }, cellCrop, 0)
    expect(readCrop.width).toBe(20)
    expect(readCrop.height).toBe(10)
    expect(decodePngBytes(readCrop.png).rgba[0]).toBe(10)

    const fullGrid = cropTerminalGridFromDecoded(decoded, cellCrop)
    expect(fullGrid.width).toBe(80)
    expect(fullGrid.height).toBe(50)
    expect(decodePngBytes(fullGrid.png).rgba[0]).toBe(10)

    expect(describeCellRegion({ x: 30, y: 40, width: 40, height: 10 }, cellCrop)).toBe("row 3, from column 3")
  })

  it("crops real Kitty 0.49.2 sgr.overline PNG artifact cleanly without external binaries", () => {
    const runPath = join(contentDir, "probes-apps", "kitty-0.49.2-linux-532e0773c813b92b4fc9f4843759e9dd.json")
    const parsed = JSON.parse(readStoredRunText(runPath, contentDir)) as {
      results: Array<{
        featureId: string
        frames?: Array<{
          role: string
          ref: string
          regionRectangle?: { x: number; y: number; width: number; height: number }
        }>
      }>
    }
    const overline = parsed.results.find((r) => r.featureId === "sgr.overline")
    const target = overline?.frames?.find((f) => f.role === "target")
    expect(target?.ref).toBeDefined()
    const sha = target!.ref.replace(/^sha256:/, "")
    const pngPath = join(contentDir, "artifacts", `${sha}.png`)
    const decoded = decodePngBytes(readStored(pngPath)!)
    const rect = target!.regionRectangle!
    const crop = cropDecodedPng(decoded, rect)
    expect(crop.width).toBe(rect.width)
    expect(crop.height).toBe(rect.height)
    expect(decodePngBytes(crop.png).width).toBe(rect.width)
  })
})

describe("card-explain Style 5 — all 10 measured kinds + non-measured kinds (#38269, card-style5-rule-0010.md)", () => {
  it("formats DECRQM mouse card (passes: green): the listening check is its own step, Expected/Received reply bytes, one answered mode", () => {
    const model = buildCardModel({
      status: "supported",
      featureId: "input.mouse-any-event",
      featureName: "All-motion mouse (DECSET 1003)",
      shortSubjectName: "Alacritty",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b[?1003$p\x1b[c", match: ["\x1b[?1003;2$y"] },
          { kind: "query", sequence: "\x1b[c", match: ["\x1b[?62;4c"] },
        ],
      },
    })
    expect(model.measured).toBe(true)
    expect(model.steps).toEqual([
      { num: 1, code: "ESC [ ?1003 $ p", result: "pass", words: "Ask: do you know mode 1003?" },
      {
        num: 2,
        code: "ESC [ c",
        note: "It answered, so it was listening",
        result: "pass",
        words: "Check that the terminal is listening",
      },
    ])
    expect(model.expected).toEqual({
      code: "ESC [ ?1003;2 $ y",
      words: "The terminal answers the mode question",
    })
    expect(model.received).toEqual({
      code: "ESC [ ?1003;2 $ y",
      words: "“Yes, it is off right now”",
      modeValue: "2",
    })
    expect(model.verdict).toEqual({ tone: "ok", text: "Mode 1003 is off." })
    expect(validateMeasuredCard(model, "decrqm")).toEqual([])
  })

  it("formats no-reply with DA1 end marker (OSC 776 card)", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc776-cell-size",
      featureName: "Cell size report (OSC 776)",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b]776;\x07", match: null },
          { kind: "query", sequence: "\x1b[c", match: ["\x1b[?62;4c"] },
        ],
      },
    })
    expect(model.steps).toEqual([
      { num: 1, code: "ESC ]776; BEL", result: "fail", words: "Ask: how big is a cell?" },
      {
        num: 2,
        code: "ESC [ c",
        note: "It answered, so it was listening",
        result: "pass",
        words: "Check that the terminal is listening",
      },
    ])
    // Rule 7: never <w>;<h>; no terminal has answered yet, so the strip shows how the reply starts and says the rest.
    expect(model.expected).toEqual({
      code: "ESC ]776;",
      words: "The terminal answers with the cell size",
      codeNote: "then the cell’s width and height",
    })
    expect(model.received).toEqual(expect.objectContaining({ words: "The terminal doesn’t answer", silent: true }))
    expect(model.verdict).toEqual({ tone: "no", text: "The terminal doesn’t answer." })
    expect(validateMeasuredCard(model, "osc776")).toEqual([])
  })

  // F4 (@cpo/term, repairs-1225-3): wezterm's and warp's runs stored the flag ON and the key wrong, so the card must
  // name the delivery, not negate a flag its own run proved. The control is a run whose flags lack the bit.
  it("#45920 F4: a kitty-keyboard card names the key's delivery when the flag is on", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The terminal answers that flag 8 is off.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The terminal answers that flag 8 is off." },
      expected: { words: "The terminal answers that flag 8 is on (reports every key as a code)" },
      received: { code: "a", words: "The terminal answers that flag 8 is off" },
    }
    const allKeys = kittyKeyReportNamesItsDelivery(
      fail,
      "extensions.kitty-keyboard.report-all-keys",
      JSON.stringify({ flags: 9, key: "a", control: "a", report: "a" }),
    )
    expect(allKeys.expected).toEqual({ code: "ESC [ 97 u", words: "The letter “a” arrives as its own code" })
    expect(allKeys.received).toEqual(expect.objectContaining({ code: "a", words: "The letter “a” arrives as plain a" }))
    expect(allKeys.verdict).toEqual({ tone: "no", text: "The letter “a” arrives as plain a." })
    const text = kittyKeyReportNamesItsDelivery(
      fail,
      "extensions.kitty-keyboard.report-text",
      JSON.stringify({ flags: 25, key: "a", control: "a", report: "a" }),
    )
    expect(text.received?.words).toBe("The letter “a” arrives as plain a, not as a key report")
    expect(text.expected).toBe(fail.expected)
    const events = kittyKeyReportNamesItsDelivery(
      fail,
      "extensions.kitty-keyboard.report-events",
      JSON.stringify({ flags: 3, key: "ctrl+i", control: "a", report: "\u001b[105;5u" }),
    )
    expect(events.received?.words).toBe("The key press arrives, its release doesn’t")
    expect(events.expected).toBe(fail.expected)
    expect(
      kittyKeyReportNamesItsDelivery(
        fail,
        "extensions.kitty-keyboard.report-all-keys",
        JSON.stringify({ flags: 1, key: "a", control: "a", report: "a" }),
      ),
    ).toBe(fail)
    expect(kittyKeyReportNamesItsDelivery(fail, "extensions.kitty-keyboard.report-all-keys", "not json")).toBe(fail)
  })

  // F3 (@cpo/term, repairs-1225-3): xterm-js `0cf2ede2` sent the image and stored no reply in the window, so "answers
  // with an error" named a reply the run never saw. A run that stored a reply keeps its own sentence.
  it("#45920 F3: an image query that got no reply says so, and a stored reply keeps its sentence", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The terminal answers with an error.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The terminal answers with an error." },
      received: { code: "ESC _ G i=31;OK ESC \\", words: "The terminal answers with an error" },
    }
    const silent = "DA1 answered at +0ms; no reply through the 250 ms window"
    const lib = imageQueryNamesNoReply(fail, "extensions.kitty-graphics.transmit", silent, "lib")
    expect(lib.received?.words).toBe("The library doesn’t answer")
    expect(lib.verdict).toEqual({ tone: "no", text: "The library doesn’t answer." })
    expect(lib.closing).toBe("The library doesn’t answer.")
    expect(imageQueryNamesNoReply(fail, "extensions.kitty-graphics.transmit", silent, "app").received?.words).toBe(
      "The terminal doesn’t answer",
    )
    expect(imageQueryNamesNoReply(fail, "extensions.kitty-graphics", silent, "mux").received?.words).toBe(
      "The multiplexer doesn’t answer",
    )
    const answered = "DA1 answered at +0ms; reply ESC _ G i=31;OK ESC \\ at +42ms"
    expect(imageQueryNamesNoReply(fail, "extensions.kitty-graphics.transmit", answered, "lib")).toBe(fail)
    expect(imageQueryNamesNoReply(fail, "extensions.kitty-graphics.transmit", undefined, "lib")).toBe(fail)
    expect(imageQueryNamesNoReply(fail, "extensions.kitty-keyboard.report-all-keys", silent, "lib")).toBe(fail)
    const pass = { ...fail, verdict: { tone: "yes" as const, text: "ok" } }
    expect(imageQueryNamesNoReply(pass, "extensions.kitty-graphics.transmit", silent, "lib")).toBe(pass)
  })

  // F10, F12, F15, F17, F18 (@cpo/term, repairs-1225-3): each of these cards said something its own run contradicts.
  it("#45920 F10: a library that answered the DA1 keeps the reply, and a mode that is always off says so", () => {
    const card = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The library doesn’t answer.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The library doesn’t answer." },
      received: { words: "The library doesn’t answer" },
    }
    const lib = sixelIdNamesItsReply(card, "extensions.sixel-da1", "\u001b[?6c", "lib")
    expect(lib.received).toEqual({ code: "ESC [ ?6 c", words: "The library’s ID doesn’t list Sixel (4)" })
    expect(lib.closing).toBe("The library’s ID doesn’t list Sixel (4).")
    expect(
      sixelIdNamesItsReply(card, "extensions.sixel-da1", "library reported this sequence as unhandled", "lib"),
    ).toBe(card)
    expect(sixelIdNamesItsReply(card, "extensions.sixel-da1", "\u001b[?6c", "app")).toBe(card)
    const mode = {
      ...card,
      expected: { words: "The library knows UTF-8 mouse mode (mode 1005)", code: "ESC [ ?1005;1 $ y" },
      received: { words: "The library doesn’t know UTF-8 mouse mode (mode 1005)", modeValue: 4 },
    }
    const answered = modeQuestionSaysWhatItNeeded(mode, "modes.utf8-mouse-1005")
    expect(answered.received).toEqual({
      words: "UTF-8 mouse mode (mode 1005) is always off",
      modeValue: 4,
      code: "ESC [ ?1005;4 $ y",
    })
    expect(answered.expected).toEqual({ words: "The mode can be turned on", codeNote: "1 = on" })
    const other = modeQuestionSaysWhatItNeeded(
      { ...mode, received: { words: "x", modeValue: 2 } },
      "modes.utf8-mouse-1005",
    )
    expect(other.received).toEqual({ words: "x", modeValue: 2 })
  })

  it("#45920 F12: a query the multiplexer only forwards has Expected 'passes the command on'", () => {
    const card = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The multiplexer doesn’t pass the command on.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The multiplexer doesn’t pass the command on." },
      expected: { words: "The multiplexer answers with the locale" },
      received: { words: "The multiplexer doesn’t pass the command on" },
    }
    const said = muxForwardingNamesItsFailure(
      card,
      "extensions.osc701-locale",
      ["The OSC 701 locale query did not reach it, but the title change sent after it did."],
      "mux",
    )
    expect(said.expected).toEqual({ words: "The multiplexer passes the command on" })
    expect(said.received?.words).toBe("The multiplexer doesn’t pass the command on")
    // #34529 Piece 119 point 4: every mux card whose Actual says it doesn't pass the command on expects passing on.
    expect(
      muxForwardingNamesItsFailure(
        card,
        "extensions.osc52-write",
        ["The OSC 701 locale query did not reach it, but the title change sent after it did."],
        "mux",
      ).expected,
    ).toEqual({ words: "The multiplexer passes the command on" })
  })

  it("#45920 F15: the Ctrl+A that never changes and the tab that never reached its stop", () => {
    const card = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The key doesn’t send its own code.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The key doesn’t send its own code." },
      received: { words: "The key doesn’t send its own code" },
    }
    const same = JSON.stringify({ level: 2, off: { ctrlA: { bytes: [1] } }, on: { ctrlA: { bytes: [1] } } })
    expect(modifyOtherKeysNamesItsPlainKey(card, "input.modify-other-keys", same).received?.words).toBe(
      "Ctrl+A doesn’t send its own code; the setting changes nothing",
    )
    const differs = JSON.stringify({ level: 2, off: { ctrlA: { bytes: [1] } }, on: { ctrlA: { bytes: [27, 91, 49] } } })
    expect(modifyOtherKeysNamesItsPlainKey(card, "input.modify-other-keys", differs)).toBe(card)
    const tab = { ...card, received: { words: "Cell “” has plain style" } }
    expect(tabNamesItsMissedStop(tab, "text.tab", JSON.stringify({ cell: { char: "" } }), "lib").received?.words).toBe(
      "The tab doesn’t reach the stop we set",
    )
    expect(tabNamesItsMissedStop(tab, "text.tab", JSON.stringify({ cell: {}, col: 6 }), "lib")).toBe(tab)
  })

  it("#45888 #48560: the CSI u card names the command, the key-format step and xterm’s older form", () => {
    expect(explainSentCommand("\x1b[>4;1f", false).words).toBe("Turn on the CSI u key format")
    expect(explainSentCommand("\x1b[>4;0f", false).words).toBe("Turn off the CSI u key format")
    const events = [
      { kind: "write" as const, sequence: "\x1b[>1u" },
      { kind: "query" as const, sequence: "", reason: "reply", match: ["a"] },
      { kind: "query" as const, sequence: "", reason: "reply", match: ["\t"] },
      { kind: "write" as const, sequence: "\x1b[>4;1f" },
      { kind: "write" as const, sequence: "\x1b[>4;2m" },
      { kind: "query" as const, sequence: "", reason: "reply", match: ["\x1b[105;5u"] },
    ]
    const csiU = (observed?: string) =>
      buildCardModel({
        status: "supported",
        featureId: "input.csi-u",
        featureName: "CSI u",
        subjectKind: "term",
        assertionType: "input_bytes",
        declaredSequence: "ESC [ > 1 u",
        exchange: {
          decidingReply: "\x1b[105;5u",
          storedReport: "\x1b[105;5u",
          events,
          assertions: [
            { kind: "positive", expected: "OS XTEST ctrl+i arrives as CSI 105;5u", ...(observed ? { observed } : {}) },
          ],
        },
      } as never)
    const csiUNo = (reply: string, observed: string) =>
      buildCardModel({
        status: "unsupported",
        featureId: "input.csi-u",
        featureName: "CSI u",
        subjectKind: "term",
        assertionType: "input_bytes",
        declaredSequence: "ESC [ > 1 u",
        exchange: {
          decidingReply: reply,
          storedReport: reply,
          events,
          assertions: [{ kind: "negative", expected: "OS XTEST ctrl+i arrives as CSI 105;5u", observed }],
        },
      } as never)
    const xterm = csiU(
      JSON.stringify({ command: "xterm's", key: "ctrl+i", control: "a", report: "\x1b[105;5u", kittyReport: "\t" }),
    )
    expect(xterm.expected?.words).toBe("Ctrl+I sends its own code after xterm’s commands")
    expect(xterm.received?.words).toBe("Ctrl+I sends its own code after xterm’s commands")
    expect(xterm.steps.map((step) => `${step.code} ${step.words}`)).toEqual([
      "ESC [ >1 u Turn on Kitty keyboard flags",
      "ESC [ >4;1 f Turn on the CSI u key format",
      "ESC [ >4;2 m Turn on modified key reports (level 2)",
      " Key Ctrl+I, injected by the OS",
    ])
    const kitty = csiU(JSON.stringify({ command: "Kitty's", key: "ctrl+i", control: "a", report: "\x1b[105;5u" }))
    expect(kitty.received?.words).toBe("Ctrl+I sends its own code after Kitty’s command")
    expect(csiU().received?.words).toBe("Ctrl+I sends its own code")
    // xterm with modifyOtherKeys but without the key format answers in the older 27;5;105~ form: that is not Tab.
    const xtermOld = csiUNo(
      "\x1b[27;5;105~",
      JSON.stringify({ command: null, key: "ctrl+i", control: "a", report: "\x1b[27;5;105~", kittyReport: "\t" }),
    )
    expect(xtermOld.received?.words).toBe("Ctrl+I arrives in xterm’s older form, not as CSI u")
    expect(xtermOld.verdict?.text).toBe("Ctrl+I arrives in xterm’s older form, not as CSI u.")
    expect(xtermOld.closing).toBe("Ctrl+I arrives in xterm’s older form, not as CSI u.")
    const plainTab = csiUNo(
      "\t",
      JSON.stringify({ command: null, key: "ctrl+i", control: "a", report: "\t", kittyReport: "\t" }),
    )
    expect(plainTab.received?.words).toBe("Ctrl+I sends the same code as Tab")
    expect(plainTab.verdict?.text).toBe("Ctrl+I sends the same code as Tab.")
    const pressed = {
      ...csiU(),
      steps: [{ num: 1, code: "", codeMuted: "not recorded", words: "CSI u" }],
    } as ReturnType<typeof csiU>
    const own = csiUNamesItsCommand(pressed, "input.csi-u", JSON.stringify({ command: null, report: "\x1b[105;5u" }))
    expect(own.steps).toEqual([{ num: 1, code: "", words: "Press Ctrl+I", result: "pass" }])
    expect(own.received?.code).toBe("ESC [ 105;5 u")
    expect(csiUNamesItsCommand(csiU(), "input.csi-u", JSON.stringify({ command: "xterm's" })).received?.words).toBe(
      "Ctrl+I sends its own code after xterm’s commands",
    )
  })

  // The wiring, not only the functions: a cell holds the assertions of its whole probe, so `assertions[0]` is not
  // necessarily this feature's. These three cards are built from the run's other stored strings and must still change.
  it("#45920 F10 wiring: the built cards find their own assertion among the cell's", () => {
    const base = {
      status: "unsupported" as const,
      assertionType: "query_reply",
      shortSubjectName: "libvterm",
      subjectKind: "lib",
    }
    const sixel = buildCardModel({
      ...base,
      featureId: "extensions.sixel-da1",
      featureName: "Sixel support in DA1",
      reason: "Expected: Complete DA1 advertises Sixel attribute 4. Observed: ESC [ ?1;2 c",
      exchange: {
        assertions: [
          { featureId: "device.da1", assertionType: "query_reply", kind: "negative", expected: "x", observed: "y" },
          {
            featureId: "extensions.sixel-da1",
            assertionType: "query_reply",
            kind: "negative",
            expected: "x",
            observed: "\u001b[?1;2c",
          },
        ],
      },
    } as never)
    expect(sixel.received).toEqual({ code: "ESC [ ?1;2 c", words: "The library’s ID doesn’t list Sixel (4)" })
    const mode = buildCardModel({
      ...base,
      featureId: "modes.utf8-mouse-1005",
      featureName: "UTF-8 mouse mode",
      reason: "DECRPM mode 1005: permanently reset (Ps 4); the terminal knows the mode and cannot set it",
    } as never)
    expect(mode.received).toEqual({ code: "ESC [ ?1005;4 $ y", words: "UTF-8 mouse mode (mode 1005) is always off" })
    const icon = buildCardModel({
      status: "unsupported" as const,
      assertionType: "screen",
      shortSubjectName: "Alacritty",
      subjectKind: "app",
      featureId: "extensions.osc1-icon",
      featureName: "Icon name",
      reason: "Seen title icon-title-a, icon null",
      exchange: {
        assertions: [
          {
            featureId: "extensions.osc1-icon",
            assertionType: "screen",
            kind: "negative",
            expected: "x",
            observed:
              '{"titleA":"icon-title-a","iconBefore":null,"titleAfter":"icon-title-a","iconAfter":null,"payloadB":"icon-name-b"}',
          },
        ],
      },
    } as never)
    expect(icon.received?.words).toBe("No icon name is set")
    // The live trace carries no `observed`, so the card reads the trace's own read-back sentence instead.
    const appRead = buildCardModel({
      status: "unsupported" as const,
      assertionType: "screen",
      shortSubjectName: "Alacritty",
      subjectKind: "app",
      featureId: "extensions.osc1-icon",
      featureName: "Icon name",
      traceEvidence: [
        'Read the icon name and window title back after the test: icon name, not set; window title, "icon-title-a-b7096922".',
      ],
      exchange: {
        assertions: [
          {
            featureId: "extensions.osc1-icon",
            assertionType: "screen",
            kind: "negative",
            expected: "x",
          },
        ],
      },
    } as never)
    expect(appRead.received?.words).toBe("No icon name is set")
  })

  it("#45920 F17: a reset graded on a picture says the picture was the same", () => {
    const card = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The original color isn’t back.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The original color isn’t back." },
      received: { words: "The original color isn’t back" },
    }
    const same = JSON.stringify({
      control: { response: JSON.stringify({ stability: { regionDigest: ["sha256:aa", "sha256:aa"] } }) },
    })
    expect(resetColorNamesItsSamePicture(card, "extensions.osc104-reset-palette", same).received?.words).toBe(
      "The picture is the same as with the color set",
    )
    const differ = JSON.stringify({
      control: { response: JSON.stringify({ stability: { regionDigest: ["sha256:aa", "sha256:bb"] } }) },
    })
    expect(resetColorNamesItsSamePicture(card, "extensions.osc104-reset-palette", differ)).toBe(card)
    // App cards carry the run's reason rather than the assertion, and that sentence names the comparison itself.
    expect(
      resetColorNamesItsSamePicture(
        card,
        "extensions.osc104-reset-palette",
        "OSC 104 left the set colour in place: the picture after it is exactly the one with the colour set",
      ).received?.words,
    ).toBe("The picture is the same as with the color set")
    // A live terminal keeps the comparison in its control record: the trace says the cells did not change.
    expect(
      resetColorNamesItsSamePicture(
        card,
        "extensions.osc110-reset-fg",
        "Compared row 3, columns 2–3 of the screen with the expected result. Those cells did not change.",
      ).received?.words,
    ).toBe("The picture is the same as with the color set")
  })

  // E12 (@cpo/term, repairs-1225-3): vterm-js answered the capability question, and the list it stored is empty, so
  // the Actual names that; and a card whose run got no answer shows a real list that a terminal actually sent.
  it("#45920 E12: the empty capability list is named, and the example is a list a terminal sent", () => {
    const lib = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc1337-capabilities",
      featureName: "iTerm2 Capability Reporting (OSC 1337)",
      shortSubjectName: "vterm-js",
      subjectKind: "lib",
      assertionType: "query_reply",
      exchange: {
        assertions: [
          { kind: "negative", expected: "the capability list", observed: "\u001b]1337;Capabilities=\u001b\\" },
        ],
      } as never,
    })
    expect(lib.expected?.words).toBe("The library answers with its capabilities")
    expect(lib.received).toMatchObject({ words: "The library answers with an empty list", emptyList: true })
    expect(lib.verdict).toEqual({ tone: "no", text: "The library answers with an empty list." })
    const app = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc1337-capabilities",
      featureName: "iTerm2 Capability Reporting (OSC 1337)",
      shortSubjectName: "Alacritty",
      assertionType: "query_reply",
      exchange: {
        assertions: [{ kind: "negative", expected: "the capability list", observed: "no reply in the window" }],
      } as never,
    })
    expect(app.expected).toEqual({
      code: "ESC ]1337;Capabilities=T3LrMSc7UUw9Ts3BFGsSyHNoSxFP ESC \\",
      words: "The terminal answers with its capabilities",
      codeNote: "For example, from iTerm2",
    })
    expect(app.received?.words).toBe("The terminal doesn’t answer")
  })

  it.each([
    [
      "text.tbc",
      { cols: 80, after: { row: 1, col: 1 } },
      "The tab goes to the last column",
      "The cursor stays in column 1",
    ],
    [
      "text.tbc",
      { cols: 80, after: { row: 1, col: 9 } },
      "The old tab stops are gone",
      "Some old tab stops are still there",
    ],
    [
      "editing.decsace",
      { rect: ".##.|.##.", stream: ".##.|.##." },
      "DECSACE changes which cells get the style",
      "The same cells get the style in both modes",
    ],
    [
      "charsets.utf8",
      { after: [["A", "é", "世", "?", "Z"]] },
      "世 takes up two columns",
      "世 takes up only one column",
    ],
    [
      "charsets.utf8",
      { after: [["A", "é", "y", " ", "Z"]] },
      "é and 世 stand in their cells",
      "Only é stands in its cell",
    ],
    [
      "charsets.utf8",
      { after: [["A", "x", "y", " ", "Z"]] },
      "é and 世 stand in their cells",
      "é and 世 don’t stand in their cells",
    ],
    [
      "modes.reverse-video",
      { setReply: "\x1b[?5;0$y\x1b[?65c", resetReply: "\x1b[?5;0$y\x1b[?65c", setMode: true, resetMode: false },
      "The library answers that it knows reverse video (mode 5)",
      "The library answers that it doesn’t know reverse video (mode 5)",
    ],
  ])("says only what the library's stored state shows: %s %j", (featureId, parserState, expected, received) => {
    const card = buildCardModel({
      status: "unsupported",
      featureId,
      featureName: featureId,
      subjectKind: "lib",
      parserState,
    })
    expect([card.expected?.words, card.received?.words]).toEqual([expected, received])
  })

  it("describes the UTF-8 row comparison even when the same glyph is missing in both pictures", () => {
    const input = { featureId: "charsets.utf8", featureName: "UTF-8 mode", status: "supported" } as const
    for (const subjectKind of ["term", "mux"]) {
      const card = buildCardModel({ ...input, subjectKind, assertionType: "screenshot", hasPicture: true })
      expect(card.expected?.words).toBe("Writing both characters together or separately gives the same row")
      expect(card.received?.words).toBe(card.expected?.words)
    }
    const lib = buildCardModel({ ...input, subjectKind: "lib", assertionType: "buffer_state" })
    expect(lib.expected?.words).toBe("é and 世 stand in their cells")
  })

  it("keeps the deciding part's words with its pictures on alternate screen cards", () => {
    const observed = { url: "actual.png", sha256: "a".repeat(64), width: 90, height: 24 }
    const primary = "The original screen is back"
    const retained = "The old text is still on the second screen"
    for (const [mode, name, expected, failed] of [
      ["47", "", primary, "The original screen isn’t back"],
      ["1047", "", primary, "The original screen isn’t back"],
      ["47", "retention", retained, "The old text is missing from the second screen"],
      ["1047", "retention", retained, "The old text is missing from the second screen"],
      [
        "1047",
        "clear-on-exit",
        "The test text is gone from the second screen",
        "The test text is still on the second screen",
      ],
    ] as const) {
      const captures = name ? { observed, part: { name, index: 1, of: 2 } } : { observed }
      const leave = "\x1b[?" + mode + "l"
      const enter = "\x1b[?" + mode + "h"
      const writes = [leave, "MAIN47", enter, "ALT47", leave, ...(name ? ["\x1b[?47h"] : [])]
      const exchange = { events: writes.map((sequence) => ({ kind: "write" as const, sequence })) }
      const input = {
        featureId: "modes.altscreen-" + mode,
        featureName: "",
        assertionType: "screenshot",
        captures,
        exchange,
      }
      const no = buildCardModel({ ...input, status: "unsupported" })
      expect([no.expected?.words, no.received?.words]).toEqual([expected, failed])
      expect(no.steps.findIndex((step) => step.result === "fail")).toBe(name === "retention" ? 5 : 4)
      const yes = buildCardModel({ ...input, status: "supported" })
      expect([yes.expected?.words, yes.received?.words]).toEqual([expected, expected])
    }
  })

  it("omits an identical Expected crop only on an Unsupported card", () => {
    const observed = { url: "actual.png", sha256: "a".repeat(64), width: 13, height: 24 }
    const same = { observed, expected: { ...observed } }
    const different = { ...observed, url: "other.png", sha256: "b".repeat(64) }
    expect(expectedCaptureFor("unsupported", same)).toBeUndefined()
    expect(expectedCaptureFor("supported", same)).toBe(same.expected)
    expect(expectedCaptureFor("unsupported", { observed, expected: different })).toBe(different)
  })

  it("formats Kitty overline screen+DECRQSS card, pure screenshot cards without fake bytes, and Cut (a) non-SGR card", () => {
    const fakeCap = {
      observed: { url: `/api/v3/captures/${"a".repeat(64)}.png`, sha256: "a".repeat(64), width: 100, height: 24 },
    }
    const overline = buildCardModel({
      status: "unsupported",
      featureId: "sgr.overline",
      featureName: "Overline (SGR 53)",
      assertionType: "screenshot",
      captures: fakeCap,
      hasExpectedPicture: true,
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[53m" },
          { kind: "query", sequence: "\x1bP$qm\x1b\\\x1b[c", match: ["\x1bP1$rm\x1b\\"] },
          { kind: "write", sequence: "\x1b7\x1b[1;1H\x1b[0m\x1b[45m   \x1b[2;1H\x1b[45m   \x1b[0m\x1b8" },
          { kind: "write", sequence: "\x1b[2J\x1b[H" },
          {
            kind: "write",
            sequence: "\x1b[0m\x1b[3;3H\x1b[53mAaBb 0123456789 - terminal text\x1b[0m\x1b[2;1H\x1b[1;1H",
          },
        ],
      },
    })
    // #38757: the screen decides a screenshot row, and Expected/Received describe the screen check the verdict names.
    // #38777: the DECRQSS style read is not part of that result, so it is not a step at all.
    expect(overline.steps).toEqual([{ num: 1, code: "ESC [ 53 m", result: "fail", words: "Turn on overline" }])
    expect(overline.replyFamily).toBeUndefined()
    expect(overline.expected).toEqual({ words: "A line above the text" })
    expect(overline.received).toEqual({ words: "No line above the text" })
    expect(overline.readout).toEqual({ label: "Reply", text: "“Style: plain”", code: "ESC P 1 $ r m ESC \\" })
    expect(overline.verdict).toEqual({ tone: "no", text: "No line above the text." })
    expect(validateMeasuredCard(overline, "overline")).toEqual([])
    expect(expectedVisualSpecimen("sgr.overline")?.style.textDecoration).toBe("overline")
    expect(expectedVisualSpecimen("sgr.overline")?.style.textDecorationColor).toBeUndefined()
    // Each run asks for its own indexed color: 2 is green, 5 is magenta.
    const drawn = (code: string) =>
      expectedVisualSpecimen("sgr.underline-color-indexed", [
        { num: 1, code: "ESC [ 4 m", words: "Turn on underline" },
        { num: 2, code, words: "Set underline color" },
      ])?.style.textDecorationColor
    expect(drawn("ESC [ 58:5:2 m")).toBe("#0dbc79")
    expect(drawn("ESC [ 58;5;5 m")).toBe("#bc3fbc")
    expect(drawn("ESC [ 58;5;200 m")).toBeUndefined()
    expect(expectedVisualSpecimen("sgr.underline.curly")?.style.textDecorationColor).toBeUndefined()
    // ESC [ 101 m is bright red.
    expect(expectedVisualSpecimen("sgr.bg.bright")?.style.background).toBe("#f14c4c")
    expect(expectedVisualSpecimen("sgr.overline")?.text).toBe("AaBb 0123456789 - terminal text")

    const iterm2 = buildCardModel({
      status: "unsupported",
      featureId: "extensions.iterm2-images",
      featureName: "iTerm2 Inline Images (OSC 1337)",
      assertionType: "screenshot",
      captures: fakeCap,
      hasExpectedPicture: true,
    })
    expect(iterm2.expected?.code).toBeUndefined()
    expect(iterm2.received?.code).toBeUndefined()
    expect(iterm2.received?.words).toBe("The image isn’t on screen")
    expect(iterm2.verdict).toEqual({ tone: "no", text: "The image isn’t on screen." })
    expect(validateMeasuredCard(iterm2, "iterm2-images")).toEqual([])
    const own = { featureId: "modes.altscreen-47", featureName: "", assertionType: "screenshot" }
    const kept = buildCardModel({ ...own, status: "supported", captures: { ...fakeCap, part: { name: "retention" } } })
    expect(kept.received?.ownSentence).toBe(true)

    const deccara = buildCardModel({
      status: "unsupported",
      featureId: "editing.deccara",
      featureName: "Change Attributes in Rectangular Area",
      assertionType: "screenshot",
      captures: fakeCap,
      hasExpectedPicture: false,
      expectedSentence: "DECCARA changes SGR attributes inside a rectangular region.",
    })
    expect(deccara.expected).toEqual({ words: "The style changes in the area" })
    expect(deccara.received?.code).toBeUndefined()
    expect(deccara.verdict).toEqual({ tone: "no", text: "The style doesn’t change in the area." })
    expect(validateMeasuredCard(deccara, "deccara")).toEqual([])
  })

  it("formats cursor save/restore, library, process_environment, clipboard, notification, app-log, non-measured kinds, and validator", () => {
    const saveRestore = buildCardModel({
      status: "supported",
      featureId: "cursor.save-restore",
      featureName: "Save and restore cursor",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[3;5H\x1b7\x1b[10;10H\x1b8" },
          { kind: "query", sequence: "\x1b[6n", match: ["\x1b[3;5R"] },
        ],
      },
    })
    expect(saveRestore.steps).toEqual([
      { num: 1, code: "ESC 7", words: "Save the cursor at 3;5" },
      { num: 2, code: "ESC [ 10;10 H", setup: true, words: "Move to 10;10" },
      { num: 3, code: "ESC 8", words: "Restore" },
      { num: 4, code: "ESC [ 6 n", result: "pass", words: "Ask where the cursor is" },
    ])
    expect(saveRestore.expected).toEqual({ code: "ESC [ 3;5 R", words: "The cursor is back where it was saved" })
    expect(saveRestore.received).toEqual(expect.objectContaining({ code: "ESC [ 3;5 R" }))
    expect(saveRestore.verdict).toEqual({ tone: "ok", text: "The cursor came back to the saved position." })
    expect(validateMeasuredCard(saveRestore, "save-restore")).toEqual([])

    // Headless library: NO fake bytes in Expected/Received
    const libModel = buildCardModel({
      status: "supported",
      featureId: "sgr.bold",
      featureName: "Bold (SGR 1)",
      subjectKind: "lib",
      declaredSequence: "ESC [ 1 m",
      parserState: { char: "X", bold: true, fg: null, bg: null },
    })
    expect(libModel.expected?.code).toBeUndefined()
    expect(libModel.received?.value).toBe("Cell “X” has bold")
    expect(libModel.received?.codeMuted).toBeUndefined()
    expect(libModel.received?.words).toBe("The library marks the text as bold")
    expect(libModel.verdict?.tone).toBe("ok")
    expect(libModel.closing).toBe(libModel.verdict.text)
    expect(validateMeasuredCard(libModel, "lib")).toEqual([])

    // Headless library with CPR fence-only reply hides ESC [ 5;11 R fence on non-cursor probes
    const libFenceModel = buildCardModel({
      status: "unsupported",
      featureId: "device.xtversion",
      featureName: "XTVERSION",
      subjectKind: "lib",
      parserState: "\x1b[5;11R\x1b[7;13R",
      traceEvidence: ["The library sent back ESC [ 5;11 R ESC [ 7;13 R."],
    })
    expect(libFenceModel.received?.words).toBe("The library doesn’t answer")
    expect(validateMeasuredCard(libFenceModel, "lib-fence", { featureId: "device.xtversion" })).toEqual([])

    // Process environment: NO fake bytes, verdict does not repeat Received verbatim (Rule 9)
    const envModel = buildCardModel({
      status: "unsupported",
      featureId: "device.term-features",
      featureName: "TERM_FEATURES",
      assertionType: "process_environment",
      traceEvidence: ["TERM_FEATURES was not set."],
    })
    expect(envModel.steps).toEqual([{ num: 1, code: "", result: "fail", words: "Read TERM_FEATURES at launch" }])
    expect(envModel.expected).toEqual({ words: "TERM_FEATURES is set" })
    expect(envModel.received).toEqual({ words: "TERM_FEATURES isn’t set" })
    expect(envModel.verdict).toEqual({ tone: "no", text: "TERM_FEATURES isn’t set." })
    expect(
      validateMeasuredCard(envModel, "env", {
        featureId: "device.term-features",
        assertionType: "process_environment",
      }),
    ).toEqual([])

    // #38699: the OSC 7577 token card reads OSC7577_TOKEN, never TERM_FEATURES, and never parses a value out of
    // its evidence text: set, not set, or set but not a valid token.
    const tokenCard = (status: "supported" | "unsupported", evidence: string, withheld = false) =>
      buildCardModel({
        status,
        featureId: "extensions.osc7577-token",
        featureName: "OSC 7577 program resume token",
        assertionType: "process_environment",
        traceEvidence: [evidence],
        ...(withheld ? { exchange: { withheldReply: true } } : {}),
      })
    const absentToken = tokenCard("unsupported", "OSC7577_TOKEN was not set in the environment it gave the test.")
    expect(absentToken.steps).toEqual([{ num: 1, code: "", result: "fail", words: "Read OSC7577_TOKEN at launch" }])
    expect(absentToken.expected).toEqual({ words: "The token is set" })
    expect(absentToken.received).toEqual({ words: "The token isn’t set" })
    const setToken = tokenCard(
      "supported",
      "it set OSC7577_TOKEN to a value we don't show (38 bytes, not text the test sent)",
    )
    expect(setToken.received).toEqual({
      ownSentence: true,
      words: "The token is set",
      value: "OSC7577_TOKEN was set",
    })
    const badToken = tokenCard(
      "unsupported",
      "it set OSC7577_TOKEN to a value we don't show (10 bytes, not text the test sent)",
      true,
    )
    expect(badToken.received).toEqual({ words: "The token isn’t valid", withheld: true })
    for (const model of [absentToken, setToken, badToken]) {
      expect(JSON.stringify(model)).not.toContain("TERM_FEATURES")
      expect(
        validateMeasuredCard(model, "osc7577-token", {
          featureId: "extensions.osc7577-token",
          assertionType: "process_environment",
        }),
      ).toEqual([])
    }

    // Clipboard write with trailing CPR sync barrier (Rule 1): strips ESC [ 6 n, shows real clipboard read-back nonce
    const clipNonce = "terminfo-osc52-b676ab94-02be-42f1-abf2-0c7b78d082ed"
    const clipB64 = Buffer.from(clipNonce, "utf8").toString("base64")
    const clipModel = buildCardModel({
      status: "supported",
      featureId: "extensions.osc52-write",
      featureName: "Clipboard write (OSC 52)",
      assertionType: "clipboard",
      clipboardRead: clipNonce,
      traceEvidence: ["The terminal sent back ESC [ 1;1 R."],
      exchange: {
        events: [
          { kind: "write", sequence: `\x1b]52;c;${clipB64}\x07` },
          { kind: "query", sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
        ],
      },
    })
    expect(clipModel.truncated).toBe(true)
    expect(clipModel.steps.some((s) => s.code.includes("6 n"))).toBe(false)
    expect(clipModel.steps[0]?.fullCode).toContain("dGVybWluZm8")
    expect(clipModel.expected).toEqual({ words: "The clipboard holds the test text" })
    expect(clipModel.received?.value).toMatch(/^Clipboard: terminfo-osc52-/)
    expect(clipModel.received?.value).not.toContain("1;1 R")
    expect(clipModel.received?.words).toBe("The clipboard holds the test text")
    expect(clipModel.verdict).toEqual({ tone: "ok", text: "The text was copied." })
    expect(
      validateMeasuredCard(clipModel, "clipboard", { featureId: "extensions.osc52-write", assertionType: "clipboard" }),
    ).toEqual([])
    expect(extractClipboardReadNonce([{ observed: clipNonce }], [`\x1b]52;c;${clipB64}\x07`])).toBe(clipNonce)
    // The ID reply a run kept only in its own identity still proves it was listening: the listening step says so and
    // publishes the stored bytes (the clipboard card's "It answered, so it was listening").
    const fenceModel = buildCardModel({
      status: "supported",
      featureId: "extensions.osc52-clipboard",
      featureName: "Clipboard read and write (OSC 52)",
      assertionType: "clipboard",
      identityDa1: "\x1b[?62;52;c",
      clipboardRead: clipNonce,
      exchange: {
        events: [
          { kind: "write", sequence: `\x1b]52;c;${clipB64}\x07` },
          { kind: "query", sequence: `\x1b]52;c;?\x07\x1b[c`, match: [`\x1b]52;c;${clipB64}\x1b\\`] },
        ],
      },
    })
    const listening = fenceModel.steps.find((s) => s.words === "Check that the terminal is listening")
    expect(listening?.result).toBe("pass")
    expect(listening?.note).toContain("It answered")
    expect(listening?.note).toMatch(/62;52/)
    expect(
      extractClipboardReadNonce([{ observed: "user secret clipboard" }], [`\x1b]52;c;${clipB64}\x07`]),
    ).toBeUndefined()
    expect(truncateCode("ESC ]52;c;aGVsbG8td29ybGQtdGhpcy1pcy1sb25n BEL").text).toContain("… BEL")
    expect(truncateCode("ESC [ 200 ~ terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d ESC [ 201 ~").text).toMatch(
      /^ESC \[ 200 ~ terminfo-paste-.*… ESC \[ 201 ~$/,
    )

    // Semicolon-less OSC 776 query still produces exact expected reply bytes
    const osc776NoSemi = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc776-cell-size",
      featureName: "Cell size report (OSC 776)",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b]776\x07", match: null },
          { kind: "query", sequence: "\x1b[c", match: ["\x1b[?62;4c"] },
        ],
      },
    })
    expect(osc776NoSemi.expected).toEqual({
      code: "ESC ]776;",
      words: "The terminal answers with the cell size",
      codeNote: "then the cell’s width and height",
    })
    expect(validateMeasuredCard(osc776NoSemi, "osc776-no-semi")).toEqual([])

    // #38743: OSC 7501 detection query card says "all five states" when states is absent and "all three kinds" when kinds is absent,
    // and the silent row renders its cursor read without throwing.
    const osc7501Full = buildCardModel({
      status: "supported",
      featureId: "extensions.osc7501-query",
      featureName: "Program status detection query (OSC 7501)",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 7501 ; ? ST, then CSI c",
      exchange: {
        events: [
          {
            kind: "write",
            sequence:
              "\x1b]7501;state=working:id=terminfo-osc7501-nonce:title=dGVybWluZm8tb3NjNzUwMS1ub25jZQ==:msg=dGVybWluZm8tb3NjNzUwMS1ub25jZQ==\x1b\\",
          },
          { kind: "query", sequence: "\x1b]7501;?\x1b\\\x1b[c", match: ["\x1b]7501;?\x1b\\"] },
        ],
      },
    })
    expect(osc7501Full.received?.words).toBe("The terminal answers with the states it knows")
    expect(osc7501Full.received?.code).toContain("ESC ]7501;?")
    expect(
      validateMeasuredCard(osc7501Full, "osc7501-full", {
        featureId: "extensions.osc7501-query",
        assertionType: "query_reply",
      }),
    ).toEqual([])

    const osc7501Subset = buildCardModel({
      status: "supported",
      featureId: "extensions.osc7501-query",
      featureName: "Program status detection query (OSC 7501)",
      assertionType: "query_reply",
      declaredSequence: "ESC ] 7501 ; ? ST, then CSI c",
      exchange: {
        events: [
          {
            kind: "query",
            sequence: "\x1b]7501;?\x1b\\\x1b[c",
            match: ["\x1b]7501;?:states=working,done,error:kinds=permission\x1b\\"],
          },
        ],
      },
    })
    expect(osc7501Subset.received?.words).toBe("The terminal answers with the states it knows")
    expect(osc7501Subset.expected?.words).toBe("The terminal answers with the states it knows")
    expect(
      validateMeasuredCard(osc7501Subset, "osc7501-subset", {
        featureId: "extensions.osc7501-query",
        assertionType: "query_reply",
      }),
    ).toEqual([])

    const osc7501Silent = buildCardModel({
      status: "supported",
      featureId: "extensions.osc7501-silent",
      featureName: "Program status reports print nothing (OSC 7501)",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 7501 ; state=… ST",
      traceEvidence: [
        "Printed two letters, which moved the cursor to row 1 col 3; then sent each OSC 7501 program-status report form, 4 reports in all.",
        "Cursor-position replies showed all reports left the cursor in place.",
      ],
    })
    expect(osc7501Silent.received?.words).toBe("The command prints nothing")
    expect(
      validateMeasuredCard(osc7501Silent, "osc7501-silent", {
        featureId: "extensions.osc7501-silent",
        assertionType: "buffer_state",
      }),
    ).toEqual([])
    expect(vendorExtensionOrigin("extensions.osc7501-query", ["osc"])).toBeUndefined()
    expect(vendorExtensionOrigin("extensions.osc7501-silent", ["osc"])).toBeUndefined()

    // Rule 2: Pixel mouse 1016 (FAIL) explains cells vs pixels, puts 14t/16t/18t replies on setup rows, never in Received
    const pixelMouseFail = buildCardModel({
      status: "unsupported",
      featureId: "input.pixel-mouse",
      featureName: "SGR-Pixels Mouse Mode (1016)",
      assertionType: "input_bytes",
      traceEvidence: [
        "The terminal sent back 4 replies: ESC [<0;45;15M, ESC [ 4;588;792 t, ESC [ 8;28;88 t, ESC [<0;45;15M.",
      ],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[?1000h\x1b[?1006h" },
          { kind: "query", sequence: "", match: ["\x1b[<0;45;15M"] },
          { kind: "query", sequence: "\x1b[16t\x1b[c", match: null },
          { kind: "query", sequence: "\x1b[14t\x1b[c", match: ["\x1b[4;588;792t"] },
          { kind: "query", sequence: "\x1b[18t\x1b[c", match: ["\x1b[8;28;88t"] },
          { kind: "write", sequence: "\x1b[?1016h" },
          { kind: "query", sequence: "", match: ["\x1b[<0;45;15M"] },
          { kind: "write", sequence: "\x1b[?1016l" },
        ],
      },
    })
    expect(pixelMouseFail.replyFamily).toBe(true)
    expect(pixelMouseFail.expected).toEqual({
      code: "ESC [<0;397;300M",
      codeNote: "For example, from Kitty",
      words: "The mouse position comes in pixels",
    })
    expect(pixelMouseFail.received).toEqual({
      code: "ESC [<0;45;15M",
      words: "The mouse position doesn’t come in pixels",
    })
    expect(pixelMouseFail.verdict).toEqual({ tone: "no", text: "The mouse position doesn’t come in pixels." })
    expect(pixelMouseFail.steps.some((s) => s.setup && s.words.includes("792×588 px"))).toBe(true)
    expect(
      validateMeasuredCard(pixelMouseFail, "pixel-mouse-fail", {
        featureId: "input.pixel-mouse",
        assertionType: "input_bytes",
      }),
    ).toEqual([])

    // Rule 3: Bracketed paste shows ONLY the wrapped paste in bytes | words columns; setup DECRQM stays on setup row
    const pasteModel = buildCardModel({
      status: "supported",
      featureId: "extensions.clipboard-paste",
      featureName: "System clipboard paste",
      assertionType: "input_bytes",
      traceEvidence: [
        "The terminal sent back 6 replies: ESC [ ?2004;2 $ y, a, terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d, ESC [ 200 ~ terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d ESC [ 201 ~ and 2 more.",
      ],
      exchange: {
        events: [
          { kind: "query", sequence: "\x1b[?2004$p\x1b[c", match: ["\x1b[?2004;2$y"] },
          { kind: "query", sequence: "", match: ["a"] },
          { kind: "write", sequence: "\x1b[?2004l" },
          { kind: "query", sequence: "", match: ["terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d"] },
          { kind: "write", sequence: "\x1b[?2004h" },
          {
            kind: "query",
            sequence: "",
            match: ["\x1b[200~terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d\x1b[201~"],
          },
          { kind: "write", sequence: "\x1b[?2004l" },
          { kind: "query", sequence: "\x1b[?2004$p\x1b[c", match: ["\x1b[?2004;2$y"] },
        ],
      },
    })
    expect(pasteModel.replyFamily).toBe(true)
    expect(pasteModel.expected).toEqual({
      code: pasteModel.received?.code,
      fullCode: "ESC [ 200~ terminfo-paste-e6f64d7b-2756-44f2-82f9-f2fbabd1720d ESC [ 201~",
      words: "The paste arrives between its markers",
    })
    expect(pasteModel.received?.code).toMatch(/^ESC \[ 200~ terminfo.*… ESC \[ 201~$/)
    expect(pasteModel.received?.words).toBe("The paste arrives between its markers")
    expect(pasteModel.steps.some((s) => s.setup && s.words.includes("off right now"))).toBe(true)
    expect(
      validateMeasuredCard(pasteModel, "input-paste", {
        featureId: "extensions.clipboard-paste",
        assertionType: "input_bytes",
      }),
    ).toEqual([])

    // Rule 4: App-log report (Kitty OSC 440): specific Expected ("Kitty plays the sound; no log line"), verbatim log Received
    const osc440Model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc440-audio",
      featureName: "Audio bell (OSC 440)",
      shortSubjectName: "Kitty",
      assertionType: "buffer_state",
      logLine: "[PARSE ERROR] Ignoring OSC 440 used for audio by mintty",
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[1;1H\x1b[2K" },
          { kind: "write", sequence: "\x1b]440;bell.wav\x07" },
          { kind: "query", sequence: "\x1b[6n", match: ["\x1b[1;1R"] },
          { kind: "write", sequence: "\x1b]7654;8164fbbb\x07\x1b]7655;8164fbbb-0\x07" },
          { kind: "write", sequence: "\x1b]2;Q-8164fbbb\x07\x1b]7655;8164fbbb-1\x07" },
          { kind: "write", sequence: "\x1b]440;bell.wav\x07\x1b]7655;8164fbbb-2\x07" },
          { kind: "write", sequence: "\x1b]2;bun\x07" },
        ],
      },
    })
    expect(osc440Model.steps).toEqual([
      { num: 1, code: "ESC ]440;bell.wav BEL", result: "fail", words: "Play audio bell (OSC 440)" },
    ])
    expect(osc440Model.expected).toEqual({ words: "Kitty handles OSC 440", codeNote: "No error" })
    expect(osc440Model.received).toEqual({
      words: "Kitty doesn’t handle OSC 440",
      code: "Ignoring OSC 440 used for audio by mintty",
      fullCode: "[PARSE ERROR] Ignoring OSC 440 used for audio by mintty",
      differs: [13, 16],
      codeNote: "From Kitty’s own log",
    })
    expect(osc440Model.verdict).toEqual({ tone: "no", text: "Kitty doesn’t handle OSC 440." })
    expect(validateMeasuredCard(osc440Model, "osc440")).toEqual([])

    // DEC Special Graphics changes one cell between two ASCII controls.
    const special = buildCardModel({
      status: "supported",
      featureId: "charsets.dec-special",
      featureName: "DEC Special Graphics",
      assertionType: "buffer_state",
      captures: { textCells: "q─q", regionText: "row 1, columns 1–3" },
    })
    expect(special.expected?.words).toBe("Only the middle q becomes a horizontal line")
    expect(special.received?.words).toBe(special.expected?.words)
    expect(special.received?.value).toBe("Row 1 shows q─q")
    expect(expectedVisualSpecimen("charsets.dec-special")?.text).toBe("q─q")

    // Rule 5: DEC Line Drawing (Terminal.app): shows glyphs in Expected and observed text in Received, NEVER method prose
    const decLineModel = buildCardModel({
      status: "supported",
      featureId: "charsets.dec-line-drawing",
      featureName: "DEC Line Drawing",
      assertionType: "buffer_state",
      traceEvidence: [
        "Read row 1, columns 1–7 as text from the terminal's own text snapshot, not from its pixels.",
        "Those cells matched the expected result.",
      ],
      captures: { textCells: "┘┐┌└─│j", regionText: "row 1, columns 1–7" },
    })
    expect(decLineModel.expected).toEqual({ words: "The letters become line characters" })
    expect(decLineModel.received).toEqual({
      ownSentence: true,
      words: "The letters become line characters",
      value: "Row 1 shows ┘┐┌└─│ (the “j” is in normal letters)",
    })
    expect(expectedVisualSpecimen("charsets.dec-line-drawing")).toMatchObject({
      text: "┘┐┌└─│j",
      caption: "Box glyphs ┘┐┌└─│, then ASCII j after reset",
    })
    expect(
      validateMeasuredCard(decLineModel, "dec-line", {
        featureId: "charsets.dec-line-drawing",
        assertionType: "buffer_state",
      }),
    ).toEqual([])

    // Rule 6: Window title collapses calibration/control/negative/restore writes to one real step
    // and phrases Received as a result rather than method prose (#38585).
    const titleModel = buildCardModel({
      status: "supported",
      featureId: "extensions.osc2-title",
      featureName: "Window Title (OSC 2)",
      assertionType: "buffer_state",
      traceEvidence: ["Set the window title 4 times and read it back each time: 4 of 4 readings matched."],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]2;terminfo-title-control-A\x07" },
          { kind: "write", sequence: "\x1b]2;terminfo-title-control-B\x07" },
          { kind: "write", sequence: "\x1b]2;terminfo-title-target-A\x07" },
          { kind: "write", sequence: "\x1b]2;terminfo-title-target-B\x07" },
          { kind: "write", sequence: "\x1b]7654;terminfo-title-negative\x07" },
          { kind: "write", sequence: "\x1b]2;Alacritty\x07" },
        ],
      },
    })
    expect(titleModel.steps).toHaveLength(1)
    expect(titleModel.steps[0]?.code).toContain("terminfo-title-target-A")
    expect(titleModel.steps[0]?.words).toBe("Set window title")
    expect(titleModel.received).toEqual({
      ownSentence: true,
      words: "The title is recorded",
      value: "Window title matched 4 of 4 test titles",
    })
    expect(validateMeasuredCard(titleModel, "osc2-title")).toEqual([])

    // #38585 item 4: OSC 440 catalog "How this is tested" prose matches the log-based card.
    const features = JSON.parse(readFileSync(join(contentDir, "features.json"), "utf8")) as Record<
      string,
      { probe?: string }
    >
    expect(features["extensions.osc440-audio"]?.probe).toContain("unhandled")
    expect(features["extensions.osc440-audio"]?.probe).not.toContain("ask for the cursor position")

    // Risk #1: deciding query steps are NEVER dropped into Details even behind many writes.
    const manyWrites = buildCardModel({
      status: "supported",
      featureId: "device.decrqss",
      featureName: "DECRQSS",
      assertionType: "query_reply",
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b[1m" },
          { kind: "write", sequence: "\x1b[3m" },
          { kind: "write", sequence: "\x1b[4m" },
          { kind: "write", sequence: "\x1b[7m" },
          { kind: "write", sequence: "\x1b[9m" },
          { kind: "write", sequence: "\x1b[53m" },
          { kind: "query", sequence: "\x1bP$qm\x1b\\", match: ["\x1bP1$r0m\x1b\\"] },
        ],
      },
    })
    expect(manyWrites.steps.some((s) => s.code.includes("$ q m"))).toBe(true)
    expect(validateMeasuredCard(manyWrites, "decrqss")).toEqual([])

    // Rule 7: Non-measured Untestable cards MUST explain why; generic or missing reason FAILS validateUntestableCard
    const untestable = buildCardModel({
      status: "untestable",
      featureId: "extensions.osc555-flash",
      featureName: "Flash",
      untestableCause: classifyUntestableCause("extensions.osc555-flash", "term"),
    })
    expect(untestable.measured).toBe(false)
    expect(untestable.expected).toBeUndefined()
    expect(untestable.verdict).toBeUndefined()
    expect(untestable.closing).toBe(
      "The terminal doesn’t answer this command, and we couldn’t see whether the screen flashed.",
    )
    expect(validateUntestableCard(untestable, "osc555-untestable")).toEqual([])

    const untestableMissingReason = buildCardModel({
      status: "untestable",
      featureId: "unknown.custom-feature",
      featureName: "Unknown",
    })
    expect(validateUntestableCard(untestableMissingReason, "untestable-empty").length).toBeGreaterThanOrEqual(1)
    expect(
      validateUntestableCard(
        {
          measured: false,
          steps: [],
          readouts: [],
          closing: "Could not be tested automatically here.",
          truncated: false,
        },
        "untestable-generic",
      ).length,
    ).toBeGreaterThanOrEqual(1)

    const derived = buildCardModel({
      status: "unsupported",
      featureId: "sgr.underline.curly",
      featureName: "Curly underline",
      derived: true,
    })
    expect(derived.measured).toBe(false)
    expect(derived.expected).toBeUndefined()

    const differsModel = buildCardModel({
      status: "differs-by-context",
      featureId: "input.focus-events",
      featureName: "Focus reporting",
      assertionType: "input_bytes",
      joinedFrom: [
        { context: "Setting on", status: "supported" },
        { context: "Default (off)", status: "unsupported" },
      ],
    })
    expect(differsModel.measured).toBe(false)
    expect(differsModel.expected).toBeUndefined()
    expect(differsModel.closing).toContain("Setting on: supported")
    expect(differsModel.closing).toContain("Default (off): unsupported")

    // Rule 8 build-check validator rejects: missing fields, bad verdict word count, internal text,
    // reply-family spanning sentence, fence/setup leaks, method prose, and duplicate verdict text
    expect(
      validateMeasuredCard(
        {
          measured: true,
          replyFamily: true,
          steps: [],
          expected: { words: "Read row 1 from the terminal's own text snapshot" },
          received: { words: "The terminal sent back ESC [ 1;1 R (PROBE TODO)" },
          verdict: { tone: "no", text: "Fail" },
          readouts: [],
          closing: "Fail",
          truncated: false,
        },
        "bad-card",
        { featureId: "extensions.osc52-write", assertionType: "input_bytes" },
      ).length,
    ).toBeGreaterThanOrEqual(6)
    expect(
      validateMeasuredCard(
        {
          measured: true,
          replyFamily: true,
          steps: [],
          expected: { code: "ESC [ <0;360;240 M", words: "Mouse position in pixels" },
          received: { code: "ESC [ 4;588;792 t", words: "window size" },
          verdict: { tone: "no", text: "window size" },
          readouts: [],
          closing: "window size",
          truncated: false,
        },
        "bad-setup-leak",
        { featureId: "input.pixel-mouse", assertionType: "input_bytes" },
      ).length,
      // The setup-reply leak is the violation here; the second one was the removed verbatim-repeat rule
      // (no page prints the closing line, so it may repeat Received).
    ).toBeGreaterThanOrEqual(1)

    expect(
      whoLineParts({ subjectName: "Kitty (lib)", subjectKind: "lib", osName: "Linux", measuredDate: "Nov 20, 2026" }),
    ).toEqual({ name: "Kitty", osName: "Linux", details: ["library (no window)", "tested Nov 20, 2026"] })
    expect(shortTerminalName("Kitty (Linux)", "term")).toBe("Kitty")
    expect(vendorExtensionOrigin("extensions.osc776-cell-size")).toBe("rxvt-unicode extension")
    expect(vendorExtensionOrigin("extensions.osc776-cell-size", undefined, "WezTerm")).toBe(
      "rxvt-unicode's command, tested in WezTerm",
    )
    expect(vendorExtensionOrigin("extensions.iterm2-images", undefined, "iTerm2")).toBe("iTerm2 extension")
    expect(vendorExtensionOrigin("sgr.overline")).toBeUndefined()
  })

  it("#48560: the OSC 5522 clipboard card names ENOSYS, not an empty clipboard, and marks the read that answered it", () => {
    const nonce = "terminfo-osc52-11111111-1111-4111-8111-111111111111"
    const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64")
    const writeFrames = `\x1b]5522;type=write\x1b\\\x1b]5522;type=wdata:mime=${b64("text/plain")};${b64(nonce)}\x1b\\\x1b]5522;type=wdata\x1b\\`
    const readRequest = `\x1b]5522;type=read;${b64("text/plain")}\x1b\\`
    const card = (status: "supported" | "unsupported", events: unknown[], clipboardRead?: string) =>
      buildCardModel({
        status,
        featureId: "extensions.osc5522-clipboard",
        featureName: "OSC 5522 advanced clipboard",
        assertionType: "clipboard",
        declaredSequence: "ESC ] 5522 ; type=write ST … ESC ] 5522 ; type=read ; <base64 MIME> ST",
        clipboardRead,
        exchange: { events } as never,
      })
    const decrpm = { kind: "query", sequence: "\x1b[?5522$p", match: ["\x1b[?5522;2$y"] }
    const done = { kind: "query", sequence: "", match: ["\x1b]5522;type=write:status=DONE\x1b\\"] }
    const supported = card(
      "supported",
      [
        decrpm,
        { kind: "write", sequence: writeFrames },
        done,
        { kind: "write", sequence: readRequest },
        { kind: "query", sequence: "", match: ["\x1b]5522;type=read:status=DONE\x1b\\"] },
        { kind: "query", sequence: "\x1b]52;c;?\x07\x1b[c", match: [`\x1b]52;c;${b64(nonce)}\x07`] },
      ],
      nonce,
    )
    expect(supported.expected).toEqual({ words: "The clipboard holds the test text" })
    expect(supported.received).toMatchObject({ words: "The clipboard holds the test text" })
    expect(supported.received?.value).toContain("terminfo-osc52-11111111")
    expect(supported.verdict).toEqual({ tone: "ok", text: "The terminal answered with the text." })
    expect(supported.steps.find((step) => step.result === "pass")?.words).toBe("Read the clipboard")
    expect(
      validateMeasuredCard(supported, "osc5522-clipboard", {
        featureId: "extensions.osc5522-clipboard",
        assertionType: "clipboard",
      }),
    ).toEqual([])

    const enosys = card("unsupported", [
      decrpm,
      { kind: "write", sequence: writeFrames },
      done,
      { kind: "write", sequence: readRequest },
      { kind: "query", sequence: "", match: ["\x1b]5522;type=read:status=ENOSYS\x1b\\"] },
    ])
    expect(enosys.expected).toEqual({ words: "The clipboard holds the test text" })
    expect(enosys.received).toEqual({ words: "The terminal can’t be asked for it through OSC 5522" })
    expect(enosys.verdict).toEqual({ tone: "no", text: "The terminal answered the OSC 5522 read with ENOSYS." })
    expect(enosys.topLine).toBe("The terminal can’t be asked for it through OSC 5522")
    expect(enosys.steps.find((step) => step.result === "fail")?.words).toBe("Ask to read the clipboard (OSC 5522)")
    expect(
      validateMeasuredCard(enosys, "osc5522-enosys", {
        featureId: "extensions.osc5522-clipboard",
        assertionType: "clipboard",
      }),
    ).toEqual([])

    const writeEnosys = card("unsupported", [
      decrpm,
      { kind: "write", sequence: writeFrames },
      { kind: "query", sequence: "", match: ["\x1b]5522;type=write:status=ENOSYS\x1b\\"] },
    ])
    expect(writeEnosys.verdict).toEqual({ tone: "no", text: "The terminal answered the OSC 5522 write with ENOSYS." })
    expect(writeEnosys.steps.find((step) => step.result === "fail")?.words).toBe("Write to the clipboard (OSC 5522)")
  })
})

describe("run-trace captures (pixel + real expected frames + text-cells) & check-private-leak capture guard (#38269 item 5)", () => {
  it("emits cropped observed, terminal-grid full, and real expected-frame PNGs for real Kitty 0.49.2 cells and validates trace", () => {
    const runPath = join(contentDir, "probes-apps", "kitty-0.49.2-linux-532e0773c813b92b4fc9f4843759e9dd.json")
    const runRaw = readStoredRunText(runPath, contentDir)
    const parsedProbeHash = (JSON.parse(runRaw) as { probeHash: string }).probeHash
    const suitePath = join(contentDir, "suites", `${parsedProbeHash}.json`)
    const manifest = parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))
    const catalog = manifest.catalogIds!
    const run = parseRun(runPath, runRaw, catalog, new Map([[manifest.probeHash, manifest]]))
    const projection = projectResults([run], catalog, { currentProbeHash: manifest.probeHash, workingRuns: [run] }, [])
    const kittyRun = Object.values(projection.versions).flat()[0]!
    kittyRun.readArtifact = (ref: string) => readVerifiedArtifact(contentDir, ref, runPath, "screenshot")
    const trace = currentTrace(kittyRun)
    expect(trace).toBeDefined()
    // Every crop is cached by now; a lost original must still stop the build (#47628).
    const readArtifact = () => {
      throw new Error("lost original")
    }
    expect(() => currentTrace({ ...kittyRun, readArtifact })).toThrow("lost original")
    const overline = trace!.document.featureResults["sgr.overline"]
    expect(overline?.status).toBe("unsupported")
    expect(overline?.captures?.observed?.url).toMatch(/^\/api\/v3\/captures\/[0-9a-f]{64}\.png$/)
    expect(overline?.captures?.full?.url).toMatch(/^\/api\/v3\/captures\/[0-9a-f]{64}\.png$/)
    expect(overline?.captures?.regionText).toMatch(/^row \d+, (?:column|from column) \d+/)
    expect(trace!.captures.has(overline!.captures!.observed!.url)).toBe(true)
    expect(trace!.captures.has(overline!.captures!.full!.url)).toBe(true)

    // Risk #3: real expected-frame control PNG (NEVER the tiny paint witness!) is cropped into captures.expected.
    const deccara = trace!.document.featureResults["editing.deccara"]
    expect(deccara?.captures?.observed?.url).toMatch(/^\/api\/v3\/captures\/[0-9a-f]{64}\.png$/)
    expect(deccara?.captures?.expected?.url).toMatch(/^\/api\/v3\/captures\/[0-9a-f]{64}\.png$/)
    expect(deccara?.captures?.expected?.width).toBe(deccara?.captures?.observed?.width)
    expect(deccara?.captures?.expected?.height).toBe(deccara?.captures?.observed?.height)
    expect(trace!.captures.has(deccara!.captures!.expected!.url)).toBe(true)

    // Visual-probe step cleanliness: keep actual tested command, strip paint-witness seed/expected & SGR control frames.
    const deccaraCard = buildCardModel({
      status: "supported",
      featureId: "editing.deccara",
      featureName: "DECCARA",
      exchange: { writes: deccara?.writes, queries: deccara?.queries, events: deccara?.events },
      captures: deccara?.captures,
    })
    expect(deccaraCard.steps.some((s) => /inverse \(7\).*DECCARA/i.test(s.words))).toBe(true)
    expect(deccaraCard.steps.some((s) => s.words.includes("cccccX"))).toBe(true)
    expect(deccaraCard.truncated).toBe(false)
    expect(deccaraCard.contextNote).toBeUndefined()
    const overlineCard = buildCardModel({
      status: "unsupported",
      featureId: "sgr.overline",
      featureName: "Overline (SGR 53)",
      exchange: { writes: overline?.writes, queries: overline?.queries, events: overline?.events },
      captures: overline?.captures,
    })
    expect(overlineCard.steps.some((s) => /SGR 99|reverse video/i.test(s.words))).toBe(false)
    expect(overlineCard.steps.some((s) => /overline/i.test(s.words))).toBe(true)
    expect(overlineCard.readout?.code).toBe("ESC P 1 $ r m ESC \\")
    expect(overlineCard.readout?.text).toContain("plain")
    expect(overlineCard.verdict).toEqual({ tone: "no", text: "No line above the text." })

    // Real Kitty 0.49.2 OSC 440 app-log line extracted verbatim into trace (no 7655 fence, no host paths)
    const osc440 = trace!.document.featureResults["extensions.osc440-audio"]
    expect(osc440?.logLine).toBe("[PARSE ERROR] Ignoring OSC 440 used for audio by mintty")
    const osc440Card = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc440-audio",
      featureName: "Audio bell (OSC 440)",
      shortSubjectName: "Kitty",
      assertionType: osc440?.assertionType,
      logLine: osc440?.logLine,
      exchange: { writes: osc440?.writes, queries: osc440?.queries, events: osc440?.events },
    })
    expect(osc440Card.steps).toEqual([
      { num: 1, code: "ESC ]440;bell.wav BEL", result: "fail", words: "Play audio bell (OSC 440)" },
    ])
    expect(osc440Card.received).toEqual({
      words: "Kitty doesn’t handle OSC 440",
      code: "Ignoring OSC 440 used for audio by mintty",
      fullCode: "[PARSE ERROR] Ignoring OSC 440 used for audio by mintty",
      differs: [13, 16],
      codeNote: "From Kitty’s own log",
    })
    expect(osc440Card.verdict).toEqual({ tone: "no", text: "Kitty doesn’t handle OSC 440." })
    expect(validateMeasuredCard(osc440Card, "real-kitty-osc440")).toEqual([])
    expect(
      extractAppLogLine(
        [
          {
            observed: JSON.stringify({
              reader: "report",
              detail: {
                phases: [
                  {
                    name: "target",
                    appended: "/nix/store/abc/bin/kitty\n[90.1] [PARSE ERROR] Unknown OSC escape code: 7655;nonce\n",
                  },
                ],
              },
            }),
          },
        ],
        "extensions.osc440-audio",
      ),
    ).toBeUndefined()

    const loaded = readCellTrace(trace!.document, {
      schemaVersion: kittyRun.schemaVersion,
      runId: kittyRun.runId,
      runSha256: kittyRun.sha256,
      featureId: "sgr.overline",
    })
    expect(loaded.cell.captures?.observed?.sha256).toBe(overline!.captures!.observed!.sha256)

    const tampered = structuredClone(trace!.document)
    tampered.featureResults["sgr.overline"]!.captures!.observed!.url = "/artifacts/raw.png"
    expect(() =>
      readCellTrace(tampered, {
        schemaVersion: kittyRun.schemaVersion,
        runId: kittyRun.runId,
        runSha256: kittyRun.sha256,
        featureId: "sgr.overline",
      }),
    ).toThrow("Trace document identity or structure does not match this result")
  })

  it("extracts captured textCells slice for real Terminal.app macOS text-cells frame", () => {
    const runPath = join(contentDir, "probes-apps", "terminal-app-2.15-macos-2438af903918065e2d4588cdfd3f7b72.json")
    const runRaw = readStoredRunText(runPath, contentDir)
    const parsedProbeHash = (JSON.parse(runRaw) as { probeHash: string }).probeHash
    const suitePath = join(contentDir, "suites", `${parsedProbeHash}.json`)
    const manifest = parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))
    const catalog = manifest.catalogIds!
    const run = parseRun(runPath, runRaw, catalog, new Map([[manifest.probeHash, manifest]]))
    const projection = projectResults([run], catalog, { currentProbeHash: manifest.probeHash, workingRuns: [run] }, [])
    const tappRun = Object.values(projection.versions).flat()[0]!
    tappRun.readTextArtifact = (ref: string) => readVerifiedArtifact(contentDir, ref, runPath, "text-snapshot")
    const trace = currentTrace(tappRun)
    const dec = trace?.document.featureResults["charsets.dec-line-drawing"]
    expect(dec?.captures?.textCells).toContain("┘┐┌└")
    expect(dec?.captures?.regionText).toBe("row 1, columns 1–7")
  })

  it("names a missing screenshot, and one whose bytes are not what its name says (hh#39162)", () => {
    const content = mkdtempSync(join(tmpdir(), "terminfo-artifacts-absent-"))
    try {
      const ref = `sha256:${"a".repeat(64)}`
      mkdirSync(join(content, "artifacts"))
      expect(() => readVerifiedArtifact(content, ref, "run.json")).toThrow(/missing screenshot artifact .*a{64}\.png/u)
      const lied = `${"b".repeat(64)}.png`
      writeFileSync(join(content, "artifacts", lied), Buffer.from("not-the-bytes-the-name-claims"))
      expect(() => readVerifiedArtifact(content, `sha256:${"b".repeat(64)}`, "run.json")).toThrow(/hashes to/)
    } finally {
      rmSync(content, { recursive: true, force: true })
    }
  })

  it("refuses forged or mismatched capture files in dist/api/v3/captures/", () => {
    const tmp = mkdtempSync(join(tmpdir(), "terminfo-cap-leak-"))
    try {
      const capDir = join(tmp, "api", "v3", "captures")
      mkdirSync(capDir, { recursive: true })
      const validPng = encodeRgbaPng(4, 4, Buffer.alloc(64, 128))
      const sha = createHash("sha256").update(validPng).digest("hex")
      writeFileSync(join(capDir, `${sha}.png`), validPng)
      writeFileSync(
        join(tmp, "api", "v3", "evidence-files.json"),
        JSON.stringify({ version: 1, files: [{ path: `api/v3/captures/${sha}.png`, sha256: sha }] }),
      )
      expect(scanDist(tmp)).toEqual([])

      writeFileSync(join(capDir, `${"0".repeat(64)}.png`), validPng)
      const violations = scanDist(tmp)
      expect(violations.some((v) => v.reason.includes("filename digest"))).toBe(true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("createArtifactReader does not retain the parent LoadedRun object", async () => {
    const { createArtifactReader } = await import("../docs/data/selected-results.ts")
    let weakRun: WeakRef<object>
    let reader: (ref: string) => Buffer
    {
      let run: { path: string; payload: Uint8Array } | null = {
        path: "probes-apps/example.json",
        payload: new Uint8Array(1024 * 1024),
      }
      weakRun = new WeakRef(run)
      reader = createArtifactReader(contentDir, run.path, "screenshot")
      run = null
    }
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") {
      for (let i = 0; i < 5 && weakRun.deref() !== undefined; i++) {
        Bun.gc(true)
        await Promise.resolve()
      }
      expect(weakRun.deref()).toBeUndefined()
    }
    expect(typeof reader).toBe("function")
  })
})

/**
 * #38757: operator review of the Ghostty 1.4.0 Linux result cards (2.7.4 preview). Every card here is built from the
 * real recorded run the preview selected for that context (measured 2026-11-25), through the same trace projection
 * the page uses, so a regression in the card rules shows up against the evidence the operator actually read.
 */
describe("card-explain #38757 — true send order, named SGR replies, context queries (real Ghostty 1.4.0 Linux run)", () => {
  const ghosttyRunFile = "ghostty-1.4.0-linux-ae8dfd2fdc04b5aae4ddbf220049a4c3.json"
  const ghosttyCells = (() => {
    let cached: ReturnType<typeof currentTrace> | undefined
    return () => {
      if (cached) return cached
      const runPath = join(contentDir, "probes-apps", ghosttyRunFile)
      const runRaw = readStoredRunText(runPath, contentDir)
      const parsedProbeHash = (JSON.parse(runRaw) as { probeHash: string }).probeHash
      const suitePath = join(contentDir, "suites", `${parsedProbeHash}.json`)
      const manifest = parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))
      const catalog = manifest.catalogIds!
      const run = parseRun(runPath, runRaw, catalog, new Map([[manifest.probeHash, manifest]]))
      const projection = projectResults(
        [run],
        catalog,
        { currentProbeHash: manifest.probeHash, workingRuns: [run] },
        [],
      )
      const ghostty = Object.values(projection.versions).flat()[0]!
      ghostty.readArtifact = (ref: string) => readVerifiedArtifact(contentDir, ref, runPath, "screenshot")
      cached = currentTrace(ghostty)
      expect(cached).toBeDefined()
      return cached
    }
  })()
  const ghosttyCard = (featureId: string, featureName: string) => {
    const cell = ghosttyCells()!.document.featureResults[featureId]
    expect(cell?.status).toBe("unsupported")
    return buildCardModel({
      status: "unsupported",
      featureId,
      featureName,
      shortSubjectName: "Ghostty",
      subjectKind: "term",
      assertionType: cell?.assertionType,
      traceEvidence: cell?.evidence,
      exchange: { writes: cell?.writes, queries: cell?.queries, events: cell?.events },
      captures: cell?.captures,
      hasExpectedPicture: Boolean(cell?.captures?.expected),
    })
  }

  // Finding 2: the recorded events are plain a, ESC =, KP_Add -> "+", ESC >, KP_Add -> "+". The restore went out
  // after the decisive key press, so the card must not show it before "Send test key press".
  it("keypad (DECKPAM): a mode restore after the decisive key press is teardown, never a grey setup row before it", () => {
    const events = ghosttyCells()!.document.featureResults["modes.application-keypad"]!.events!
    expect(events.map((e) => `${e.kind}:${e.sequence || e.match?.[0]}`)).toEqual([
      "query:a",
      "write:\x1b=",
      "query:+",
      "write:\x1b>",
      "query:+",
    ])
    const card = ghosttyCard("modes.application-keypad", "Application keypad (DECKPAM)")
    expect(card.steps).toEqual([
      { num: 1, code: "ESC =", setup: true, words: "Turn on application keypad" },
      { num: 2, code: "", result: "fail", words: "Send test key press" },
    ])
    expect(card.received).toMatchObject({ code: "+", words: "The + key still sends a plain +" })
    expect(card.expected?.code).toBe("ESC O k")
    expect(validateMeasuredCard(card, "ghostty-keypad", { assertionType: "input_bytes" })).toEqual([])
  })

  // Finding 3: DECRQSS 0;5 means "reset, then blink" — blink is on. The row is decided by the screen (no blink seen in
  // 16 samples), so the reply is context and the card names the screen check as the one that failed.
  it("blink (SGR 5): names the DECRQSS reply's SGR parameters and says the screen check failed", () => {
    expect(explainReplyCommand("\x1bP1$r0;5m\x1b\\").words).toBe("“Style: blink (after a reset)”")
    expect(explainReplyCommand("\x1bP1$r5m\x1b\\").words).toBe("“Style: blink”")
    expect(explainReplyCommand("\x1bP1$r1;4:3m\x1b\\").words).toBe("“Style: bold, curly underline”")
    expect(explainReplyCommand("\x1bP1$r0;38;5;196m\x1b\\").words).toBe("“Style: text color 196 (after a reset)”")
    expect(explainReplyCommand("\x1bP1$r0m\x1b\\").words).toBe("“Style: plain”")

    const card = ghosttyCard("sgr.blink", "Blink (SGR 5)")
    const all = JSON.stringify(card)
    expect(all).not.toContain("0;5m”")
    // #38777: the style read does not decide a screenshot row, so it is not a step beside the screen check.
    expect(card.steps).toEqual([{ num: 1, code: "ESC [ 5 m", result: "fail", words: "Turn on blink" }])
    expect(card.replyFamily).toBeUndefined()
    expect(card.expected).toEqual({ words: "The text blinks" })
    expect(card.received).toEqual(expect.objectContaining({ words: "The text doesn’t blink while we watch" }))
    expect(card.verdict).toEqual({ tone: "no", text: "The text doesn’t blink while we watch." })
    expect(validateMeasuredCard(card, "ghostty-blink", { featureId: "sgr.blink" })).toEqual([])
  })

  it("X10 mouse reports name the button and the cell", () => {
    expect(explainReplyCommand("\x1b[M ?+").words).toBe("mouse left press at 31;11")
    expect(explainReplyCommand("\x1b[M!?+").words).toBe("mouse middle press at 31;11")
    expect(explainReplyCommand('\x1b[M"?+').words).toBe("mouse right press at 31;11")
    expect(explainReplyCommand("\x1b[M#?+").words).toBe("mouse release at 31;11")
    expect(explainReplyCommand("\x1b[M`?+").words).toBe("mouse wheel up at 31;11")
    expect(explainReplyCommand("\x1b[M@?+").words).toBe("mouse moved with the left button held at 31;11")
    expect(splitRawCommands("\x1b[M ?+\x1b[M#?+", true).map((part) => part.raw)).toEqual(["\x1b[M ?+", "\x1b[M#?+"])
    expect(splitRawCommands("\x1b[M ?+", false).map((part) => part.raw)).toEqual(["\x1b[M", " ?+"])
  })

  // Finding 5: DECSSCLS. The probe (packages/probe-defs/src/modes.ts DECSSCLS_JUMP / DECSSCLS_SLOW) runs a jump-scroll
  // control with CSI 9 SP p, then the target at 9 lines per second with CSI 0 SP p; the DECRQM ?4 read only records
  // the smooth-scroll mode to restore. The write under test is never hidden and the context query is styled as context.
  it("DECSSCLS: lists the scroll-speed write under test, drops the mode-4 question, says what the frames show", () => {
    expect(formatControlBytes("\x1b[0 p")).toBe("ESC [ 0 SP p")
    const card = ghosttyCard("modes.decsscls", "DECSSCLS — set scroll speed")
    const codes = card.steps.map((s) => s.code)
    expect(codes).not.toContain("CR")
    expect(codes).not.toContain("LF")
    // #38777: the mode-4 question does not decide the screenshot row, so it is not shown.
    expect(card.steps.find((s) => s.code === "ESC [ ?4 $ p")).toBeUndefined()
    const underTest = card.steps.find((s) => s.code === "ESC [ 0 SP p")
    expect(underTest).toEqual(expect.objectContaining({ words: "Set scroll speed: 9 lines per second (DECSSCLS 0)" }))
    expect(underTest?.setup).toBeUndefined()
    expect(card.steps.find((s) => s.code === "ESC [ 9 SP p")).toMatchObject({
      words: "Set scroll speed: jump (DECSSCLS 9)",
    })
    expect(codes.indexOf("ESC [ 9 SP p")).toBeLessThan(codes.indexOf("ESC [ 0 SP p"))
    expect(card.replyFamily).toBeUndefined()
    // DECSSCLS is not a DEC mode: the ?4 read is context for the restore, and the screenshot row decides. The card
    // therefore speaks about the scroll the frames show, never about the terminal "knowing mode 4" (#45920 D12).
    expect(card.expected?.words).toBe("The scroll slows to the chosen speed")
    expect(card.received?.words).toBe("The scroll doesn’t slow to the chosen speed")
    expect(card.verdict).toEqual({ tone: "no", text: "The scroll doesn’t slow to the chosen speed." })
    expect(validateMeasuredCard(card, "ghostty-decsscls", { featureId: "modes.decsscls" })).toEqual([])
  })
})

it("explains an Untestable mode reply without grading the effect", () => {
  // Alacritty 0.17.0, run c2049b254fd8, answered mode 2004 and had no owned paste and input readback.
  const card = (reply: string) =>
    buildCardModel({
      status: "untestable",
      featureId: "modes.bracketed-paste",
      featureName: "Bracketed paste",
      subjectKind: "term",
      untestableCause: "no-readback-surface",
      exchange: { events: [{ kind: "query", sequence: "\x1b[?2004$p\x1b[c", match: [reply] }] },
    })
  for (const state of ["1", "2", "3", "4"]) {
    const observed = card(`\x1b[?2004;${state}$y`)
    expect(observed).toMatchObject({
      measured: false,
      closing: "The terminal recognized mode 2004. This run could not verify its effect.",
    })
    expect(validateUntestableCard(observed, `alacritty-bracketed-paste-state-${state}`)).toEqual([])
  }
  expect(card("\x1b[?2005;2$y").closing).not.toContain("recognized mode")
  expect(card("\x1b[?2004;0$y").closing).not.toContain("recognized mode")
})

/**
 * #38777: the all-states card sweep (seven card-builder patterns, 1,421 audited cards). Every card here is built from a
 * real recorded run in content/, through the page's own projection (parseRun → projectResults → currentTrace) and the
 * feature's features.json metadata, the way ResultEvidenceCell.vue builds it.
 */
describe("card-explain #38777 — command under test, deciding values, library state, true reasons (real recorded runs)", () => {
  const features = JSON.parse(readFileSync(join(contentDir, "features.json"), "utf8")) as Record<
    string,
    { name?: string; sequence?: string }
  >
  const traces = new Map<string, NonNullable<ReturnType<typeof currentTrace>>>()
  const traceOf = (runRel: string) => {
    const known = traces.get(runRel)
    if (known) return known
    const runPath = join(contentDir, runRel)
    // The newest runs keep their replies in files of their own; this reads both kinds.
    const runRaw = readStoredRunText(runPath, contentDir)
    const probeHash = (JSON.parse(runRaw) as { probeHash: string }).probeHash
    const suitePath = join(contentDir, "suites", `${probeHash}.json`)
    const manifest = parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))
    const catalog = manifest.catalogIds!
    const run = parseRun(runPath, runRaw, catalog, new Map([[manifest.probeHash, manifest]]))
    const projection = projectResults([run], catalog, { currentProbeHash: manifest.probeHash, workingRuns: [run] }, [])
    const version = Object.values(projection.versions).flat()[0]!
    version.readArtifact = (ref: string) => readVerifiedArtifact(contentDir, ref, runPath, "screenshot")
    const trace = currentTrace(version)
    expect(trace).toBeDefined()
    traces.set(runRel, trace!)
    return trace!
  }
  const cardFor = (
    runRel: string,
    featureId: string,
    subjectKind: "term" | "lib" | "mux" = "term",
    reason?: string,
  ) => {
    const cell = traceOf(runRel).document.featureResults[featureId]
    expect(cell).toBeDefined()
    const status = cell!.status as "supported" | "unsupported" | "untestable"
    return {
      cell: cell!,
      card: buildCardModel({
        status,
        featureId,
        featureName: features[featureId]?.name ?? featureId,
        shortSubjectName: "Test",
        subjectKind,
        assertionType: cell!.assertionType,
        reason,
        declaredSequence: features[featureId]?.sequence,
        untestableCause: cell!.untestableCause,
        traceEvidence: cell!.evidence,
        logLine: cell!.logLine,
        clipboardRead: cell!.clipboardRead,
        hasPicture: Boolean(cell!.captures?.observed || cell!.captures?.textCells),
        exchange: cell!,
        parserState: cell!.parserState,
        captures: cell!.captures,
        hasExpectedPicture: Boolean(cell!.captures?.expected),
      }),
    }
  }
  const ALACRITTY = "probes-apps/alacritty-0.17.0-linux-e6e3df432db03bf7c07ff1d769a27e89.json"

  // Pattern 1. xterm 411's sgr.reset run paints numbered calibration frames; SGR 0 is sent in a late frame. The card
  // used to narrow to the first frame window and show only ESC 7 / ESC 8.
  it("1: always shows the command under test (SGR 0), never only the first calibration frame", () => {
    const { card } = cardFor("probes-apps/xterm-411-linux-9905a004f5250013a413d73fb7e5011a.json", "sgr.reset")
    const reset = card.steps.find((s) => s.code === "ESC [ 0 m")
    expect(reset).toEqual(expect.objectContaining({ words: "Reset text style" }))
    expect(reset?.setup).toBeUndefined()
    expect(card.steps.map((s) => s.code)).not.toEqual(["ESC 7", "ESC 8"])
    expect(card.steps.every((s) => s === reset || s.setup)).toBe(true)
    expect(validateMeasuredCard(card, "xterm-sgr-reset", { featureId: "sgr.reset" })).toEqual([])
  })

  // Pattern 1, harness write. DECTCEM hide is written on its own, like the collector's scaffolding hide.
  it("1: a harness-shaped write that is the command under test (ESC [ ?25 l on cursor.hide) is shown, not grey", () => {
    const { card } = cardFor(
      "probes-apps/wezterm-0-unstable-2026-11-20-linux-186b73311b6bc9ab7ef95bad6b055ac1.json",
      "cursor.hide",
    )
    const hide = card.steps.findIndex((s) => s.code === "ESC [ ?25 l")
    expect(card.steps[hide]).toEqual({
      num: hide + 1,
      code: "ESC [ ?25 l",
      underTest: true,
      result: "pass",
      words: "Hide the cursor",
    })
    expect(card.steps.slice(0, hide).every((s) => s.setup)).toBe(true)
    expect(card.steps.length).toBeGreaterThan(6)
  })

  // Patterns 2 and 5. Alacritty 0.17 sgr.bg.256 is graded by the screen; the DECRQSS style read is context, and the
  // captured "expected" frame is SGR 48;5;67 painted a second time.
  it("2 + 5: screenshot row drops the style question; Expected names and pictures the requested color, not the repaint", () => {
    const { card, cell } = cardFor(ALACRITTY, "sgr.bg.256")
    expect(cell.captures?.expected?.sha256).toBe(cell.captures?.observed?.sha256)
    expect(card.steps.some((s) => /^Ask\b/.test(s.words))).toBe(false)
    expect(card.steps).toEqual([
      { num: 1, code: "ESC [ 3;3 H", setup: true, words: "Move to 3;3" },
      {
        num: 2,
        code: "ESC [ 48;5;67 m",
        underTest: true,
        result: "pass",
        words: "Set 256-color background and print text",
      },
    ])
    expect(card.replyFamily).toBeUndefined()
    expect(card.expected).toEqual({ words: "The background has a color of its own, not the default or gray" })
    expect(card.expectedPicture).toMatchObject({ style: { background: "#5f87af" } })
    expect(card.received?.words).toBe("The background has a color of its own, not the default or gray")
    expect(validateMeasuredCard(card, "alacritty-bg256", { featureId: "sgr.bg.256" })).toEqual([])
  })

  // Pattern 3. vterm.js 0.10.1 DECERA stores a before/after grid; libvterm-family kitty 0.51.1 reports OSC 633 unhandled.
  it("3: library cards show the stored state value, or the library's own unhandled report", () => {
    const decera = cardFor(
      "probes-libs/vterm-0.10.1-linux-a83eee05-fe66-4ab9-913d-d08d16a74bc8.json",
      "editing.decera",
      "lib",
    ).card
    expect(decera.received).toEqual({
      ownSentence: true,
      words: "Only the letters beside the area stay",
      value: "Before “aaaaaZ”, after “     Z”",
    })
    const osc633 = cardFor(
      "probes-libs/kitty-0.51.1-linux-cfb43019-776e-4ce6-b17c-99c8fc10b109.json",
      "extensions.osc-633-vscode",
      "lib",
    ).card
    expect(osc633.received).toEqual(expect.objectContaining({ words: "The library doesn’t handle OSC 633" }))
    // The call log (#38788) also shows the control fed first: a handled OSC 2 that the unhandled report must not list.
    expect(osc633.steps).toEqual([
      {
        num: 1,
        code: "ESC ]2;terminfo-unhandled-report-co… BEL",
        fullCode: "ESC ]2;terminfo-unhandled-report-control BEL",
        setup: true,
        words: "Set window title",
      },
      { num: 2, code: "ESC ]633;A BEL", result: "fail", underTest: true, words: "Mark the start of the prompt" },
    ])
    for (const card of [decera, osc633]) {
      expect(JSON.stringify(card)).not.toContain("State recorded in parser buffer")
      expect(JSON.stringify(card)).not.toContain("no bytes")
    }
  })

  // Pattern 4. Ghostty 1.4.0 Linux CPL: 6;10, CSI 2 F, read. The deciding read is 4;1.
  it("4: Expected prints the deciding cursor position, and Received is the read that decides it", () => {
    const { card } = cardFor("probes-apps/ghostty-1.4.0-linux-ae8dfd2fdc04b5aae4ddbf220049a4c3.json", "cursor.cpl")
    expect(card.expected).toEqual({ code: "ESC [ 4;1 R", words: "The cursor is in row 4, column 1" })
    expect(card.received).toEqual(expect.objectContaining({ code: "ESC [ 4;1 R", cursor: { row: 4, column: 1 } }))
    expect(card.steps.find((s) => s.code === "ESC [ 2 F")?.setup).toBeUndefined()
    expect(card.steps.filter((s) => s.code === "ESC [ 6 n").map((s) => s.words)).toEqual([
      "Ask where the cursor is → “At 1;1”",
      "Ask where the cursor is → “At 6;10”",
      "Ask where the cursor is",
    ])
    expect(JSON.stringify(card)).not.toContain("<row>")
    expect(validateMeasuredCard(card, "ghostty-cpl", { featureId: "cursor.cpl" })).toEqual([])
  })

  // #38818. A width probe is decided by a move, not a fixed cell: xterm 411 fails VS16 and the ZWJ grapheme sample.
  // Expected used to print the reply format ESC [ <row>;<col> R with "Expected cursor position".
  // It's judged at the answer right after the character (1;3), not after the letter that follows it.
  it("#38818: a relative cursor check prints the place the deciding move leads to as Expected", () => {
    const XTERM = "probes-apps/xterm-411-linux-9905a004f5250013a413d73fb7e5011a.json"
    for (const featureId of ["text.wide.emoji-vs16", "unicode.grapheme-cursor"]) {
      const { card } = cardFor(XTERM, featureId)
      expect(card.expected).toEqual({
        code: "ESC [ 1;3 R",
        words: "The emoji is two columns wide",
      })
      expect(JSON.stringify(card.expected)).not.toContain("<row>")
    }
    const wrap = cardFor(
      "probes-apps/warp-v0.2026.10.14.08.27.stable_01-macos-e7aee4ffac1c955b40efd2dd84b34f25.json",
      "cursor.reverse-wrap",
    ).card
    // E5 (@cpo/term, repairs-1225-3): the Expected is the width this run wrote to, not Kitty's example.
    expect(wrap.expected).toEqual({
      code: "ESC [ 1;123 R",
      words: "The cursor is at the end of the row above",
    })
  })

  // The two shapes, on the card model itself: a fail after the mode is reset (held read in row 1) and one with the
  // mode set (held read at 2;1). The Dec 24 runs that store the control read are newer than this base's run parser,
  // so the rule is pinned here and read live on the page.
  it("#45920 A1: the held read picks the sentence, and a run without one changes nothing", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The cursor isn’t at the end of the row above.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The cursor isn’t at the end of the row above." },
      expected: {
        code: "ESC [ 1;61 R",
        codeNote: "For example, from Kitty",
        words: "The cursor is at the end of the row above",
      },
      received: { code: "ESC [ 1;80 R", words: "The cursor isn’t at the end of the row above" },
    }
    const goesBack = reverseWrapNamesItsFailure(
      fail,
      "cursor.reverse-wrap",
      JSON.stringify({
        measured: [
          { step: "reverted", report: { row: 1, col: 80 } },
          { step: "held", report: { row: 1, col: 80 } },
        ],
      }),
    )
    expect(goesBack.expected).toEqual({
      code: "ESC [ 2;1 R",
      words: "With reverse wrap off, the cursor stays at the start of the row",
    })
    expect(goesBack.received).toEqual(
      expect.objectContaining({
        code: "ESC [ 1;80 R",
        words: "The cursor went back to the row above, although reverse wrap is off",
      }),
    )
    expect(goesBack.closing).toBe("The cursor went back to the row above, although reverse wrap is off.")
    // A backspace that never goes back keeps today's sentence, and so does a run too old to store the control read.
    const neverBack = JSON.stringify({
      measured: [
        { step: "reverted", report: { row: 2, col: 1 } },
        { step: "held", report: { row: 2, col: 1 } },
      ],
    })
    expect(reverseWrapNamesItsFailure(fail, "cursor.reverse-wrap", neverBack)).toBe(fail)
    expect(
      reverseWrapNamesItsFailure(
        fail,
        "cursor.reverse-wrap",
        JSON.stringify({ measured: [{ step: "reverted", report: { row: 2, col: 1 } }] }),
      ),
    ).toBe(fail)
    // Another feature, a pass, and no stored steps are all left alone.
    expect(reverseWrapNamesItsFailure(fail, "text.wrap", neverBack)).toBe(fail)
    const pass = { ...fail, verdict: { tone: "ok" as const, text: "x" } }
    expect(reverseWrapNamesItsFailure(pass, "cursor.reverse-wrap", neverBack)).toBe(pass)
  })

  // D1 (@cpo/term, repairs-1225-2 part D, 25 Dec): altscreen-1048 asks where the cursor is three times, and the run
  // stores all three answers — so "the terminal doesn't answer" was wrong on a card whose run answered twice more.
  it("#45920 D1: the save/restore cursor card says where the cursor went, from the run's own reads", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The terminal doesn’t answer.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The terminal doesn’t answer." },
      expected: { code: "ESC [ 5;10 R", words: "The terminal answers with the cursor position" },
      received: { words: "The terminal doesn’t answer" },
    }
    const replies = [
      { kind: "query", match: ["\u001b[5;10R", "5", "10"] },
      { kind: "query", match: ["\u001b[15;20R", "15", "20"] },
      { kind: "query", match: ["\u001b[15;20R", "15", "20"] },
    ]
    const read = cursorRestoreNamesItsFailure(fail, "modes.altscreen-1048", undefined, replies)
    expect(read.expected?.words).toBe("The cursor is back at row 5, column 10")
    expect(read.received?.words).toBe("The cursor stayed at row 15, column 20")
    expect(read.closing).toBe("The cursor stayed at row 15, column 20.")
    // E1 (@cpo/term, repairs-1225-3): the run answered the last question, so the Actual strip shows that reply's own
    // bytes — the card said "No answer" over a stored answer.
    expect(read.received?.code).toBe("ESC [ 15;20 R")
    expect(read.received?.silent).toBeUndefined()
    // The sentence names the place, so rule 19's gray line goes rather than say it twice.
    const noted = {
      ...fail,
      received: {
        words: "The terminal doesn’t answer",
        code: "ESC [ 15;20 R",
        codeNote: "Cursor in row 15, column 20",
      },
    }
    expect(cursorRestoreNamesItsFailure(noted, "modes.altscreen-1048", undefined, replies).received).toEqual({
      code: "ESC [ 15;20 R",
      words: "The cursor stayed at row 15, column 20",
    })
    // A library run stores the same three reads as its own state object.
    const stored = cursorRestoreNamesItsFailure(
      fail,
      "modes.altscreen-1048",
      JSON.stringify({ before: { row: 4, col: 9 }, displaced: { row: 14, col: 19 }, after: { row: 14, col: 19 } }),
      undefined,
      "lib",
    )
    // H1 (repairs-1225-4): the state counts from 0, the card's own commands (5;10 and 15;20) from 1.
    expect(stored.expected?.words).toBe("The cursor is back at row 5, column 10")
    expect(stored.received?.words).toBe("The cursor stayed at row 15, column 20")
    // A run where the cursor did come back is a Supported card and keeps every word it has.
    expect(
      cursorRestoreNamesItsFailure(
        fail,
        "modes.altscreen-1048",
        JSON.stringify({ before: { row: 5, col: 10 }, after: { row: 5, col: 10 } }),
      ),
    ).toBe(fail)
    // Another feature's card, and a run that stored one reply only, are left alone.
    expect(cursorRestoreNamesItsFailure(fail, "modes.altscreen-47", undefined, replies)).toBe(fail)
    expect(cursorRestoreNamesItsFailure(fail, "modes.altscreen-1048", undefined, replies.slice(0, 1))).toBe(fail)
  })

  // E2 (@cpo/term, repairs-1225-3): the left/right-margin run draws the row three times and judged the guarded
  // print, so a red card pointed at the mode step or the control print instead of the text under the margins.
  it("#45920 E2: the left/right-margin mark stands on the text printed after the margins are set", () => {
    const steps = [
      { num: 1, code: "ESC [ ?69 h", words: "Turn on left/right margins", underTest: true, result: "fail" as const },
      { num: 2, code: "ESC [ ?7 h", words: "Turn on auto-wrap" },
      { num: 3, code: "ABCDE", words: "Print text" },
      { num: 4, code: "ESC [ ?69 h", words: "Turn on left/right margins", underTest: true },
      { num: 5, code: "ESC [ 3;6 s", words: "Set left and right margins: columns 3–6", underTest: true },
      { num: 6, code: "ESC [ 1;3 H", words: "Move to 1;3" },
      { num: 7, code: "ABCDE", words: "Print text" },
      { num: 8, code: "ESC [ ?69 l", words: "Turn off left/right margins" },
    ]
    const card = {
      measured: true,
      steps,
      readouts: [],
      closing: "The text doesn’t wrap at the right margin.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The text doesn’t wrap at the right margin." },
      expected: { words: "The text wraps at the right margin" },
      received: { words: "The text doesn’t wrap at the right margin" },
    }
    const moved = marginPrintCarriesTheMark(card, "modes.left-right-margin")
    expect(moved.steps[6]).toEqual({ num: 7, code: "ABCDE", words: "Print text", underTest: true, result: "fail" })
    expect(moved.steps[0]!.result).toBeUndefined()
    expect(moved.steps.filter((step) => step.result !== undefined)).toHaveLength(1)
    // Another feature, and a card with no marked step, are left alone.
    expect(marginPrintCarriesTheMark(card, "modes.autowrap")).toBe(card)
    const unmarked = { ...card, steps: steps.map(({ result: _result, ...row }) => row) }
    expect(marginPrintCarriesTheMark(unmarked, "modes.left-right-margin")).toBe(unmarked)
  })

  // E7 (@cpo/term, repairs-1225-3): the mouse cards printed an example's coordinates, and a run whose click was never
  // reported drew our own test key back instead of saying so.
  it("#45920 E7: a mouse card names the click its own run made, and says when none was reported", () => {
    const urxvt = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The click comes in another format.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The click comes in another format." },
      expected: {
        code: "ESC [ 32;31;13 M",
        codeNote: "For example, from Kitty",
        words: "The click comes in urxvt’s format",
      },
      received: { code: "ESC [ M SP M /", words: "The click comes in another format" },
    }
    const own = mouseClickNamesItsOwnClick(
      urxvt,
      "input.urxvt-mouse",
      JSON.stringify({ mode: "1015", control: "\u001b[<0;45;15M", report: "\u001b[M M/" }),
    )
    expect(own.expected).toEqual({ code: "ESC [ 32;45;15 M", words: "The click comes in urxvt’s format" })
    // The run proved a report came, so the Actual keeps its own bytes and its own sentence.
    expect(own.received).toEqual(urxvt.received)
    // A click the run saw no report for says so, and shows no bytes at all.
    const silent = mouseClickNamesItsOwnClick(
      { ...urxvt, expected: { ...urxvt.expected, code: "ESC [<0;31;11M" }, received: { code: "a", words: "x" } },
      "input.kitty-click-events",
      JSON.stringify({
        marker: "OSC 133;A;click_events=1",
        control: "\u001b[<0;5;3M",
        pointer: { x: 5, y: 3 },
        report: null,
      }),
    )
    expect(silent.received).toEqual({
      words: "The click isn’t reported",
      codeMuted: "nothing",
      nothingArrived: true,
      notReported: true,
    })
    expect(silent.expected?.code).toBe("ESC [<0;5;3M")
    // X10's form is the three bytes after CSI M, from the same click. The button is a space, and it has to be seen.
    const x10 = mouseClickNamesItsOwnClick(
      {
        ...urxvt,
        expected: {
          code: "ESC [ M SP ? +",
          codeNote: "For example, from Ghostty",
          words: "The click comes in the old X10 format",
        },
      },
      "input.x10-mouse",
      JSON.stringify({ mode: "9", control: "\u001b[<0;45;15M", report: null }),
    )
    expect(x10.expected?.code).toBe("ESC [ M SP M /")
    expect(formatControlBytes("\x1b[M ?+")).toBe("ESC [ M SP ? +")
    // The same two letters delete lines when anything else follows.
    expect(formatControlBytes("\x1b[MAB")).toBe("ESC [ M AB")
    // No stored assertion, another feature, and a card whose Expected is not an example are left alone.
    expect(mouseClickNamesItsOwnClick(urxvt, "input.urxvt-mouse", undefined)).toBe(urxvt)
    expect(mouseClickNamesItsOwnClick(urxvt, "input.pixel-mouse", "{}")).toBe(urxvt)
    const settled = { ...urxvt, expected: { code: "ESC [ 32;45;15 M", words: "The click comes in urxvt’s format" } }
    expect(
      mouseClickNamesItsOwnClick(settled, "input.urxvt-mouse", JSON.stringify({ control: "\u001b[<0;45;15M" })),
    ).toBe(settled)
  })

  // E5 (@cpo/term, repairs-1225-3): a reverse-wrap card whose run stored no width printed Kitty's reply and called it
  // an example, while the run's own reason names the column it measured. The Expected is that column now.
  it("#45920 E5: the reverse-wrap Expected is the run's own width, not an example from Kitty", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The cursor isn’t at the end of the row above.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The cursor isn’t at the end of the row above." },
      expected: {
        code: "ESC [ 1;61 R",
        codeNote: "For example, from Kitty",
        words: "The cursor is at the end of the row above",
      },
      received: { code: "ESC [ 2;1 R", words: "The cursor isn’t at the end of the row above" },
    }
    // The probe writes "A".repeat(cols) + "B": 81 printable characters is an 80-column run.
    const events = [
      { kind: "write", sequence: "\u001b[?45h" },
      { kind: "write", sequence: "\u001b[H" },
      { kind: "write", sequence: "A".repeat(80) + "B" },
      { kind: "query", sequence: "\u001b[6n", match: ["\u001b[2;2R", "2", "2"] },
    ]
    const own = reverseWrapNamesItsWidth(fail, "cursor.reverse-wrap", { events } as never)
    expect(own.expected).toEqual({ code: "ESC [ 1;80 R", words: "The cursor is at the end of the row above" })
    // A 133-column run names its own last column, not the 61 of the example.
    const wide = reverseWrapNamesItsWidth(fail, "cursor.reverse-wrap", {
      events: [{ kind: "write", sequence: "A".repeat(133) + "B" }],
    } as never)
    expect(wide.expected?.code).toBe("ESC [ 1;133 R")
    // The held-control card already names the row it must stay in, so the write never replaces that sentence.
    const held = {
      ...fail,
      expected: { code: "ESC [ 2;1 R", words: "With reverse wrap off, the cursor stays at the start of the row" },
    }
    expect(reverseWrapNamesItsWidth(held, "cursor.reverse-wrap", { events } as never)).toBe(held)
    // No events, a short write, and another feature are all left alone.
    expect(reverseWrapNamesItsWidth(fail, "cursor.reverse-wrap", undefined)).toBe(fail)
    expect(
      reverseWrapNamesItsWidth(fail, "cursor.reverse-wrap", { events: [{ kind: "write", sequence: "AB" }] } as never),
    ).toBe(fail)
    expect(reverseWrapNamesItsWidth(fail, "text.wrap", { events } as never)).toBe(fail)
  })

  // E6 (@cpo/term, repairs-1225-3): a mode question answered "permanently reset" (or "unknown mode") says the
  // terminal cannot turn it on, and the card printed the passing reply beside an Expected that claimed it "is on".
  it("#45920 E6: a mode the terminal says it cannot turn on gets an Expected that says so, and no code line", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "X10 mouse reporting (mode 9) is always off.",
      truncated: false,
      verdict: { tone: "no" as const, text: "X10 mouse reporting (mode 9) is always off." },
      expected: { code: "ESC [ ?9;1 $ y", words: "X10 mouse reporting (mode 9) is on" },
      received: {
        code: "ESC [ ?9;4 $ y",
        codeNote: "4 = always off",
        words: "X10 mouse reporting (mode 9) is always off",
        modeValue: "4",
      },
    }
    const read = modeQuestionSaysWhatItNeeded(fail, "input.x10-mouse")
    expect(read.expected).toEqual({ words: "The mode can be turned on", codeNote: "1 = on" })
    // The Actual keeps its own reply and its meaning.
    expect(read.received).toEqual(fail.received)
    // An unknown mode answers the same way, and so does the pixel mouse, whose sentence named pixels the run never read.
    const unknown = {
      ...fail,
      expected: { code: "ESC [ ?2031;1 $ y", words: "The terminal knows color scheme reporting (mode 2031)" },
      received: {
        code: "ESC [ ?2031;0 $ y",
        codeNote: "0 = unknown mode",
        words: "The terminal doesn’t know it",
        modeValue: "0",
      },
    }
    expect(modeQuestionSaysWhatItNeeded(unknown, "modes.color-scheme-reporting").expected).toEqual({
      words: "The mode can be turned on",
      codeNote: "1 = on",
    })
    // A card whose run stored no mode value, a passing card, and another feature keep the rows they have.
    const noValue = { ...fail, received: { words: "No reply" } }
    expect(modeQuestionSaysWhatItNeeded(noValue, "input.x10-mouse")).toBe(noValue)
    const pass = { ...fail, verdict: { tone: "ok" as const, text: "x" } }
    expect(modeQuestionSaysWhatItNeeded(pass, "input.x10-mouse")).toBe(pass)
    expect(modeQuestionSaysWhatItNeeded(fail, "modes.autowrap")).toBe(fail)
  })

  // E4 (@cpo/term, repairs-1225-3): the transmit card showed the reply to an image the run never sent (i=1;OK) beside a
  // question that asked whether the terminal takes images (i=31). The Expected keeps its sentence and loses that code.
  it("#45920 E4: the kitty image query's Expected loses the reply to an image the run never sent", () => {
    const fail = {
      measured: true,
      steps: [
        {
          num: 1,
          code: "ESC _G i=31,s=1,v=1,a=q,t=d,f=24;AAAA ESC \\",
          words: "Ask whether the terminal takes images",
          underTest: true,
          result: "fail" as const,
        },
        { num: 2, code: "ESC [ c", words: "Check that the terminal is listening" },
      ],
      readouts: [],
      closing: "The terminal doesn’t answer.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The terminal doesn’t answer." },
      expected: { code: "ESC _Gi=1;OK ESC \\", words: "The terminal answers that the image arrived" },
      received: { codeMuted: "nothing" as const, words: "No reply" },
    }
    const read = imageQueryExpectedHasNoReplyCode(fail, "extensions.kitty-graphics.transmit")
    expect(read.expected).toEqual({
      words: "The terminal answers that the image arrived",
      code: "ESC _Gi=31;OK ESC \\",
    })
    // A run that sent the image itself keeps the Expected that names its reply, and another feature is left alone.
    const sent = {
      ...fail,
      steps: [
        {
          num: 1,
          code: "ESC _G i=1,s=1,v=1,a=t,f=24;AAAA ESC \\",
          words: "Send a small test image",
          result: "fail" as const,
        },
      ],
    }
    expect(imageQueryExpectedHasNoReplyCode(sent, "extensions.kitty-graphics.transmit")).toBe(sent)
    expect(imageQueryExpectedHasNoReplyCode(fail, "extensions.kitty-graphics.display")).toBe(fail)
  })

  // D2 (@cpo/term, repairs-1225-2 part D, 25 Dec): conhost's VS16 card said "the emoji is three columns wide", which
  // reads as the glyph's own width, while the run measured the character alone at two and the pair at three.
  it("#45920 D2: the VS16 card says the selector took a column, from the run's own two samples", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The emoji is three columns wide.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The emoji is three columns wide." },
      expected: { code: "ESC [ 1;4 R", words: "The emoji is two columns wide" },
      received: { code: "ESC [ 1;5 R", words: "The emoji is three columns wide" },
    }
    const write = (payload: string) => ({ kind: "write", sequence: `\u001b[1;1H${payload}` })
    const reply = (column: number) => ({ kind: "query", sequence: "\u001b[6n", match: [`\u001b[1;${String(column)}R`] })
    const events = [
      write("A"),
      reply(2),
      write("☺\ufe0f"),
      reply(3),
      write("\u4e16"),
      reply(3),
      write("\u4e16\ufe0f"),
      reply(4),
    ]
    const read = variationSelectorNamesItsFailure(fail, "text.wide.emoji-vs16", events)
    expect(read.expected?.words).toBe("The emoji selector adds no column after \u4e16")
    expect(read.received?.words).toBe("The emoji selector after \u4e16 takes a column of its own")
    expect(read.closing).toBe("The emoji selector after \u4e16 takes a column of its own.")
    // A run that measured only the narrow smiley pair, or no pair at all, keeps the words it has.
    expect(variationSelectorNamesItsFailure(fail, "text.wide.emoji-vs16", events.slice(0, 4))).toBe(fail)
    expect(variationSelectorNamesItsFailure(fail, "text.wide.emoji-vs16", [write("A"), reply(2)])).toBe(fail)
    // Another feature's card is never touched.
    expect(variationSelectorNamesItsFailure(fail, "text.wide.emoji-zwj", events)).toBe(fail)
  })

  // D6 (@cpo/term, repairs-1225-2 part D, 25 Dec): the four tmux and screen rows that said "doesn't answer" where the
  // outer terminal's own log shows the query never arrived — with the title change sent after it as the same-run control.
  it("#45920 D6: a multiplexer that never passed the query on says so, and only on the run's own proof", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The multiplexer doesn’t answer.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The multiplexer doesn’t answer." },
      expected: { words: "The multiplexer answers with the locale" },
      received: { words: "The multiplexer doesn’t answer" },
    }
    const proof = [
      "Read the log of the terminal around the multiplexer to see which commands it got.",
      "The OSC 701 locale query did not reach it, but the title change sent after it did.",
    ]
    const read = muxForwardingNamesItsFailure(fail, "extensions.osc701-locale", proof, "mux")
    expect(read.received?.words).toBe("The multiplexer doesn’t pass the command on")
    expect(read.closing).toBe("The multiplexer doesn’t pass the command on.")
    // An app's card, a log with no control, and a log about something else are all left alone. The sentence follows the
    // proof, not a list of feature ids, so any multiplexer row that stored this pairing gets it.
    expect(muxForwardingNamesItsFailure(fail, "extensions.osc701-locale", proof, "app")).toBe(fail)
    expect(muxForwardingNamesItsFailure(fail, "extensions.osc701-locale", proof.slice(0, 1), "mux")).toBe(fail)
    expect(
      muxForwardingNamesItsFailure(
        fail,
        "extensions.osc701-locale",
        [
          "Read the log of the terminal around the multiplexer to see which commands it got.",
          "The title change arrived.",
        ],
        "mux",
      ),
    ).toBe(fail)
  })

  // D12 (@cpo/term, repairs-1225-2 part D, 25 Dec): six terminals' OSC 99 cards said "doesn't answer with its
  // notification support" — the negation of the test's own question — while the run had sent a notification and
  // measured that none reached the desktop. The card now says what the run measured, as the other notification rows do.
  it("#45920 D12: a notification the run watched for and never saw says so, not that the terminal can't answer", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The multiplexer doesn’t answer with its notification support.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The multiplexer doesn’t answer with its notification support." },
      expected: { words: "The multiplexer answers with its notification support", code: "ESC ]99;" },
      received: { words: "The multiplexer doesn’t answer with its notification support" },
    }
    const proof = [
      'Sent a desktop notification with the text "terminfo-notify-f35d03dd-00ce-48f9-bbec-2d1a5ca66d94". No notification with that text reached the desktop within 1000 ms.',
    ]
    const read = notificationNamesItsDelivery(fail, "notification", proof)
    expect(read.received?.words).toBe("No notification arrives within one second")
    expect(read.closing).toBe("No notification arrives within one second.")
    // Both sides speak of the notification: "answers with its support" is another question than the one that failed.
    expect(read.expected).toEqual({ words: "A notification arrives" })
    // The mark stands on the notification that was sent, not on the question before it.
    const asked = { num: 1, code: "ESC ]99;i=a:p=?; ESC \\", words: "Ask", underTest: true, result: "fail" as const }
    const sent = { num: 2, code: "ESC ]99;;text ESC \\", words: "Send" }
    const both = notificationNamesItsDelivery({ ...fail, steps: [asked, sent] }, "notification", proof)
    expect(both.steps.map((step) => step.result)).toEqual([undefined, "fail"])
    // A run that stored a reply, a card of another assertion family, and a reason about something else are left alone.
    expect(notificationNamesItsDelivery(fail, "query_reply", proof)).toBe(fail)
    expect(notificationNamesItsDelivery(fail, "notification", [])).toBe(fail)
    expect(
      notificationNamesItsDelivery(fail, "notification", [
        "Sent a desktop notification. It reached the desktop in 40 ms.",
      ]),
    ).toBe(fail)
  })

  // G1-G6, G8 (repairs-1225-3): these sentences stood in the shared table and so reached runs that show the opposite.
  it.each([
    [
      "sgr.underline-color-reset",
      "term",
      "The line loses the set color, but doesn’t get the text’s color",
      "Those cells changed, but not to the expected result.",
      "Those cells did not change.",
    ],
    [
      "erase.selective",
      "mux",
      "The protected text is erased too",
      "Those cells are all empty, so the protected text was erased too.",
      "Those cells did not change.",
    ],
    [
      "erase.selective",
      "lib",
      "The protected text is erased too",
      '{"after":[["","","","","",""]]}',
      '{"after":[["P","A","B","C","D","E"]]}',
    ],
    [
      "extensions.osc720-scroll-up",
      "lib",
      "The library keeps no scroll history",
      '{"hostHistory":{"available":false,"reason":"r"}}',
      '{"before":{"screenLines":24,"totalLines":31}}',
    ],
    [
      "scrollback.viewport-hold-output",
      "lib",
      "The library keeps no scroll history",
      '{"hostHistory":{"available":false,"reason":"r"}}',
      '{"hostHistory":{"available":true}}',
    ],
    [
      "modes.alt-screen.enter",
      "mux",
      "The original screen isn’t back",
      "failed: modes.alt-screen.enter (primary-marker-restored, expected change)",
      "failed: modes.alt-screen.enter: actual alternate marker ALTONLY differs",
    ],
    [
      "device.decrpm",
      "lib",
      "The library doesn’t answer",
      "mode 7: DA1 answered at +0ms; no reply through the 250 ms window",
      "mode 7: not recognized (Ps 0)",
    ],
  ])("%s (%s) says “%s” only when the run stored it", (test, kind, said, own, other) => {
    const card = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The test’s own words.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The test’s own words." },
      expected: { words: "What the test expects" },
      received: { words: "The test’s own words" },
    }
    expect(runSentence(card, test, kind, own).received?.words).toBe(said)
    expect(runSentence(card, test, kind, other)).toBe(card)
    expect(runSentence(card, "text.wide.cjk", kind, own)).toBe(card)
  })

  // H12-H20 (repairs-1225-4): an Expected or a mark that only some runs of a test support, on the words those runs stored.
  it.each([
    [
      "device.decrpm",
      "mux",
      "None of the 2 queries got a reply.",
      "The terminal sent back ESC [ ?7;0 $ y.",
      { expected: "The multiplexer answers with the state of mode 7 or mode 2026", step: 0 },
    ],
    [
      "extensions.kitty-keyboard.report-events",
      "term",
      '{"flags":3,"key":"ctrl+i","control":"a","report":"\\u001b[105;5u"}',
      '{"flags":0,"key":"ctrl+i","control":"a","report":"\\u001b[105;5u"}',
      { expected: "The key press and its release both arrive" },
    ],
    [
      "extensions.kitty-keyboard.report-text",
      "term",
      '{"flags":25,"key":"a","control":"a","report":"a"}',
      '{"flags":9,"key":"a","control":"a","report":"a"}',
      { expected: "The letter “a” arrives together with its text" },
    ],
    [
      "editing.decrqcra",
      "term",
      "4 replies: ESC P1!~0000 ESC \\, ESC [ ?61 c, ESC P1!~0000 ESC \\.",
      "4 replies: ESC P1!~014F ESC \\, ESC [ ?61 c, ESC P1!~0152 ESC \\.",
      { received: "The checksum stays the same", step: 1 },
    ],
    [
      "extensions.osc5522-clipboard",
      "lib",
      '{"target":{"kind":"osc","code":"5522"}}',
      '{"target":{"kind":"csi","code":"?$5522p"}}',
      { received: "The library doesn’t handle OSC 5522", step: 2 },
    ],
    [
      "extensions.osc133-b",
      "lib",
      '{"before":[{"startCol":0}],"first":[{"startCol":0}],"second":[]}',
      '{"before":[{"startCol":0}],"first":[{"startCol":0},{"startCol":2}],"second":[]}',
      { received: "The library doesn’t store the mark" },
    ],
  ] as const)("%s (%s) reads its own run for Expected, Actual and the mark", (test, kind, own, other, want) => {
    const steps = [
      { num: 1, code: "ESC [ ?7 $ p", words: "Ask: do you know mode 7?" },
      { num: 2, code: "ESC [ 1;1;1;1;1;5 * y", words: "Ask for the rectangle’s checksum" },
      { num: 3, code: "ESC ]5522;type=write;dGVy BEL", words: "Write to the clipboard" },
      {
        num: 4,
        code: "ESC [ ?2026 $ p",
        words: "Ask: do you know mode 2026?",
        underTest: true,
        result: "fail" as const,
      },
    ]
    const card = {
      measured: true,
      steps,
      readouts: [],
      closing: "The test’s own words.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The test’s own words." },
      expected: { words: "What the test expects" },
      received: { words: "The test’s own words" },
    }
    const said = runSentence(card, test, kind, own)
    if ("expected" in want) expect(said.expected?.words).toBe(want.expected)
    if ("received" in want) expect(said.received?.words).toBe(want.received)
    const marked = said.steps.findIndex((step) => step.result === "fail")
    expect(marked).toBe("step" in want ? want.step : 3)
    expect(said.steps.filter((step) => step.result === "fail")).toHaveLength(1)
    expect(runSentence(card, test, kind, other)).toBe(card)
  })

  it("a passed card names what its own code shows: the key that arrived, or the mode that answered", () => {
    const passed = (code: string) => {
      const words = "The terminal answers that mode 7 is on"
      return {
        measured: true,
        steps: [],
        readouts: [],
        closing: `${words}.`,
        truncated: false,
        verdict: { tone: "ok" as const, text: `${words}.` },
        expected: { words, code },
        received: { words, code },
      }
    }
    const text = "extensions.kitty-keyboard.report-text"
    const key = kittyKeyArrived(passed("ESC [ 97;;97 u"), text)
    expect([key.expected?.words, key.received?.words]).toEqual(
      Array(2).fill("The letter “a” arrives together with its text"),
    )
    // The main test too: 16 cards said "The terminal answers …" above a key press.
    const ctrlI = kittyKeyArrived(passed("ESC [ 105;5 u"), "extensions.kitty-keyboard")
    expect(ctrlI.received?.words).toBe("Ctrl+I arrives as its own code, not as a tab")
    // Flag 1 is shown with Escape since Dec 30, because Ghostty sends that code for Ctrl+I without any command.
    const escape = kittyKeyArrived(passed("ESC [ 27 u"), "extensions.kitty-keyboard.disambiguate")
    expect(escape.received?.words).toBe("Escape arrives as its own code, not as a single byte")
    const flags = passed("ESC [ ?25 u")
    expect(kittyKeyArrived(flags, "extensions.kitty-keyboard")).toBe(flags)
    expect(kittyKeyArrived(flags, text)).toBe(flags)
    const other = modeStateNamesItsMode(passed("ESC [ ?2026;2 $ y"), "device.decrpm")
    expect([other.expected?.words, other.received?.words]).toEqual(
      Array(2).fill("The terminal answers with the state of mode 2026"),
    )
    const seven = passed("ESC [ ?7;1 $ y")
    expect(modeStateNamesItsMode(seven, "device.decrpm")).toBe(seven)
  })

  // H1-H11 (repairs-1225-4): what the first screen, the click and the reports did in the run that is on the card.
  it.each([
    [
      "modes.altscreen-1047",
      "lib",
      '{"blankA":false,"blankB":false,"seedShown":true}',
      '{"mark":"ALT-MARK","restoredA":"PRIMARY-A"}',
      "The library stayed on the first screen",
      0,
    ],
    [
      "modes.altscreen-1047",
      "lib",
      '{"blankA":false,"blankB":false,"seedShown":false}',
      '{"mark":"ALT-MARK","restoredA":"PRIMARY-A"}',
      "The second screen isn\u2019t empty at first",
      0,
    ],
    [
      "modes.alt-screen.enter",
      "lib",
      '{"blankA":false,"blankB":false}',
      '{"blankA":true,"blankB":true}',
      "The second screen isn\u2019t empty",
      1,
    ],
    [
      "input.urxvt-mouse",
      "lib",
      '{"report":"\\u001b[0;5;3M"}',
      '{"report":"\\u001b[M %#"}',
      "The click comes in urxvt\u2019s format, but its first number is 0 instead of 32",
      2,
    ],
    [
      "extensions.osc7501-silent",
      "lib",
      '{"label":"working report (ST)","shown":"text \\"X\\", cursor row 0 col 1"},{"label":"blocked report (BEL)","shown":"text \\"X\\", cursor row 0 col 1"},{"label":"largest-legal report (~3300 bytes, ST)","shown":"text \\"X\\", cursor row 0 col 1"},{"label":"over-cap report","shown":"text \\"Hh4e\\", cursor row 0 col 68"}',
      '{"label":"working report (ST)","shown":"text \\"X\\", cursor row 0 col 1"},{"label":"blocked report (BEL)","shown":"text \\"X\\", cursor row 0 col 1"},{"label":"largest-legal report (~3300 bytes, ST)","shown":"text \\"bW1t\\", cursor row 0 col 40"}',
      "Only the longest report appears on the screen",
      2,
    ],
  ] as const)("%s (%s) says what that run saw on the screen", (test, kind, own, other, said, step) => {
    const card = {
      measured: true,
      steps: [
        { num: 1, code: "ESC [ ?1047 h", words: "Turn on alternate screen" },
        { num: 2, code: "ESC [ ?1049 h", words: "Turn on alternate screen with saved cursor" },
        { num: 3, code: "ESC [ ?1047 l", words: "Turn off alternate screen", underTest: true, result: "fail" as const },
      ],
      readouts: [],
      closing: "The test\u2019s own words.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The test\u2019s own words." },
      expected: { words: "What the test expects" },
      received: { words: "The test\u2019s own words" },
    }
    const read = runSentence(card, test, kind, own)
    expect(read.received?.words).toBe(said)
    expect(read.expected?.words).toBe(
      test === "modes.altscreen-1047"
        ? own.includes('"seedShown":true')
          ? "The library switches to an empty second screen"
          : "The second screen is empty at first"
        : "What the test expects",
    )
    expect(read.steps.findIndex((one) => one.result === "fail")).toBe(step)
    expect(runSentence(card, test, kind, other)).toBe(card)
  })

  it("a sentence that takes the Expected code away says in the gray line what was compared", () => {
    const bare = RUN_SENTENCES.filter((row) => row.expectedCode === null && !row.expectedNote)
    expect(bare.map((row) => row.test)).toEqual([])
    expect(RUN_SENTENCES.filter((row) => row.expectedCode === null).length).toBeGreaterThan(0)
  })

  it("H7: an X10 card shows the click that proved the way and the command under test", () => {
    const card = {
      measured: true,
      steps: [
        { num: 1, code: "ESC [ ?1000 h", words: "Turn on mouse click tracking" },
        { num: 2, code: "", words: "Mouse click, injected by the OS", result: "fail" as const },
      ],
      readouts: [],
      closing: "The click isn\u2019t reported.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The click isn\u2019t reported." },
    }
    const events = [
      { kind: "write", sequence: "\u001b[?1000h\u001b[?1006h" },
      { kind: "query", sequence: "", match: ["\u001b[<0;45;15M"] },
      { kind: "write", sequence: "\u001b[?1000l\u001b[?1006l" },
      { kind: "write", sequence: "\u001b[?9h" },
      { kind: "query", sequence: "", match: ["a"] },
    ]
    const read = x10MouseShowsItsCommand(card, "input.x10-mouse", events)
    expect(read.steps.map((step) => [step.num, step.code, step.result])).toEqual([
      [1, "ESC [ ?1000 h", undefined],
      [2, "", "pass"],
      [3, "ESC [ ?1000 l ESC [ ?1006 l", undefined],
      [4, "ESC [ ?9 h", undefined],
      [5, "", "fail"],
    ])
    // Without the click that proved the way, or on a card that already lists the command, nothing is added.
    expect(x10MouseShowsItsCommand(card, "input.x10-mouse", [events[0]!, ...events.slice(2)])).toBe(card)
    expect(x10MouseShowsItsCommand(read, "input.x10-mouse", events)).toBe(read)
  })

  it("H13: a library’s reverse wrap shows the place its state holds and no reply bytes", () => {
    const card = {
      measured: true,
      steps: [
        { num: 1, code: "ESC [ ?45 h", words: "Turn on reverse wrap", underTest: true, result: "fail" as const },
        { num: 2, code: "BS BS", words: "2 backspaces" },
        { num: 3, code: "ESC [ ?45 l", words: "Turn off reverse wrap" },
        { num: 4, code: "BS BS", words: "2 backspaces" },
      ],
      readouts: [],
      closing: "The cursor isn’t at the end of the row above.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The cursor isn’t at the end of the row above." },
      expected: { words: "The cursor is at the end of the row above", code: "ESC [ 1;80 R" },
      received: { words: "The cursor isn’t at the end of the row above" },
    }
    const said = reverseWrapNamesItsFailure(card, "cursor.reverse-wrap", '{"cols":80,"held":{"col":79,"row":0}}')
    expect(said.expected).toEqual({ words: "With reverse wrap off, the cursor stays in row 2, column 1" })
    expect(said.received).toEqual({ words: "The cursor went back to row 1, column 80, although reverse wrap is off" })
    expect(said.steps.map((step) => step.result)).toEqual([undefined, undefined, undefined, "fail"])
  })

  // D8 (@cpo/term, repairs-1225-2 part D, 25 Dec): the column-switch card said the width goes "from 80 to 132 and back"
  // for runs whose window was 61 or 133 columns and never moved. The card names the width the run stored, and says it
  // stayed there; a run that stored 80 among its reads (a real switch) keeps the words it has.
  it("#45920 D8: a column-switch card names the width its run stored", () => {
    const card = (reads: readonly string[]) => ({
      measured: true,
      steps: [
        { num: 1, code: "ESC [ 18 t", words: "Ask for the size in rows and columns" },
        ...reads.map((read, i) => ({
          num: i + 2,
          code: "ESC [ 18 t",
          words: `Ask for the size in rows and columns → grid ${read}`,
        })),
      ],
      readouts: [],
      closing: "The width doesn’t go to 132 columns.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The width doesn’t go to 132 columns." },
      expected: { code: "ESC [ 8;20;132 t", words: "The width goes from 80 to 132 columns" },
      received: { code: "ESC [ 8;20;61 t", words: "The width doesn’t go to 132 columns" },
    })
    const held = columnSwitchNamesItsWidth(card(["20×61", "20×61"]), "modes.deccolm")
    expect(held.expected?.words).toBe("The width goes from 61 to 132 columns")
    expect(held.received?.words).toBe("The width stayed at 61 columns")
    expect(held.closing).toBe("The width stayed at 61 columns.")
    // A run that stored a real 80/132 switch keeps today's words, and so does a run that stored no width at all.
    const switched = card(["30×100", "30×80"])
    expect(columnSwitchNamesItsWidth(switched, "modes.deccolm")).toBe(switched)
    const unread = card([])
    expect(columnSwitchNamesItsWidth(unread, "modes.deccolm")).toBe(unread)
    expect(columnSwitchNamesItsWidth(held, "modes.altscreen-1048")).toBe(held)
  })

  // D9 (@cpo/term, repairs-1225-2 part D, 25 Dec): OSC 66's card showed `ESC [ 1;5 R` after two sized spaces while its
  // sentence names one space and its steps show one answered read after the print. The strip names that read's target and
  // the failing mark stands on it.
  it("#45920 D9: the OSC 66 card names the read that answered", () => {
    const card = {
      measured: true,
      steps: [
        { num: 1, code: "ESC [ 1;1 H", words: "Move to 1;1" },
        { num: 2, code: "CR", words: "Carriage return" },
        { num: 3, code: "ESC [ 6 n", words: "Ask where the cursor is → “At 1;1”" },
        { num: 4, code: "ESC ]66;w=2; BEL", words: "Print text at another size" },
        { num: 5, code: "ESC [ 6 n", words: "Ask where the cursor is → “At 1;1”" },
        { num: 6, code: "ESC ]66;s=2; BEL", words: "Print text at another size" },
        { num: 7, code: "ESC [ 6 n", words: "Ask where the cursor is", result: "fail" as const },
      ],
      readouts: [],
      closing: "A double-size space takes no columns.",
      truncated: false,
      verdict: { tone: "no" as const, text: "A double-size space takes no columns." },
      expected: { code: "ESC [ 1;5 R", words: "A double-size space takes two columns" },
      received: { code: "ESC [ 1;1 R", words: "A double-size space takes no columns" },
    }
    const read = osc66NamesItsAnsweredRead(
      card,
      "extensions.osc66-text-sizing",
      "Each OSC 66 width/scale sequence advances two columns without changing row",
    )
    expect(read.expected?.code).toBe("ESC [ 1;3 R")
    expect(read.expected?.words).toBe("A double-size space takes two columns")
    expect(read.steps[4]?.result).toBe("fail")
    expect(read.steps[6]?.result).toBeUndefined()
    // Another test, and a criterion that names no advance, keep today's card.
    expect(
      osc66NamesItsAnsweredRead(card, "modes.deccolm", "Each OSC 66 width/scale sequence advances two columns"),
    ).toBe(card)
    expect(
      osc66NamesItsAnsweredRead(
        { ...card, verdict: { tone: "ok", text: "Supported." } },
        "extensions.osc66-text-sizing",
        "x",
      ),
    ).toEqual({
      ...card,
      verdict: { tone: "ok", text: "Supported." },
    })
  })

  // D7 (@cpo/term, repairs-1225-2 part D, 25 Dec): a screenshot card answered with a note about the trace that says
  // nothing about the test. The run's assertion says what the picture had to show, so a failed one says what it showed.
  it("#45920 D7: a picture card answers with what the picture showed", () => {
    const placeholder = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "Individual cell contents were not recorded in this run's trace.",
      truncated: false,
      verdict: { tone: "no" as const, text: "Individual cell contents were not recorded in this run's trace." },
      expected: { words: "The original color is back" },
      received: { words: "Individual cell contents were not recorded in this run's trace" },
    }
    const reset = picturePlaceholderNamesItsFailure(placeholder, {
      assertions: [{ expected: "The picture after OSC 110 matches the one from before the colour was provably set" }],
    })
    expect(reset.received?.words).toBe("The color stayed changed")
    expect(reset.closing).toBe("The color stayed changed.")
    const flash = picturePlaceholderNamesItsFailure(placeholder, {
      assertions: [
        {
          expected: "OSC 555 changes more than half the window pixels and restores the baseline within two seconds",
        },
      ],
    })
    expect(flash.received?.words).toBe("The screen didn’t flash")
    // G13 (@cpo/term, repairs-1225-3): the evidence no longer carries the placeholder sentence, so the screen card
    // falls back to the generic sentence and this rule still answers the OSC 555 picture from its own assertion.
    const generic = { ...placeholder, received: { words: "Screen did not match expected output" } }
    expect(
      picturePlaceholderNamesItsFailure(generic, {
        assertions: [
          {
            expected: "OSC 555 changes more than half the window pixels and restores the baseline within two seconds",
          },
        ],
      }).received?.words,
    ).toBe("The screen didn’t flash")
    // A picture test whose assertion is not one of these, a pass, and a card that already says something else keep
    // their words.
    expect(picturePlaceholderNamesItsFailure(placeholder, { assertions: [{ expected: "The window is red" }] })).toBe(
      placeholder,
    )
    expect(
      picturePlaceholderNamesItsFailure(
        { ...placeholder, verdict: { tone: "ok", text: "Supported." } },
        {
          assertions: [
            { expected: "The picture after OSC 110 matches the one from before the colour was provably set" },
          ],
        },
      ),
    ).toEqual({ ...placeholder, verdict: { tone: "ok", text: "Supported." } })
  })

  // D5 (@cpo/term, repairs-1225-2 part D, 25 Dec): tmux stored the token present, 22 characters, equal to the outer
  // sentinel it was planted with — the multiplexer passed the outer one on, which is not "the token isn't valid".
  it("#45920 D5: a multiplexer that passes the outer token on says so, in its own name", () => {
    const fail = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The token isn’t valid.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The token isn’t valid." },
      expected: { words: "The token is set" },
      received: { words: "The token isn’t valid" },
    }
    const read = muxTokenPassedOnNamesItsFailure(
      fail,
      "extensions.osc7577-token",
      "present, 22 characters, equal to planted outer sentinel",
      "tmux",
    )
    expect(read.received?.words).toBe("tmux passes on a token instead of making its own")
    expect(read.closing).toBe("tmux passes on a token instead of making its own.")
    // A token that differs, a run that stores no comparison, and another feature are left alone.
    expect(muxTokenPassedOnNamesItsFailure(fail, "extensions.osc7577-token", "present, 22 characters", "tmux")).toBe(
      fail,
    )
    expect(muxTokenPassedOnNamesItsFailure(fail, "extensions.osc7577-token", undefined, "tmux")).toBe(fail)
    expect(
      muxTokenPassedOnNamesItsFailure(
        fail,
        "extensions.osc7577-silent",
        "present, 22 characters, equal to planted outer sentinel",
        "tmux",
      ),
    ).toBe(fail)
  })

  // #45920: `editing.decsace`'s stored red columns name a step other than the one its card's sentence names — vterm
  // 0.9.0 and 0.10.1 both read "DECSACE 0 was ignored: the stream frame shows the rectangle extent". The two other
  // tests I first put in the repair set are pinned here the other way: their stored reds are the first step, so the
  // card's sentence is already right and nothing is rewritten.
  it("#45920: the second DECSACE step names itself, and the shapes that were not in the runs change nothing", () => {
    const box = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The style also changes outside the chosen area.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The style also changes outside the chosen area." },
      expected: { code: "", words: "The style changes only in the chosen area" },
      received: { code: "", words: "The style also changes outside the chosen area" },
    }
    const streamIgnored = decsaceNamesItsFailure(
      box,
      "editing.decsace",
      JSON.stringify({ rect: ".##.....|.##.....", stream: ".##.....|.##....." }),
    )
    expect(streamIgnored.expected).toEqual(expect.objectContaining({ words: "The style changes along the whole line" }))
    expect(streamIgnored.received).toEqual(
      expect.objectContaining({
        words: "The style stayed inside the rectangle, although stream mode asked for the whole line",
      }),
    )
    expect(streamIgnored.closing).toBe(
      "The style stayed inside the rectangle, although stream mode asked for the whole line.",
    )
    const rectIgnored = decsaceNamesItsFailure(
      box,
      "editing.decsace",
      JSON.stringify({ rect: ".#######|###.....", stream: ".#######|###....." }),
    )
    expect(rectIgnored.closing).toBe(
      "The style reached the whole line, although rectangle mode asked for the chosen area.",
    )
    // Both frames differing is the passing shape; two equal frames of neither pattern are unmeasured; and another
    // feature, a pass, bad JSON and no bytes all keep today's card.
    expect(decsaceNamesItsFailure(box, "editing.decsace", JSON.stringify({ rect: "a", stream: "b" }))).toBe(box)
    expect(decsaceNamesItsFailure(box, "editing.decsace", JSON.stringify({ rect: "x", stream: "x" }))).toBe(box)
    expect(
      decsaceNamesItsFailure(
        box,
        "text.wrap",
        JSON.stringify({ rect: ".#######|###.....", stream: ".#######|###....." }),
      ),
    ).toBe(box)
    const ok = { ...box, verdict: { tone: "ok" as const, text: "x" } }
    expect(decsaceNamesItsFailure(ok, "editing.decsace", JSON.stringify({ rect: "x", stream: "x" }))).toBe(ok)
    // @cpo/term c0e242df item 4: the stored "unhandled" shape — what ghostty 0.4.0 and vt100-rust-0.16.2 hold — says
    // the command itself was unknown, not that the style went the wrong way.
    const unhandled = decsaceNamesItsFailure(
      box,
      "editing.decsace",
      JSON.stringify({ evidence: { body: "{}" }, unhandled: { target: { kind: "csi", code: "2*x" } } }),
    )
    expect(unhandled.expected).toEqual(expect.objectContaining({ words: "The library handles this command" }))
    expect(unhandled.received).toEqual(expect.objectContaining({ words: "The library doesn’t handle this command" }))
    expect(unhandled.closing).toBe("The library doesn’t handle this command.")
    expect(decsaceNamesItsFailure(box, "editing.decsace", "not json")).toBe(box)
    expect(decsaceNamesItsFailure(box, "editing.decsace", undefined)).toBe(box)
  })

  // #45920 (@cpo/term c0e242df, item 4): eleven of `modes.alt-scroll-1007`'s thirteen stored red columns never turned a
  // wheel — seven store the mode as unhandled, four store DECRPM's "not recognized" — so "Mode 1007 doesn't change what
  // the wheel sends" names a comparison that never ran. tmux-3.8a did turn it twice, with the same bytes both ways.
  it("#45920: an alt-scroll red that never turned the wheel says the mode is unknown, and a same-bytes pair says so", () => {
    const box = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "Mode 1007 doesn’t change what the wheel sends.",
      truncated: false,
      verdict: { tone: "no" as const, text: "Mode 1007 doesn’t change what the wheel sends." },
      expected: { code: "", words: "The wheel reaches the cursor under mode 1007" },
      received: { code: "", words: "Mode 1007 doesn’t change what the wheel sends" },
    }
    const unhandled = altScrollNamesItsFailure(
      box,
      "modes.alt-scroll-1007",
      JSON.stringify({ unhandled: { control: "\u001b[?7l", target: { kind: "csi", code: "?1007h" } } }),
    )
    expect(unhandled.expected).toEqual(expect.objectContaining({ words: "The library knows mode 1007" }))
    expect(unhandled.received).toEqual(expect.objectContaining({ words: "The library doesn’t know mode 1007" }))
    expect(unhandled.closing).toBe("The library doesn’t know mode 1007.")
    const notRecognized = altScrollNamesItsFailure(
      box,
      "modes.alt-scroll-1007",
      JSON.stringify("\u001b[?1007;0$y\u001b[?62;52;c"),
    )
    expect(notRecognized.closing).toBe("The library doesn’t know mode 1007.")
    // The stored reply is the bytes themselves, not JSON — this is the form four stored columns hold.
    const rawBytes = altScrollNamesItsFailure(box, "modes.alt-scroll-1007", "\u001b[?1007;0$y\u001b[?62;52;c")
    expect(rawBytes.closing).toBe("The library doesn’t know mode 1007.")
    const sameBothWays = altScrollNamesItsFailure(
      box,
      "modes.alt-scroll-1007",
      JSON.stringify({ control: "\u001b[<64;31;11Ma", reset: "a", set: "a", alternate: "set" }),
    )
    expect(sameBothWays.closing).toBe("The wheel sends the same with the mode on and off.")
    // A wheel that was turned and answered nothing, another feature, a pass, bad JSON and no bytes all keep today's card.
    expect(
      altScrollNamesItsFailure(
        box,
        "modes.alt-scroll-1007",
        JSON.stringify({ mode: "1007", control: "\u001b[<0;31;11M", report: null }),
      ),
    ).toBe(box)
    expect(
      altScrollNamesItsFailure(box, "text.wrap", JSON.stringify({ unhandled: { target: { code: "?1007h" } } })),
    ).toBe(box)
    const ok = { ...box, verdict: { tone: "ok" as const, text: "x" } }
    expect(
      altScrollNamesItsFailure(
        ok,
        "modes.alt-scroll-1007",
        JSON.stringify({ unhandled: { target: { code: "?1007h" } } }),
      ),
    ).toBe(ok)
    expect(altScrollNamesItsFailure(box, "modes.alt-scroll-1007", "not json")).toBe(box)
    expect(altScrollNamesItsFailure(box, "modes.alt-scroll-1007", undefined)).toBe(box)
  })

  it("#34529: a wheel that sends nothing with mode 1007 on is said so, not shown as the comparison's report", () => {
    const report = "ESC [<64;31;12M"
    const box = {
      measured: true,
      steps: [],
      readouts: [{ label: "Terminal sent", text: "Mouse wheel up at 31;12", code: report, mark: "no" as const }],
      closing: "Mode 1007 doesn’t change what the wheel sends.",
      truncated: false,
      verdict: { tone: "no" as const, text: "Mode 1007 doesn’t change what the wheel sends." },
      expected: { code: "ESC [ A", words: "The mouse wheel sends arrow keys only while mode 1007 is on" },
      received: { code: report, words: "Mode 1007 doesn’t change what the wheel sends" },
    }
    // The reads of tmux 3.8a's stored run: the wheel with mouse reports on, then with the mode off, on and off again.
    const reads = (...answers: string[]) =>
      answers.map((answer) => ({ kind: "query" as const, sequence: "", match: [answer] })) as never
    const silent = wheelSaysWhatItSent(box, "modes.alt-scroll-1007", reads("\u001b[<64;31;12Ma", "a", "a", "a"))
    expect(silent.received).toEqual({
      words: "The wheel sends nothing, with mode 1007 on or off",
      codeMuted: "nothing",
      nothingArrived: true,
    })
    expect(silent.readouts[0]).toEqual(expect.objectContaining({ text: "Nothing arrived", code: "" }))
    expect(silent.closing).toBe("The wheel sends nothing, with mode 1007 on or off.")
    // WezTerm's and Warp's stored runs: arrows each time.
    const arrows = "\u001b[A\u001b[A\u001b[Aa"
    const wheel = "\u001b[<64;40;12Ma"
    const always = wheelSaysWhatItSent(box, "modes.alt-scroll-1007", reads(wheel, arrows, arrows, arrows))
    expect(always.closing).toBe("The wheel sends arrow keys, with mode 1007 on or off.")
    expect(always.received).toMatchObject({ words: "The wheel sends arrow keys, with mode 1007 on or off" })
    // Mixed answers keep their own words, and a run whose wheel never arrived proves nothing.
    expect(wheelSaysWhatItSent(box, "modes.alt-scroll-1007", reads(wheel, "a", arrows, arrows))).toBe(box)
    expect(wheelSaysWhatItSent(box, "modes.alt-scroll-1007", reads("a", "a", "a", "a"))).toBe(box)
    expect(wheelSaysWhatItSent(box, "text.wrap", reads(wheel, "a", "a", "a"))).toBe(box)
  })

  it("#34529: a key in application mode is written as one report, on both sides of a card", () => {
    expect(formatControlBytes("\u001bOk")).toBe("ESC O k")
    expect(formatControlBytes("\u001bOA\u001bOAa")).toBe("ESC O A ESC O A a")
  })

  // #45920 (@cpo/term c0e242df item 4): two of osc1-icon's five stored page reds never read an icon — they store the
  // OSC 1 sequence as unhandled — so "The icon name doesn't change on its own" describes a read that never happened.
  it("#45920: an OSC 1 red whose library said only unhandled names the command, not the icon", () => {
    const box = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The icon name doesn’t change on its own.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The icon name doesn’t change on its own." },
      expected: { code: "", words: "The icon name changes" },
      received: { code: "", words: "The icon name doesn’t change on its own" },
    }
    const unhandled = osc1IconNamesItsFailure(
      box,
      "extensions.osc1-icon",
      JSON.stringify({
        evidence: { sequence: "\u001b]1;test-icon\u0007", body: '{"before":"","after":""}' },
        unhandled: { control: "C", target: { kind: "osc", code: "1" } },
      }),
    )
    expect(unhandled.expected).toEqual(expect.objectContaining({ words: "The library handles this command" }))
    expect(unhandled.received).toEqual(expect.objectContaining({ words: "The library doesn’t handle this command" }))
    expect(unhandled.closing).toBe("The library doesn’t handle this command.")
    // The three reds that did read the icon and found it unchanged keep today's sentence.
    expect(
      osc1IconNamesItsFailure(
        box,
        "extensions.osc1-icon",
        JSON.stringify({ titleA: "a", iconBefore: "a", titleAfter: "a", iconAfter: "a", payloadB: "b" }),
      ),
    ).toBe(box)
    expect(osc1IconNamesItsFailure(box, "extensions.osc0-icon-title", JSON.stringify({ unhandled: {} }))).toBe(box)
    const ok = { ...box, verdict: { tone: "ok" as const, text: "x" } }
    expect(osc1IconNamesItsFailure(ok, "extensions.osc1-icon", JSON.stringify({ unhandled: {} }))).toBe(ok)
    expect(osc1IconNamesItsFailure(box, "extensions.osc1-icon", "not json")).toBe(box)
    expect(osc1IconNamesItsFailure(box, "extensions.osc1-icon", undefined)).toBe(box)
  })

  // #45920 (@cpo/term 387de2fc): the rule above was unit-tested and unreachable — the card read `observed` from the
  // trace, and the trace withheld this feature's record, so the wezterm card kept the old sentence. This case goes
  // through buildCardModel with the stored assertion, so the path from the card to the read is pinned, not just the rule.
  it("#45920: the WezTerm icon/title card is reached through the exchange's stored assertion", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc0-icon-title",
      featureName: "Icon name and window title (OSC 0)",
      shortSubjectName: "wezterm",
      assertionType: "buffer_state",
      exchange: {
        assertions: [
          {
            kind: "negative",
            expected: "OSC 0 set the window title but cleared the icon label",
            observed: JSON.stringify({
              titleA: "control-icon-title-a-74b30b89",
              iconBefore: "control-icon-name-b-74b30b89",
              titleAfter: "icon-name-b-74b30b89",
              iconAfter: null,
              payloadB: "icon-name-b-74b30b89",
            }),
          },
        ],
      },
    })
    expect(model.expected).toEqual(
      expect.objectContaining({ words: "The window title becomes the test text, and the icon name changes too" }),
    )
    expect(model.received).toEqual(
      expect.objectContaining({ words: "The window title changes, but the icon name is cleared" }),
    )
    expect(model.closing).toBe("The window title changes, but the icon name is cleared.")
  })

  // #45920 (@cpo/term e2011ee3 item 2): two of osc0-icon-title's four stored page reds set the window title TO the test
  // text and read no icon, so "The window title isn't the test text" is false; the failure is the icon.
  it("#45920: an OSC 0 red whose title did become the test text names the icon, not the title", () => {
    const box = {
      measured: true,
      steps: [],
      readouts: [],
      closing: "The window title isn’t the test text.",
      truncated: false,
      verdict: { tone: "no" as const, text: "The window title isn’t the test text." },
      expected: { code: "", words: "The window title becomes the test text" },
      received: { code: "", words: "The window title isn’t the test text" },
    }
    const titled = osc0IconTitleNamesItsFailure(
      box,
      "extensions.osc0-icon-title",
      JSON.stringify({
        titleA: "icon-title-a-0b66f542",
        iconBefore: null,
        titleAfter: "icon-name-b-0b66f542",
        iconAfter: null,
        payloadB: "icon-name-b-0b66f542",
      }),
    )
    expect(titled.expected).toEqual(
      expect.objectContaining({ words: "The window title becomes the test text, and the icon name changes too" }),
    )
    expect(titled.received).toEqual(
      expect.objectContaining({ words: "The window title changes, but the icon name stays empty" }),
    )
    expect(titled.closing).toBe("The window title changes, but the icon name stays empty.")
    // WezTerm d841b1c5 read an icon name before and finds it cleared after: the same rule, other words.
    const cleared = osc0IconTitleNamesItsFailure(
      box,
      "extensions.osc0-icon-title",
      JSON.stringify({
        titleA: "control-icon-title-a-74b30b89",
        iconBefore: "control-icon-name-b-74b30b89",
        titleAfter: "icon-name-b-74b30b89",
        iconAfter: null,
        payloadB: "icon-name-b-74b30b89",
      }),
    )
    expect(cleared.closing).toBe("The window title changes, but the icon name is cleared.")
    // An empty title (vt100/vt220 store observedTitle "") keeps today's sentence, as does a pass, another feature,
    // bad JSON and no bytes.
    expect(
      osc0IconTitleNamesItsFailure(
        box,
        "extensions.osc0-icon-title",
        JSON.stringify({ titleAfter: "", payloadB: "x" }),
      ),
    ).toBe(box)
    const ok = { ...box, verdict: { tone: "ok" as const, text: "x" } }
    expect(
      osc0IconTitleNamesItsFailure(
        ok,
        "extensions.osc0-icon-title",
        JSON.stringify({ titleAfter: "x", payloadB: "x", iconAfter: null }),
      ),
    ).toBe(ok)
    expect(
      osc0IconTitleNamesItsFailure(box, "extensions.osc1-icon", JSON.stringify({ titleAfter: "x", payloadB: "x" })),
    ).toBe(box)
    expect(osc0IconTitleNamesItsFailure(box, "extensions.osc0-icon-title", "not json")).toBe(box)
    expect(osc0IconTitleNamesItsFailure(box, "extensions.osc0-icon-title", undefined)).toBe(box)
  })

  // #38818 (@cpo/term de466ce4). VS Code 1.142's text.tab cleanup restores the default stops as sixteen cursor
  // placements each followed by ESC H, the command under test. The six card rows used to be six identical ESC H.
  it("#38818: a run of the command under test reads once with its count, in the run's own order", () => {
    const { card } = cardFor(
      "probes-apps/com.microsoft.VSCode-1.142.0-macos-cde4ac6b9c6463b5248a8dfa3d92bf22.json",
      "text.tab",
    )
    const codes = card.steps.map((s) => s.code).join(" ")
    expect(codes).toMatch(/ESC \[ 1;6 H .* ESC H ×16 ESC \[ 1;1 H$/)
    expect(card.steps[15]).toEqual({
      num: 16,
      code: "ESC H ×16",
      underTest: true,
      words: "Set a tab stop every eight columns again",
    })
  })

  // #38790 (@cpo/term e5905ee6). A screen card's Expected used to read "Screen shows <title>". It now says what the
  // probe compares: the cell region against this run's expected frame, or the criterion's own plain words.
  it("#38790: a screen card's Expected names the region or the criterion, never 'Screen shows <title>'", () => {
    const XTERM = "probes-apps/xterm-411-linux-9905a004f5250013a413d73fb7e5011a.json"
    const expectedWords = (featureId: string) => cardFor(XTERM, featureId).card.expected?.words
    expect(expectedWords("erase.screen.all")).toBe("The test text is gone from the screen")
    expect(expectedWords("modes.xtpushcolors")).toBe("The saved color is back")
    expect(expectedWords("sgr.reset")).toBe("The text looks plain again")
    for (const featureId of ["erase.screen.all", "modes.xtpushcolors", "sgr.reset"]) {
      expect(expectedWords(featureId)).not.toMatch(/^Screen shows\b/)
    }
  })

  // #38790 (@cpo/term de466ce4). A feature with no declared command still says what it tested. xterm's combining
  // card used to list eight identical "Ask where the cursor is" rows and never showed e + U+0301; Ghostty's injected
  // key read "Send test key press"; WezTerm's scrollback card read "CR LF | Escape sequence" per line.
  it("#38790: no-command cards name the text written, the injected event and the lines written", () => {
    const combining = cardFor(
      "probes-apps/xterm-411-linux-9905a004f5250013a413d73fb7e5011a.json",
      "text.combining",
    ).card
    expect(combining.steps).toContainEqual({
      num: 20,
      code: "é",
      underTest: true,
      words: "Print é",
    })
    // The position read after the text decides it, so the ✓ sits there.
    expect(combining.steps.find((step) => step.result === "pass")?.words).toBe("Ask where the cursor is")
    const GHOSTTY = "probes-apps/ghostty-1.3.1-linux-633c90aa4d9d9915dbfa8bbb0e1bc68e.json"
    expect(cardFor(GHOSTTY, "input.xtest-key").card.steps.at(-1)?.words).toBe("Key Ctrl+A, injected by the OS")
    expect(cardFor(GHOSTTY, "input.xtest-wheel").card.steps.at(-1)?.words).toBe("Mouse wheel up, injected by the OS")
    expect(cardFor(GHOSTTY, "input.x10-mouse").card.steps.at(-1)?.words).toBe("Mouse click, injected by the OS")
    const scrollback = cardFor(
      "probes-apps/wezterm-0-unstable-2026-10-10-linux-1b5b35ecb719d1e0ea0ea426f63a92e1.json",
      "scrollback.accumulate",
    ).card
    expect(scrollback.steps.map((s) => s.words)).toContain("Print 34 lines, “line 0” to “line 33”")
    expect(scrollback.steps.map((s) => s.words)).not.toContain("Escape sequence")
  })

  // #38788 (@cto 0bd4d1a5). Library runs record every context.feed in rawReplies["<id>.callLog"]; the library card
  // used to print "not recorded" or the declared syntax. It now lists what the probe fed, under-test step last.
  it("#38788: a library card shows the bytes its probe fed, read from the run's call log", () => {
    const LIB = "probes-libs/alacritty-0.26.0-linux-4ed8d168-4729-4426-91e1-f70165d8055e.json"
    expect(cardFor(LIB, "device.secondary-da", "lib").card.received).toEqual({
      code: "ESC [ >0;2600;1 c",
      ownSentence: true,
      words: "The library answers with three numbers: type, version and one more",
    })
    const combining = cardFor(LIB, "text.combining", "lib")
    expect(combining.cell.writes).toEqual(["AB", "\x1b[1;1H\x1b[2K", "éX"])
    expect(combining.card.steps.at(-1)).toEqual({
      num: 4,
      result: "pass",
      code: "éX",
      underTest: true,
      words: "Print é and X",
    })
    expect(combining.card.steps.slice(0, -1).every((s) => s.setup)).toBe(true)
    const tab = cardFor(LIB, "text.tab", "lib").card
    expect(tab.steps.map((s) => s.code).join(" ")).toBe(
      "ESC [ 3 g ESC [ 1;9 H ESC H ESC [ 1;1 H HT X ESC [ 3 g ESC [ 1;9 H ESC H ×9 ESC [ 1;1 H",
    )
    // The stop the X lands on, not the nine that put the usual stops back.
    expect(tab.steps[2]).toEqual({
      num: 3,
      code: "ESC H",
      result: "pass",
      underTest: true,
      words: "Set a tab stop here",
    })
    expect(tab.steps[8]).toEqual({ num: 9, code: "ESC H ×9", words: "Set a tab stop every eight columns again" })
    const reflow = cardFor(LIB, "extensions.reflow", "lib").card
    expect(reflow.steps.some((s) => /^[\r\n\t\x08]+$/.test(s.code))).toBe(false)
    // Four steps since #34529: two lines and two changes of the width; the clears and moves between them are left out.
    expect(reflow.steps).toHaveLength(4)
    expect(reflow.stepsNote).toMatch(/^This is a short list/)
    // "×9" stands for nine moves the list doesn’t show.
    expect(tab.stepsNote).toMatch(/^This is a short list/)
    const fill = cardFor(LIB, "editing.decfra", "lib").card.steps.at(-1)
    expect(fill?.words).toBe("Fill rows 1–3, columns 1–5 with “X” (DECFRA)")
    for (const card of [combining.card, tab]) expect(JSON.stringify(card.steps)).not.toContain("not recorded")
  })

  it("a card taller than six rows keeps every step in the run's own order", () => {
    const { card } = cardFor(
      "probes-libs/alacritty-0.26.0-linux-4ed8d168-4729-4426-91e1-f70165d8055e.json",
      "sgr.bg.truecolor",
      "lib",
    )
    expect(card.steps.map((s) => `${s.code} | ${s.words}`).join("\n")).toBe(
      "C | Print text\nESC [ 41 m | Set the background to red\nA | Print text\nESC [ 44 m | Set the background to blue\nB | Print text\nESC [ 48;2;0;255;128 m | Set the background to #00ff80\nX | Print text\nESC [ 48;2;17;97;201 m | Set the background to #1161c9\nY | Print text",
    )
    expect(card.contextNote).toBeUndefined()
  })

  it("a library run with no call log ends after the test's name", () => {
    const { card } = cardFor(
      "probes-libs/kitty-0.49.2-linux-bcd4fb6a-2a7f-479c-bfd3-cf50a8256154.json",
      "editing.decrara",
      "lib",
    )
    expect(card.steps).toEqual([
      {
        num: 1,
        code: "",
        codeMuted: "not recorded",
        result: "fail",
        words: "DECRARA (reverse attrs in rectangle)",
        note: "This run didn’t record the exact bytes",
      },
    ])
  })

  // Pattern 6. Alacritty never answered the OSC 13 starting-color query; no color was set.
  it("6: an Untestable reason is true: the unanswered starting-color query, not 'setting the base color did not take effect'", () => {
    const { card, cell } = cardFor(ALACRITTY, "extensions.osc113-reset-pointer-fg")
    expect(cell.untestableCause).toBe("prereq-color-setup-absent")
    expect(card.measured).toBe(false)
    expect(card.closing).toContain("This terminal did not answer the OSC 13 color query")
    expect(card.closing).not.toContain("Setting the base color")
    expect(validateUntestableCard(card, "alacritty-osc113")).toEqual([])
  })

  it("explains Warp's underline reset with the plain underline observed in the capture", () => {
    const { card, cell } = cardFor(
      "probes-apps/warp-v0.2026.11.18.08.17.stable_05-macos-82d467e9fd6219b9084018e3ab1375b3.json",
      "sgr.underline-color-reset",
    )
    expect(cell.status).toBe("untestable")
    expect(card.closing).toContain("We couldn’t set a color here first, so there was nothing to reset or save.")
  })

  // #45920 (@cpo/term 09:27Z): the clear-on-exit card blamed our screenshots. The pictures were good — DECSET47 kept no
  // alternate content in the terminal, so the screen was empty when the run came back. Both stored reasons that reach
  // this case (the declared one, and the tmux run's own wording) say exactly that, and both now read it on the card.
  it("clear-on-exit blames the terminal's retention through mode 47, not our screenshots", () => {
    for (const run of [
      "probes-apps/com.microsoft.VSCode-1.147.0-macos-37ae8909e2b411e452df0d8284c7ff96.json",
      "probes-mux/tmux-3.8-linux-aedd2f5af6e6e7be03efc355d52994de.json",
    ]) {
      const { card, cell } = cardFor(run, "modes.altscreen-1047")
      expect(cell.untestableCause, run).toBe("prereq-alt-screen-capture")
      expect(card.closing, run).toContain(
        "The test text was already gone from the second screen when we came back with mode 47, so we can’t tell whether leaving with mode 1047 clears it.",
      )
      expect(card.closing, run).not.toContain("Our screenshots missed")
    }
  })

  // Pattern 7 and the @dev/15 reword: evidence sentences say what was observed, in reader words.
  it("7: no internal jargon; screen method sentences say the observed outcome", () => {
    const push = cardFor(ALACRITTY, "modes.xtpushcolors").card
    // A push/pop pair that restores no earlier state gives the test's own sentence, never "Nothing changed".
    expect(push.received?.words).toBe("The saved color isn’t back")
    expect(push.steps.some((s) => /^\d$/.test(s.code))).toBe(false)
    expect(cardFor(ALACRITTY, "extensions.font-ligatures").card.received?.words).toBe(
      "No operator pair looks different when it stands together",
    )
    expect(cardFor(ALACRITTY, "extensions.osc22-pointer").card.received?.words).toBe("The pointer doesn’t change shape")
    for (const id of ["modes.xtpushcolors", "extensions.font-ligatures", "extensions.osc22-pointer"]) {
      expect(JSON.stringify(cardFor(ALACRITTY, id).card)).not.toMatch(/ignored-command control|^Compared the/)
    }
  })

  // Recorded cards whose verdict was right while Received showed another moment of the test: the reply after the
  // probe's own cleanup, the empty read after a delivery, two acknowledgements instead of the pixel comparison, and a
  // blank cell the text summary could not see. Each Received must be the read the stored assertion names.
  it("Received is the observation the verdict rests on (recorded cards)", () => {
    const ZELLIJ = "probes-mux/zellij-0.46.0-linux-c06a0d82f15358abe677f2e3a5f1a233.json"
    const cases: ReadonlyArray<{
      readonly label: string
      readonly run: string
      readonly featureId: string
      readonly subjectKind: "term" | "mux" | "lib"
      readonly received: { readonly words: string; readonly code?: string }
    }> = [
      {
        label: "Screen 5.0.3 OSC 111: the reset's own read, not the reply after our cleanup restore",
        run: "probes-mux/screen-5.0.3-linux-d8d79b06152b6ae1c0f24d620d21c187.json",
        featureId: "extensions.osc111-reset-bg",
        subjectKind: "mux",
        received: { code: "ESC ]11;rgb:aaaa/bbbb/cccc ESC \\", words: "color rgb:aaaa/bbbb/cccc" },
      },
      {
        label: "Zellij focus tracking: the read that got ESC [ O and ESC [ I, not the empty check after switching off",
        run: ZELLIJ,
        featureId: "modes.focus-tracking",
        subjectKind: "mux",
        received: { code: "ESC [ O  ESC [ I", words: "“focus out”, “focus in”" },
      },
      {
        label: "Zellij Kitty placeholders: the picture comparison, not the two OK acknowledgements",
        run: ZELLIJ,
        featureId: "extensions.kitty-graphics.unicode-placeholders",
        subjectKind: "mux",
        received: {
          words:
            "The terminal answered “unicode placeholders are not supported”, and the cells look the same with and without the image",
        },
      },
      {
        label: "vterm insert-chars: a blank cell inserted at column 3 is a change, not the same text",
        run: "probes-libs/vterm-0.10.1-linux-a83eee05-fe66-4ab9-913d-d08d16a74bc8.json",
        featureId: "editing.insert-chars",
        subjectKind: "lib",
        received: { words: "Before “ABCDEZQH”, after “AB CDEZQH”" },
      },
      {
        label: "Kitty color-stack pop: the readback after the pop, not the last query's cleanup",
        run: "probes-apps/kitty-0.51.1-linux-539844bd99c5080400e866d488ea4923.json",
        featureId: "extensions.osc30101-color-stack-pop",
        subjectKind: "term",
        received: { code: "ESC ]10;rgb:1212/3434/5656 ESC \\", words: "color rgb:1212/3434/5656" },
      },
      {
        label: "Zellij Kitty animation: the refused command, not the placement acknowledgements",
        run: ZELLIJ,
        featureId: "extensions.kitty-graphics.animation",
        subjectKind: "mux",
        received: {
          words: "The terminal answered “animation is not supported”, and the frames look the same throughout playback",
        },
      },
      {
        label: "herdr clearing tab stops: the read after the clear, not the checks before it",
        run: "probes-mux/herdr-0.9.5-linux-37c955b39528d17e6d32fd3994e9b9a4.json",
        featureId: "text.tbc",
        subjectKind: "mux",
        received: { code: "ESC [ 1;61 R", words: "“At 1;61”" },
      },
      {
        label: "Kitty color-stack push: the colour the push restores, stored as the record's own restored read",
        run: "probes-apps/kitty-0.49.2-linux-0f6a17be820e41ecf3404199ff00fbb7.json",
        featureId: "extensions.osc30001-color-stack-push",
        subjectKind: "term",
        received: { code: "ESC ]10;rgb:dddd/dddd/dddd ESC \\", words: "color rgb:dddd/dddd/dddd" },
      },
      {
        label: "Kitty color-stack pop: the colour the pop restores, stored as the record's own restored read",
        run: "probes-apps/kitty-0.49.2-linux-0f6a17be820e41ecf3404199ff00fbb7.json",
        featureId: "extensions.osc30101-color-stack-pop",
        subjectKind: "term",
        received: { code: "ESC ]10;rgb:dddd/dddd/dddd ESC \\", words: "color rgb:dddd/dddd/dddd" },
      },
      {
        label: "auto-wrap: the position read with DECAWM set, not the read after the probe reset it",
        run: "probes-apps/alacritty-0.17.0-linux-c2049b254fd896cfe77287b24d4b1046.json",
        featureId: "modes.auto-wrap",
        subjectKind: "term",
        received: { code: "ESC [ 2;2 R", words: "“At 2;2”" },
      },
      {
        label: "application cursor: ESC O A is one key report, not a bare ESC O with the A cut off",
        run: "probes-apps/kitty-0.51.1-linux-539844bd99c5080400e866d488ea4923.json",
        featureId: "modes.application-cursor",
        subjectKind: "term",
        received: { code: "ESC O A", words: "Arrow key sequence" },
      },
      {
        label: "alacritty EL2: the row the erase emptied, named rather than called 'the row'",
        run: "probes-libs/alacritty-0.26.0-linux-30aa57b2-f889-4188-85f1-6ebab56568a2.json",
        featureId: "erase.line.all",
        subjectKind: "lib",
        received: { words: "Row 1 was “ABCDE”, now empty" },
      },
    ]
    for (const c of cases) {
      const { card } = cardFor(c.run, c.featureId, c.subjectKind)
      // The strip still carries the deciding read; the sentence above it now comes from the rule table.
      expect(card.received?.code, c.label).toBe(c.received.code)
    }
  })

  // auto-wrap and application cursor ask a mode-status question first, then read the effect. Where the verdict rests
  // on that second read, Expected must ask for the same reply Received shows.
  it("auto-wrap and application cursor state the reply their Received shows", () => {
    const wrap = cardFor(
      "probes-apps/alacritty-0.17.0-linux-c2049b254fd896cfe77287b24d4b1046.json",
      "modes.auto-wrap",
    ).card
    expect(wrap.expected?.code).toBe("ESC [ 2;2 R")
    expect(wrap.expected?.words).toBe("The extra character starts the next row while auto-wrap is on")
    expect(wrap.received?.words).toBe(wrap.expected?.words)
    // A record whose verdict rests on the mode reply says the mode is known; the answer goes on the strip.
    const modeOnly = cardFor(
      "probes-apps/ghostty-1.3.1-linux-3d1eb75c5fa11383e3a6327d32a2c1a0.json",
      "modes.auto-wrap",
    ).card
    // A run that stored only the mode answer says what was checked on both sides, never the effect.
    expect(modeOnly.expected?.words).toBe("The terminal knows auto-wrap (mode 7)")
    expect(modeOnly.received?.words).toBe("The terminal knows auto-wrap (mode 7)")
    expect(modeOnly.received?.value).toBe("The mode is on")
    const paste = cardFor(
      "probes-apps/kitty-0.49.2-linux-0f6a17be820e41ecf3404199ff00fbb7.json",
      "modes.bracketed-paste",
    ).card
    expect(paste.expected?.words).toBe("The terminal knows bracketed paste (mode 2004)")
    expect(paste.received?.words).toBe("The terminal knows bracketed paste (mode 2004)")
    expect(paste.received?.code).toBe("ESC [ ?2004;2 $ y")
    expect(paste.received?.codeNote).toBe("2 = known, off right now")
    const cursor = cardFor(
      "probes-apps/kitty-0.51.1-linux-539844bd99c5080400e866d488ea4923.json",
      "modes.application-cursor",
    ).card
    expect(cursor.expected?.code).toBe("ESC O A")
    expect(cursor.expected?.words).toBe("The Up key changes its code")
    expect(cursor.received?.code).toBe("ESC O A")
  })
  describe("card text: the deciding value, in the same form on both sides (rules 1–6, 8, 9)", () => {
    const LIB = "probes-libs/alacritty-0.26.0-linux-30aa57b2-f889-4188-85f1-6ebab56568a2.json"
    const APP = "probes-apps/alacritty-0.17.0-linux-4828c88a9bd250a9d8ed53793526662d.json"
    const KITTY = "probes-apps/kitty-0.51.1-linux-8ab7e181f64bafd912fd9b36f041e478.json"
    const LIBKITTY = "probes-libs/kitty-0.51.1-linux-8d72c0bb-cd42-44fa-bebf-723534c2baee.json"
    const XTERM = "probes-apps/xterm-412-linux-3f767f8501c088b27a9dbb6ccdc04f42.json"

    it("library: a restored cursor comes back to a 1-based row and column", () => {
      const { card } = cardFor(LIB, "cursor.ansi-restore", "lib")
      expect(card.expected?.words).toBe("The cursor is in row 4, column 6")
      expect(card.received?.words).toBe("The cursor is in row 4, column 6")
      expect(card.received?.value).toBe("Cursor at row 4, column 6")
      expect(card.closing).toBe("The cursor came back to the saved position.")
    })

    it("library: the read after the hide command decides, and nothing beyond the record is claimed", () => {
      const { card } = cardFor(LIB, "cursor.hide", "lib")
      expect(card.expected?.words).toBe("The library’s cursor setting goes to hidden and back to shown")
      expect(card.received?.words).toBe("The library’s cursor setting goes to hidden and back to shown")
      expect(card.received?.value).toBeUndefined()
      expect(card.closing).toBe("The library’s cursor setting goes to hidden and back to shown.")
    })

    it("library: the title that came back decides, and both push pairs stay in Details", () => {
      const { card } = cardFor(LIB, "device.xtwinops-22", "lib")
      expect(card.expected?.words).toBe("The saved title is back")
      expect(card.received?.words).toBe("The saved title is back")
      expect(card.received?.value).toBe("Saved “new-title”, changed to “next-title”, then back to “new-title”")
      expect(card.closing).toBe("The saved title came back.")
    })

    it("library: two cells are named by letter and hex color, in the same unit", () => {
      const { card } = cardFor(LIB, "sgr.bg.truecolor", "lib")
      expect(card.expected?.words).toBe("Both cells have the exact color we sent")
      expect(card.received?.words).toBe("Both cells have the exact color we sent")
      expect(card.received?.value).toBe("Cell X: #00ff80; cell Y: #1161c9")
      expect(card.closing).toBe("Both cells got the color.")
    })

    it("library: a pointer shape is named, not called a reported shape", () => {
      const { card } = cardFor(LIBKITTY, "extensions.osc22-pointer", "lib")
      expect(card.received?.words).toBe("The library answers with the pointer shape we set")
      expect(card.received?.value).toBe("“pointer”")
      expect(card.closing).toBe("The library answers with the pointer shape we set.")
    })

    it("app: Ctrl+E is one byte, ENQ, on both sides", () => {
      const { card } = cardFor(APP, "input.xtest-key")
      expect(card.expected?.words).toBe("Ctrl+E sends the Ctrl+E code")
      expect(card.received?.words).toBe(card.expected?.words)
      expect(card.received?.code).toBe("ENQ")
      expect(card.closing).toBe("Ctrl+E arrived as its own key.")
    })

    it("app: a run that pressed Ctrl+A says Ctrl+A", () => {
      const { card } = cardFor(
        "probes-apps/ghostty-1.3.1-linux-633c90aa4d9d9915dbfa8bbb0e1bc68e.json",
        "input.xtest-key",
      )
      expect(card.steps.at(-1)?.words).toBe("Key Ctrl+A, injected by the OS")
      expect(card.expected?.words).toBe("Ctrl+A sends the Ctrl+A code")
    })

    it("app: the pointer query is decided by the read after the shape was set", () => {
      const { card } = cardFor(KITTY, "extensions.osc22-pointer")
      expect(card.expected?.words).toBe("The terminal answers with the pointer shape we set")
      expect(card.received?.words).toBe(card.expected?.words)
      expect(card.received?.code).toBe("ESC ]22;pointer ESC \\")
      expect(card.closing).toBe("The terminal answers with the pointer shape we set.")
    })

    it("app: what we sent is never under Received", () => {
      const { card } = cardFor(XTERM, "extensions.notifications")
      expect(card.expected?.words).toBe("A notification arrives")
      expect(card.received?.words).toBe("No notification arrives within one second")
      expect(card.closing).toBe("No notification arrives within one second.")
    })

    it("app: a mode question has one answer", () => {
      const { card } = cardFor(KITTY, "device.decrpm")
      expect(card.expected?.words).toBe("The terminal answers with the state of mode 7")
      expect(card.received?.words).toBe(card.expected?.words)
      expect(card.closing).toBe("The terminal answers with the state of mode 7.")
    })

    it("app: an unanswered mode question says the answer never came, not that the mode is unsupported", () => {
      const { card } = cardFor(
        "probes-apps/terminal-app-2.15-macos-1454a32cbff71a78a0b06d7579de22f5.json",
        "device.decrpm",
      )
      expect(card.received?.words).toBe("The terminal doesn’t answer")
      expect(card.closing).toBe("The terminal doesn’t answer.")
    })

    it("app: an older wheel run, which never tried the wheel with the mode off, keeps the older sentence", () => {
      const { cell, card } = cardFor(APP, "modes.alt-scroll-1007")
      expect(cell.events?.filter((event) => event.kind === "query")).toHaveLength(2)
      expect(card.expected?.words).toBe("The mouse wheel sends an arrow key")
      expect(card.received?.words).toBe(card.expected?.words)
      expect(card.received?.code).toBe("ESC O A")
      expect(card.closing).toBe("The wheel sent an arrow key.")
    })

    it("app: only an answer read after mode 1007 went off again names the wheel with the mode (#44175)", () => {
      const cell = cardFor(APP, "modes.alt-scroll-1007").cell
      const wrote = (sequence: string) => ({ kind: "write", sequence })
      const answered = (reply: string) => ({ kind: "query", sequence: "", reason: "reply", match: [reply] })
      const three = [
        wrote("\x1b[?1049h\x1b[?1007l"),
        answered("\x1b[<64;45;15Ma"),
        answered("a"),
        wrote("\x1b[?1007h"),
        answered("\x1bOAa"),
        wrote("\x1b[?1007l"),
      ]
      const said = (events: typeof three, status: "supported" | "unsupported" = "supported") =>
        buildCardModel({
          status,
          featureId: "modes.alt-scroll-1007",
          featureName: "Alternate scroll",
          subjectKind: "term",
          assertionType: "input_bytes",
          exchange: { ...cell, events },
        }).closing
      expect(said([...three, answered("a")])).toBe("The wheel sent arrow keys only while mode 1007 was on.")
      expect(said([...three, answered("\x1bOAa")], "unsupported")).toBe(
        "Mode 1007 doesn’t change what the wheel sends.",
      )
      expect(said(three)).toBe("The wheel sent an arrow key.")
    })

    it("the alternate screen's history is named only by a run that read the history (#44175)", () => {
      const older = cardFor(APP, "scrollback.alt-screen")
      expect(older.cell.assertions?.[0]?.expected).toContain("equals the same-run expected frame")
      expect(older.card.closing).toBe("Both screens kept their own text.")
      const screen = cardFor(
        "probes-mux/screen-5.0.3-linux-d8d79b06152b6ae1c0f24d620d21c187.json",
        "scrollback.alt-screen",
        "mux",
      )
      expect(screen.cell.status).toBe("unsupported")
      expect(screen.card.closing).toBe("The old screen doesn’t come back.")

      const newer = (status: "supported" | "unsupported", assertions: readonly { expected: string }[]) =>
        buildCardModel({
          status,
          featureId: "scrollback.alt-screen",
          featureName: "Alternate screen",
          subjectKind: "term",
          assertionType: "screenshot",
          exchange: { assertions: assertions as never },
        })
      const kitty = JSON.parse(
        readStoredRunText(
          join(contentDir, "probes-apps/kitty-0.51.1-linux-9b85b93a6a282eafc5a3ec0ea42f0b3a.json"),
          contentDir,
        ),
      ) as { assertions: { featureId: string; expected: string; observed: string }[] }
      const stored = kitty.assertions.filter((assertion) => assertion.featureId === "scrollback.alt-screen")
      expect(stored[0]?.observed).toContain('"k1":44')
      const counted = newer("supported", stored)
      expect(counted.closing).toBe("The history kept only the main screen’s lines.")

      // The picture route's own rule text, pinned beside its test in scrollback-alt-screen-held.test.ts.
      const pictures = newer("unsupported", [
        { expected: "ESC [ ? 1049 keeps the alternate screen's scrollback separate from the primary's" },
      ])
      expect(pictures.closing).toBe("The lines printed after the switch command end up in the history.")
    })

    it("a library that keeps no history says so, from the test's own result (#44175)", async () => {
      const probe = ALL_PROBES.find((entry) => entry.id === "scrollback.alt-screen")
      const result = await probe!.lib!({
        cols: 80,
        feed: () => {},
        getScrollback: () => ({ totalLines: 24, screenLines: 24 }),
        capabilities: {
          hostHistory: { available: false, reason: "a DEC terminal keeps no lines that scroll off the top" },
        },
      } as never)
      expect(result.observation?.outcome).toBe("unsupported")
      const card = buildCardModel({
        status: "unsupported",
        featureId: "scrollback.alt-screen",
        featureName: "Alternate screen",
        subjectKind: "lib",
        assertionType: "buffer_state",
        exchange: { assertions: result.assertions as never },
        parserState: JSON.parse(result.response!),
      })
      // F8 (@cpo/term, repairs-1225-3): the sentence names the scroll history, which is the thing the test reads.
      expect(card.closing).toBe("The library keeps no scroll history.")
    })

    it("a library’s cards for mode 1007 and for clearing the history say what the test saw (#44175)", () => {
      const knows = cardFor(LIB, "modes.alt-scroll-1007", "lib").card
      expect(knows.closing).toBe("The library knows alternate scroll (mode 1007).")

      for (const run of [
        "probes-libs/vt100-0.17.0-linux-e4e1897c-655f-440a-86e9-2cdedb817847.json",
        "probes-libs/vt220-0.17.0-linux-7a00e059-b40f-465d-a116-45604c619961.json",
      ])
        expect(cardFor(run, "erase.screen.scrollback", "lib").card.closing).toBe("The library keeps no scroll history.")
      // A library that has a history keeps the ordinary words.
      expect(cardFor(LIB, "erase.screen.scrollback", "lib").card.closing).not.toContain("keeps no scroll history")
    })

    it("a Supported card says the Expected sentence on both sides, and the stored read sits on the strip", () => {
      const app = cardFor(APP, "cursor.ansi-restore").card
      expect(app.expected?.words).toBe("The cursor is in row 4, column 6")
      expect(app.received?.words).toBe(app.expected?.words)
      expect(app.received?.code).toBe("ESC [ 4;6 R")

      const lib = cardFor(LIB, "sgr.bold", "lib").card
      expect(lib.expected?.words).toBe("The library marks the text as bold")
      expect(lib.received?.words).toBe("The library marks the text as bold")
      expect(lib.received?.value).toBe("Cell “X” has bold")
    })

    it("a stored read goes to the readback field, never into the byte strip", () => {
      const mux = cardFor(
        "probes-mux/tmux-3.8-linux-ff253e1e0bc50eecfa225d540e8bd6c8.json",
        "extensions.osc9-progress",
        "mux",
      ).card
      expect(mux.received?.value).toBe("Stored 37%, then 73%, then no progress")
      expect(mux.received?.code).toBeUndefined()
      expect(mux.received?.words).toBe("The progress is stored, and no progress once it’s cleared")
    })

    it("a readback that only repeats the sentence in another case is dropped, and so is a repeated line", () => {
      const lib = cardFor(
        "probes-libs/kitty-0.51.1-linux-cfb43019-776e-4ce6-b17c-99c8fc10b109.json",
        "extensions.notifications",
        "lib",
      ).card
      expect(lib.received?.words).toBe("The library stores both messages in order")
      expect(lib.received?.value).toBe("Received: “terminfo-notification-A”, “terminfo-notification-B”")

      const bare = cardFor(KITTY, "extensions.osc9-progress").card
      expect(bare.received).toEqual({
        ownSentence: true,
        value:
          "At 37% and 73% the window looked different, 37% repeated the same way, clearing restored the window every time, and neither the made-up command nor the plain notice changed it",
        words: "The window looks different at 37% and 73%, and as before once it’s cleared",
      })
    })

    it("a Supported card gets no strip when the stored read is only the harness's phrase", () => {
      const { card } = cardFor(ALACRITTY, "sgr.bg.256")
      expect(card.received).toEqual({
        ownSentence: true,
        words: "The background has a color of its own, not the default or gray",
      })
    })

    it("library: neither side says what the parser stored, nor names a test's own words", () => {
      const { card } = cardFor(LIB, "device.xtwinops-22", "lib")
      const text = `${card.expected?.words ?? ""} ${card.received?.words ?? ""} ${card.closing}`
      expect(text).not.toMatch(/\b(parser|seed|target|comparison|slot|baseline|placement|control)\b/i)
    })

    it("library fail cards name what the test asked for, and the read that came back separately", () => {
      const restore = cardFor(
        "probes-libs/libvterm-0.3.3-linux-2d974adf-5345-4aa6-bafa-980953111cd2.json",
        "cursor.ansi-restore",
        "lib",
      ).card
      expect(restore.expected?.words).toBe("The cursor is in row 4, column 6")
      expect(restore.received?.words).toBe("The cursor is in row 12, column 18")
      expect(restore.closing).toBe("The cursor is in row 12, column 18.")
      const hide = cardFor(
        "probes-libs/vt100-0.15.0-linux-8ffbe85b-30f8-43cc-a272-8f66c20c77b3.json",
        "cursor.hide",
        "lib",
      ).card
      expect(hide.expected?.words).toBe("The library’s cursor setting goes to hidden and back to shown")
      expect(hide.received?.words).toBe("The library’s cursor setting stays at shown")
      expect(hide.closing).toBe("The library’s cursor setting stays at shown.")
      const title = cardFor(
        "probes-libs/ghostty-0.4.0-linux-38e28a45-a422-4139-8360-247bd4b5b640.json",
        "device.xtwinops-22",
        "lib",
      ).card
      expect(title.expected?.words).toBe("The saved title is back")
      expect(title.received?.words).toBe("The saved title isn’t back")
      expect(title.closing).toBe("The saved title isn’t back.")
      const cells = cardFor(
        "probes-libs/vt100-0.15.0-linux-8ffbe85b-30f8-43cc-a272-8f66c20c77b3.json",
        "sgr.bg.truecolor",
        "lib",
      ).card
      expect(cells.expected?.words).toBe("The library handles CSI 48;2;R;G;B m")
      expect(cells.received?.words).toBe("The library doesn’t handle CSI 48;2;R;G;B m")
      expect(cells.closing).toBe("The library doesn’t handle CSI 48;2;R;G;B m.")
    })

    it("library branches with no nameable demand fall back instead of copying Received into Expected", () => {
      const mode = cardFor(
        "probes-libs/alacritty-0.26.0-linux-26f43180-a48a-4f02-bcbc-af5720ad28e4.json",
        "modes.color-scheme-reporting",
        "lib",
      ).card
      // E6 (@cpo/term, repairs-1225-3): a mode question answered "cannot be turned on" gets an Expected that says
      // what the check needed, so both sides still differ.
      expect(mode.expected?.words).toBe("The mode can be turned on")
      expect(mode.received?.words).not.toBe(mode.expected?.words)
      const cell = cardFor(
        "probes-libs/alacritty-0.26.0-linux-30aa57b2-f889-4188-85f1-6ebab56568a2.json",
        "sgr.underline.double",
        "lib",
      ).card
      expect(cell.expected?.words).toBe("The library marks the text with a double underline")
      expect(cell.received?.words).toBe("The library doesn’t mark the text with a double underline")
      const named = cardFor(
        "probes-libs/alacritty-0.26.0-linux-30aa57b2-f889-4188-85f1-6ebab56568a2.json",
        "input.x10-mouse",
        "lib",
      ).card
      expect(named.expected?.words).not.toBe(named.received?.words)
    })

    it("I1: a card stops at the command that decided it, not at the clean-up after it (#45920)", () => {
      const last = (run: string, feature: string, kind: "term" | "lib" = "lib") =>
        cardFor(run, feature, kind).card.steps.at(-1)
      // Switched on, and the first screen's text was still there: "Turn off" came later and has no part in it.
      expect(
        last("probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json", "modes.altscreen-47")?.code,
      ).toBe("ESC [ ?47 h")
      expect(
        last("probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json", "modes.altscreen-1047")?.code,
      ).toBe("ESC [ ?1047 h")
      expect(
        last("probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json", "modes.alt-screen.enter")
          ?.code,
      ).toBe("ESC [ ?1049 h")
      expect(
        last("probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json", "extensions.clipboard-paste")
          ?.code,
      ).toBe("ESC [ ?2004 h")
      // One tab stop set and one tab; the nine stops set afterwards only restore the usual ones.
      const tab = cardFor(
        "probes-libs/vt100-rust-0.18.1-linux-91fb28f6-1f51-4b55-ae38-71034f3071ca.json",
        "text.hts",
        "lib",
      ).card.steps
      expect(tab.map((one) => one.code)).toEqual(["ESC [ 3 g", "ESC [ 1;6 H", "ESC H", "ESC [ 1;1 H", "HT"])
      // Kitty's library did empty the second screen and failed at a later switch, so every step stays.
      const kitty = cardFor(
        "probes-libs/kitty-0.51.1-linux-11e9a46d-55f8-4b27-bebd-101e48cc258a.json",
        "modes.altscreen-1047",
        "lib",
      ).card.steps
      expect(kitty.filter((one) => one.code === "ESC [ ?47 h").length).toBeGreaterThan(0)
    })

    it("I2: the key press stands right after the command that switched the flags on again (#45920)", () => {
      const codes = cardFor(
        "probes-apps/wezterm-0-unstable-2026-12-10-linux-d841b1c515c5691bdef335fbc0194a2f.json",
        "extensions.kitty-keyboard.report-all-keys",
      ).card.steps.map((one) => one.code)
      expect(codes).toEqual(["ESC [ >9 u", ""])
    })

    it("I3: the spaces a test prints stay visible in its step (#45920)", () => {
      const css = readFileSync(join(process.cwd(), "docs/.vitepress/theme/result-cells.css"), "utf8")
      const rule = (selector: string) => css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)))
      expect(rule(".rc-card--inline .rc-run-w {")).toContain("white-space: pre-wrap")
      expect(rule(".rc-card--inline .rc-run-st > code,")).toContain("white-space: pre;")
    })

    it("J1: Expected and Actual stand under the step that shows the effect, not under the command before it (#45920)", () => {
      const vt100 = "probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json"
      const rust = "probes-libs/vt100-rust-0.18.1-linux-91fb28f6-1f51-4b55-ae38-71034f3071ca.json"
      const shown = (run: string, feature: string) => {
        // As the page does it: a mark the run doesn't prove is taken off first.
        const { steps } = proveRedCard(cardFor(run, feature, "lib").card, feature, {
          assertionType: "buffer_state",
        }).model
        const judged = judgedStepIndex(steps)
        const at = effectStepIndex(feature, steps, judged)
        return [steps[judged]!.words, `${steps[at]!.words} ${steps[at]!.code}`.trim()]
      }
      expect(shown(vt100, "charsets.dec-special")).toEqual(["Select line-drawing charset (G0)", "Print text q"])
      expect(shown(vt100, "charsets.g0-g1-switching")).toEqual(["Select line-drawing charset (G1)", "Print text l"])
      expect(shown(rust, "modes.insert-replace")).toEqual(["Turn on insert mode", "Print text X"])
      expect(shown(rust, "text.hts")).toEqual(["Set a tab stop here", "Tab HT"])
      expect(shown(rust, "cursor.reverse-wrap")[1]).toBe("2 backspaces BS BS")
      // The command is sent once more after the check: the place is above it, at the letter that was checked.
      expect(shown(vt100, "sgr.bg.256")[1]).toBe("Print text Y")
      expect(shown(rust, "text.tbc")).toEqual(["Clear all tab stops", "Tab HT"])
    })

    it("J2: the place never moves above a marked step, nor away from a question that carries the verdict (#45920)", () => {
      const step = (words: string, more: Partial<CardStepRow> = {}): CardStepRow => ({
        num: 1,
        code: "",
        words,
        ...more,
      })
      const tabs = (result?: "pass" | "fail") => [
        step("Clear all tab stops", { underTest: true }),
        step("Clear all tab stops", { underTest: true }),
        step("Tab"),
        step("Clear all tab stops", { underTest: true, ...(result ? { result } : {}) }),
      ]
      expect(effectStepIndex("text.tbc", tabs(), 3)).toBe(2)
      expect(effectStepIndex("text.tbc", tabs("pass"), 3)).toBe(3)
      expect(effectStepIndex("text.tbc", tabs("fail"), 3)).toBe(3)
      const asked = [
        step("Ask for the text color", { result: "fail" }),
        step("Pop color stack"),
        step("Ask for the text color"),
      ]
      expect(effectStepIndex("extensions.osc30101-color-stack-pop", asked, 0)).toBe(0)
      // A test without a row, or one whose steps aren't all there, keeps the judged step.
      expect(effectStepIndex("modes.wrap", tabs(), 1)).toBe(1)
      expect(effectStepIndex("text.hts", [step("Set a tab stop here", { underTest: true })], 0)).toBe(0)
      // The scroll test prints until the speed is set back.
      const scroll = [
        step("Set scroll speed: 9"),
        step("Print text line 1"),
        step("Print text line 2"),
        step("Set scroll speed: 9"),
      ]
      expect(effectStepIndex("modes.decsscls", scroll, 0)).toBe(2)
    })

    it("J5: the 132-column place is the size read while the mode is on, not the one after it is off (#45920)", () => {
      for (const run of [
        "probes-libs/vt100-0.17.0-linux-5d2277dc-3a44-4a32-bbea-e44a6f9bc4f6.json",
        "probes-libs/vt100-rust-0.18.1-linux-91fb28f6-1f51-4b55-ae38-71034f3071ca.json",
      ]) {
        const { steps } = proveRedCard(cardFor(run, "modes.deccolm", "lib").card, "modes.deccolm", {
          assertionType: "buffer_state",
        }).model
        const judged = judgedStepIndex(steps)
        const at = effectStepIndex("modes.deccolm", steps, judged)
        expect(steps[judged]!.code).toBe("ESC [ ?3 h")
        expect(steps[at]!.code).toBe("ESC [ 18 t")
        expect(steps[at + 1]!.code).toBe("ESC [ ?3 l")
      }
    })

    it("J6: a passed card proved by a reply shows it under the question that got it (#45920)", () => {
      const step = (words: string, code: string, more = {}) => ({ num: 1, words, code, ...more })
      const steps = [
        step("Move to column 15", "ESC [ 15 `", { underTest: true }),
        step("Ask where the cursor is", "ESC [ 6 n", { result: "pass" as const }),
        step("Check that the terminal is listening", "ESC [ c", { result: "pass" as const }),
      ]
      expect(judgedStepIndex(steps)).toBe(0)
      expect(effectStepIndex("cursor.hpa", steps, 0, true)).toBe(1)
      expect(effectStepIndex("cursor.hpa", steps, 0)).toBe(0)
    })

    it("J7: a library that passes the ID question shows the ID it sent back (#45920)", () => {
      const passed = cardFor(
        "probes-libs/vterm-0.17.0-linux-ded59949-9a33-42d8-be60-0f7522cc0c99.json",
        "device.primary-da",
        "lib",
      )
      expect(passed.card.verdict?.tone).toBe("ok")
      expect(passed.card.received?.code).toBe("ESC [ ?62;4 c")
    })

    it("J8: a passed card whose answer may not be published says that one came, never that none did (#45920)", () => {
      const { card } = cardFor(
        "probes-apps/xterm-414-linux-91ad08a6cf3f89c3e8517f74aada9850.json",
        "device.tertiary-da",
      )
      expect(card.verdict?.tone).toBe("ok")
      expect(card.received).toMatchObject({
        withheld: true,
        codeNote: "An answer came, but we don’t publish its value",
      })
      // The build check wants bytes under Expected: they are a labelled example, never this run's own reply.
      expect(card.expected).toMatchObject({ code: "ESC P!|00000000 ESC \\", codeNote: "For example, from WezTerm" })
      expect(card.received?.code).toBeUndefined()
    })

    it("J9: a library's text test shows the letters it stored, not their plain style (#45920)", () => {
      const run = "probes-libs/vterm-0.17.0-linux-ded59949-9a33-42d8-be60-0f7522cc0c99.json"
      const value = (test: string) => cardFor(run, test, "lib").card.received?.value
      expect(value("text.backspace")).toBe("Before “AB”, after “AC”")
      expect(value("text.cr")).toBe("Before “AB”, after “CB”")
      expect(value("text.newline")).toBe("Row 1 starts with “A”, row 2 with “B”")
      expect(value("text.wrap")).toBe("Row 1 ends with “X”, row 2 starts with “X”")
      expect(value("modes.auto-wrap")).toBe("Row 1 ends with “X”, row 2 starts with “Y”")
    })

    it("J10: a passed reverse wrap shows the read with the mode on, not the comparison with it off (#45920)", () => {
      const { card } = cardFor(
        "probes-apps/ghostty-1.4.0-linux-3388db352a3e460aede2e35f758e33ce.json",
        "cursor.reverse-wrap",
      )
      expect(card.received?.code).toMatch(/^ESC \[ 1;\d+ R$/)
      const judged = judgedStepIndex(card.steps)
      const at = effectStepIndex("cursor.reverse-wrap", card.steps, judged, true)
      expect(card.steps[at]).toMatchObject({ words: "Ask where the cursor is", result: "pass" })
      expect(card.steps.findIndex((one) => one.words === "Turn off reverse wrap")).toBeGreaterThan(at)
      expect(card.steps.filter((one) => one.words.endsWith("“At 2;1”"))).toHaveLength(1)
    })

    it("Kitty's color test marks the answered question, not the clean-up after it (#45888)", () => {
      const libFiles = storedRuns(contentDir)
        .filter((path) => path.includes("/probes-libs/"))
        .map((path) => basename(path))
      const cards = libFiles
        .filter((name) => name.startsWith("kitty-0.51.1-"))
        // Runs of one or two tests are stored too, so not each of them answers this one.
        .filter((name) => traceOf(`probes-libs/${name}`).document.featureResults["extensions.osc21-kitty-color"])
        .map((name) => cardFor(`probes-libs/${name}`, "extensions.osc21-kitty-color", "lib").card)
        .filter((card) => card.steps.some((step) => step.words.startsWith("Set the text color")))
      expect(cards.length).toBeGreaterThan(0)
      for (const card of cards) {
        const marked = card.steps.filter((step) => step.result === "pass").map((step) => step.words)
        expect(marked).toEqual(["Ask for the text color (OSC 21)"])
        expect(card.steps.at(-1)?.words).toBe("Set the text color (OSC 21)")
        // The page draws no box for a question that is itself under test, only "It answered …" (ResultEvidenceCell.vue).
        const at = judgedStepIndex(card.steps)
        expect(card.steps[at]).toMatchObject({ words: "Ask for the text color (OSC 21)", result: "pass" })
        expect(card.steps[at]?.underTest).toBeUndefined()
      }
    })

    it("J11: a passed library card never prints the name of a stored field (#45920)", () => {
      const libFiles = storedRuns(contentDir)
        .filter((path) => path.includes("/probes-libs/"))
        .map((path) => basename(path))
      const run = "probes-libs/vterm-0.17.0-linux-ded59949-9a33-42d8-be60-0f7522cc0c99.json"
      const received = (test: string) => cardFor(run, test, "lib").card.received
      expect(received("modes.mouse-sgr")?.value).toBe("It knows mode 1006: on after setting it")
      expect(received("text.wide.emoji-zwj")?.value).toBe("Width: 2 columns")
      // Two columns only after the setting: the first read alone would contradict the sentence.
      const ghostty = libFiles.find((name) => name.startsWith("ghostty-native-1.1.0-"))!
      expect(cardFor(`probes-libs/${ghostty}`, "text.wide.emoji-vs16", "lib").card.received?.value).toBe(
        "Width: 1 column at first, 2 columns with mode 2027 on",
      )
      // WezTerm's library never got mode 2027: its own switch made the emoji wide.
      const wezterm = libFiles
        .filter((name) => name.startsWith("wezterm-"))
        .filter((name) => traceOf(`probes-libs/${name}`).document.featureResults["text.wide.emoji-vs16"])
        .map((name) => cardFor(`probes-libs/${name}`, "text.wide.emoji-vs16", "lib").card.received?.value)
      expect(wezterm).toContain("Width: 1 column at first, 2 columns with UnicodeVersion=14")
      expect(wezterm.join()).not.toContain("2027")
      expect(received("scrollback.accumulate")?.value).toBe("Lines in the history: 0 before, 11 after")
      expect(received("extensions.osc8")?.value).toBe("“LINK” links to https://example.com/osc8-proof")
      expect(received("scrollback.alt-screen")).toBeDefined()
      expect(received("scrollback.alt-screen")?.value).toBeUndefined()
    })

    it("J12: a passed wrap without a marked read stands under the read of the round with auto-wrap on (#45920)", () => {
      const run = "probes-apps/terminal-app-2.15-macos-ff59a3b27ddab3d5b17d823e9108b38a.json"
      for (const test of ["text.wrap", "modes.auto-wrap"]) {
        const { card } = cardFor(run, test)
        const at = effectStepIndex(test, card.steps, judgedStepIndex(card.steps), true)
        expect(card.steps[at]?.words, test).toMatch(/^Ask where the cursor is/)
        expect(card.steps[at - 2]?.words, test).toBe("Turn on auto-wrap")
      }
    })

    it("J4: every row of the table names a real test (#45920)", () => {
      const known = JSON.parse(readFileSync(join(contentDir, "features.json"), "utf8")) as Record<string, unknown>
      expect(Object.keys(EFFECT_SHOWS_AT).filter((id) => !(id in known))).toEqual([])
    })

    it("J3: the cursor moves a reader needs are listed (#45920)", () => {
      const checksum = cardFor(
        "probes-apps/conhost-10.0.26100.34029-windows-713f41901c50bccf6d87fd715fc80545.json",
        "editing.decrqcra",
      ).card.steps.map((one) => one.words)
      expect(checksum).toContain("Print “F” at 1;5")
    })

    it("E11: a library that drops the wide sample says so, and no step carries the mark (repairs-1225-3)", () => {
      const dropped = cardFor(
        "probes-libs/vt100-0.17.0-linux-e4e1897c-655f-440a-86e9-2cdedb817847.json",
        "text.wide.emoji-flags",
        "lib",
      ).card
      expect(dropped.expected?.words).toBe("The flag is one character, two columns wide")
      expect(dropped.received).toMatchObject({ words: "The library drops even a plain emoji", droppedSample: true })
      expect(dropped.steps.some((one) => one.result !== undefined)).toBe(false)
      expect(dropped.verdict?.text).toBe("The library drops even a plain emoji.")
      // A library that stores the sample as two cells still says it split, and its sample step carries the mark.
      const split = cardFor(
        "probes-libs/libvterm-0.3.3-linux-42de3ebd-afa2-4e37-b91e-7fdb481f333a.json",
        "text.wide.emoji-flags",
        "lib",
      ).card
      expect(split.received?.words).toBe("The flag splits into two one-column letters")
      expect(split.steps.filter((one) => one.result === "fail")).toHaveLength(1)
    })

    it("one stored case each: a mux no-pass, a log line, mode answers 0, 4 and 2, and an invalid token", () => {
      const nopass = cardFor(
        "probes-mux/screen-5.0.3-linux-d8d79b06152b6ae1c0f24d620d21c187.json",
        "extensions.osc22-pointer",
        "mux",
        "The multiplexer did not send OSC 22 to the outer terminal; its forwarding control arrived, so the path was open.",
      ).card
      expect(nopass.received?.words).toBe("The multiplexer doesn’t pass the command on")
      const logged = cardFor(
        "probes-apps/kitty-0.51.1-linux-8ab7e181f64bafd912fd9b36f041e478.json",
        "extensions.osc113-reset-pointer-fg",
      ).card
      // The run set no color, so the card claims only what the terminal's own log line proves.
      expect(logged.expected?.words).toBe("Test handles OSC 113")
      expect(logged.topLine).toBe("Test doesn’t handle OSC 113")
      expect(logged.received).toEqual({
        words: "Test doesn’t handle OSC 113",
        code: "Unknown OSC escape code: 113",
        fullCode: "[PARSE ERROR] Unknown OSC escape code: 113",
        differs: [25, 28],
        codeNote: "From Test’s own log",
      })
      const wide = cardFor(
        "probes-libs/alacritty-0.26.0-linux-30aa57b2-f889-4188-85f1-6ebab56568a2.json",
        "text.wide.emoji-zwj",
        "lib",
      ).card
      expect(wide.expected).toMatchObject({ words: "The emoji is two columns wide", code: "width = 2" })
      expect(wide.received).toMatchObject({
        words: "The emoji is six columns wide",
        code: "width = 6",
        differs: [8, 9],
      })
      const unknownMode = cardFor(
        "probes-apps/alacritty-0.17.0-macos-db9fab984ee9fbf4e727e19f2b2795dd.json",
        "extensions.osc5522-clipboard",
      ).card
      expect(unknownMode.expected?.words).toBe("The terminal knows the clipboard protocol from OSC 5522 (mode 5522)")
      expect(unknownMode.topLine).toBe("The terminal doesn’t know the clipboard protocol from OSC 5522 (mode 5522)")
      const offMode = cardFor(
        "probes-apps/iterm2-3.7.9-macos-ba314701f23289dcd29363ebb71e5566.json",
        "modes.decsclm",
      ).card
      expect(offMode.expected?.words).toBe("The mode can be turned on")
      expect(offMode.topLine).toBe("Smooth scrolling (mode 4) is always off")
      const resetMode = cardFor(
        "probes-apps/ghostty-1.4.0-macos-de40b0b092a32f1f3e50207589d6f26a.json",
        "modes.decsscls",
      ).card
      // DECSSCLS is a scroll-speed write, not a mode question: the run measured that the scroll did not slow, and
      // the card says that rather than "smooth scrolling (mode 4) is off" (#45920 D12).
      expect(resetMode.expected?.words).toBe("The scroll slows to the chosen speed")
      expect(resetMode.topLine).toBe("The scroll doesn’t slow to the chosen speed")
      const invalidToken = buildCardModel({
        status: "unsupported",
        featureId: "extensions.osc7577-token",
        featureName: "OSC 7577 program resume token",
        assertionType: "process_environment",
        traceEvidence: ["it set OSC7577_TOKEN to a value we don't show (10 bytes, not text the test sent)"],
        exchange: { withheldReply: true },
      })
      expect(invalidToken.expected?.words).toBe("The token is set")
      expect(invalidToken.topLine).toBe("The token isn’t valid")
    })

    it("a mode-9 question is answered in mode words, never as a click (@cpo/term 24 Dec, #45920 point 3)", () => {
      // iTerm2 3.7.10's own stored cell: the whole test is the question "do you know mode 9?" and its DECRPM answer,
      // "4 = always off". No click was made, so no sentence on the card may claim one.
      const modeNine = buildCardModel({
        status: "unsupported",
        featureId: "input.x10-mouse",
        featureName: "X10 Mouse Tracking (9)",
        shortSubjectName: "iTerm2",
        subjectKind: "term",
        assertionType: "query_reply",
        traceEvidence: ["The terminal sent back ESC [ ?9;4 $ y."],
        exchange: {
          events: [{ kind: "query", sequence: "\u001b[?9$p\u001b[c", reason: "reply", match: ["\u001b[?9;4$y", "4"] }],
          withheldReply: false,
          assertions: [{ kind: "negative", expected: "DECRPM mode 9 can be set" }],
        } as never,
      })
      // E6 (@cpo/term, repairs-1225-3): the Expected says what the question needed and names no single passing reply.
      expect(modeNine.expected?.words).toBe("The mode can be turned on")
      expect(modeNine.expected?.code).toBeUndefined()
      expect(modeNine.expected?.codeNote).toBe("1 = on")
      expect(modeNine.topLine).toBe("X10 mouse reporting (mode 9) is always off")
      expect(modeNine.steps.map((step) => step.words)).toEqual([
        "Ask: do you know mode 9?",
        "Check that the terminal is listening",
      ])
    })

    it("app unsupported cards say what came, never that the key or the wheel worked", () => {
      const key = cardFor(
        "probes-apps/alacritty-0.17.0-linux-984b034da17ca52406e50e60a3b88bc4.json",
        "input.xtest-key",
      ).card
      expect(key.closing).toBe("Ctrl+A doesn’t send the Ctrl+A code.")
      const wheel = cardFor(
        "probes-apps/alacritty-0.17.0-linux-984b034da17ca52406e50e60a3b88bc4.json",
        "modes.alt-scroll-1007",
      ).card
      expect(wheel.expected?.code).toBe("ESC [ A")
      expect(wheel.received?.words).toBe("The mouse wheel sends the arrow key in its other form")
      expect(wheel.closing).toBe("The mouse wheel sends the arrow key in its other form.")
      const mode = cardFor(
        "probes-apps/terminal-app-2.15-macos-1454a32cbff71a78a0b06d7579de22f5.json",
        "device.decrpm",
      ).card
      expect(mode.expected?.words).toBe("The terminal answers with the state of mode 7")
      expect(mode.expected?.words).not.toBe(mode.received?.words)
    })

    it("a 1049 row is marked on the last restore, where the run reads the effect (#45920)", () => {
      const declared: Readonly<Record<string, string>> = {
        "modes.alt-screen.enter": "ESC [ ? 1049 h",
        "modes.alt-screen.exit": "ESC [ ? 1049 l",
      }
      for (const [featureId, declaredSequence] of Object.entries(declared)) {
        const card = buildCardModel({
          status: "supported",
          featureId,
          featureName: featureId,
          assertionType: "screenshot",
          declaredSequence,
          captures: {
            observed: { url: `/api/v3/captures/${"c".repeat(64)}.png`, sha256: "c".repeat(64), width: 100, height: 24 },
          },
          hasExpectedPicture: true,
          exchange: {
            events: [
              {
                kind: "write",
                sequence: "\x1b[?1049l\x1b[0m\x1b[2J\x1b[HPRIMARY\x1b[?1049h\x1b[0m\x1b[2J\x1b[HALTONLY",
              },
              { kind: "write", sequence: "\x1b[3;1H" },
              { kind: "write", sequence: "\x1b[?1049l" },
            ],
            assertions: [
              {
                kind: "positive",
                expected: `${featureId}: the primary marker is restored after "\u001b[?1049l"`,
                observed: "",
              },
            ],
          },
        })
        const marked = card.steps.filter((step) => step.underTest && step.result !== undefined)
        expect(marked).toHaveLength(1)
        expect(marked[0]).toEqual(expect.objectContaining({ code: "ESC [ ?1049 l", result: "pass" }))
        const leaves = card.steps.flatMap((step, index) => (step.code === "ESC [ ?1049 l" ? [index] : []))
        expect(leaves.length).toBeGreaterThan(1)
        expect(card.steps.indexOf(marked[0]!)).toBe(leaves.at(-1))
      }
    })
  })
})

describe("classifyUntestableCause #39485 — specific causes for every untestable corpus family", () => {
  const cases: ReadonlyArray<{
    readonly label: string
    readonly featureId: string
    readonly subjectKind: "term" | "mux" | "lib"
    readonly rawReason: string
    readonly expectedCause: string
    readonly expectedText: RegExp
  }> = [
    {
      label: "DECRPM recognized; effect not tested (bracketed paste)",
      featureId: "modes.bracketed-paste",
      subjectKind: "term",
      rawReason:
        "Recognized; effect not tested: DECRPM mode 2004 returned reset (Ps 2), and bracketed-paste effect needs owned clipboard, key injection and input readback",
      expectedCause: "mode-recognized-effect-untested",
      expectedText: /recognized mode 2004.*DECRPM/i,
    },
    {
      label: "DECRQM recognized; effect not tested (insert-replace)",
      featureId: "modes.insert-replace",
      subjectKind: "term",
      rawReason:
        "Recognized; effect not tested: DECRQM mode 4 reads set (Ps 1) after CSI 4 h and reset (Ps 2) after CSI 4 l, and the IRM effect needs owned cell readback",
      expectedCause: "mode-recognized-effect-untested",
      expectedText: /recognized insert\/replace mode.*DECRPM/i,
    },
    {
      label: "emoji-flags needs a screenshot route (app)",
      featureId: "text.wide.emoji-flags",
      subjectKind: "term",
      rawReason:
        "Flag drawing needs a screenshot route: a cursor advance of two cannot tell one flag from two narrow letters",
      expectedCause: "needs-screenshot-route",
      expectedText: /screenshot route/i,
    },
    {
      label: "emoji-flags needs a screenshot route (mux)",
      featureId: "text.wide.emoji-flags",
      subjectKind: "mux",
      rawReason:
        "Flag drawing needs a screenshot route: a cursor advance of two cannot tell one flag from two narrow letters",
      expectedCause: "needs-screenshot-route",
      expectedText: /screenshot route/i,
    },
    {
      label: "scrollback no pane read on this app",
      featureId: "scrollback.accumulate",
      subjectKind: "term",
      rawReason: "no pane read on this app",
      expectedCause: "no-pane-read",
      expectedText: /can’t read this terminal’s scroll history/,
    },
    {
      label: "East Asian ambiguous missing run locale",
      featureId: "unicode.east-asian-ambiguous",
      subjectKind: "term",
      rawReason: "The run does not name its locale, so the width a program expects is unknown",
      expectedCause: "missing-run-locale",
      expectedText: /locale/i,
    },
    {
      label: "East Asian ambiguous non-UTF-8 locale",
      featureId: "unicode.east-asian-ambiguous",
      subjectKind: "term",
      rawReason: "C is not a UTF-8 locale, so wcwidth gives no width for this sample",
      expectedCause: "non-utf8-locale",
      expectedText: /UTF-8 locale/i,
    },
    {
      label: "East Asian ambiguous CJK locale",
      featureId: "unicode.east-asian-ambiguous",
      subjectKind: "term",
      rawReason: "ja_JP.UTF-8 is a CJK locale, where C libraries disagree on ambiguous width",
      expectedCause: "cjk-ambiguous-locale",
      expectedText: /CJK locale/i,
    },
    {
      label: "synchronized output mux DECRPM no reply + no paint hold",
      featureId: "modes.synchronized-output",
      subjectKind: "mux",
      rawReason:
        "Untestable (no way to tell): DECRPM 2026 got no reply, and the same-run paint pair showed no hold (no-set control painted 12 ms after its write)",
      expectedCause: "sync-output-no-reply-or-hold",
      expectedText: /mode 2026, and the screen didn’t show whether it waited/,
    },
    {
      label: "font ligatures launched with non-ligature font",
      featureId: "extensions.font-ligatures",
      subjectKind: "term",
      rawReason:
        "Untestable on this run: the capture was launched with DejaVu Sans Mono, a face without programming-ligature substitutions; the criterion requires a ligature font",
      expectedCause: "font-without-ligatures",
      expectedText: /font without programming-ligature/i,
    },
    {
      label: "OSC 0 keeps no separate icon label",
      featureId: "extensions.osc0-icon-title",
      subjectKind: "term",
      rawReason:
        "OSC 0 set the window title; this terminal keeps no icon label apart from the title, so the icon half cannot be read",
      expectedCause: "no-separate-icon-label",
      expectedText: /no icon label apart from the window title/i,
    },
    {
      label: "finalizeVisualResult mux outer-terminal wording",
      featureId: "modes.xtpushcolors",
      subjectKind: "mux",
      rawReason: "no change observed; unchanged effect could have stopped at screen or its outer terminal kitty",
      expectedCause: "mux-or-outer-no-change",
      expectedText: /multiplexer or its outer terminal/i,
    },
    {
      label: "library reported setup sequence as unhandled",
      featureId: "device.xtwinops-22",
      subjectKind: "lib",
      rawReason:
        "device.xtwinops-22: the library reported its setup sequence as unhandled; the dependent effect cannot be observed in this run.",
      expectedCause: "lib-prereq-setup-unhandled",
      expectedText: /doesn’t handle a command this test needs first/,
    },
    {
      label: "xterm.js headless: color answered only in a browser",
      featureId: "extensions.osc11-bg-color",
      subjectKind: "lib",
      rawReason:
        "Untestable (headless package): @xterm/headless 6.0.0 raises a color event and answers nothing itself.",
      expectedCause: "lib-headless-package",
      expectedText: /leaves this to the app\. xterm\.js in a browser handles it by itself\./,
    },
    {
      label: "xterm.js headless: size answered in a browser once allowed",
      featureId: "device.xtwinops-14",
      subjectKind: "lib",
      rawReason:
        "Untestable (headless package, once the app allows it): @xterm/headless 6.0.0 only raises an event for this size.",
      expectedCause: "lib-headless-package-allowed",
      expectedText: /answers by itself once the app allows it/,
    },
    {
      label: "library without a scrollback of its own",
      featureId: "scrollback.accumulate",
      subjectKind: "lib",
      rawReason: "Untestable: libvterm hands lines that scroll off to the app and keeps no history of its own.",
      expectedCause: "lib-no-history",
      expectedText: /keeps no lines that scroll off the top/,
    },
    {
      label: "library without a title stack",
      featureId: "device.xtwinops-22",
      subjectKind: "lib",
      rawReason: "Untestable: Kitty's library keeps no title stack; its app does.",
      expectedCause: "lib-no-title-stack",
      expectedText: /doesn’t remember earlier titles/,
    },
    {
      label: "library without a mouse encoder",
      featureId: "input.x10-mouse",
      subjectKind: "lib",
      rawReason: "Untestable: the library keeps the mouse setting and has no mouse encoder; the app writes the report.",
      expectedCause: "lib-no-mouse-encoder",
      expectedText: /^The library doesn’t turn clicks into codes; that’s left to the app that uses it\.$/,
    },
    {
      label: "library whose hook gets known and unknown commands alike",
      featureId: "extensions.osc7-cwd",
      subjectKind: "lib",
      rawReason:
        "Untestable (no way to tell): the library gives no sign whether it knows this command; its hook receives known and unknown commands alike.",
      expectedCause: "lib-no-sign",
      expectedText: /^The library doesn’t say whether it knows this command\. An app can catch the command/,
    },
    {
      label: "library without a key encoder",
      featureId: "input.modify-other-keys",
      subjectKind: "lib",
      rawReason:
        "vterm.js exports createVtermScreen and its Screen byte parser and state readers, and no key-event-to-byte encoder",
      expectedCause: "lib-no-key-encoder",
      expectedText:
        /^The library has no function that turns keys into the codes of this mode; that’s left to the app that uses it\.$/,
    },
    {
      label: "library without a paste encoder",
      featureId: "extensions.clipboard-paste",
      subjectKind: "lib",
      rawReason:
        "alacritty_terminal 0.26.0 exports Term and public TermMode::BRACKETED_PASTE state, but no paste or bracketed-paste encoder; application paste wrapping is outside this library",
      expectedCause: "lib-no-paste-encoder",
      expectedText: /^The library doesn’t turn pastes into codes; that’s left to the app that uses it\.$/,
    },
    {
      label: "xterm.js headless: pastes marked only in a browser",
      featureId: "extensions.clipboard-paste",
      subjectKind: "lib",
      rawReason:
        "@xterm/headless 6.0.0 exports Terminal and public modes.bracketedPasteMode state; input() takes already encoded bytes and onData reports output; it has no paste or bracketed-paste encoder",
      expectedCause: "lib-headless-package",
      expectedText: /^The headless package leaves this to the app\. xterm\.js in a browser handles it by itself\.$/,
    },
    {
      label: "Kitty's key function without this mode",
      featureId: "input.modify-other-keys",
      subjectKind: "lib",
      rawReason:
        "Kitty 0.49.2 (b2cb8712) public kitty.fast_data_types Screen exposes cursor_key_mode and current_key_encoding_flags(); encode_key_for_tty has no modifyOtherKeys state or level selector",
      expectedCause: "lib-key-encoder-no-mode",
      expectedText: /can turn keys into codes, but its function for that has no option for this mode/,
    },
    {
      label: "Kitty's keypad mode, whose Screen handlers are empty stubs",
      featureId: "modes.application-keypad",
      subjectKind: "lib",
      rawReason:
        "Untestable (no way): Kitty 0.51.1 handles DECKPAM/DECKPNM only in the GUI; its public Screen has no keypad-state reader, and encode_key_for_tty has no keypad input.",
      expectedCause: "lib-empty-keypad",
      expectedText: /^The library ignores the keypad commands, and our test setup can’t send it a keypad key\.$/,
    },
    {
      label: "library that keeps marks A, B and C but not D",
      featureId: "extensions.semantic-prompts",
      subjectKind: "lib",
      rawReason:
        "WezTerm tattoy-wezterm-term 0.1.0-fork.5: OSC 133 D retains no command-exit status, so the public semantic marks cannot expose a complete prompt-command cycle.",
      expectedCause: "lib-marks-no-end",
      expectedText: /keeps the marks for prompt, command and output, but not the end of a command \(D\)\.$/,
    },
    {
      label: "library that asks its app for the answer",
      featureId: "device.secondary-da",
      subjectKind: "lib",
      rawReason:
        "Untestable (app, no reply): libghostty-vt asks the app for this answer, and our test's app gives it none.",
      expectedCause: "lib-asks-app",
      expectedText: /asks the app for this answer, and the app in our test gives it none/,
    },
    {
      label: "library that answers only when its app takes the reports",
      featureId: "extensions.osc7501-query",
      subjectKind: "lib",
      rawReason:
        "Untestable (app, no reply): libghostty-vt answers this only when the app takes the reports, and our test's doesn't.",
      expectedCause: "lib-app-takes-reports",
      expectedText:
        /^The library answers this only when the app takes the status reports. The app in our test doesn’t.$/,
    },
    {
      label: "xterm.js without a clipboard to read",
      featureId: "extensions.osc52-read",
      subjectKind: "lib",
      rawReason:
        "Untestable: @xterm/headless 6.0.0 has no clipboard and leaves both writing and reading it to the app.",
      expectedCause: "lib-no-clipboard-add-on",
      expectedText: /^The library has no clipboard of its own; the app that uses it has to bring one\.$/,
    },
    {
      label: "xterm.js without a clipboard to write",
      featureId: "extensions.osc52-write",
      subjectKind: "lib",
      // The newer sentence names no version (library-text-versions.test.ts); stored results keep the older one above.
      rawReason: "Untestable: @xterm/headless has no clipboard and leaves both writing and reading it to the app.",
      expectedCause: "lib-no-clipboard-add-on",
      expectedText: /^The library has no clipboard of its own; the app that uses it has to bring one\.$/,
    },
    {
      label: "library whose text color starts unset",
      featureId: "extensions.osc10-fg-color",
      subjectKind: "lib",
      rawReason:
        "Untestable (app): the headless libghostty-vt 1.1.0 foreground starts unset. A later set-and-query succeeds and does not reveal the app's default.",
      expectedCause: "lib-no-default-color",
      expectedText: /has no theme colors until the app that uses it sets them/,
    },
    {
      label: "library sixel has no raster and no cell pixel geometry",
      featureId: "extensions.sixel",
      subjectKind: "lib",
      rawReason:
        "This run retains the sixel payloads at row/col (0,0 and 2,0) but the subject has no raster and no cell pixel geometry, so rendered sixel pixels cannot be observed.",
      expectedCause: "lib-no-pixel-renderer",
      expectedText: /draws nothing itself/,
    },
    {
      label: "library has no font metrics / physical cell pixels",
      featureId: "device.xtwinops-16",
      subjectKind: "lib",
      rawReason:
        "The subject has no font metrics; its reply ESC[6;0;0t (this run's raw) is a deliberate unknown (#31710). No physical cell pixel size exists.",
      expectedCause: "lib-no-font-metrics",
      expectedText: /no rendered font or physical cell/i,
    },
    {
      label: "library requires OS-level XTEST key injection",
      featureId: "input.modify-other-keys",
      subjectKind: "lib",
      rawReason:
        "For this captured ghostty 1.3.1 library context, input.modify-other-keys requires OS-level XTEST key injection. The frozen library callback selects os-input.",
      expectedCause: "lib-no-os-surface",
      expectedText: /no window, so it can’t receive keys or clicks/,
    },
    {
      label: "library click handled only in app Surface",
      featureId: "input.kitty-click-events",
      subjectKind: "lib",
      rawReason:
        "Untestable: Ghostty 1.3.1 core stores click_events, but only Surface acts on a click, and Surface is the app.",
      expectedCause: "lib-no-os-surface",
      expectedText: /no window, so it can’t receive keys or clicks/,
    },
    {
      label: "library mouse-encoding reader not wired",
      featureId: "input.button-event-mouse",
      subjectKind: "lib",
      rawReason:
        "Untestable: Ghostty 1.3.1 libghostty-vt exposes encodeMouse, but @termless/ghostty-native does not wire a mouse-encoding reader yet.",
      expectedCause: "lib-no-mouse-encoder",
      expectedText: /^The library doesn’t turn clicks into codes; that’s left to the app that uses it\.$/,
    },
    {
      label: "library font ligatures draws no glyphs",
      featureId: "extensions.font-ligatures",
      subjectKind: "lib",
      rawReason: "Ligatures are drawn by the glyph renderer; a library draws no glyphs.",
      expectedCause: "renderer-ligatures-only",
      expectedText: /renderer/i,
    },
    {
      label: "library WezTerm owns history but no user viewport",
      featureId: "scrollback.viewport-hold-output",
      subjectKind: "lib",
      rawReason:
        "WezTerm Screen library subject (tattoy-wezterm-term 0.1.0-fork.1) owns history and stable rows but no user viewport.",
      expectedCause: "lib-no-viewport",
      expectedText: /no view that could scroll/,
    },
    {
      label: "library Ghostty WASM omits host reply",
      featureId: "device.dsr-996-color-scheme",
      subjectKind: "lib",
      rawReason:
        "Ghostty WASM artifact 1f23e13d: Termless vendor/ghostty-web/ghostty-wasm-api.patch:821-823 keeps .color_scheme a no-op ('Not supported in WASM context').",
      expectedCause: "lib-wasm-omits-reply",
      expectedText: /WASM build.*omits/i,
    },
  ]

  it("maps every non-fallback corpus reason family to an accurate cause and truthful caption", () => {
    for (const c of cases) {
      const cause = classifyUntestableCause(c.featureId, c.subjectKind, c.rawReason)
      expect(cause, c.label).toBe(c.expectedCause)
      const card = buildCardModel({
        status: "untestable",
        featureId: c.featureId,
        featureName: c.featureId,
        subjectKind: c.subjectKind,
        untestableCause: cause,
      })
      expect(card.measured, c.label).toBe(false)
      expect(card.closing, c.label).toMatch(c.expectedText)
      expect(card.closing, c.label).not.toMatch(/This sequence has no query reply/i)
      expect(validateUntestableCard(card, c.label), c.label).toEqual([])
    }
  })

  it("never fabricates 'no query reply' when an unknown feature hits no-readback-surface", () => {
    const card = buildCardModel({
      status: "untestable",
      featureId: "unknown.future-feature",
      featureName: "Future feature",
      subjectKind: "term",
      untestableCause: "no-readback-surface",
    })
    expect(card.closing).not.toMatch(/This sequence has no query reply/i)
    expect(validateUntestableCard(card, "unknown-no-readback-surface")).toEqual([])
  })
})

describe("measured soon and the bar tooltip (rules 16, 17)", () => {
  it("leaves a context out of the ranking under half decided, and names its system", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `feature.${String(i)}`)
    expect(decidedShare({ counts: { supported: 3, unsupported: 1, untestable: 6 }, catalogIds: ids })).toEqual({
      decided: 4,
      total: 10,
      share: 0.4,
      measuredSoon: true,
    })
    expect(decidedShare({ counts: { supported: 3, unsupported: 2 }, catalogIds: ids }).measuredSoon).toBe(false)
    expect(decidedShare({ counts: {}, catalogIds: [] }).share).toBe(0)
    expect(
      subjectTooltip({ id: "alacritty", os: "linux", osVersion: "7.0.0-43-generic", mux: "tmux", outerTerminal: null }),
    ).toBe("alacritty · linux 7.0.0-43-generic · tmux")
  })

  it("an open card on a Measured soon terminal says so, and keeps the reason elsewhere", async () => {
    const { buildCardModel } = await import("../docs/.vitepress/theme/card-explain.ts")
    const open = (measuredSoon: boolean) =>
      buildCardModel({ status: "probe-todo", featureId: "sgr.bold", featureName: "Bold", measuredSoon })
    expect(open(true).closing).toBe("Not measured here yet.")
    expect(open(false).closing).toBe("We don't have a result for this yet.")
  })

  it("a withdrawn cell reads No result with its own sentence, on a Measured soon terminal too", async () => {
    const { buildCardModel } = await import("../docs/.vitepress/theme/card-explain.ts")
    const withdrawn = (measuredSoon?: boolean) =>
      buildCardModel({
        status: undefined,
        featureId: "modes.deccolm",
        featureName: "DECCOLM 80/132 column switch (?3)",
        measuredSoon,
        reopenedReason: "We asked the terminal but didn't check the width itself; it gets measured again",
      })
    expect(withdrawn().measured).toBe(false)
    const sentence = "We asked the terminal but didn't check the width itself; it gets measured again."
    expect(withdrawn().closing).toBe(sentence)
    expect(withdrawn(true).closing).toBe(sentence)
  })
})

describe("the step that decides a result shows the command it sent", () => {
  const copy = "ESC [ 1;1;2;5;1;5;10 $ v"
  it("a long command stands whole on its own line when it decides, and is left out of a step that prepares", async () => {
    const { cardStepCode } = await import("../docs/.vitepress/theme/card-explain.ts")
    const step = { num: 1, words: "", code: "ESC [ 1;1;2;5…", fullCode: copy }
    expect(cardStepCode({ ...step, result: "fail" })).toEqual({ code: copy, ownLine: true, whole: true })
    expect(cardStepCode(step)).toEqual({ code: "", whole: false })
    expect(cardStepCode({ num: 1, words: "", code: "ESC [ 1 m" })).toEqual({ code: "ESC [ 1 m", whole: true })
  })

  it("a picture shows its start and its size in words", async () => {
    const { cardStepCode } = await import("../docs/.vitepress/theme/card-explain.ts")
    const shown = (code: string) => cardStepCode({ num: 1, words: "", code: "…", fullCode: code, result: "pass" })
    expect(shown(`ESC P0;1;0q${"~".repeat(1204)} ESC \\`)).toMatchObject({
      code: "ESC P0;1;0q",
      size: "1,204 bytes of image data",
    })
    expect(shown(`ESC ]1337;File=inline=1:${"iVBO".repeat(50)} BEL`)).toMatchObject({
      code: "ESC ]1337;File=inline=1:",
      size: "200 bytes of image data",
    })
    expect(shown(`ESC ]7501;state=working:msg=${"eHh4".repeat(50)} ESC \\`)).toMatchObject({
      code: "ESC ]7501;state=working:msg=",
      size: "200 bytes of data",
    })
  })

  it("a copied rectangle names what is copied and where to", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "editing.deccra",
      featureName: "DECCRA (copy rectangle)",
      assertionType: "screen_cells",
      exchange: { events: [{ kind: "write", sequence: "\x1b[1;1;2;5;1;5;10$v" }] as never },
    })
    const judged = model.steps.find((step) => step.result === "fail")
    expect(judged?.words).toContain("Copy rows 1–2, columns 1–5 to row 5, column 10")
    expect(judged?.fullCode ?? judged?.code).toBe(copy)
  })
})

describe("derived.parts (osc52-clipboard) and outerAbsent mux-demoted cards (#39484)", () => {
  it("builds a composite card naming both OSC 52 write and OSC 52 read on Supported and Unsupported cells", () => {
    const unsupported = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc52-clipboard",
      featureName: "OSC 52 clipboard",
      subjectKind: "term",
      reason:
        "Graded from OSC 52 write and OSC 52 read in this context: copy works (OSC 52 write); reading gets no answer, see OSC 52 read.",
      derivedParts: {
        parts: [
          { feature: "extensions.osc52-write", name: "OSC 52 write", status: "supported" },
          { feature: "extensions.osc52-read", name: "OSC 52 read", status: "unsupported" },
        ],
        words: "copy works (OSC 52 write); reading gets no answer, see OSC 52 read",
      },
    })
    expect(unsupported.measured).toBe(false)
    // Rule 11: each part is one step, marked by the half's own card.
    expect(unsupported.steps).toEqual([
      { num: 1, code: "", words: "Put test text on the clipboard (OSC 52)", result: "pass" },
      { num: 2, code: "", words: "Read the clipboard (OSC 52)", result: "fail" },
    ])
    // Rule 8: the sentence under the steps never says "graded" or "in this context", and names no half twice.
    expect(unsupported.closing).toBe("Copy works; reading gets no answer.")

    // A library that leaves a half to its app: the same card, never the grade's own "Graded from … in this context".
    for (const [write, words, closing] of [
      [
        "supported",
        "copy works (OSC 52 write); reading is untestable here, see OSC 52 read",
        "Copy works; reading is untestable here.",
      ],
      ["untestable", "copying and reading are both untestable here", "Copying and reading are both untestable here."],
    ] as const) {
      const untestable = buildCardModel({
        status: "untestable",
        featureId: "extensions.osc52-clipboard",
        featureName: "OSC 52 clipboard",
        subjectKind: "lib",
        reason: `Graded from OSC 52 write and OSC 52 read in this context: ${words}.`,
        derivedParts: {
          parts: [
            { feature: "extensions.osc52-write", name: "OSC 52 write", status: write },
            { feature: "extensions.osc52-read", name: "OSC 52 read", status: "untestable" },
          ],
          words,
        },
      })
      expect(untestable.closing).toBe(closing)
      expect(untestable.steps.map(({ result }) => result)).toEqual([
        write === "supported" ? "pass" : undefined,
        undefined,
      ])
    }

    const supported = buildCardModel({
      status: "supported",
      featureId: "extensions.osc52-clipboard",
      featureName: "OSC 52 clipboard",
      subjectKind: "term",
      derivedParts: {
        parts: [
          { feature: "extensions.osc52-write", name: "OSC 52 write", status: "supported" },
          { feature: "extensions.osc52-read", name: "OSC 52 read", status: "supported" },
        ],
        words: "copy and paste-back both work at default settings (OSC 52 write and OSC 52 read)",
      },
    })
    expect(supported.measured).toBe(false)
    expect(supported.steps).toEqual([
      { num: 1, code: "", words: "Put test text on the clipboard (OSC 52)", result: "pass" },
      { num: 2, code: "", words: "Read the clipboard (OSC 52)", result: "pass" },
    ])
    expect(supported.closing).toBe("Copy and paste-back both work at default settings.")
  })

  it("the sum card's sentence says why the read did not answer, and names the setting (#44175 row 11)", () => {
    const closing = (read: "supported" | "unsupported", words: string) =>
      buildCardModel({
        status: read,
        featureId: "extensions.osc52-clipboard",
        featureName: "OSC 52 clipboard",
        subjectKind: "term",
        derivedParts: {
          parts: [
            { feature: "extensions.osc52-write", name: "OSC 52 write", status: "supported" },
            { feature: "extensions.osc52-read", name: "OSC 52 read", status: read },
          ],
          words,
        },
      }).closing
    expect(
      closing(
        "unsupported",
        'copy works (OSC 52 write); reading is off by default, see OSC 52 read. terminal.osc52 = "CopyPaste" turns it on',
      ),
    ).toBe('Copy works; reading is off by default. terminal.osc52 = "CopyPaste" turns it on.')
    expect(
      closing("unsupported", "copy works (OSC 52 write); this terminal has no clipboard read, see OSC 52 read"),
    ).toBe("Copy works; this terminal has no clipboard read.")
    expect(
      closing(
        "supported",
        'copy and paste-back both work; reading is off until you allow it (alacritty -o terminal.osc52="CopyPaste")',
      ),
    ).toBe(
      'Copy and paste-back both work; reading is off until you allow it (alacritty -o terminal.osc52="CopyPaste").',
    )
  })

  it("the test's own sentence is what Expected and the top line say, for a question and for a screen", () => {
    const ask = (status: "supported" | "unsupported", events: unknown[]) =>
      buildCardModel({
        status,
        featureId: "extensions.osc776-cell-size",
        featureName: "Cell size report (OSC 776)",
        assertionType: "query_reply",
        exchange: { events: events as never },
      })
    expect(
      ask("supported", [{ kind: "query", sequence: "\x1b]776;\x07", match: ["\x1b]776;8;16\x07"] }]).verdict.text,
    ).toBe("The terminal answered with the cell size.")
    expect(
      ask("unsupported", [{ kind: "query", sequence: "\x1b]776;\x07", match: ["\x1b]776;0;0\x07"] }]).verdict.text,
    ).toBe("The terminal answers with something else.")
    // The run read only what reached the outer terminal, so the card speaks of passing on, never of an answer.
    const outerLog = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc776-cell-size",
      featureName: "Cell size report (OSC 776)",
      subjectKind: "mux",
      shortSubjectName: "tmux",
      assertionType: "buffer_state",
      traceEvidence: [
        "Read the log of the terminal around the multiplexer to see which commands it got.",
        "The OSC 776 cell-size query did not reach it, but the title change sent after it did.",
      ],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]776;?\x07" },
          { kind: "write", sequence: "\x1b]2;tdv-title\x1b\\" },
        ],
        assertions: [
          {
            kind: "negative",
            expected:
              "the outer terminal's command record shows the forwarding control arriving after the row's write and no OSC 776 line",
          },
        ],
      } as never,
    })
    expect(outerLog.expected?.words).toBe("The multiplexer passes the command on")
    expect(outerLog.verdict.text).toBe("The multiplexer doesn’t pass the command on.")
    const lib = buildCardModel({
      status: "unsupported",
      featureId: "device.xtgetxres",
      featureName: "Resource value",
      subjectKind: "lib",
      parserState: "\x1b[?6c",
      traceEvidence: ["The library sent back ESC [ ?6 c."],
    })
    expect(lib.verdict.text).toBe("The library doesn’t answer.")
    expect(lib.received?.words).toBe("The library doesn’t answer")
    // Two questions, each named by its setting; which ones carry the ✕ is proveRedCard's (scripts/card-proof.test.ts).
    const asked = buildCardModel({
      status: "unsupported",
      featureId: "device.xtgetxres",
      featureName: "Resource value",
      declaredSequence: "ESC P + Q Pt ESC \\",
      exchange: {
        events: ["736176654c696e6573", "7465726d4e616d65"].map((hex) => ({
          kind: "query",
          sequence: `\x1bP+Q${hex}\x1b\\`,
          match: null,
        })),
      } as never,
    })
    expect(asked.steps.flatMap((step) => (step.words.startsWith("Ask") ? [step.words] : []))).toEqual([
      "Ask for the xterm setting “saveLines”",
      "Ask for the xterm setting “termName”",
    ])
    const screen = buildCardModel({
      status: "unsupported",
      featureId: "editing.decfra",
      featureName: "Fill rectangular area",
      assertionType: "screenshot",
      traceEvidence: ["The last command changed nothing: the screen is the same as before it."],
    })
    expect(screen.expected?.words).toBe("The area is filled")
    expect(screen.verdict.text).toBe("The area isn’t filled.")
  })

  it("the top line a card renders is the verdict, and a library's verdict is its own sentence", () => {
    const unsupported = buildCardModel({
      status: "unsupported",
      featureId: "sgr.bold",
      featureName: "Bold (SGR 1)",
      subjectKind: "lib",
      declaredSequence: "ESC [ 1 m",
      parserState: { char: "X", bold: false, fg: null, bg: null },
    })
    expect(unsupported.verdict.text).toBe(unsupported.closing)
    expect(unsupported.verdict.text).not.toBe("Feature did not work")
    expect(unsupported.verdict).toEqual({ tone: "no", text: "The library doesn’t mark the text as bold." })
  })

  it("wires ResultEvidenceCell.vue to render derived.parts in the one card the popover also shows, and skip conflicting traces", () => {
    const vue = readFileSync(join(import.meta.dirname, "..", "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toMatch(/const derivedPartsInfo = computed\(/)
    expect(vue).toMatch(/const isDerivedParts = computed\(/)
    expect(vue).toMatch(/const isOuterAbsent = computed\(/)
    expect(vue.match(/v-else-if="isDerivedParts"/g)?.length).toBe(1)
    expect(vue).toMatch(/if \(isOuterAbsent\.value \|\| isDerivedParts\.value\) return/)
  })
})

describe("the OSC 5 bold-colour card", () => {
  const digest = (hex: string) => `sha256:${hex.repeat(64)}`
  const stored = (status: "supported" | "unsupported", samples: Record<string, string>): StoredEvidence => ({
    runId: "e8221a05f29086c82a14f5a95d06a71a",
    featureId: "extensions.osc5-special-color",
    subjectKind: "term",
    os: "linux",
    status,
    assertionType: "screenshot",
    frameKinds: ["pixels"],
    writes: [],
    queries: [],
    exchangeExtra: {},
    callback: { stability: "stable", samples },
    assertions: [{ kind: status === "supported" ? "positive" : "negative", expected: "OSC 5;0 set", observed: "{}" }],
  })
  const card = (status: "supported" | "unsupported", samples: Record<string, string>) =>
    buildCardModel({
      status,
      featureId: "extensions.osc5-special-color",
      featureName: "Special Color (OSC 5)",
      assertionType: "screenshot",
      traceEvidence: evidenceSentences("extensions.osc5-special-color", evidenceFacts(stored(status, samples))),
    })

  it("puts the result on the card face and leaves the controls to the method line", () => {
    const kept = card("supported", {
      bold: digest("a"),
      plain: digest("b"),
      madeUp: digest("c"),
      target: digest("d"),
      after: digest("b"),
      restored: digest("a"),
    })
    expect(kept.received).toEqual({
      ownSentence: true,
      words: "The bold text gets the special color",
      value: "The bold text kept its color after the command",
    })
    const missed = card("unsupported", {
      bold: digest("a"),
      plain: digest("b"),
      madeUp: digest("c"),
      target: digest("a"),
      after: digest("b"),
      restored: digest("a"),
    })
    expect(missed.received).toEqual({ words: "The bold text kept its default color" })
  })
})

describe("a library's stored reply (#45888)", () => {
  it("names the bytes, where printing them raw hides the ESC", () => {
    const model = buildCardModel({
      status: "supported",
      featureId: "extensions.osc7501-query",
      featureName: "Program status detection query (OSC 7501)",
      shortSubjectName: "ghostty-native",
      subjectKind: "lib",
      assertionType: "query_reply",
      parserState: { reply: "\x1b]7501;?:states=idle\x1b\\" },
      exchange: { status: "supported", assertionType: "query_reply" },
    } as never)
    expect(model.received?.value).toBe("Reply: ESC ]7501;?:states=idle ESC \\")
  })
})

describe("every measured card with steps knows the step its result stands under (rule 2, #45920)", () => {
  // The build prints "Cards with steps but no ✓ or ✕ on a step: 0 of N"; this test holds that count at zero over the
  // published traces themselves, so a regression fails the suite and not just the build log. Slow: it builds every
  // measured card from every sealed run.
  it("shows a mark on at least one step of each Supported/Unsupported card that has steps", async () => {
    const { projection } = await loadCurrentResults(contentDir)
    const reviewed = compatibilitySubjects(projection, contentDir)
    const joined = joinedAppCells(projection, reviewed, contentDir)
    // Piece 121 point 4b (@cpo/term e26dcfc8): only these four Alacritty cells may move from older primary
    // untestable to a newer context's Yes/No; a fifth one must fail loudly so it is reviewed first.
    const untestableReplacedByNewer = [...joined.entries()]
      .flatMap(([subjectKey, app]) =>
        Object.entries(app.cells)
          .filter(
            ([, cell]) =>
              cell.primary?.status === "untestable" && (cell.status === "supported" || cell.status === "unsupported"),
          )
          .map(([featureId]) => `${subjectKey}:${featureId}`),
      )
      .sort()
    expect(untestableReplacedByNewer).toEqual([
      "app-alacritty:extensions.osc113-reset-pointer-fg",
      "app-alacritty:extensions.osc114-reset-pointer-bg",
      "app-alacritty:extensions.osc117-reset-highlight-bg",
      "app-alacritty:extensions.osc119-reset-highlight-fg",
    ])
    const published = publicResults(projection, reviewed, joined)
    const featuresJson = loadFeatures(contentDir)
    const allFeatureIds = new Set(publicFeatureIds(featuresJson))
    const runMetaByTraceUrl = new Map<string, { runId: string; subjectName: string; subjectKind?: string }>()
    for (const context of Object.values(published.projection.contexts)) {
      for (const [runId, source] of Object.entries(context.sources)) {
        if (source.trace?.url) {
          runMetaByTraceUrl.set(source.trace.url, {
            runId,
            subjectName: source.subject.id,
            subjectKind: source.subject.kind,
          })
        }
      }
    }
    // The runs behind the results the pages show, for the sentence "Supported means" (docs/data/supported-means.json).
    const shown = new Set<string>()
    // Joined as on the page: a terminal can borrow a result from another setup's run.
    for (const { selected } of Object.values(published.selectedByBackend)) {
      for (const { origin } of Object.values(selected.featureResults)) {
        if (origin) shown.add(`${origin.runId}#${origin.resultId}`)
      }
    }
    const unlisted = new Set<string>()
    // ESC printed raw is invisible on the page: a reply must name its bytes.
    const rawBytes = new Set<string>()
    let greenCards = 0
    const unmarked: string[] = []
    let steppedCards = 0
    for (const [url, { document }] of published.documents) {
      if (!url.startsWith("/api/v3/traces/") || !("featureResults" in document)) continue
      const traceDoc = document as CurrentTraceDocument
      const meta = runMetaByTraceUrl.get(url)
      for (const [featureId, cell] of Object.entries(traceDoc.featureResults)) {
        if (!allFeatureIds.has(featureId)) continue
        if (cell.status !== "supported" && cell.status !== "unsupported") continue
        const fMeta = featuresJson[featureId]
        const model = buildCardModel({
          status: cell.status,
          featureId,
          featureName: fMeta?.name ?? featureId,
          shortSubjectName: meta?.subjectName,
          subjectKind: meta?.subjectKind,
          assertionType: cell.assertionType,
          declaredSequence: fMeta?.sequence,
          expectedSentence: fMeta?.body ?? fMeta?.probe,
          traceEvidence: cell.evidence,
          logLine: cell.logLine,
          clipboardRead: cell.clipboardRead,
          exchange: cell,
          parserState: cell.parserState,
          captures: cell.captures,
          // As the page has it: the drawn example for UTF-8 counts as a picture too.
          hasPicture: Boolean(cell.captures?.observed || cell.captures?.textCells || featureId === "charsets.utf8"),
        })
        const said = [model.expected?.words, model.received?.words, model.received?.value]
        if (said.some((words) => /[\x00-\x08\x0b-\x1f\x7f]/.test(words ?? ""))) rawBytes.add(`${url}#${featureId}`)
        if (cell.status === "supported" && meta && shown.has(`${meta.runId}#${featureId}`)) {
          greenCards++
          const means = asListed(model.expected?.words || model.received?.words || "")
          const side = meta.subjectKind === "lib" ? "lib" : meta.subjectKind === "mux" ? "mux" : "app"
          if (!meansOf(featureId, side).includes(means)) unlisted.add(`${featureId} ${side}: ${means || "nothing"}`)
        }
        if (model.steps.length === 0) continue
        steppedCards++
        // E11 (@cpo/term, repairs-1225-3): a library that drops the wide sample names that on the Actual strip, and
        // the sample never reached a cell, so no step was judged and none carries the mark.
        if (model.received?.droppedSample === true) continue
        if (!model.steps.some((step) => step.result !== undefined)) unmarked.push(`${url}#${featureId}`)
      }
    }
    expect(steppedCards).toBeGreaterThan(0)
    expect(unmarked).toEqual([])
    expect([...rawBytes], "a card prints a control byte raw").toEqual([])
    console.log(`Supported means: compared ${greenCards} green cards`)
    expect(greenCards).toBeGreaterThan(4200)
    expect([...unlisted].sort(), "a green card says something its feature's page doesn't").toEqual([])
  }, 300_000)
})

describe("code fit — one size for both codes, half steps, stack when 12 fails (#45920)", () => {
  const measure = (need: CodeNeed, size: CodeSize) => need.text.length * size * 0.6 + (need.marked ? 8 : 0)
  const fit = (needs: CodeNeed[], side: number, full = side) => fitCodeLayout(needs, { side, full }, measure)

  it("sets both sides at 16 when the longer one fits", () => {
    expect(fit([{ text: "a".repeat(10) }, { text: "b".repeat(20) }], 200)).toEqual({ size: 16, stacked: false })
  })

  it("steps down in half points, and only in half points", () => {
    expect(CODE_SIZES).toEqual([16, 15.5, 15, 14.5, 14, 13.5, 13, 12.5, 12])
    expect(chooseCodeSize([{ text: "x".repeat(20) }], 165, measure)).toBe(13.5)
    expect(chooseCodeSize([{ text: "x".repeat(20) }], 162, measure)).toBe(13.5)
    expect(chooseCodeSize([{ text: "x".repeat(20) }], 161, measure)).toBe(13)
  })

  it("lets the longer side decide, not the first", () => {
    expect(fit([{ text: "short" }, { text: "y".repeat(24) }], 180)).toEqual({ size: 12.5, stacked: false })
  })

  it("counts the mark's padding when choosing", () => {
    const need = { text: "z".repeat(20), marked: "z".repeat(4) }
    expect(chooseCodeSize([need], 172, measure)).toBe(13.5)
  })

  it("stacks Expected above Actual and starts again at 16 when 12 does not fit side by side", () => {
    expect(fit([{ text: "w".repeat(20) }], 120, 400)).toEqual({ size: 16, stacked: true })
    expect(fit([{ text: "w".repeat(20) }], 120, 150)).toEqual({ size: 12.5, stacked: true })
  })

  it("keeps 12 stacked and lets the words break when the full width still does not fit", () => {
    expect(fit([{ text: "v".repeat(20) }], 100, 100)).toEqual({ size: 12, stacked: true })
  })

  it("does not choose anything before the card has a width", () => {
    expect(chooseCodeSize([{ text: "a" }], 0, measure)).toBeUndefined()
  })
})

describe("the bottom line's method words (#45920)", () => {
  it("has the reader's word for every stored assertion type", () => {
    expect(ASSERTION_TYPES.map((type) => methodWord(type))).toEqual([
      "reply",
      "screen state",
      "screenshot",
      "sent bytes",
      "clipboard",
      "environment",
      "notification",
    ])
  })

  it("never says a library has a screen, and the card asks with its own model", () => {
    const seen = { received: { words: "The text is bold" } } as Parameters<typeof testedMethodOf>[2]
    expect(testedMethodOf("buffer_state", "lib", seen)).toBe("library state")
    expect(testedMethodOf("buffer_state", "term", seen)).toBe("screen state")
    // Ghostty's list of notifications is read back from the library, not caught in a callback.
    const toast = { received: { words: "The library hands the notification over" } } as typeof seen
    expect(testedMethodOf("buffer_state", "lib", toast)).toBe("library state")
    // vterm.js 0.10.1's run has no published commands, and it did get a reply.
    const untraced = { steps: [], received: { words: "The library hands the test text to the app" } }
    expect(testedMethodOf("query_reply", "lib", untraced as unknown as typeof seen)).toBeUndefined()
    // Five older runs kept the bytes of a real reply to the clipboard write.
    const replied = { received: { words: "The library hands the test text to the app", code: "ESC ]52;c;dA== BEL" } }
    expect(testedMethodOf("query_reply", "lib", replied as typeof seen)).toBe("reply")
    // The first repair passed a field the component does not have, and the page still said "reply" (Dec 28).
    const cell = readFileSync(new URL("../docs/.vitepress/theme/ResultEvidenceCell.vue", import.meta.url), "utf8")
    const call = cell.slice(
      cell.indexOf("testedMethodOf(\n"),
      cell.indexOf("testedDate", cell.indexOf("testedMethodOf(\n")),
    )
    expect(call).toMatch(/isDerivedParts\.value \? undefined/u)
    expect(call).toMatch(/sourceRun\.value\?\.subject\.kind,\s*cardModel\.value,/u)
  })

  it("says nothing for a kind it does not know", () => {
    expect(methodWord(undefined)).toBeUndefined()
    expect(methodWord("unheard-of")).toBeUndefined()
  })
})

describe("a gray note says only what the card's sentences do not (#45920)", () => {
  it("drops '4 = always off' when the answer already says always off", () => {
    expect(codeNoteSaidElsewhere("4 = always off", ["The mode is always off"])).toBe(true)
  })

  it("keeps '0 = unknown mode' when the answer speaks of something else", () => {
    expect(codeNoteSaidElsewhere("0 = unknown mode", ["It does not know this mode."])).toBe(false)
  })

  it("keeps a note with no value prefix when its words are new", () => {
    expect(codeNoteSaidElsewhere("For example, from Kitty", ["The terminal answered with 4"])).toBe(false)
  })
})

describe("OSC 99's other form earns the card's sentence, and nothing else does (#44175 1, @dev/19 06f3ccb7)", () => {
  const ID = "0b19ea09-b224-4e1e-9f0b-9fa33ba5f848"
  const asked = `\x1b]99;i=${ID}:p=?;\x1b\\`
  const marker = { kind: "query" as const, sequence: "\x1b[c", match: ["\x1b[?62;4c"] }
  const kittyForm = `\x1b]99;i=${ID}:p=?;a=focus,report:o=always,unfocused,invisible:u=0,1,2:p=title,body,?,close,icon,alive\x1b\\`
  const otherForm = `\x1b]99;i=${ID}:p=?:a=report,focus:c=1:o=always,unfocused,invisible:p=title,body,buttons,close,alive,?:u=0,1,2:w=1;\x1b\\`
  const sentence = "It lists what it supports before the second semicolon."
  const card = (match: string | null, status: "supported" | "unsupported") =>
    buildCardModel({
      status,
      featureId: "extensions.osc99-kitty-notify",
      featureName: "Desktop notification (OSC 99)",
      shortSubjectName: "Visual Studio Code",
      assertionType: "query_reply",
      exchange: { events: [{ kind: "query", sequence: asked, match: match === null ? null : [match] }, marker] },
    })

  it("shows the reply's bytes and the sentence on a Supported card whose list comes before the second semicolon", () => {
    const model = card(otherForm, "supported")
    expect(model.verdict?.tone).toBe("ok")
    expect(model.closing).toContain(sentence)
  })

  it("shows Kitty's answer without the sentence, because Kitty puts the list after it", () => {
    const model = card(kittyForm, "supported")
    expect(model.verdict?.tone).toBe("ok")
    expect(model.closing).not.toContain(sentence)
  })

  it("never tells a silent app where its list was, because it sent none", () => {
    const model = card(null, "unsupported")
    expect(model.closing).not.toContain(sentence)
  })
})

describe("Piece 117 Fault 1: no card title overflows its box on phones (#34529)", () => {
  it("constrains the card grid track and wraps long unbroken title words beside .rc-top-right", () => {
    const css = readFileSync(join(process.cwd(), "docs/.vitepress/theme/result-cells.css"), "utf8")
    const rule = (selector: string) => {
      const start = css.indexOf(selector)
      expect(start, selector).toBeGreaterThan(-1)
      return css.slice(start, css.indexOf("}", start))
    }
    expect(rule(".rc-card {")).toContain("grid-template-columns: minmax(0, 1fr)")
    expect(rule(".rc-top {")).toContain("min-width: 0")
    expect(rule(".rc-title,\n.vp-doc .rc-title {")).toContain("min-width: 0")
    expect(rule(".rc-title,\n.vp-doc .rc-title {")).toContain("overflow-wrap: anywhere")
    expect(rule(".rc-title-link,\n.vp-doc .rc-title-link {")).toContain("min-width: 0")
    expect(rule(".rc-title-link,\n.vp-doc .rc-title-link {")).toContain("overflow-wrap: anywhere")
  })

  it("inserts <wbr> after each underscore when drawing the card title so names break cleanly on phones", () => {
    const vue = readFileSync(join(process.cwd(), "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain("cardTitleParts")
    expect(vue).toContain("split(/(?<=_)/)")
    expect(vue.match(/<wbr v-if="index < cardTitleParts\.length - 1"/g)?.length).toBe(2)
    expect("Kitty keyboard: REPORT_ALTERNATE".split(/(?<=_)/)).toEqual(["Kitty keyboard: REPORT_", "ALTERNATE"])
    expect("Kitty keyboard: REPORT_ALL_KEYS".split(/(?<=_)/)).toEqual(["Kitty keyboard: REPORT_", "ALL_", "KEYS"])
    expect("Bold".split(/(?<=_)/)).toEqual(["Bold"])
    expect("Kitty keyboard: REPORT_ALTERNATE".split(/(?<=_)/).join("")).toBe("Kitty keyboard: REPORT_ALTERNATE")
  })
})

describe("Piece 117 Fault 2 (point 2): screenshot card without a cropped picture says why (#34529)", () => {
  it("returns the fixed sentence only for screenshot cards with no picture, and wires it into ResultEvidenceCell", () => {
    expect(UNSHOWN_SCREENSHOT_NOTE).toBe("This run's picture isn't shown: it wasn't cut to the terminal's text.")
    expect(unshownScreenshotNote("screenshot", undefined)).toBe(UNSHOWN_SCREENSHOT_NOTE)
    expect(unshownScreenshotNote("screenshot", {})).toBe(UNSHOWN_SCREENSHOT_NOTE)
    expect(unshownScreenshotNote("screenshot", { full: { url: "/api/v3/captures/a.png" } })).toBeUndefined()
    expect(unshownScreenshotNote("screenshot", { observed: { url: "/api/v3/captures/a.png" } })).toBeUndefined()
    expect(unshownScreenshotNote("screenshot", { textCells: "abc" })).toBeUndefined()
    expect(unshownScreenshotNote("reply", undefined)).toBeUndefined()
    expect(unshownScreenshotNote("screen state", undefined)).toBeUndefined()
    expect(unshownScreenshotNote(undefined, undefined)).toBeUndefined()

    const vue = readFileSync(join(process.cwd(), "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain("unshownScreenshotNote(testedMethod.value, captures.value)")
    expect(vue.match(/v-else-if="noPictureNote"/g)?.length).toBe(2)
  })
})

describe("Piece 117 Fault 2 (point 3): fixed allowlist and rewrites for screenshot comparison sentences (#34529)", () => {
  it("allows the 28 approved sentences with open numbers, rewrites the 3 decided wordings, and rejects paths and unknown text", () => {
    // Approved as-is with open numbers
    expect(
      methodDetailsTextFor([
        "Cleared the history, wrote 10 lines past the bottom of the screen, and scrolled to the top.",
        "Scrolling to the top showed all 10 extra lines retained in the history.",
      ]),
    ).toBe(
      "Cleared the history, wrote 10 lines past the bottom of the screen, and scrolled to the top. Scrolling to the top showed all 10 extra lines retained in the history.",
    )
    expect(
      methodDetailsTextFor([
        "Took pictures for two seconds after the command, the first one 42 ms after it.",
        "None of them showed a flash.",
      ]),
    ).toBe(
      "Took pictures for two seconds after the command, the first one 42 ms after it. None of them showed a flash.",
    )

    // Rewritten wording 1: OSC 720
    expect(
      methodDetailsTextFor([
        "Captured the viewport at the bottom and scrolled into history before sending OSC 720.",
        "After OSC 720, the viewport matched the bottom frame and did not scroll up.",
      ]),
    ).toBe(
      "We took pictures of the bottom and of the older lines, then sent OSC 720. After it, the picture was the same as at the bottom.",
    )
    // Rewritten wording 2: OSC 22
    expect(
      methodDetailsTextFor([
        "Pointer cursor matched the baseline after OSC 22.",
        "Compared pointer-cursor captures after OSC 22 with the baseline capture.",
      ]),
    ).toBe(
      "We took pictures of the mouse pointer before and after OSC 22 asked for “crosshair”. The pointer looked the same.",
    )
    // Rewritten wording 3: Warp erase.screen.scrollback (drops final picture sentence)
    expect(
      methodDetailsTextFor([
        "Read back 3 lines of history with the mouse wheel, sent ESC [ 3 J, and tried the mouse wheel again.",
        "The older lines are gone, and the screen stays as it was. In the picture, lines above that are not from our test are painted over.",
      ]),
    ).toBe(
      "Read back 3 lines of history with the mouse wheel, sent ESC [ 3 J, and tried the mouse wheel again. The older lines are gone, and the screen stays as it was.",
    )

    // Rejected 2: Terminal.app OSC 133 D / 633 D counts stay out and are not logged as unknown
    const rejected = [
      "The test sent 45 sequences and got 17 replies.",
      "That can't show whether the feature works here.",
    ]
    expect(methodDetailsTextFor(rejected)).toBeUndefined()
    expect(unreviewedScreenshotDetails(rejected)).toBeUndefined()

    // Bad sentences: path or unknown wording stay out AND are surfaced to the build log
    const withPath = ["Compared /Users/alice/private/shot.png with baseline."]
    expect(methodDetailsTextFor(withPath)).toBeUndefined()
    expect(unreviewedScreenshotDetails(withPath)).toBe("Compared /Users/alice/private/shot.png with baseline.")

    const unknownWording = ["Took a brand new capture with an unreviewed sentence."]
    expect(methodDetailsTextFor(unknownWording)).toBeUndefined()
    expect(unreviewedScreenshotDetails(unknownWording)).toBe("Took a brand new capture with an unreviewed sentence.")

    const vue = readFileSync(join(process.cwd(), "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(vue).toContain("methodDetailsTextFor(cellTrace.value?.cell.evidence)")
  })
})

describe("Piece 120 Point 3: /baseline/legacy describes its actual 17 features and doc sources (#45888)", () => {
  it("names all 17 scored legacy features and drops the 4 untested families", () => {
    const baselines = JSON.parse(readFileSync(join(process.cwd(), "content/baselines.json"), "utf8")) as Record<
      string,
      { description: string; forTerminalAuthors: string }
    >
    const legacy = baselines.legacy!
    for (const removed of ["Double-height", "National character sets", "DECUDK", "ReGIS", "Tektronix", "DECSCA"]) {
      expect(legacy.description).not.toContain(removed)
    }
    for (const kept of [
      "DECFRA",
      "DECERA",
      "DECSERA",
      "DECCRA",
      "DECCARA",
      "DECRARA",
      "DECSACE",
      "DECRQCRA",
      "DECCOLM",
      "DECSCLM",
      "DECSSCLS",
      "701",
      "702",
      "710",
      "720",
      "776",
      "440",
    ]) {
      expect(legacy.description, kept).toContain(kept)
    }
    expect(legacy.forTerminalAuthors).toContain("rxvt(7)")
    expect(legacy.forTerminalAuthors).toContain("Mintty")
  })
})

describe("Piece 120 Point 6: compare summary cards share equal width on desktop (#45888)", () => {
  it("gives both .compare-card boxes equal flex width without squeezing the taller card and keeps mobile full-width", () => {
    const md = readFileSync(join(process.cwd(), "docs/compare/[id].md"), "utf8")
    const rule = (selector: string) => {
      const start = md.indexOf(selector)
      expect(start, selector).toBeGreaterThan(-1)
      return md.slice(start, md.indexOf("}", start))
    }
    expect(rule(".compare-summary {")).toContain("align-items: stretch")
    expect(rule(".compare-card {")).toContain("flex: 1 1 0")
    expect(rule(".compare-card {")).toContain("min-width: 0")
    expect(rule(".compare-card {")).not.toContain("min-width: 200px")
    expect(rule(".compare-vs {")).toContain("flex: 0 0 auto")
    expect(rule(".compare-vs {")).toContain("align-self: center")
    const mobile = md.slice(md.indexOf("@media (max-width: 640px)"))
    expect(mobile).toContain("flex: 0 0 auto")
    expect(mobile).toContain("width: 100%")
  })
})

describe("Piece 120 Point 5: nine single-sentence fixes and no mux-only sentences under In an app (#45888)", () => {
  it("documents Warp I=N/i=id, Kitty keyboard > 2 u, Alacritty OSC 12, Warp mouse 1000+1006, OSC 4, Mode 2031, OSC 52, glossary, and mux separation", () => {
    const features = JSON.parse(readFileSync(join(process.cwd(), "content/features.json"), "utf8")) as Record<
      string,
      { body?: string }
    >
    const glossary = JSON.parse(readFileSync(join(process.cwd(), "content/glossary.json"), "utf8")) as Record<
      string,
      { link?: string }
    >

    // 1. kitty-graphics-transmit: Warp doesn't answer I=N; the program has to choose the ID (i=…)
    expect(features["extensions.kitty-graphics.transmit"]?.body).toContain(
      "Warp doesn't answer <code>I=N</code>; there the program has to choose the ID.",
    )
    expect(
      supportNote({
        run: { subject: { kind: "term", id: "warp" } },
        featureId: "extensions.kitty-graphics.transmit",
        status: "supported",
        result: { status: "supported" },
      }),
    ).toBe("doesn't answer I=N; the program has to choose the ID (i=…)")

    // 2. kitty-keyboard-report-events: shows ESC [ > 2 u and explains 2 vs 3
    expect(publicCommand("extensions.kitty-keyboard.report-events", "ESC [ > 3 u")).toBe("ESC [ > 2 u")
    expect(features["extensions.kitty-keyboard.report-events"]?.body).toContain("ESC [ &gt; 2 u")
    expect(features["extensions.kitty-keyboard.report-events"]?.body).toContain("ESC [ &gt; 3 u")

    // 3. OSC 12, Alacritty: answers only after a program has set a color
    expect(
      supportNote({
        run: { subject: { kind: "term", id: "alacritty" } },
        featureId: "extensions.osc12-cursor-color",
        status: "supported",
        result: { status: "supported" },
      }),
    ).toBe("answers only after a program has set a color")

    // 4. OSC 4: drops "in an app" from Not tested
    expect(NOT_TESTED["extensions.osc4-palette"]).not.toContain("in an app")
    expect(NOT_TESTED["extensions.osc4-palette"]).toContain("where the first question is answered")

    // 5. Supported means: mux-only sentences never leak into "In an app:"
    expect(supportedMeans("extensions.osc633-c")).not.toContain("Both commands are recorded as running")
    expect(supportedMeans("extensions.osc633-d")).not.toContain("exit codes 17 and 23")
    expect(supportedMeans("extensions.osc633-e")).not.toContain("Both command lines")
    expect(supportedMeans("extensions.osc633-p")).not.toContain("the folder we sent is recorded")
    expect(supportedMeans("extensions.osc133-d")).not.toContain("exit codes 17 and 23")
    expect(supportedMeans("device.xtwinops-22")).not.toContain("pane titles")
    expect(supportedMeans("device.xtwinops-23")).not.toContain("pane titles")
    expect(supportedMeans("device.xtgettcap")).not.toContain("Ms (clipboard)")
    expect(supportedMeans("extensions.osc9-progress")).not.toContain(
      "In an app: The window looks different at 37% and 73%, and as before once it’s cleared, or the progress is stored",
    )
    expect(meansOf("extensions.osc633-d", "mux")).toContain(
      "Both commands are recorded as finished, with exit codes 17 and 23",
    )

    // 6. Mode 2031: Not tested reflects that macOS tests live light/dark switching
    expect(NOT_TESTED["modes.color-scheme-reporting"]).not.toBe("the reports themselves.")
    expect(NOT_TESTED["modes.color-scheme-reporting"]).toContain("macOS")

    // 7. OSC 52: Supported means names both write and read as what decides
    const osc52Means = supportedMeans("extensions.osc52-clipboard")
    expect(osc52Means).toContain("OSC 52 write")
    expect(osc52Means).toContain("OSC 52 read")
    expect(osc52Means).toContain("reading it back")

    // 8. Glossary: "iTerm2 inline images" links to /extensions/iterm2-images
    expect(glossary["iTerm2 inline images"]?.link).toBe("/extensions/iterm2-images")

    // 9. Mouse mode 1000, Warp: reports only together with SGR mouse mode (1006)
    expect(
      supportNote({
        run: { subject: { kind: "term", id: "warp" } },
        featureId: "modes.mouse-tracking",
        status: "supported",
        result: { status: "supported" },
      }),
    ).toBe("reports only together with SGR mouse mode (1006)")
  })
})

describe("Piece 120 Point 2: wrong specification links, broken anchors, DECSCA glossary, and xtest tags (#45888)", () => {
  it("fixes all 41 audited wrong/broken/unlinked specification URLs, DECSCA glossary link, and non-xterm input tags", () => {
    const raw = JSON.parse(readFileSync(join(process.cwd(), "content/features.json"), "utf8")) as Record<
      string,
      { url?: string; tags?: string[] }
    >
    const pub = withPublicNames(raw)
    const glossary = JSON.parse(readFileSync(join(process.cwd(), "content/glossary.json"), "utf8")) as Record<
      string,
      { link?: string }
    >

    // Known 8 from ORDER-piece120 Point 2
    expect(glossary["DECSCA"]?.link).toBe("/erase/selective-decsed")
    for (const id of ["sgr.faint", "sgr.italic", "sgr.strikethrough", "sgr.underline.double"]) {
      expect(publicSpecUrl(id, raw[id]?.url), id).toBe(
        "https://ecma-international.org/publications-and-standards/standards/ecma-48/",
      )
      expect(pub[id]?.url, id).toBe("https://ecma-international.org/publications-and-standards/standards/ecma-48/")
    }
    expect(publicSpecUrl("erase.el-with-attrs", raw["erase.el-with-attrs"]?.url)).toBe(
      "https://invisible-island.net/ncurses/man/terminfo.5.html#h3-Color-Handling",
    )
    expect(publicSpecUrl("extensions.osc777-notify", raw["extensions.osc777-notify"]?.url)).toBe(
      "https://wezterm.org/escape-sequences.html#operating-system-command-sequences",
    )
    expect(publicSpecUrl("text.hts", raw["text.hts"]?.url)).toBe("https://vt100.net/docs/vt510-rm/HTS.html")
    expect(publicSpecUrl("modes.synchronized-output", raw["modes.synchronized-output"]?.url)).toBe(
      "https://gist.github.com/christianparpart/d8a62cc1ab659194337d73e399004036",
    )
    for (const id of ["input.xtest-key", "input.xtest-click", "input.xtest-wheel", "extensions.clipboard-paste"]) {
      expect(pub[id]?.tags, id).toEqual([])
      expect(publicSpecUrl(id, raw[id]?.url), id).toBe("")
      expect(pub[id]?.url, id).toBeUndefined()
    }

    // Additional wrong-page, no-spec, wrong-section, and broken-anchor fixes found in the full 268-feature audit
    expect(publicSpecUrl("cursor.position-report", raw["cursor.position-report"]?.url)).toBe(
      "https://vt100.net/docs/vt510-rm/DSR-CPR.html",
    )
    expect(publicSpecUrl("device.status-report", raw["device.status-report"]?.url)).toBe(
      "https://vt100.net/docs/vt510-rm/DSR-OS.html",
    )
    expect(publicSpecUrl("device.xtgettcap", raw["device.xtgettcap"]?.url)).toBe(
      "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Device-Control-functions",
    )
    expect(publicSpecUrl("extensions.osc176-app-id", raw["extensions.osc176-app-id"]?.url)).toBe(
      "https://man.archlinux.org/man/foot-ctlseqs.7.en",
    )
    expect(publicSpecUrl("extensions.osc555-flash", raw["extensions.osc555-flash"]?.url)).toBe(
      "https://man.archlinux.org/man/foot-ctlseqs.7.en",
    )
    expect(publicSpecUrl("text.wide.emoji-zwj", raw["text.wide.emoji-zwj"]?.url)).toBe(
      "https://unicode.org/reports/tr51/#Emoji_ZWJ_Sequences",
    )
    expect(publicSpecUrl("extensions.osc1337-capabilities", raw["extensions.osc1337-capabilities"]?.url)).toBe(
      "https://iterm2.com/feature-reporting/",
    )
    expect(publicSpecUrl("extensions.kitty-graphics.transmit", raw["extensions.kitty-graphics.transmit"]?.url)).toBe(
      "https://sw.kovidgoyal.net/kitty/graphics-protocol/#transferring-pixel-data",
    )
    expect(publicSpecUrl("extensions.kitty-graphics.display", raw["extensions.kitty-graphics.display"]?.url)).toBe(
      "https://sw.kovidgoyal.net/kitty/graphics-protocol/#display-images-on-screen",
    )
    for (const id of [
      "extensions.reflow",
      "scrollback.accumulate",
      "scrollback.total-lines",
      "extensions.osc666-termprop",
    ]) {
      expect(publicSpecUrl(id, raw[id]?.url), id).toBe("")
      expect(pub[id]?.url, id).toBeUndefined()
    }
    for (const id of [
      "modes.altscreen-47",
      "modes.altscreen-1047",
      "modes.altscreen-1048",
      "modes.xtpushsgr",
      "modes.xtpopsgr",
      "modes.xtsave",
      "modes.xtrestore",
      "modes.xtpushcolors",
      "modes.xtpopcolors",
      "device.xtwinops-14",
      "device.xtwinops-16",
      "device.xtwinops-18",
      "device.xtwinops-20",
      "device.xtwinops-21",
      "device.xtwinops-22",
      "device.xtwinops-23",
    ]) {
      expect(publicSpecUrl(id, raw[id]?.url), id).toBe(
        "https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_",
      )
    }

    // No public feature keeps the broken -lparen-s-rparen anchor
    for (const id of publicFeatureIds(raw)) {
      expect(publicSpecUrl(id, raw[id]?.url), id).not.toContain("-lparen-s-rparen")
    }
  })

  it("Piece 135: publishes the nine fact-check corrections while keeping catalogue fingerprints intact (#34529)", () => {
    const raw = JSON.parse(readFileSync(join(process.cwd(), "content/features.json"), "utf8")) as Record<
      string,
      { name?: string; url?: string; tags?: string[]; sequence?: string; body?: string }
    >
    const pub = withPublicNames(raw)

    // 1. cursor.shape: 5 and 6 named as xterm extensions in body + tagged vt510 & xterm-extensions
    expect(pub["cursor.shape"]?.body).toContain("plus xterm's extensions 5 (blinking bar/I-beam) and 6 (steady bar)")
    expect(pub["cursor.shape"]?.tags).toEqual(["vt510", "xterm-extensions"])
    // 2 & 3. cursor.ansi-save / cursor.ansi-restore: ANSI.SYS public names, catalogue names untouched
    expect(pub["cursor.ansi-save"]?.name).toBe("Save cursor (CSI s, ANSI.SYS)")
    expect(pub["cursor.ansi-restore"]?.name).toBe("Restore cursor (CSI u, ANSI.SYS)")
    expect(raw["cursor.ansi-save"]?.name).toBe("ANSI save cursor (CSI s)")
    expect(raw["cursor.ansi-restore"]?.name).toBe("ANSI restore cursor (CSI u)")
    // 4 & 5. editing.decic / editing.decdc: vt510 only
    expect(pub["editing.decic"]?.tags).toEqual(["vt510"])
    expect(pub["editing.decdc"]?.tags).toEqual(["vt510"])
    // 6. editing.deccra: eighth parameter Ppd via publicCommand, catalogue sequence untouched
    expect(publicCommand("editing.deccra", raw["editing.deccra"]?.sequence)).toBe(
      "CSI Pts ; Pls ; Pbs ; Prs ; Pps ; Ptd ; Pld ; Ppd $ v",
    )
    expect(raw["editing.deccra"]?.sequence).toBe("CSI Pts ; Pls ; Pbs ; Prs ; Pps ; Ptd ; Pld $ v")
    // 7. input.csi-u: kitty-extensions tag
    expect(pub["input.csi-u"]?.tags).toEqual(["kitty-extensions"])
    // 8. text.hts: VT510 HTS.html spec link
    expect(publicSpecUrl("text.hts", raw["text.hts"]?.url)).toBe("https://vt100.net/docs/vt510-rm/HTS.html")
    expect(pub["text.hts"]?.url).toBe("https://vt100.net/docs/vt510-rm/HTS.html")
    // 9. extensions.osc7577-token: removes unverified "with the herdr authors", keeps tested revision
    expect(pub["extensions.osc7577-token"]?.body).toContain("revision 0.5, 2026-11-25")
    expect(pub["extensions.osc7577-token"]?.body).toContain("published by Superlogical.")
    expect(pub["extensions.osc7577-token"]?.body).not.toContain("herdr authors")
  })
})
