import type { TerminalBackend } from "@termless/core"
import type { CaptureRequest, ObservationFrame, TermProbeSource, TerminalQueryOutcome } from "@terminfo/probe-defs"
import { createLibProbeSource } from "../headless-batch.ts"

const CELL = { width: 8, height: 16 }
const WHEEL_LINES = 3
const decoder = new TextDecoder()

/** The library hears `to` where a program writes `from`, or does it; an empty `to` is a terminal without the command. */
export function hearing(
  backend: TerminalBackend,
  from: string | RegExp,
  to: string | ((library: TerminalBackend) => void) = "",
): TerminalBackend {
  const feed = backend.feed.bind(backend)
  backend.feed = (bytes) => {
    let heard = false
    const text = decoder.decode(bytes).replaceAll(from, () => {
      heard = true
      return typeof to === "string" ? to : ""
    })
    feed(new TextEncoder().encode(text))
    if (heard && typeof to === "function") to(backend)
  }
  return backend
}

/**
 * A real library dressed up as an app, so that an app's test runs against real replies, cursor positions, keys and
 * clicks. A picture is the cells it shows. A key the library has no encoder for arrives as a
 * plain terminal sends it, and the wheel moves the view while no program asked for the mouse.
 */
export function libraryAsApp(
  backend: TerminalBackend,
  otherKey: (name: string) => string | undefined = () => undefined,
): TermProbeSource {
  backend.init({ cols: 80, rows: 24 })
  const library = createLibProbeSource(backend, undefined, undefined, undefined)
  let typed = ""
  let pictures = 0

  const ask = (sequence: string, pattern: RegExp): TerminalQueryOutcome => {
    const answer = library.feedCapture(sequence)
    const match = pattern.exec(answer)
    const raw = match ? answer : answer + library.feedCapture("\x1b[c")
    return {
      match: match && [...match],
      reason: match ? "reply" : "sentinel",
      raw,
      rawBase64: btoa(raw),
      ...(!match && { sentinel: { atMs: 5, graceMs: 100 } }),
    } as TerminalQueryOutcome
  }

  const picture = ({ role, label, cells }: CaptureRequest): ObservationFrame => {
    const { top, left, bottom, right } = cells ?? { top: 1, left: 1, bottom: 24, right: 80 }
    const view = library.getScrollback().viewportOffset
    const rows = Array.from({ length: bottom - top + 1 }, (_, row) => backend.getRow(view + top - 1 + row))
    const digest = JSON.stringify(rows.map((row) => row.slice(left - 1, right)))
    pictures += 1
    return {
      kind: "pixels",
      role,
      label,
      capturedAt: Date.now(),
      ref: `sha256:${String(pictures).padStart(64, "0")}`,
      regionDigest: digest,
      pixelsDigest: digest,
      regionRectangle: {
        x: (left - 1) * CELL.width,
        y: (top - 1) * CELL.height,
        width: (right - left + 1) * CELL.width,
        height: (bottom - top + 1) * CELL.height,
      },
    }
  }

  const press = (name: string): string => {
    const held = name.split("+")
    const key = held.pop()!
    if (key === "KP_Add") return library.getMode("applicationKeypad") ? "\x1bOk" : "+"
    if (library.encodeKey) {
      const modifiers = { ctrl: held.includes("ctrl"), shift: held.includes("shift"), alt: held.includes("alt") }
      const named = key === "Up" ? "ArrowUp" : key === "Return" ? "Enter" : key
      return decoder.decode(library.encodeKey({ key: named, ...modifiers }) ?? undefined)
    }
    if (key === "Up") return library.getMode("applicationCursor") ? "\x1bOA" : "\x1b[A"
    return held.includes("ctrl") ? String.fromCharCode(key.charCodeAt(0) & 31) : key
  }

  const click = (button = 1): string => {
    const wheel = button >= 4
    const at = { x: 4, y: 2, pixel: { x: 4 * CELL.width + 3, y: 2 * CELL.height + 3 } }
    const reports = (wheel ? (["press"] as const) : (["press", "release"] as const)).map((action) =>
      decoder.decode(
        library.encodeMouse?.({
          ...at,
          action,
          button: wheel ? (button === 4 ? "wheelUp" : "wheelDown") : "left",
        }) ?? undefined,
      ),
    )
    if (wheel && reports[0] === "") backend.scrollViewport(button === 4 ? -WHEEL_LINES : WHEEL_LINES)
    return reports.join("")
  }

  return {
    kind: "live",
    rows: 24,
    cols: 80,
    now: () => Date.now(),
    randomUUID: () => "7f9c5a52-0000-4000-8000-000000000000",
    captureGeometry: {
      geometry: { cellWidth: CELL.width, cellHeight: CELL.height, textWidth: 640, textHeight: 384 },
      source: "measured by complete raster calibration",
    },
    locale: () => "en_US.UTF-8",
    write: (text: string) => library.feed(text),
    queryCursorPosition: async () => {
      const { x, y } = library.getCursor()
      return { row: y + 1, col: x + 1 }
    },
    measureRenderedWidth: async (text: string) => {
      library.feed(`\x1b[1;1H${text}`)
      const { x } = library.getCursor()
      library.feed("\x1b[1;1H\x1b[K")
      return x
    },
    queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => ask(sequence, pattern),
    queryOutcome: async (sequence: string, pattern: RegExp) => ask(sequence, pattern),
    queryWithSentinel: async (sequence: string, pattern: RegExp) => ask(sequence, pattern).match,
    query: async (sequence: string, pattern: RegExp) => ask(sequence, pattern).match,
    queryMode: async (mode: number) => {
      const ps = ask(`\x1b[?${mode}$p`, new RegExp(`\\x1b\\[\\?${mode};(\\d)\\$y`)).match?.[1]
      return ps ? ((["unknown", "set", "reset", "set", "reset"] as const)[Number(ps)] ?? null) : null
    },
    capture: async (request: CaptureRequest) => picture(request),
    readInput: async (pattern: RegExp, _timeoutMs?: number, inject?: () => Promise<void>) => {
      typed = ""
      await inject?.()
      const match = pattern.exec(typed)
      return match && [...match]
    },
    input: {
      injectKey: async (key: string) => void (typed += otherKey(key) ?? press(key)),
      injectClick: async (button?: number) => void (typed += click(button)),
    },
    readTermFeatures: async () => ({ status: "measured", present: false }),
    readProgramResumeToken: async () => ({ status: "measured", present: false }),
  } as unknown as TermProbeSource
}
