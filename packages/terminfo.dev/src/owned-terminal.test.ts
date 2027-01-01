/**
 * @failure An untyped or extra-field Terminal.app assertion reaches the owned-output grant.
 * @level l1
 * @consumer Authenticated admin /probe owner assertion parser.
 * @testonly none
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test, vi } from "vitest"
import {
  ALACRITTY_0_17_VIEWPORT_ROUTE,
  LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
  LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
  LINUX_WEZTERM_HOLD_ROUTE,
  WARP_WHEEL_VIEWPORT_ROUTE,
} from "@terminfo/probe-defs"
import {
  childTerminalName,
  createOwnedTerminal,
  hostedViewportKeys,
  gatedPrivateWrite,
  linuxViewportKeys,
  viewportKeyInput,
  viewportWheelInput,
  viewportRouteApplies,
  parseProcessOwnerAssertion,
  parseTerminalAppOwner,
  requireHostedDarwinAppAncestor,
} from "./owned-terminal.ts"
import { readTerminalChildEnvironment } from "./terminal-child-environment.ts"
import { withRunSignal } from "./tty.ts"
import { itermPromptTargetReviewed } from "./app-semantic-state.ts"

test("the iTerm2 prompt reader runs only on the reviewed targets", () => {
  expect(itermPromptTargetReviewed("3.6.11")).toBe(true)
  expect(itermPromptTargetReviewed("3.7.9")).toBe(true)
  expect(itermPromptTargetReviewed("3.7.10")).toBe(true)
  expect(itermPromptTargetReviewed("3.8.0")).toBe(false)
})

const valid = {
  asserter: "terminfo-admin",
  launchRunId: "a".repeat(32),
  workerPid: 123,
  windowId: 791,
  tabTty: "/dev/ttys004",
  intendedVersion: "2.15",
}

// 34959: on the hosted cmux route the osc633-p private write is the one writer that reached the owned pane
// without consulting the run's abort edge. It now composes with the same gated writer as the public one, so a
// run whose client has left must refuse BEFORE anything reaches the stream, and the ownership check must still
// run on both sides.
test("34959 the cmux private writer refuses past the abort edge and never records the private URI", async () => {
  const writes: string[] = []
  const out = {
    write(chunk: unknown) {
      writes.push(String(chunk))
      return true
    },
  } as unknown as NodeJS.WriteStream
  const controller = new AbortController()
  let checks = 0
  const privateWrite = gatedPrivateWrite(async () => {
    checks += 1
  }, out)
  const privateUri = "\x1b[6;1H\x1b]7;file:///Users/private-person/secret-project\x07marker"

  // Before the edge the private write reaches the stream (the row needs it to measure the App).
  await withRunSignal(controller.signal, () => privateWrite(privateUri))
  expect(writes.join("")).toContain("secret-project")

  // Past the edge it is refused before a byte lands, and the ownership check still ran once.
  writes.length = 0
  checks = 0
  controller.abort()
  await expect(withRunSignal(controller.signal, () => privateWrite(privateUri))).rejects.toMatchObject({
    name: "AbortError",
  })
  expect(writes).toEqual([])
  expect(checks).toBe(1)
})

test("Terminal.app owner assertion has one strict authenticated-request shape", () => {
  expect(parseTerminalAppOwner(valid)).toEqual(valid)
  for (const assertion of [
    null,
    { ...valid, asserter: "other" },
    { ...valid, launchRunId: "bad" },
    { ...valid, workerPid: 0 },
    { ...valid, windowId: 0 },
    { ...valid, tabTty: "/dev/tty" },
    { ...valid, intendedVersion: "" },
    { ...valid, extra: true },
  ]) {
    expect(() => parseTerminalAppOwner(assertion)).toThrow(/Terminal.app owner assertion/)
  }
})

test("the owned-terminal grant refuses two owner claims", async () => {
  const run = "c".repeat(32)
  await expect(
    createOwnedTerminal({
      captureRunId: run,
      out: process.stdout,
      expectedLaunchRunId: run,
      terminalApp: { ...valid, asserter: "terminfo-admin", launchRunId: run, workerPid: process.pid },
      process: {
        asserter: "terminfo-admin",
        launchRunId: run,
        workerPid: process.pid,
        provider: "cli-process",
        ownerPid: 4242,
        executablePath: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
        basis: { kind: "marker", marker: { flag: "--owned-mac-run", value: run } },
        tty: "/dev/ttys004",
        intendedVersion: "1.2.3",
      },
    }),
  ).rejects.toThrow(/exactly one platform receipt/)
})

// #35161 (@cto 58097869): the cmux claim is the sole-instance basis and nothing else. It never takes the marker
// basis (its GUI argv carries none) or iTerm2's window id, and sole-instance stays refused on the marker providers.
test("the process owner claim accepts cmux on the sole-instance basis only", () => {
  const cmux = {
    asserter: "terminfo-admin",
    launchRunId: "d".repeat(32),
    workerPid: 123,
    provider: "cmux",
    ownerPid: 4242,
    executablePath: "/Applications/cmux.app/Contents/MacOS/cmux",
    basis: { kind: "sole-instance", preflightAbsent: true },
    tty: "/dev/ttys004",
    intendedVersion: "0.61.0",
  }
  expect(parseProcessOwnerAssertion(cmux)).toEqual(cmux)
  for (const assertion of [
    { ...cmux, basis: { kind: "marker", marker: { flag: "--fixture-owner", value: "d".repeat(32) } } },
    { ...cmux, basis: { kind: "sole-instance", preflightAbsent: false } },
    { ...cmux, windowId: 41 },
    { ...cmux, provider: "kitty" },
    { ...cmux, provider: "cli-process" },
  ]) {
    expect(() => parseProcessOwnerAssertion(assertion)).toThrow("Invalid process owner assertion")
  }
})

// #41973 (@cto e2a3d54f): Rex's claim is two facts. The pty owner is Rex Server on the run-named session basis, and
// windowOwnerPid, required there and refused everywhere else, is Rex.app. A session basis never fits another provider.
test("the process owner claim accepts Rex as Rex Server's session plus Rex.app's window pid, and nothing looser", () => {
  const rex = {
    asserter: "terminfo-admin",
    launchRunId: "d".repeat(32),
    workerPid: 123,
    provider: "rex",
    ownerPid: 68127,
    executablePath:
      "/Users/alice/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
    basis: { kind: "session", name: `terminfo-rex-${"d".repeat(32)}` },
    tty: "/dev/ttys004",
    windowOwnerPid: 57115,
    intendedVersion: "1.0.0",
  }
  expect(parseProcessOwnerAssertion(rex)).toEqual(rex)
  const { windowOwnerPid: _windowOwnerPid, ...noWindow } = rex
  for (const assertion of [
    noWindow,
    { ...rex, windowOwnerPid: 68127 },
    { ...rex, windowOwnerPid: 0 },
    { ...rex, executablePath: "/Applications/Rex.app/Contents/MacOS/Rex" },
    { ...rex, basis: { kind: "sole-instance", preflightAbsent: true } },
    { ...rex, basis: { kind: "session", name: "terminfo rex" } },
    { ...rex, windowId: 41 },
    { ...rex, provider: "cmux" },
    { ...rex, provider: "cmux", windowOwnerPid: undefined },
  ]) {
    expect(() => parseProcessOwnerAssertion(assertion), JSON.stringify(assertion)).toThrow(
      "Invalid process owner assertion",
    )
  }
})

test.each([
  ["kitty", "0.51.1", "ctrl+shift+Page_Up", "ctrl+shift+End"],
  ["wezterm", "0-unstable-2026-12-10", "shift+Page_Up", "shift+Page_Down"],
])("limits %s's Linux keys to the held-output test on the owned build", (appId, targetVersion, up, bottom) => {
  const runId = "e".repeat(32)
  const subject = {
    appId,
    targetVersion,
    platform: "linux",
    runId,
    expectedLaunchRunId: runId,
    multiplexed: false,
    launchConfig: appId === "kitty" ? "kitty -o scrollbar=never bun collector" : undefined,
  }
  if (appId === "kitty") {
    expect(linuxViewportKeys({ ...subject, launchConfig: "kitty bun collector" })).toBeUndefined()
    expect(linuxViewportKeys({ ...subject, launchConfig: "kitty bun collector -o scrollbar=never" })).toBeUndefined()
  }
  const viewport = linuxViewportKeys(subject)?.viewportKeys
  expect(viewport?.keys.pageUp).toBe(up)
  expect(viewport?.keys.bottom).toBe(bottom)
  expect(viewportRouteApplies(viewport!.route, "scrollback.viewport-hold-output")).toBe(true)
  for (const id of ["scrollback.accumulate", "erase.screen.scrollback", "extensions.osc720-scroll-up"]) {
    expect(viewportRouteApplies(viewport!.route, id)).toBe(false)
  }
  expect(linuxViewportKeys({ ...subject, multiplexed: true })).toBeUndefined()
  expect(linuxViewportKeys({ ...subject, runId: "another" })).toBeUndefined()
  expect(linuxViewportKeys({ ...subject, targetVersion: targetVersion + "-other" })).toBeUndefined()
})

test("a child-environment reading names its Windows console, never an empty or another system's device", () => {
  const consoleIdentity = "197068"
  const tty = childTerminalName({ platform: "windows", consoleIdentity })
  expect(tty).toBe("console=197068")
  const runId = "a".repeat(32)
  const env = { TERMINFO_TERM_FEATURES_LAUNCH: runId, TERMINFO_RUN_ID: runId }
  const child = readTerminalChildEnvironment(env, runId, 1412, tty)
  expect(child.termFeatures).toMatchObject({ status: "measured", present: false, pid: 1412, tty })
  expect(child.programResumeToken).toMatchObject({ status: "measured", present: false, pid: 1412, tty })
})

test("bind the Windows scrollbar to this conhost build and its own unmultiplexed run", () => {
  const subject = {
    hostedAppId: "conhost",
    platform: "windows",
    targetVersion: "10.0.26100.34029",
    runId: "a".repeat(32),
    expectedLaunchRunId: "a".repeat(32),
    multiplexed: false,
  }
  const viewport = hostedViewportKeys(subject)!.viewportKeys
  expect(viewport.route).toContain(subject.targetVersion)
  expect(viewport.keys).toEqual({
    pageUp: "SB_PAGEUP",
    pageDown: "SB_PAGEDOWN",
    top: "SB_TOP",
    bottom: "SB_THUMBPOSITION",
  })
  for (const change of [
    { targetVersion: "10.0.26100.34030" },
    { targetVersion: undefined },
    { hostedAppId: "windows-terminal" },
    { platform: "darwin" },
    { runId: "other" },
    { multiplexed: true },
  ])
    expect(hostedViewportKeys({ ...subject, ...change })).toBeUndefined()
})

test.each([
  ["cursor", "3.35.4", "Page_Up", "Page_Down"],
  ["com.microsoft.VSCode", "1.151.0", "Page_Up", "Page_Down"],
  ["iterm2", "3.7.10", "shift+Page_Up", "shift+Page_Down"],
])("uses %s's own hosted viewport keys only on its measured build", (hostedAppId, targetVersion, pageUp, pageDown) => {
  const runId = "e".repeat(32)
  const subject = {
    hostedAppId,
    targetVersion,
    platform: "darwin",
    runId,
    expectedLaunchRunId: runId,
    multiplexed: false,
  }
  const viewport = hostedViewportKeys(subject)!.viewportKeys
  expect(viewport.keys).toEqual({ pageUp, pageDown, top: "cmd+Home", bottom: "cmd+End" })
  expect(viewport.clearHistory).toBe(hostedAppId === "iterm2" ? "cmd+shift+k" : undefined)
  expect(viewport.route).toContain(targetVersion)
  for (const id of [
    "scrollback.accumulate",
    "scrollback.total-lines",
    "scrollback.alt-screen",
    "scrollback.viewport-hold-output",
    "erase.screen.scrollback",
    "extensions.osc720-scroll-up",
  ]) {
    expect(viewportRouteApplies(viewport.route, id)).toBe(true)
  }
  expect(viewportRouteApplies(viewport.route, "sgr.bold")).toBe(false)
  const fixture = { injectKey: async () => {} }
  expect(viewportKeyInput(viewport.route, fixture)).not.toBe(fixture)
  for (const change of [
    { platform: "linux" },
    { multiplexed: true },
    { runId: "other" },
    { targetVersion: targetVersion + ".1" },
  ]) {
    expect(hostedViewportKeys({ ...subject, ...change })).toBeUndefined()
  }
})

test.each([
  ["terminal-app", "2.15"],
  ["cmux", "0.65.2"],
])(
  "Piece 58: %s %s uses documented cmd+Page_Up/Page_Down/Home/End for hold-output and osc720 only (not endpoint rows)",
  (hostedAppId, targetVersion) => {
    const runId = "f".repeat(32)
    const subject = {
      hostedAppId,
      targetVersion,
      platform: "darwin",
      runId,
      expectedLaunchRunId: runId,
      multiplexed: false,
    }
    const viewport = hostedViewportKeys(subject)!.viewportKeys
    expect(viewport.keys).toEqual({
      pageUp: "cmd+Page_Up",
      pageDown: "cmd+Page_Down",
      top: "cmd+Home",
      bottom: "cmd+End",
    })
    expect(viewport.clearHistory).toBeUndefined()
    expect(viewport.route).toContain(targetVersion)
    expect(viewportRouteApplies(viewport.route, "scrollback.viewport-hold-output")).toBe(true)
    expect(viewportRouteApplies(viewport.route, "extensions.osc720-scroll-up")).toBe(true)
    for (const endpointRow of [
      "scrollback.accumulate",
      "scrollback.total-lines",
      "scrollback.alt-screen",
      "erase.screen.scrollback",
      "sgr.bold",
    ]) {
      expect(viewportRouteApplies(viewport.route, endpointRow)).toBe(false)
    }
    const fixture = { injectKey: async () => {} }
    expect(viewportKeyInput(viewport.route, fixture)).not.toBe(fixture)
    for (const change of [
      { platform: "linux" },
      { multiplexed: true },
      { runId: "other" },
      { targetVersion: targetVersion + ".1" },
    ]) {
      expect(hostedViewportKeys({ ...subject, ...change })).toBeUndefined()
    }
  },
)

test("Piece 68: Warp v0.2026.12.09.08.19.stable_01 uses the hosted wheel route for the five history rows, no keys and no clicks", async () => {
  const runId = "f".repeat(32)
  const subject = {
    hostedAppId: "warp",
    targetVersion: "v0.2026.12.09.08.19.stable_01",
    platform: "darwin",
    runId,
    expectedLaunchRunId: runId,
    multiplexed: false,
  }
  const viewport = hostedViewportKeys(subject)?.viewportKeys
  expect(viewport).toEqual({
    route: WARP_WHEEL_VIEWPORT_ROUTE,
    keys: { pageUp: "wheel-up", pageDown: "wheel-down", top: "wheel-top", bottom: "wheel-bottom" },
  })
  for (const row of [
    "scrollback.viewport-hold-output",
    "scrollback.accumulate",
    "scrollback.total-lines",
    "scrollback.alt-screen",
    "erase.screen.scrollback",
  ]) {
    expect(viewportRouteApplies(WARP_WHEEL_VIEWPORT_ROUTE, row), row).toBe(true)
  }
  for (const other of ["extensions.osc720-scroll-up", "sgr.bold", "modes.synchronized-output"]) {
    expect(viewportRouteApplies(WARP_WHEEL_VIEWPORT_ROUTE, other), other).toBe(false)
  }
  for (const change of [
    { platform: "linux" },
    { multiplexed: true },
    { runId: "other" },
    { targetVersion: "v0.2026.12.10.08.19.stable_01" },
  ]) {
    expect(hostedViewportKeys({ ...subject, ...change })).toBeUndefined()
  }

  const clicked: number[] = []
  const wheel = viewportWheelInput({
    async injectClick(button) {
      clicked.push(button)
    },
  })
  await wheel.injectKey("wheel-up")
  await wheel.injectKey("wheel-bottom")
  expect(clicked).toEqual([4, 5, 5, 5])
  expect(clicked).not.toContain(1)
  await expect(wheel.injectKey("wheel-top")).rejects.toThrow(/does not support step/)

  const leaking = viewportWheelInput({
    async injectClick(button) {
      if (button === 4) process.stdin.emit("data", Buffer.from("\x1b[A"))
    },
  })
  await expect(leaking.injectKey("wheel-up")).rejects.toThrow(/3 bytes/)
})

test("a viewport shortcut delivered to the inner program is drained and rejected", async () => {
  const before = process.stdin.listenerCount("data")
  const keys = viewportKeyInput(LINUX_WEZTERM_HOLD_ROUTE, {
    async injectKey(key) {
      if (key === "shift+Page_Up") {
        process.stdin.emit("data", Buffer.from("\x1b["))
        setTimeout(() => process.stdin.emit("data", Buffer.from("5;2~")), 5)
      }
    },
  })
  await expect(keys.injectKey("shift+Page_Up")).rejects.toThrow(/6 bytes/)
  await expect(keys.injectKey("shift+Page_Down")).resolves.toBeUndefined()
  expect(process.stdin.listenerCount("data")).toBe(before)
})

// @failure The Linux viewport route is claimed for any xterm run, or for an unreviewed build, or while a multiplexer
//   sits between the run and the app: the held rows would then press keys whose bindings nobody measured - xterm
//   binds shift+Home/End to nothing but a short jump unless the container launch declares the two scroll steps
//   (#34632).
// @level l1
// @consumer The owned Linux owner record that serve.ts reads before handing the viewport route to the held rows.
test("the Linux viewport route applies only to this run's own container launch of xterm 411 with no multiplexer", () => {
  const run = "b".repeat(32)
  const qualified = {
    appId: "xterm",
    platform: "linux",
    targetVersion: "411",
    runId: run,
    expectedLaunchRunId: run,
    multiplexed: false,
  }
  for (const measured of ["411", "412", "414"]) {
    expect(linuxViewportKeys({ ...qualified, targetVersion: measured })?.viewportKeys.keys, measured).toEqual({
      pageUp: "shift+Prior",
      pageDown: "shift+Next",
      top: "shift+Home",
      bottom: "shift+End",
    })
  }
  expect(linuxViewportKeys(qualified)?.viewportKeys.route).toContain("container launch viewport keys")
  for (const [change, value] of [
    ["appId", "ghostty"],
    ["appId", "kitty"],
    ["appId", undefined],
    ["platform", "darwin"],
    ["targetVersion", "413"],
    ["targetVersion", "410"],
    ["targetVersion", undefined],
    ["runId", "c".repeat(32)],
    ["runId", undefined],
    ["multiplexed", true],
  ] as const) {
    expect(linuxViewportKeys({ ...qualified, [change]: value }), `${change}=${String(value)}`).toBeUndefined()
  }
  expect(linuxViewportKeys({ ...qualified, runId: "", expectedLaunchRunId: "" }), "empty launch id").toBeUndefined()
})

test("Linux Alacritty 0.17.0 gets its own XTEST route only on its own unmultiplexed launch (34278, @cto a6ed9b08)", () => {
  const run = "d".repeat(32)
  const qualified = {
    appId: "alacritty",
    platform: "linux",
    targetVersion: "0.17.0",
    runId: run,
    expectedLaunchRunId: run,
    multiplexed: false,
  }
  expect(linuxViewportKeys(qualified)?.viewportKeys).toEqual({
    route: LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
    keys: { pageUp: "shift+Page_Up", pageDown: "shift+Page_Down", top: "shift+Home", bottom: "shift+End" },
  })
  // Not the hosted macOS route: shared key names do not qualify Linux delivery.
  expect(linuxViewportKeys(qualified)?.viewportKeys.route).not.toBe(ALACRITTY_0_17_VIEWPORT_ROUTE)
  for (const [change, value] of [
    ["targetVersion", "0.16.0"],
    ["targetVersion", "0.17.1"],
    ["targetVersion", undefined],
    ["platform", "darwin"],
    ["runId", "e".repeat(32)],
    ["multiplexed", true],
  ] as const) {
    expect(linuxViewportKeys({ ...qualified, [change]: value }), `${change}=${String(value)}`).toBeUndefined()
  }
})

// @failure Linux Ghostty 1.4.0 gets the default-binding XTEST route back: its key presses leave the overlay scrollbar
//   in the bottom-right corner, the next calibration renewal refuses the grid, and the whole run dies with no
//   cells (#37276; runs 2026-11-21T00-21-49Z and 00-34-20Z).
// @level l1
// @consumer The Linux owner record that createOwnedTerminal hands the held-viewport reader.
test("Linux Ghostty needs its own 1.4.0 launch with the overlay scrollbar hidden (#37276)", () => {
  const run = "f".repeat(32)
  const qualified = {
    appId: "ghostty",
    platform: "linux",
    targetVersion: "1.4.0",
    runId: run,
    expectedLaunchRunId: run,
    multiplexed: false,
  }
  expect(linuxViewportKeys(qualified)).toBeUndefined()
  const hidden = { ...qualified, launchConfig: "ghostty --scrollbar=never -e collector" }
  expect(linuxViewportKeys(hidden)?.viewportKeys).toEqual({
    route: LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
    keys: { pageUp: "shift+Page_Up", pageDown: "shift+Page_Down", top: "shift+Home", bottom: "shift+End" },
  })
  for (const mismatch of [
    { launchConfig: "ghostty --scrollbar=nevermore" },
    { targetVersion: "1.4.1" },
    { runId: "a".repeat(32) },
    { multiplexed: true },
    { platform: "darwin" },
  ]) {
    expect(linuxViewportKeys({ ...hidden, ...mismatch })).toBeUndefined()
  }
  expect(linuxViewportKeys({ ...qualified, appId: "alacritty", targetVersion: "0.17.0" })?.viewportKeys.route).toBe(
    LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
  )
})

test.each([
  ["iTerm2", "/Applications/iTerm.app/Contents/MacOS/iTerm2", true, "refused"],
  ["Cursor without its launch marker", "/Applications/Grok Build.app/Contents/MacOS/Cursor", false, "refused"],
  ["Cursor", "/Applications/Grok Build.app/Contents/MacOS/Cursor", true, "taken"],
  ["VS Code", "/Applications/Visual Studio Code.app/Contents/MacOS/Code", true, "taken"],
] as const)(
  "a hosted Mac run whose launch has another id than the receipt: %s",
  async (_app, path, marked, outcome) => {
    const identity = {
      machineIdSha256: "1a".repeat(32),
      productUuidSha256: "2b".repeat(32),
      bootIdSha256: "3c".repeat(32),
    }
    const receipt = {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "b".repeat(32),
      collectedAt: "2026-12-30T19:57:09Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/main",
        githubRunId: "52827137470",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163527284986",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_df9c885b-be27-441b-804c-a80836280279",
      },
      vm: { identityAtJobStart: identity, identityAtCollection: identity },
      appLaunch: {
        bundlePath: path.slice(0, path.indexOf("/Contents")),
        cfBundleShortVersionString: "3.7.10",
        cfBundleVersion: "3.7.10",
        executablePath: path,
        executableSha256: "4a".repeat(32),
        sourceArtifact: { path: "/Users/runner/work/_temp/iterm2.zip", sha256: "5b".repeat(32) },
      },
    }
    const directory = mkdtempSync(join(tmpdir(), "terminfo-hosted-receipt-"))
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin")
    try {
      const receiptPath = join(directory, "host-measured.json")
      writeFileSync(receiptPath, JSON.stringify(receipt))
      const run = "c".repeat(32)
      if (marked) vi.stubEnv("TERMINFO_TERM_FEATURES_LAUNCH", run)
      const attempt = createOwnedTerminal({
        captureRunId: run,
        out: process.stdout,
        expectedLaunchRunId: run,
        darwinHosted: { receiptPath },
      })
      const refusal = `Hosted Darwin receipt run id ${receipt.runId} differs from this launch ${run}`
      // A taken receipt still ends this call: the test's own output is no terminal.
      if (outcome === "refused") await expect(attempt).rejects.toThrow(refusal)
      else await expect(attempt).rejects.not.toThrow(refusal)
    } finally {
      vi.unstubAllEnvs()
      platform.mockRestore()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

test("a hosted Mac app counts only when its full path is the receipt's", () => {
  const code = "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
  const row = (pid: number, comm: string) => ({ pid, ppid: pid - 1, comm, tty: "??" })
  const rows = (app: string) =>
    [row(9, "/bin/zsh"), row(8, app), row(1, "/sbin/launchd")] as Parameters<typeof requireHostedDarwinAppAncestor>[1]
  expect(requireHostedDarwinAppAncestor("Code", rows(code), code).pid).toBe(8)
  expect(() => requireHostedDarwinAppAncestor("Code", rows("/Users/runner/old/Code"), code)).toThrow(
    "never reached Code",
  )
})
