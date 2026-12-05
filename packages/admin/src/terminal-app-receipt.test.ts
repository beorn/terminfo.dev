/**
 * @failure A Terminal.app capture can borrow a preexisting window, wrong TTY, or unsealed OS receipt and appear verified.
 * @level l1
 * @consumer App collector's owned Terminal.app launch and immutable raw run.
 * @testonly none
 */
import { beforeEach, describe, expect, test, vi } from "vitest"
import { spawnSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { createHash } from "node:crypto"
import {
  TERMINAL_LAUNCH_TIMEOUT_MS,
  captureTerminalAppReceipt,
  launchTerminalWindow,
  launchTerminalWindowCensus,
} from "./terminal-app-receipt.ts"
import { closeOwnedTerminalWindow } from "../../terminfo.dev/src/terminal-app-window.ts"

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }))
vi.mock("node:fs", () => ({ readFileSync: vi.fn(), realpathSync: vi.fn() }))

const bundlePath = "/System/Applications/Utilities/Terminal.app"
const executablePath = `${bundlePath}/Contents/MacOS/Terminal`
const executableBytes = Buffer.from("owned Terminal executable fixture")

function commandOutput(
  command: string,
  args: readonly string[],
  options: {
    snapshotSealed?: boolean
    processCount?: number
    daemonTty?: string
    bundlePath?: string
    pid?: number
  } = {},
): string {
  if (command === "ps" && args.includes("tty=")) return `${options.daemonTty ?? "ttys003"}\n`
  if ((command === "ps" || command === "/bin/ps") && args.includes("comm=")) {
    return `${options.bundlePath ?? bundlePath}/Contents/MacOS/Terminal\n`
  }
  if (command === "/usr/bin/pgrep") {
    return Array.from({ length: options.processCount ?? 1 }, (_, index) => `${(options.pid ?? 77) + index}\n`).join("")
  }
  if (command === "/usr/libexec/PlistBuddy") {
    const key = args.join(" ")
    if (key.includes("CFBundleIdentifier")) return "com.apple.Terminal\n"
    if (key.includes("CFBundleShortVersionString")) return "2.15\n"
    if (key.includes("CFBundleVersion")) return "470.2\n"
  }
  if (command === "codesign" && args.includes("-dv")) {
    return "Identifier=com.apple.Terminal\nCDHash=df446fa448104498f44f6cbce28099ed286eecc2\n"
  }
  if (command === "codesign" && args.includes("--verify")) return ""
  if (command === "sw_vers") return "25G83\n"
  if (command === "diskutil") {
    return `APFS Snapshot Name: com.apple.os.update-example\nAPFS Snapshot UUID: C1602FFF-7F1F-48FE-B3AC-3A74675B4416\nSealed: ${options.snapshotSealed === false ? "No" : "Yes"}\n`
  }
  throw new Error(`unexpected command: ${command} ${args.join(" ")}`)
}

function mockCommands(options: Parameters<typeof commandOutput>[2] = {}) {
  let processLookups = 0
  vi.mocked(spawnSync).mockImplementation((command, args) => {
    const effective =
      command === "/usr/bin/pgrep" && options?.pid === 78
        ? { ...options, pid: ++processLookups === 1 ? 77 : 78 }
        : options
    const output = commandOutput(String(command), (args ?? []).map(String), effective)
    return { status: 0, stdout: output, stderr: command === "codesign" ? output : "", error: undefined } as ReturnType<
      typeof spawnSync
    >
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(realpathSync).mockImplementation((path) => String(path))
  vi.mocked(readFileSync).mockImplementation(() => executableBytes)
})

describe("owned Terminal.app receipt", () => {
  test("shared window module import does not run a process", async () => {
    vi.resetModules()
    await import("../../terminfo.dev/src/terminal-app-window.ts")
    expect(spawnSync).not.toHaveBeenCalled()
  })

  test("launch selects the one new single-tab window with the returned tab TTY", () => {
    // The OS reply lists the before IDs, do-script tab TTY, then only new
    // windows' ID, tab count, and sole-tab TTY. Retained closed IDs can vanish
    // between censuses, so old windows do not appear in the post inventory.
    vi.mocked(spawnSync).mockReturnValueOnce({
      status: 0,
      stdout: "12,13\n/dev/ttys003\n14|1|/dev/ttys003\n15|1|/dev/ttys004\nafter:12,13,14,15\n",
      stderr: "",
    } as ReturnType<typeof spawnSync>)
    expect(launchTerminalWindow("/private/run/serve.sh")).toEqual({
      provider: "terminal-app",
      windowId: 14,
      tty: "/dev/ttys003",
    })
  })

  // #33152 (@cto 5c2b1f65): the hosted run record needs this transaction's census, including the cold
  // start's own startup window (another tty), so the finalise step can show the owned window was new.
  test("launch census returns before, after and every new window from the one transaction", () => {
    // A multi-tab new window has no single tty: it is recorded with tty null.
    vi.mocked(spawnSync).mockReturnValueOnce({
      status: 0,
      stdout: "12,13\n/dev/ttys003\n14|1|/dev/ttys003\n15|1|/dev/ttys004\n16|2|\nafter:12,13,14,15,16\n",
      stderr: "",
    } as ReturnType<typeof spawnSync>)
    expect(launchTerminalWindowCensus("/private/run/serve.sh")).toEqual({
      terminalWindow: { provider: "terminal-app", windowId: 14, tty: "/dev/ttys003" },
      beforeIds: [12, 13],
      afterIds: [12, 13, 14, 15, 16],
      newIds: [
        { windowId: 14, tabCount: 1, tty: "/dev/ttys003" },
        { windowId: 15, tabCount: 1, tty: "/dev/ttys004" },
        { windowId: 16, tabCount: 2, tty: null },
      ],
    })
  })

  test.each([
    ["no after census", "12\n/dev/ttys003\n14|1|/dev/ttys003\n"],
    ["after census without the window", "12\n/dev/ttys003\n14|1|/dev/ttys003\nafter:12,15\n"],
  ] as const)("launch refuses %s rather than record an unproved window", (_case, stdout) => {
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout, stderr: "" } as ReturnType<typeof spawnSync>)
    expect(() => launchTerminalWindowCensus("/private/run/serve.sh")).toThrow(
      /no valid after census containing window 14/,
    )
  })

  test.each([
    ["preexisting matching tab", "12,13\n/dev/ttys003\n12|1|/dev/ttys003\n14|1|/dev/ttys004\n"],
    ["new multi-tab window", "12\n/dev/ttys003\n12|1|/dev/ttys001\n14|2|/dev/ttys003\n"],
    ["new wrong TTY", "12\n/dev/ttys003\n12|1|/dev/ttys001\n14|1|/dev/ttys004\n"],
    ["two new matching windows", "12\n/dev/ttys003\n12|1|/dev/ttys001\n14|1|/dev/ttys003\n15|1|/dev/ttys003\n"],
    ["duplicate inventory ID", "12\n/dev/ttys003\n14|1|/dev/ttys003\n14|1|/dev/ttys003\n"],
  ] as const)("launch refuses %s before claiming window ownership", (_case, stdout) => {
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout, stderr: "" } as ReturnType<typeof spawnSync>)
    expect(() => launchTerminalWindow("/private/run/serve.sh")).toThrow()
  })

  test("launch refuses an absent or malformed returned tab TTY", () => {
    for (const stdout of ["12\n\n14|1|/dev/ttys003\n", "12\n/dev/pts/3\n14|1|/dev/ttys003\n"]) {
      vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout, stderr: "" } as ReturnType<typeof spawnSync>)
      expect(() => launchTerminalWindow("/private/run/serve.sh")).toThrow(/TTY/)
    }
  })

  // 30729 P0: the hosted arm passed an unexported shell variable, so the interpolated command was the
  // literal `undefined`. Name the caller's mistake here instead of failing as an AppleScript -2753.
  test("launch refuses a command path that is not absolute", () => {
    for (const scriptPath of [undefined, "", "collect.command", "./collect.command"] as unknown as string[]) {
      expect(() => launchTerminalWindow(scriptPath)).toThrow(/requires the absolute path of the command script/u)
    }
    expect(spawnSync).not.toHaveBeenCalled()
  })

  // 30729: hosted run 42479488706 launched Terminal through Apple events and got no reply at all,
  // because the runner had no Automation grant. The shared 15s budget is sized for a warm app, and an
  // unanswered consent prompt must be named as the permission it needs, never as a script failure.
  test("launch gives the cold app its own budget and names an unanswered launch as the Automation grant", () => {
    vi.mocked(spawnSync).mockReturnValueOnce({
      status: 0,
      stdout: "12\n/dev/ttys003\n14|1|/dev/ttys003\nafter:12,14\n",
      stderr: "",
    } as ReturnType<typeof spawnSync>)
    launchTerminalWindow("/private/run/serve.sh")
    const [launchCall] = vi.mocked(spawnSync).mock.calls
    expect(launchCall?.[2]).toMatchObject({ timeout: TERMINAL_LAUNCH_TIMEOUT_MS })
    expect(TERMINAL_LAUNCH_TIMEOUT_MS).toBeGreaterThan(15_000)

    vi.mocked(spawnSync).mockReturnValueOnce({
      status: null,
      stdout: "",
      stderr: "",
      error: new Error("spawnSync osascript ETIMEDOUT"),
    } as unknown as ReturnType<typeof spawnSync>)
    expect(() => launchTerminalWindow("/private/run/serve.sh")).toThrow(/Automation \(TCC\) denied control of Terminal/)

    // A real script failure keeps its own words: blaming TCC for it would send a human to the wrong fix.
    vi.mocked(spawnSync).mockReturnValueOnce({
      status: 1,
      stdout: "",
      stderr: "execution error: Terminal got an error: unexpected EOF (-2741)",
    } as ReturnType<typeof spawnSync>)
    expect(() => launchTerminalWindow("/private/run/serve.sh")).toThrow(/unexpected EOF/)
    expect(() => launchTerminalWindow("/private/run/serve.sh")).not.toThrow(/Automation/)
  })

  test("cleanup addresses only the launched window and its unchanged sole tab", () => {
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 0, stdout: "0\n", stderr: "" } as ReturnType<typeof spawnSync>)
    const proof = closeOwnedTerminalWindow({ provider: "terminal-app", windowId: 14, tty: "/dev/ttys003" })
    expect(JSON.parse(String(proof))).toMatchObject({
      windowId: 14,
      tty: "/dev/ttys003",
      status: 0,
      stdout: "0\n",
      stderr: "",
      remaining: 0,
    })
    const script = vi.mocked(spawnSync).mock.calls[0]?.[1]?.[1]
    expect(script).toContain("every window whose id is 14")
    expect(script).toContain("count of tabs of w) is not 1")
    expect(script).toContain('tty of tab 1 of w) is not "/dev/ttys003"')
    expect(script).toContain("repeat while (busy of tab 1 of w) is true and busyWaited < 50")
    expect(script).toContain("close w")
    expect(script).toContain("repeat while remaining is not 0 and waited < 50")
    expect(script).toContain("delay 0.1")
    expect(script).toContain("return remaining")
  })

  test.each([
    { status: 0, stdout: "", stderr: "", reason: "missing absence count" },
    { status: 0, stdout: "1\n", stderr: "", reason: "window remains" },
    { status: 0, stdout: "0 trailing\n", stderr: "", reason: "malformed absence count" },
    { status: 1, stdout: "", stderr: "owned Terminal window no longer exists uniquely", reason: "already absent" },
    { status: 1, stdout: "", stderr: "query denied", reason: "query error" },
  ])("retains failed close evidence: $reason", (result) => {
    // #37257: a positive remaining count ("1") enters the close-sheet dismissal path before refusing; mock its
    // follow-up osascript/sleep calls so the window stays unclosed and we prove original close evidence survives.
    if (result.status === 0 && /^[1-9][0-9]*$/.test(result.stdout.trim())) {
      vi.mocked(spawnSync).mockImplementation((command, args) => {
        const stdout =
          command === "sleep"
            ? ""
            : String(args?.[3] ?? "").includes("AXSheet")
              ? JSON.stringify({ status: "refused", reason: "osascript is not trusted for Accessibility" })
              : "1\n"
        return { status: 0, stdout, stderr: "", pid: 1, signal: null, output: [null, stdout, ""] }
      })
    }
    vi.mocked(spawnSync).mockReturnValueOnce({
      ...result,
      pid: 1,
      signal: null,
      output: [null, result.stdout, result.stderr],
    })
    let failure: unknown
    try {
      closeOwnedTerminalWindow({ provider: "terminal-app", windowId: 14, tty: "/dev/ttys003" })
    } catch (cause) {
      failure = cause
    } finally {
      vi.mocked(spawnSync).mockReset()
    }
    expect(failure).toMatchObject({
      name: "CaptureRestoreFailed",
      captureCommand: { status: result.status, stdout: result.stdout, stderr: result.stderr },
    })
  })

  test("binds daemon TTY to one live signed process and a sealed OS snapshot", () => {
    mockCommands()
    const capture = captureTerminalAppReceipt(
      { provider: "terminal-app", windowId: 14, tty: "/dev/ttys003" },
      555,
      "2.15",
    )
    expect(capture.receipt).toMatchObject({
      bundlePath,
      executablePath,
      cfBundleShortVersionString: "2.15",
      cfBundleVersion: "470.2",
      executableSha256: createHash("sha256").update(executableBytes).digest("hex"),
      sourceArtifact: {
        kind: "sealed-macos-system-volume",
        macOSBuild: "25G83",
        snapshotUUID: "C1602FFF-7F1F-48FE-B3AC-3A74675B4416",
        snapshotName: "com.apple.os.update-example",
        sealed: true,
        codeSignature: {
          identifier: "com.apple.Terminal",
          cdHash: "df446fa448104498f44f6cbce28099ed286eecc2",
          strictVerified: true,
        },
      },
    })
    expect(capture.trace.daemonTty).toBe("/dev/ttys003")
    expect(capture.trace.argvAbsentReason).toMatch(/AppleScript wrapper/)
    expect(spawnSync).toHaveBeenCalledWith("codesign", ["--verify", "--strict", executablePath], expect.any(Object))
  })

  test("refuses wrong TTY, ambiguous process, unsealed snapshot, or mismatched version", () => {
    for (const [options, version, diagnostic] of [
      [{ daemonTty: "ttys004" }, "2.15", /TTY/],
      [{ processCount: 2 }, "2.15", /exactly one.*found 2/],
      [{ snapshotSealed: false }, "2.15", /sealed/],
      [{ bundlePath: "/Applications/Terminal.app" }, "2.15", /sealed Terminal\.app executable/],
      [{ pid: 78 }, "2.15", /PID or executable changed/],
      [{}, "2.14", /version/],
    ] as const) {
      vi.resetAllMocks()
      vi.mocked(realpathSync).mockImplementation((path) => String(path))
      vi.mocked(readFileSync).mockImplementation(() => executableBytes)
      mockCommands(options)
      expect(() =>
        captureTerminalAppReceipt({ provider: "terminal-app", windowId: 14, tty: "/dev/ttys003" }, 555, version),
      ).toThrow(diagnostic)
    }
  })
})

// A CLI-owned app must not borrow Terminal.app's globally running instance or sealed-volume receipt.
// Existing Terminal-only controls cannot detect that wrong-subject receipt on the five direct routes.
// These are explicit contract-model command results, not a measured Mac exit-code fixture.
test.each([
  "developer-id",
  "bundle-version-differs",
  "sensitive-marker",
  "not-developer-id",
  "alacritty",
  "alacritty-version-mismatch",
  "unsigned",
  "ad-hoc",
  "missing-tool",
  "modified",
  "unexpected-exit",
  "bad-facts",
  "changed-facts",
] as const)("captures the CLI owner without borrowing Terminal and classifies signature outcomes: %s", (scenario) => {
  const alacritty = scenario === "alacritty" || scenario === "alacritty-version-mismatch"
  const ownerBundlePath = alacritty ? "/Applications/Alacritty.app" : "/Applications/Ghostty.app"
  const owner = {
    provider: "cli-process" as const,
    ownerPid: 777,
    ownerBirth: {
      pid: 777,
      startedAtEpochSeconds: 1794674011,
      rawLstart: "Sat Nov 14 16:33:31 2026\n",
      observedAt: "2026-11-15T00:34:00.000Z",
      observedByUid: 501,
      observedOnHost: "owned-mac",
    },
    tty: "/dev/ttys003",
    executablePath: `${ownerBundlePath}/Contents/MacOS/${alacritty ? "alacritty" : "ghostty"}`,
    marker: { flag: "--config-file", value: "/private/run/terminal-run" },
  }
  let displays = 0
  vi.mocked(spawnSync).mockImplementation((command, args = []) => {
    const cmd = String(command)
    const values = args.map(String)
    let stdout: string
    if (cmd === "codesign" && scenario === "missing-tool") {
      return { status: null, stdout: "", stderr: "", error: new Error("ENOENT codesign") } as ReturnType<
        typeof spawnSync
      >
    }
    if ((cmd === "ps" || cmd === "/bin/ps") && values.includes("ppid=")) stdout = "777\n"
    else if ((cmd === "ps" || cmd === "/bin/ps") && values.includes("command=")) {
      stdout = `${owner.executablePath} ${owner.marker.flag}=${owner.marker.value}\n`
    } else if ((cmd === "ps" || cmd === "/bin/ps") && values.includes("comm=")) stdout = owner.executablePath + "\n"
    else if (cmd === owner.executablePath && values[0] === "--version") {
      stdout =
        scenario === "alacritty-version-mismatch" ? "alacritty 0.16.0 (abc1234)\n" : "alacritty 0.17.0 (abc1234)\n"
    } else if (alacritty && cmd === "/usr/libexec/PlistBuddy") {
      stdout = values[1] === "Print :CFBundleIdentifier" ? "org.alacritty\n" : "0.17.0\n"
    } else if (cmd === "codesign" && values.includes("-dv")) {
      displays++
      stdout =
        scenario === "unsigned"
          ? "code object is not signed at all\n"
          : scenario === "ad-hoc"
            ? "Signature=adhoc\n"
            : "Identifier=org.ghostty\n" +
              (scenario === "bad-facts"
                ? ""
                : "CDHash=" + (scenario === "changed-facts" && displays > 1 ? "34" : "12").repeat(20) + "\n")
    } else stdout = commandOutput(cmd === "/bin/ps" ? "ps" : cmd, values)
    let status = 0
    if (cmd === "codesign" && values.includes("-R")) {
      if (scenario === "not-developer-id" || alacritty) status = 3
      if (scenario === "unexpected-exit") status = 2
    } else if (
      cmd === "codesign" &&
      values.includes("--verify") &&
      ["unsigned", "ad-hoc", "modified"].includes(scenario)
    ) {
      status = 1
    }
    return { status, stdout, stderr: cmd === "codesign" ? stdout : "", error: undefined } as ReturnType<
      typeof spawnSync
    >
  })
  const invocation = alacritty
    ? [owner.executablePath, owner.marker.flag, owner.marker.value, "-e", "/bin/bash", "-p", "/private/run/serve.sh"]
    : [
        "/invoked/ghostty",
        "--token=private",
        scenario === "sensitive-marker" ? "--session=public-run-marker" : "--config-file=/private/public-config",
      ]
  const capture = () =>
    captureTerminalAppReceipt(
      owner,
      555,
      alacritty ? "0.17.0" : scenario === "bundle-version-differs" ? "cli-build-tag" : "2.15",
      invocation,
    )
  if (scenario === "alacritty-version-mismatch") {
    expect(capture).toThrow(/Alacritty.*version.*0\.16\.0.*0\.17\.0/i)
    return
  }
  const failure = {
    "missing-tool": /strict verification failed/,
    modified: /invalid or modified/,
    "unexpected-exit": /failed with exit 2/,
    "bad-facts": /identifier or CDHash/,
    "changed-facts": /changed during receipt/,
  }[scenario as "missing-tool" | "modified" | "unexpected-exit" | "bad-facts" | "changed-facts"]
  if (failure) {
    expect(capture).toThrow(failure)
    return
  }
  const result = capture()
  expect(result.trace).toMatchObject({
    ownerPid: 777,
    ownerBirthPid: 777,
    ownerBirthRawLstart: owner.ownerBirth.rawLstart,
    ownerBirthStartedAtEpochSeconds: 1794674011,
    ownerBirthObservedAt: owner.ownerBirth.observedAt,
    ownerBirthObservedByUid: 501,
    ownerBirthObservedOnHost: "owned-mac",
  })
  if (scenario === "alacritty") {
    const sha256 = createHash("sha256").update(executableBytes).digest("hex")
    expect(result.receipt).toMatchObject({
      bundlePath: ownerBundlePath,
      executablePath: owner.executablePath,
      executableSha256: sha256,
      sourceArtifact: { path: owner.executablePath, sha256 },
      argv: invocation,
      launchDeviation: expect.stringMatching(/collector.*directly/i),
    })
    expect(result.trace.versionStdout).toBe("alacritty 0.17.0 (abc1234)\n")
    return
  }
  const commands = JSON.parse(String(result.trace.codesignCommandsRaw)) as { argv: string[] }[]
  expect(commands[0]).toMatchObject({
    command: "codesign",
    argv: ["--verify", "--strict", "/Applications/Ghostty.app"],
    status: scenario === "unsigned" || scenario === "ad-hoc" ? 1 : 0,
  })
  expect(commands.at(-1)).toMatchObject({
    command: "codesign",
    argv: ["-dv", "--verbose=4", "/Applications/Ghostty.app"],
    status: 0,
  })
  if (scenario !== "unsigned" && scenario !== "ad-hoc") {
    expect(commands[1]).toMatchObject({
      status: scenario === "not-developer-id" ? 3 : 0,
      stdout: expect.any(String),
      stderr: expect.any(String),
    })
    expect(commands[1]?.argv[2]).toBe("-R")
    expect(commands[1]?.argv[3]).toMatch(/^=anchor apple generic/)
  }
  if (scenario === "not-developer-id" || scenario === "unsigned" || scenario === "ad-hoc") {
    expect(result.receipt).toBeUndefined()
    expect(result.trace.argvAbsentReason).toBe(
      scenario === "not-developer-id" ? "not Developer ID" : "unsigned or ad-hoc",
    )
    return
  }
  expect(result.receipt).toMatchObject({
    bundlePath: "/Applications/Ghostty.app",
    executablePath: owner.executablePath,
    argv: [
      "/invoked/ghostty",
      "--token=[redacted]",
      scenario === "sensitive-marker" ? "--session=[redacted]" : "--config-file=/private/public-config",
    ],
    sourceArtifact: {
      kind: "developer-id-signed-bundle",
      codeSignature: { identifier: "org.ghostty", cdHash: "12".repeat(20), strictVerified: true },
    },
  })
  expect(JSON.stringify(result)).not.toContain('private"')
  if (scenario === "sensitive-marker") {
    expect(JSON.parse(String(result.trace.argvRedactedIndexes))).toEqual([1, 2])
    expect(JSON.stringify(result)).not.toContain("public-run-marker")
  }
})

// Approved Terminal.app repair 2026-11-08 (run 42560226484, D152 operator yes): the cold start made two
// windows and every Terminal window stayed onscreen:false with Finder frontmost, because the launch
// script never ran `activate`. The launch must activate the app, front the window it created, and refuse
// a window it cannot prove visible instead of handing a hidden window to the census.
test("launch activates Terminal, fronts its new window and refuses one it cannot prove visible", () => {
  vi.mocked(spawnSync).mockReturnValueOnce({
    status: 0,
    stdout: "12\n/dev/ttys003\n34|1|/dev/ttys003\nafter:12,34\n",
    stderr: "",
  } as ReturnType<typeof spawnSync>)
  expect(launchTerminalWindow("/private/run/serve.sh")).toEqual({
    provider: "terminal-app",
    windowId: 34,
    tty: "/dev/ttys003",
  })
  const script = String(vi.mocked(spawnSync).mock.calls[0]?.[1]?.[1])
  expect(script).toContain("activate")
  expect(script).toContain("set index of w to 1")
  expect(script).toContain("visible of w")
  expect(script).toContain("miniaturized of w")
  expect(script).toContain("is not visible after launch")
})

test("launch refuses a window the app kept offscreen instead of continuing with it", () => {
  vi.mocked(spawnSync).mockReturnValueOnce({
    status: 1,
    stdout: "",
    stderr:
      "execution error: owned Terminal window 34 is not visible after launch (visible=false, miniaturized=true) (-2700)",
  } as ReturnType<typeof spawnSync>)
  expect(() => launchTerminalWindow("/private/run/serve.sh")).toThrow(/window 34 is not visible after launch/)
})
