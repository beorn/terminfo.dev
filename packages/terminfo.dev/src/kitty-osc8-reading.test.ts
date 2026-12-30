/**
 * @failure Kitty's OSC 8 row is read from an export nobody fenced: a link that comes back without its control
 *   is graded as a terminal failure instead of an unread row, and a passing read is claimed from bytes no fixture
 *   ever produced.
 * @level l2
 * @consumer Owned Linux App semantic batch -> Kitty's private socket -> extensions.osc8
 * @testonly none
 */
import { expect, test, vi } from "vitest"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gradeAppSemanticState } from "../../probe-defs/src/app-semantic-state.ts"

/**
 * The screen Kitty holds and the export its own remote control makes of it, shaped by the real bytes
 * (@cpo/term's look, /hh/var/@cpo/term/round2/kitty-osc8-look/): every line starts with an SGR reset, the end mark
 * comes back as ST, the id comes back unchanged, and the lines are LF-only.
 */
function kittyScreen(blanks = "") {
  type Piece = { text: string; link?: { id?: string; uri: string } }
  const rows: Piece[][] = [[], [], []]
  let row = 0
  let link: { id?: string; uri: string } | undefined
  const write = (sequence: string) => {
    let at = 0
    while (at < sequence.length) {
      if (sequence.startsWith("\x1b[", at)) {
        const control = /^\x1b\[([0-9;]*)([A-Za-z])/u.exec(sequence.slice(at))!
        const [whole, params, final] = control
        if (final === "H") row = Number(params.split(";")[0] || "1") - 1
        if (final === "J" && params.includes("2")) for (const one of rows) one.length = 0
        if (final === "K") rows[row] = []
        at += whole.length
        continue
      }
      if (sequence.startsWith("\x1b]", at)) {
        const end = sequence.indexOf("\x07", at)
        const [code, ...rest] = sequence.slice(at + 2, end).split(";")
        if (code === "8") {
          const [head, ...uri] = rest
          const spelled = head.startsWith("id=") ? head.slice(3) : undefined
          const target = uri.join(";")
          link = target === "" ? undefined : { ...(spelled === undefined ? {} : { id: spelled }), uri: target }
        }
        at = end + 1
        continue
      }
      const next = sequence.indexOf("\x1b", at)
      const text = sequence.slice(at, next < 0 ? undefined : next)
      rows[row].push({ text, ...(link === undefined ? {} : { link }) })
      at += text.length
    }
  }
  const ready = (piece: Piece, drop: Drop) =>
    piece.link === undefined ||
    (drop === "handled" && piece.link.uri.includes("control-")) ||
    (drop === "target" && piece.link.uri.includes("terminfo.dev/osc8"))
  const plain = (drop: Drop = "none") =>
    rows.map((pieces) => pieces.map(({ text }) => text).join("")).join("\n")
  const ansi = (drop: Drop = "none") =>
    rows
      .map(
        (pieces) =>
          "\x1b[m" +
          pieces
            .map((piece) =>
              ready(piece, drop)
                ? piece.text
                : `\x1b]8;${piece.link!.id === undefined ? "" : `id=${piece.link!.id}`};${piece.link!.uri}\x1b\\` +
                  `${piece.text}\x1b]8;;\x1b\\`,
            )
            .join("") +
          blanks,
      )
      .join("\n")
  return { write, plain, ansi }
}

type Drop = "none" | "handled" | "target"

/** What the export currently holds: the reader's `kitten @ … get-text` answer for this run. */
const exportNow: { plain: (drop: Drop) => string; ansi: (drop: Drop) => string; drop: Drop } = {
  plain: () => "",
  ansi: () => "",
  drop: "none",
}

vi.mock("./linux-capture.ts", () => ({
  // The reader proves the measured process is Kitty's; the fixture's Kitty is this very process.
  kittyAncestor: () => process.pid,
}))

vi.mock("node:child_process", () => ({
  execFileSync: (file: string, args: readonly string[]) => {
    if (args[0] === "--version") return "kitty 0.51.1 created by Kovid Goyal <kovid@kovidgoyal.net>\n"
    if (file.endsWith("kitten") === false) throw new Error(`the reader ran ${file}, which is not this fixture's kitten`)
    if (!args.includes("get-text")) throw new Error(`the reader asked kitten for ${args.join(" ")}`)
    return args.includes("--ansi") ? exportNow.ansi(exportNow.drop) : exportNow.plain(exportNow.drop)
  },
}))

async function readKittyOsc8(drop: Drop = "none", blanks = "") {
  const directory = mkdtempSync(join(tmpdir(), "terminfo-kitty-osc8-"))
  const runId = "c".repeat(32)
  // The socket stands beside the artifacts directory, as the launch leaves it, not inside it.
  const capture = join(directory, "artifacts")
  mkdirSync(capture, { recursive: true })
  const socketPath = join(directory, `kitty-${runId}.sock`)
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  const screen = kittyScreen(blanks)
  exportNow.plain = screen.plain
  exportNow.ansi = screen.ansi
  exportNow.drop = drop
  vi.stubEnv("TERMINFO_RUN_ID", runId)
  vi.stubEnv("TERMINFO_MUX_KIND", undefined)
  vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", capture)
  vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
  vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
  vi.stubEnv("KITTY_PID", String(process.pid))
  vi.stubEnv("KITTY_LISTEN_ON", `unix:${socketPath}`)
  vi.stubEnv("KITTY_WINDOW_ID", "42")
  try {
    const { readAppSemanticState } = await import("./app-semantic-state.ts")
    return await readAppSemanticState({
      appId: "kitty",
      featureId: "extensions.osc8",
      runId,
      executable: { path: join(directory, "kitty"), sha256: "0".repeat(64) },
      write: screen.write,
    })
  } finally {
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  }
}

test("reads the link its control and target both store as this row's state", async () => {
  const reading = await readKittyOsc8()
  if (reading.status !== "measured") throw new Error(reading.reason)
  if (reading.status !== "measured" || reading.reader !== "state") throw new Error(reading.status)
  expect(reading.handled.after).toBe(reading.handled.expected)
  expect(reading.target.after).toBe(reading.target.expected)
  expect(reading.unknown.before).toBe(reading.unknown.after)
  const graded = gradeAppSemanticState(reading)
  expect(graded.pass).toBe(true)
  expect(graded.observation?.outcome).toBe("supported")
})

// @failure Zellij passes the link on, and the row stays open because its lines end in blanks (run f6a218a1).
test("reads the link of a multiplexer that fills its lines with blanks", async () => {
  const graded = gradeAppSemanticState(await readKittyOsc8("none", " ".repeat(36)))
  expect(graded.observation?.outcome).toBe("supported")
})

test("gives no terminal verdict when the export comes back without the control link", async () => {
  const reading = await readKittyOsc8("handled")
  expect(reading.status).toBe("measured")
  const graded = gradeAppSemanticState(reading)
  expect(graded.tests).toMatchObject([
    { id: "criterion", status: "probe-invalid", reason: "App semantic-state controls failed in this row" },
  ])
  expect(JSON.stringify(graded)).not.toContain("unsupported")
})

test("reads a target link the export does not show as the terminal not storing it", async () => {
  const reading = await readKittyOsc8("target")
  expect(reading.status).toBe("measured")
  const graded = gradeAppSemanticState(reading)
  expect(graded.pass).toBe(false)
  expect(graded.observation?.outcome).toBe("unsupported")
})
