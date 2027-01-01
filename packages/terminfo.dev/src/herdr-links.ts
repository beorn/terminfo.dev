import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { AppSemanticReading, TermProbeSource } from "@terminfo/probe-defs"
import { command } from "./capture-core.ts"

const FEATURE = "extensions.osc8"
const WORD = "link-word"
const MIN_NO_WAIT_MS = 3000

export type LinuxLinkProgram = "herdr" | "alacritty" | "ghostty"
export interface LinuxLinkRoute {
  readonly program: LinuxLinkProgram
  readonly gesture: "click" | "ctrl-click"
  readonly opener: string
  readonly checksPortal: boolean
}

/**
 * One Linux OSC 8 click route (#34529 Piece 86): Herdr 0.9.5 (Ctrl-click, xdg-open on PATH),
 * Alacritty 0.17.0 (ui_config.rs:252-272, daemon.rs:57-65: plain click, xdg-open on PATH),
 * Ghostty 1.4.0 (Surface.zig:4465-4466, OpenURI.zig:155-156, open.zig:67: Ctrl-click, portal then xdg-open on PATH).
 */
export const LINUX_LINK_ROUTES: Readonly<Record<LinuxLinkProgram, LinuxLinkRoute>> = {
  herdr: {
    program: "herdr",
    gesture: "ctrl-click",
    opener: "a recorder named xdg-open on the Herdr client's PATH",
    checksPortal: false,
  },
  alacritty: {
    program: "alacritty",
    gesture: "click",
    opener: "a recorder named xdg-open on Alacritty's PATH",
    checksPortal: false,
  },
  ghostty: {
    program: "ghostty",
    gesture: "ctrl-click",
    opener: "a recorder named xdg-open on Ghostty's PATH",
    checksPortal: true,
  },
}

export interface LinuxLinkOptions {
  readonly program?: LinuxLinkProgram
  readonly now?: () => number
  readonly pollMs?: number
  readonly settleAfterWriteMs?: number
  readonly minNoWaitMs?: number
  readonly openSettleMs?: number
  readonly dbusSessionBusAddress?: string
}

const shellNumbers = (raw: string) =>
  Object.fromEntries([...raw.matchAll(/^([A-Z_]+)=(-?\d+)$/gm)].map((m) => [m[1]!, Number(m[2])]))

async function checkDesktopPortal(bus: string | undefined) {
  if (!bus) return { checked: true, active: false, reason: "DBUS_SESSION_BUS_ADDRESS is unset" }
  try {
    const owner = (
      await command("dbus-send", [
        "--session",
        "--print-reply",
        "--dest=org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus.GetNameOwner",
        "string:org.freedesktop.portal.Desktop",
      ])
    )
      .toString()
      .trim()
    return { checked: true, active: true, owner }
  } catch (error) {
    return { checked: true, active: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

export async function readLinuxLinks(
  featureId: string,
  runId: string,
  recordPath: string,
  source: TermProbeSource,
  write: (bytes: string) => void,
  verify: () => Promise<void>,
  options: LinuxLinkOptions = {},
): Promise<AppSemanticReading> {
  const route = LINUX_LINK_ROUTES[options.program ?? "herdr"]
  const {
    now = () => Date.now(),
    pollMs = 100,
    settleAfterWriteMs = 600,
    minNoWaitMs = MIN_NO_WAIT_MS,
    openSettleMs = 1500,
  } = options
  const steps: object[] = []
  const detail: Record<string, unknown> = {
    runId,
    program: route.program,
    gesture: route.gesture,
    opener: route.opener,
    steps,
  }
  const open = (reason: string): AppSemanticReading => ({ status: "invalid", reason, detail })
  const { input, readInjected } = source
  if (featureId !== FEATURE || !runId || !input || !readInjected)
    return open("Missing the link row, run or mouse input")

  const key = runId.slice(0, 10)
  const address = (step: string) => `https://example.com/${key}${step}`
  const opened = async () => (await readFile(recordPath, "utf8")).split("\n").filter((line) => line !== "")
  const focused = async () => (await command("xdotool", ["getwindowfocus"])).toString().trim()
  if ((await opened()).length !== 0) return open("Link recorder was not empty before the first click")

  const portal = route.checksPortal
    ? await checkDesktopPortal(options.dbusSessionBusAddress ?? process.env.DBUS_SESSION_BUS_ADDRESS)
    : undefined
  if (portal) detail.portal = portal

  // Locate cell + window geometry, then prove move and click land within one cell with mouse reports on.
  write("\x1b[?1000h\x1b[?1006h")
  let locateRaw = ""
  try {
    locateRaw = (await readInjected(/^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/, 1000, () => input.injectClick(1))).raw
  } finally {
    write("\x1b[?1006l\x1b[?1000l")
  }
  const located = /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m$/.exec(locateRaw)
  if (!located) return open("A click on the pane did not come back as one exact mouse report")
  const [col, row] = [Number(located[1]), Number(located[2])]
  const window = await focused()
  if (window === "") return open("Focused window id was empty")
  const loc = shellNumbers((await command("xdotool", ["getmouselocation", "--shell"])).toString())
  const geo = shellNumbers((await command("xdotool", ["getwindowgeometry", "--shell", window])).toString())
  if (
    loc.X === undefined ||
    loc.Y === undefined ||
    geo.X === undefined ||
    geo.Y === undefined ||
    !geo.WIDTH ||
    !geo.HEIGHT
  ) {
    return open("Pointer or window geometry was unreadable")
  }
  const [targetX, targetY] = [loc.X - geo.X, loc.Y - geo.Y]
  if (targetX < 0 || targetY < 0 || targetX >= geo.WIDTH || targetY >= geo.HEIGHT) {
    return open("Pointer location is outside the owned window")
  }
  const [parkX, parkY] = [
    targetX <= 20 ? Math.max(1, geo.WIDTH - 4) : 4,
    targetY <= 20 ? Math.max(1, geo.HEIGHT - 4) : 4,
  ]

  write("\x1b[?1002l\x1b[?1000h\x1b[?1003h\x1b[?1006h")
  let proofRaw = ""
  try {
    await command("xdotool", ["mousemove", "--window", window, String(parkX), String(parkY)])
    proofRaw = (
      await readInjected(/\x1b\[<0;\d+;\d+m$/, 1000, async () => {
        await command("xdotool", ["mousemove", "--window", window, String(targetX), String(targetY)])
        await command("xdotool", ["click", "--window", "0", "--clearmodifiers", "1"])
      })
    ).raw
  } finally {
    write("\x1b[?1006l\x1b[?1003l\x1b[?1000l")
  }
  const lastMove = [...proofRaw.matchAll(/\x1b\[<35;(\d+);(\d+)[Mm]/g)].at(-1)
  const clickMatch = /\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m/.exec(proofRaw)
  if (!lastMove || !clickMatch) return open("Pointer move and click proof did not report SGR motion and click")
  const [mCol, mRow, cCol, cRow] = [
    Number(lastMove[1]),
    Number(lastMove[2]),
    Number(clickMatch[1]),
    Number(clickMatch[2]),
  ]
  if (Math.abs(mCol - col) > 1 || Math.abs(mRow - row) > 1 || Math.abs(cCol - col) > 1 || Math.abs(cRow - row) > 1) {
    return open("Pointer move and click proof landed more than one cell off the target")
  }
  detail.pointerProof = { target: { col, row }, move: { col: mCol, row: mRow }, click: { col: cCol, row: cRow } }

  let slowestOpenMs = 0
  let releaseFailed: string | undefined
  let cursorFailedAfterClick = false
  const finish = async (args: string[]) =>
    command("xdotool", args).catch((e) => {
      releaseFailed ??= e instanceof Error ? e.message : String(e)
    })

  const click = async (step: string, text: string, width: number, before = "", after = "", waitMs = openSettleMs) => {
    write(`\x1b[${row};1H\x1b[2K\x1b[${row};${Math.max(1, col - width + 3)}H${before}${text}${after}`)
    if (!(await source.queryCursorPosition())) return null
    if (settleAfterWriteMs > 0) await sleep(settleAfterWriteMs)
    await verify()
    if ((await focused()) !== window) throw new Error("The owned window lost the focus before clicking")
    const seen = (await opened()).length
    await command("xdotool", ["mousemove", "--window", window, String(parkX), String(parkY)])
    let ctrlDown = false
    let buttonDown = false
    const clickStarted = now()
    try {
      // Without "--window 0": with it xdotool sends the click without the held Ctrl.
      if (route.gesture === "ctrl-click") {
        await command("xdotool", ["keydown", "ctrl"])
        ctrlDown = true
      }
      await command("xdotool", ["mousemove", "--window", window, String(targetX), String(targetY)])
      await command("xdotool", ["mousedown", "1"])
      buttonDown = true
      await command("xdotool", ["mouseup", "1"])
      buttonDown = false
      if (ctrlDown) {
        await command("xdotool", ["keyup", "ctrl"])
        ctrlDown = false
      }
    } catch (err) {
      releaseFailed ??= err instanceof Error ? err.message : String(err)
    } finally {
      if (buttonDown) await finish(["mouseup", "1"])
      if (ctrlDown) await finish(["keyup", "ctrl"])
      await finish(["mousemove", "--window", window, String(parkX), String(parkY)])
    }
    if (releaseFailed) return null
    let waitedMs = 0
    while (waitedMs < waitMs) {
      if ((await opened()).length > seen) break
      await sleep(pollMs)
      waitedMs = Math.max(waitedMs + pollMs, now() - clickStarted)
    }
    await verify()
    if (!(await source.queryCursorPosition())) {
      cursorFailedAfterClick = true
      return null
    }
    const result = (await opened()).slice(seen).join("\n")
    const openMs = result !== "" ? Math.max(1, now() - clickStarted) : undefined
    if (openMs !== undefined) slowestOpenMs = Math.max(slowestOpenMs, openMs)
    steps.push({ step, col, row, text, opened: result, waitedMs, ...(openMs !== undefined ? { openMs } : {}) })
    return { result, waitedMs }
  }

  const visible = (step: string) => click(step, address(step), address(step).length)
  const wrapped = (step: string, code: string, waitMs = openSettleMs) =>
    click(step, WORD, WORD.length, `\x1b]${code};;${address(step)}\x07`, `\x1b]${code};;\x07`, waitMs)

  const first = await visible("a")
  const bare = await click("b", WORD, WORD.length)
  if (bare && bare.result !== "") return open("Plain word without a link opened an address before the link step")
  const unknown = await wrapped("c", "99991")
  const target = await wrapped("d", "8", Math.max(minNoWaitMs, slowestOpenMs * 3))
  const bareAgain = await click("e", WORD, WORD.length)
  const last = await visible("f")
  if (releaseFailed) return open(`Failed to release pointer or modifier after link click: ${releaseFailed}`)
  if (cursorFailedAfterClick) return open("Terminal did not answer cursor position after the link click")
  if (!first || !bare || !unknown || !target || !bareAgain || !last)
    return open("Terminal did not answer cursor position during the link steps")
  if (bareAgain.result !== "" || last.result !== address("f")) {
    return open("After the link, the word without one opened something or the visible address no longer opened")
  }
  const requiredNoWaitMs = Math.max(minNoWaitMs, slowestOpenMs * 3)
  detail.timing = { slowestOpenMs, waitedOnTargetMs: target.waitedMs, requiredNoWaitMs }
  if (target.result === "") {
    if (portal?.active)
      return open("Ghostty session answers org.freedesktop.portal.Desktop, so an unopened link cannot prove No")
    if (target.waitedMs < requiredNoWaitMs)
      return open("Wait after the OSC 8 click was shorter than max(3000 ms, 3 * slowestOpenMs)")
    const recorderPath = join(dirname(recordPath), "link-recorder", "xdg-open")
    const probeUrl = address("direct")
    const beforeDirect = (await opened()).length
    try {
      await command(recorderPath, [probeUrl])
    } catch (error) {
      return open(`Direct link recorder self-test failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    const directResult = (await opened()).slice(beforeDirect)
    if (directResult.length !== 1 || directResult[0] !== probeUrl)
      return open("Direct link recorder self-test did not record its exact address")
    detail.directSelfTest = { recorderPath, url: probeUrl, ok: true }
  }
  return {
    status: "measured",
    reader: "state",
    runId,
    unknown: { before: bare.result, after: unknown.result },
    handled: { before: bare.result, after: first.result, expected: address("a") },
    target: { before: bare.result, after: target.result, expected: address("d") },
    detail,
  }
}
