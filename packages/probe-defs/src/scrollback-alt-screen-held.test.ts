/**
 * @failure scrollback.alt-screen stopped at "this run has no reader for the terminal's history" on a route that can
 *   read history by scrolling back and comparing pictures, so Alacritty and xterm Linux stayed open there (#44175 8).
 * @level l1
 * @consumer The held-viewport arm of scrollback.alt-screen, as the collector runs it on a picture route.
 * @testonly none
 */
import { expect, test, vi } from "vitest"
import {
  ALACRITTY_0_17_VIEWPORT_ROUTE,
  HOSTED_PAGE_ROUTES,
  WINDOWS_CONHOST_VIEWPORT_ROUTE,
  LINUX_KITTY_HOLD_ROUTE,
  LINUX_WEZTERM_HOLD_ROUTE,
  heldAccumulate,
  heldAltScreen,
  heldEraseScrollback,
  heldOsc720,
  heldTotalLines,
  heldViewportHoldOutput,
  heldViewportReader,
} from "./held-viewport-rows.ts"
import type { HeldViewportFrame, TermProbeSource } from "./types.ts"

const ROWS = 13
const COLS = 20
const RECT = { x: 0, y: 0, width: COLS * 8, height: ROWS * 16 }
const ROUTE = ALACRITTY_0_17_VIEWPORT_ROUTE

/**
 * A terminal whose history this test owns, with one behaviour per mode: `separate` keeps the second screen's
 * scrolling out of the primary's history, `merged` lets those lines into it, `ignored` makes 1049 inert so every
 * second-screen line scrolls the primary, `stuck` never scrolls the second screen at all, `other-screen` leaves
 * something that is neither screen, `older-history` starts with a line this row did not write, and `no-cursor`
 * loses the reply to the cursor question asked at the switch.
 */
type Mode =
  | "separate"
  | "merged"
  | "ignored"
  | "stuck"
  | "other-screen"
  | "older-history"
  | "no-cursor"
  | "corrupt-main"

function terminal(
  mode: Mode,
  osc?: "ignored" | "moving" | "no control" | "failed restore" | "wrong bottom" | "scrolls",
) {
  let screen: string[] = Array.from({ length: ROWS }, () => "")
  const history: string[] = []
  let row = 0
  let saved: string[] | null = null
  let inAlt = false
  const writes: string[] = []
  const painted: string[][] = []
  let references = 0
  let captured = 0
  let asks = 0
  let mainView: string[] = []

  const all = () => [...history, ...screen]
  const bottom = () => {
    if (row < ROWS - 1) {
      row++
      return
    }
    if (inAlt) {
      // A second screen that scrolls pushes its top line out; only a merged history keeps it.
      if (mode === "merged") history.push(screen[0] ?? "")
      else if (mode !== "stuck") screen[0] = ""
      else screen[row] = ""
      if (mode === "stuck") screen[row] = ""
      else {
        screen = [...screen.slice(1), ""]
        row = ROWS - 1
      }
      return
    }
    history.push(screen[0] ?? "")
    screen = [...screen.slice(1), ""]
  }

  // run-parser accepts only refs that look like digests and only cites frames it was given, so the fixture's
  // frames carry sha256 refs exactly as a live capture does (#dev/19 1034817c: non-sha refs hid a run-killing cite).
  const hex = (text: string) => {
    let out = ""
    for (let round = 0; round < 8; round++) {
      let h = 0x811c9dc5 ^ round
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
      out += h.toString(16).padStart(8, "0")
    }
    return out
  }
  const frame = (label: string, content: readonly string[], role: "control" | "target" = "control") => {
    const key = content.join("\u0000")
    captured += label.endsWith("held with no output") ? 500 : 1
    const ref = `sha256:${hex(key)}`
    const built: HeldViewportFrame = {
      ref,
      capturedAt: captured,
      regionDigest: key,
      regionRectangle: RECT,
      recorded: { role, ref, capturedAt: captured, label },
    }
    return built
  }

  const source = {
    rows: ROWS,
    cols: COLS,
    viewportScroll: { route: ROUTE },
    now: () => 1,
    randomUUID: () => `00000000-0000-4000-8000-${String(captured).padStart(12, "0")}`,
    queryCursorPosition: async () => {
      asks += 1
      return mode === "no-cursor" && asks === 2 ? undefined : "\x1b[1;1R"
    },
    write: (text: string) => {
      writes.push(text)
      if (text === "\x1b]720;3\x07") return
      const tokens = text.match(/\x1bc|\x1b\[[0-9;?]*[A-Za-z]|\r\n|[^\x1b\r]+/g) ?? []
      for (const token of tokens) {
        if (token === "\x1bc") {
          screen = Array.from({ length: ROWS }, () => "")
          // A terminal whose reset leaves a line behind is what the row must not mistake for an empty history.
          history.length = 0
          row = 0
        } else if (token === "\r\n") bottom()
        else if (token === "\x1b[2J") screen = Array.from({ length: ROWS }, () => "")
        else if (token === "\x1b[3J") {
          history.length = 0
          // The row clears history through the terminal's own reset; a terminal that keeps a line is case 6.
          if (mode === "older-history") history.push("written before this row")
        } else if (token === "\x1b[H") row = 0
        else if (token === "\x1b[?25l" || token === "\x1b[2K") {
          if (token === "\x1b[2K") screen[row] = ""
        } else if (token === "\x1b[?1049h") {
          if (mode === "ignored") continue
          saved = screen
          screen = Array.from({ length: ROWS }, () => "")
          row = 0
          inAlt = true
        } else if (token === "\x1b[?1049l") {
          if (mode === "ignored") continue
          screen = mode === "other-screen" ? Array.from({ length: ROWS }, () => "not a screen") : (saved ?? screen)
          // The screen is back, but its bottom row is not what it was: the shift alone cannot see that.
          if (mode === "corrupt-main") screen[ROWS - 1] = "clobbered by the switch"
          saved = null
          inAlt = false
          row = 0
          // The main screen as the terminal has it once the alternate one is left: the 6 lines the row expects.
          mainView = all().slice(0, ROWS)
        } else if (/^\x1b\[\d+;1H$/.test(token)) {
          row = Number(token.slice(2, -3)) - 1
        } else screen[row] += token
      }
    },
    readViewportReference: async (label: string) => {
      references += 1
      painted.push([...screen])
      return { status: "reference" as const, frame: frame(label, screen) }
    },
    readHeldViewport: async (hold: string, label: string, bottom?: HeldViewportFrame) => {
      if ((hold === "already-held" && osc !== undefined && osc !== "scrolls") || osc === "no control") {
        const second = osc === "moving" ? screen.slice(1) : screen
        const frames = [frame(label, screen, "target"), frame(label, second, "target")]
        if (osc === "wrong bottom") screen[0] = "lost"
        return {
          status: "unavailable",
          reason: "no-unique-shift",
          detail: "no stable movement",
          restored: osc === "failed restore" ? "restore-failed" : "bottom-pressed",
          frames: bottom ? [bottom, ...frames] : frames,
        }
      }
      const lines = all()
      const shift = osc === "scrolls" ? 3 : lines.length - ROWS
      const held = lines.slice(lines.length - ROWS - shift, lines.length - shift)
      return {
        status: "candidate" as const,
        candidate: {
          kind: "held-viewport-candidate" as const,
          featureId: "scrollback.alt-screen",
          label,
          route: ROUTE,
          hold: "top" as const,
          geometry: {
            origin: { x: 0, y: 0 },
            cell: { width: 8, height: 16 },
            cols: COLS,
            rows: ROWS,
            window: "fixture",
          },
          bracket: { id: "bracket", started: 0, openedAt: 0, closedAt: 0 },
          b0: frame(`${label}: bottom`, screen),
          held: [frame(`${label}: held`, held, "target"), frame(`${label}: held again`, held, "target")] as const,
          b1: frame(`${label}: bottom again`, screen),
          shift,
          qualified: false as const,
        },
      }
    },
  }
  return {
    source: source as unknown as TermProbeSource,
    firstPage: (label: string) => frame(label, all().slice(0, ROWS)),
    writes,
    painted,
    /** The main screen's own top lines as the terminal held them when the alternate screen was left. */
    mainView: () => mainView,
    history,
  }
}

test.each([LINUX_KITTY_HOLD_ROUTE, LINUX_WEZTERM_HOLD_ROUTE])(
  "holding the first page requires every new line to reach the bottom on %s",
  async (route) => {
    for (const lost of ["neither", "ordinary", "synchronized"]) {
      const { source, firstPage } = terminal("separate")
      const { write, readHeldViewport, readViewportReference } = source
      let held = false
      source.viewportScroll = {
        route,
        press: async () => {
          held = true
        },
        adoptHold: () => {
          held = true
        },
        returnToBottom: async () => "not-held",
      }
      source.readViewportReference = async (label) =>
        held ? { status: "reference", frame: firstPage(label) } : readViewportReference!(label)
      source.readHeldViewport = async (...args) => {
        // The listener for the Page Up control must have finished before
        // the trace opens, just like the actual output trigger.
        expect(held).toBe(true)
        expect(args[0]).toBe("already-held")
        expect(args[2]?.ref).toBeTruthy()
        const reading = await readHeldViewport!(...args)
        held = false
        return reading
      }
      source.write = (text) => {
        if (!held) return write(text)
        const phase = text.includes("\x1b[?2026h") ? "synchronized" : "ordinary"
        if (phase !== lost) write(text.replace("\x1b[?2026h", "").replace("\x1b[?2026l", ""))
      }
      const result = await heldViewportHoldOutput(source, heldViewportReader(source)!)
      if (lost === "neither") expect(result.observation?.outcome).toBe("supported")
      else {
        expect(result.tests?.[0]?.status).toBe("probe-todo")
        expect(result.tests?.[0]?.reason).toContain(`${lost}: restored bottom differs`)
      }
    }
  },
)

test("a Page Up heard as program input returns to the bottom before any held pictures", async () => {
  const { source } = terminal("separate")
  let restored = false
  source.viewportScroll = {
    route: LINUX_KITTY_HOLD_ROUTE,
    press: async () => {
      throw new Error("Page Up reached the program")
    },
    adoptHold: () => {
      throw new Error("no hold to adopt")
    },
    returnToBottom: async () => {
      restored = true
      return "bottom-pressed"
    },
  }
  source.readHeldViewport = async () => {
    throw new Error("unexpected pictures")
  }
  const result = await heldViewportHoldOutput(source, heldViewportReader(source)!)
  expect(restored).toBe(true)
  expect(result.tests?.[0]?.status).toBe("probe-todo")
  expect(result.note).toContain("Page Up reached the program")
})

/** Cursor lays a hint over the view the first time a key scrolls it, and takes it away after about fourteen seconds. */
test.each([
  ["cursor", 1, "supported", 2],
  ["cursor", 9, "probe-todo", 2],
  ["vscode", 1, "probe-todo", 1],
] as const)("a hint over %s's view for %i presses ends %s after %i presses", async (app, hints, status, presses) => {
  vi.useFakeTimers()
  try {
    const { source } = terminal("separate")
    const read = source.readHeldViewport!
    let pressed = 0
    source.viewportScroll = {
      route: HOSTED_PAGE_ROUTES[app],
      press: async () => {
        pressed += 1
      },
      adoptHold: () => {},
      returnToBottom: async () => "bottom-pressed",
    }
    source.readHeldViewport = async (hold, label, bottom) =>
      pressed > hints
        ? read("top", label)
        : {
            status: "unavailable",
            reason: "no-unique-shift",
            detail: "covered",
            restored: "bottom-pressed",
            frames: [bottom!],
          }
    const ended = heldAccumulate(source, heldViewportReader(source)!)
    await vi.advanceTimersByTimeAsync(15_900)
    expect(pressed).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    const result = await ended
    expect(result.tests?.[0]?.status).toBe(status)
    expect(pressed).toBe(presses)
    if (app === "cursor" && status === "probe-todo") expect(result.note).toContain("read twice")
  } finally {
    vi.useRealTimers()
  }
})

/** iTerm2 keeps its history through RIS and CSI 3 J until the person allows it; Cmd+Shift+K empties it. */
test.each([
  [heldTotalLines, true, "supported"],
  [heldTotalLines, false, "probe-todo"],
  [heldAltScreen, true, "supported"],
  [heldAltScreen, false, "probe-todo"],
] as const)("%o over a history CSI 3 J leaves alone, own command %s: %s", async (row, command, status) => {
  const { source, history } = terminal("separate")
  const { write } = source
  source.write = (text) => {
    const kept = text.startsWith("\x1bc\x1b[3J") ? [...history, "written before this row"] : undefined
    write(text)
    if (kept) history.push(...kept)
  }
  source.viewportScroll = {
    route: ROUTE,
    press: async () => {},
    ...(command && { clearHistory: async () => void (history.length = 0) }),
  }
  const result = await row(source, heldViewportReader(source)!)
  expect(result.tests?.[0]?.status).toBe(status)
})

/** Every sha256 the assertion cites has to be a frame of the observation, or run-parser rejects the whole run. */
function citations(result: Awaited<ReturnType<typeof heldAltScreen>>) {
  const observed = result.assertions?.[0]?.observed ?? ""
  const frames = (result.observation?.frames ?? []).map((frame) => frame.ref)
  const cited = observed.match(/sha256:[0-9a-f]{64}/g) ?? []
  return { cited, frames, missing: cited.filter((ref) => !frames.includes(ref)) }
}

async function run(mode: Mode) {
  const model = terminal(mode)
  const reader = heldViewportReader(model.source)
  if (!reader) throw new Error("the fixture installs no held-viewport reader")
  const result = await heldAltScreen(model.source, reader)
  return { result, model }
}

test.each([
  "scrolls",
  "ignored",
  "moving",
  "no control",
  "failed restore",
  "wrong bottom",
  "late",
  "late at the control",
  "question returns the view",
] as const)(
  "OSC 720 needs an answer, two unchanged views and a working Page Up on the same lines (%s)",
  async (mode) => {
    const slow = mode.startsWith("late") || mode === "question returns the view"
    const { source, writes } = terminal("separate", slow ? "ignored" : (mode as "scrolls"))
    const { readHeldViewport } = source
    let held = false
    source.viewportScroll = {
      route: source.viewportScroll!.route,
      press: async () => {
        held = true
      },
      adoptHold: () => {},
      returnToBottom: async () => {
        held = false
        return "bottom-pressed"
      },
    }
    source.queryCursorPosition = async () => {
      if (!writes.includes("\x1b]720;3\x07")) return { row: 1, col: 1 }
      if (mode === (held ? "late at the control" : "late")) return null
      if (mode === "question returns the view") held = false
      return { row: 1, col: 1 }
    }
    source.readHeldViewport = async (hold, label, bottom) => {
      const reading = await readHeldViewport!(held ? "pageUp" : hold, label, bottom)
      held = false
      return reading
    }
    const reader = heldViewportReader(source)!
    const result = await heldOsc720(source, reader)
    expect(writes).toContain("\x1b]720;3\x07")
    expect(result.tests?.[0]?.status).toBe(
      mode === "scrolls" ? "supported" : mode === "ignored" ? "unsupported" : "probe-todo",
    )
    if (mode === "ignored") {
      const { frames, screenshotRef } = result.observation!
      expect(frames?.filter((frame) => frame.role === "target" && frame.ref === screenshotRef)).toHaveLength(2)
      expect(citations(result).missing).toEqual([])
    }
  },
)

test("a separate history is Supported, and the references painted are the 6 main-screen lines", async () => {
  const { result, model } = await run("separate")
  expect(result.observation?.outcome).toBe("supported")
  expect(model.painted.at(-1)).toEqual(model.mainView())
  const { cited, missing } = citations(result)
  expect(cited.length).toBeGreaterThan(0)
  expect(missing).toEqual([])
})

test("a history that also holds the second screen's lines is Unsupported, as Kitty and Alacritty would read", async () => {
  const { result } = await run("merged")
  expect(result.observation?.outcome).toBe("unsupported")
  // The card tells this test from the older one by its rule (fromOlderTest in card-explain.ts).
  expect(result.assertions?.[0]?.expected).toBe(
    "ESC [ ? 1049 keeps the alternate screen's scrollback separate from the primary's",
  )
  const { cited, missing } = citations(result)
  expect(cited.length).toBeGreaterThan(0)
  expect(missing).toEqual([])
})

test("a program that ignores 1049 decides nothing, rather than reading Unsupported from the shared lines", async () => {
  const { result } = await run("ignored")
  expect(result.observation).toBeUndefined()
  expect(result.tests?.[0]?.status).toBe("probe-todo")
})

test("a second screen that does not scroll decides nothing, because nothing proves that lines left it", async () => {
  const { result } = await run("stuck")
  expect(result.observation).toBeUndefined()
  expect(result.note).toContain("nothing proves that lines left it")
})

test("a screen that is neither the main screen nor the second one decides nothing", async () => {
  const { result } = await run("other-screen")
  expect(result.observation).toBeUndefined()
  expect(result.tests?.[0]?.status).toBe("probe-todo")
})

test("a main screen that comes back with its bottom row changed decides nothing", async () => {
  const { result } = await run("corrupt-main")
  expect(result.observation).toBeUndefined()
  expect(result.note).toContain("the main screen is not the one it was before")
})

test("history this row did not write moves the view further than either answer, and decides nothing", async () => {
  const { result } = await run("older-history")
  expect(result.observation).toBeUndefined()
  expect(result.note).toContain("moved 7 lines up")
})

test("a missing cursor reply around 1049 decides nothing, and both resets are still sent", async () => {
  const { result, model } = await run("no-cursor")
  expect(result.observation).toBeUndefined()
  expect(result.note).toContain("no cursor-position reply")
  expect(model.writes.join("")).toContain("\x1b[?1049l")
  expect(model.writes.join("")).toContain("\x1b[?25h")
})

test.each([
  ["history", heldTotalLines, "after growth, pageUp"],
  ["erase", heldEraseScrollback, "before ED3, top"],
] as const)("conhost %s needs both routes over all ten additional lines", async (_label, run, absent) => {
  const { source } = terminal("separate")
  const { readHeldViewport } = source
  source.viewportScroll = { ...source.viewportScroll!, route: WINDOWS_CONHOST_VIEWPORT_ROUTE }
  const success = await run(source, heldViewportReader(source)!)
  expect(success.observation?.outcome).toBe("supported")
  source.readHeldViewport = async (step, label, bottom) =>
    label.endsWith(absent)
      ? { status: "unavailable", reason: "route-rejected", restored: "not-held", frames: [], detail: "lost step" }
      : readHeldViewport!(step, label, bottom)
  const refusal = await run(source, heldViewportReader(source)!)
  expect(refusal.tests?.[0]?.status).toBe("probe-todo")
  expect(refusal.note).toContain("lost step")
})

test.each(["ordinary", "synchronized", "neither", "snap on output", "late snap"])(
  "conhost checks for movement without output before attributing a snap to output (%s)",
  async (drift) => {
    // "ignored" shows the bottom after the output: the view snapped back.
    const snap = drift === "snap on output" || drift === "late snap"
    const { source, firstPage } = terminal("separate", snap ? "ignored" : undefined)
    const { write, readViewportReference, readHeldViewport } = source
    let held = false
    let outputs = 0
    let restores = 0
    source.viewportScroll = {
      route: WINDOWS_CONHOST_VIEWPORT_ROUTE,
      press: async () => {
        held = true
      },
      adoptHold: () => {
        held = true
      },
      returnToBottom: async () => {
        restores++
        held = false
        return "bottom-pressed"
      },
    }
    source.readViewportReference = async (label) => {
      if (!held || label === drift + ": held with no output") return readViewportReference!(label)
      const frame = firstPage(label)
      if (label.endsWith("held with no output")) source.now = () => frame.capturedAt
      return { status: "reference", frame }
    }
    source.readHeldViewport = async (step, ...rest) => {
      const reading = await readHeldViewport!(step === "already-held" && !snap ? "pageUp" : step, ...rest)
      held = false
      if (drift === "late snap" && reading.status === "unavailable") {
        return {
          ...reading,
          frames: reading.frames.map((frame) => ({ ...frame, capturedAt: frame.capturedAt + 1000 })),
        }
      }
      return reading
    }
    source.write = (text) => {
      if (held) outputs++
      write(text.replace("\x1b[?2026h", "").replace("\x1b[?2026l", ""))
    }
    const result = await heldViewportHoldOutput(source, heldViewportReader(source)!)
    expect(restores).toBe(1)
    if (drift === "neither" || drift === "snap on output") {
      expect(result.observation?.outcome).toBe(drift === "neither" ? "supported" : "unsupported")
      expect(result.observation?.frames?.filter((frame) => frame.label?.endsWith("held with no output"))).toHaveLength(
        outputs,
      )
      expect(citations(result).missing).toEqual([])
    } else if (drift === "late snap") {
      expect(result.tests?.[0]?.status).toBe("probe-todo")
      expect(result.note).toContain("quiet interval")
    } else {
      expect(result.tests?.[0]?.status).toBe("probe-todo")
      expect(result.note).toContain("still view without output")
      expect(outputs).toBe(drift === "ordinary" ? 0 : 1)
    }
  },
)
