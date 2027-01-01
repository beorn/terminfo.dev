/**
 * @failure A kitty run is reported as owned when the recorded pid is stale, reused, another binary, or
 * not an ancestor of the daemon; an unknown provider falls through; an executable lookup loses its cause;
 * or a Terminal.app launch passes ownership while a second session has the same TTY.
 * @level l1
 * @consumer The one owned-window authority the admin asserts before every app probe.
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { describe, expect, test, vi } from "vitest"
import {
  assertOwnedTerminalWindow,
  closeOwnedTerminalWindow,
  countTerminalAppWindows,
  createTerminalAppTabTitleReader,
  dismissTerminalAppCloseSheet,
  forceCloseTerminalAppWindow,
  parseKittyIdentity,
  readTerminalAppTabTitle,
  recordedOwnerTty,
  resolveOwnedProcessByMarker,
  runningTerminal,
  TERMINAL_APP_TAB_TITLE_SCRIPT,
  type OwnedTerminalWindow,
} from "./terminal-app-window.ts"
import { argvCarriesMarker, descendToOwner, runScopedMarker } from "./owned-process.ts"

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }))
vi.mock("node:fs", () => ({ realpathSync: vi.fn() }))

const terminalBundle = "/System/Applications/Utilities/Terminal.app"
const terminalExecutable = `${terminalBundle}/Contents/MacOS/Terminal`

describe("Terminal.app launch ownership", () => {
  const owner = { provider: "terminal-app", windowId: 41, tty: "/dev/ttys008" } as const

  test.each([
    { case: "the exact owned window", windowId: 41, ttys: [[owner.tty], ["/dev/ttys006"]], refusal: null },
    { case: "a duplicate TTY", windowId: 41, ttys: [[owner.tty], [owner.tty]], refusal: /owned TTY.*2 Terminal tabs/ },
    {
      case: "the wrong window ID",
      windowId: 25,
      ttys: [[owner.tty], ["/dev/ttys006"]],
      refusal: /window 41, expected 25/,
    },
    {
      case: "an absent TTY",
      windowId: 41,
      ttys: [["/dev/ttys003"], ["/dev/ttys006"]],
      refusal: /owned TTY.*0 Terminal tabs/,
    },
  ])("checks $case over SSH when JXA cannot see the process", ({ windowId, ttys, refusal }) => {
    const windows = { id: () => [41, 25], tabs: { tty: () => ttys } }
    const spawn = vi.mocked(spawnSync).mockClear()
    vi.mocked(realpathSync).mockReturnValueOnce(terminalExecutable)
    spawn.withImplementation(
      ((command: string, args: readonly string[]) => {
        if (command === "/usr/bin/pgrep") {
          return { status: 0, stdout: "76893\n", stderr: "" } as ReturnType<typeof spawnSync>
        }
        if (command === "/bin/ps") {
          return { status: 0, stdout: `${terminalExecutable}\n`, stderr: "" } as ReturnType<typeof spawnSync>
        }
        const scriptAt = args.indexOf("-e") + 1
        const stdout = String(
          runInNewContext(`${args[scriptAt]}\nrun(scriptArgs)`, {
            // From an SSH login, the running registry is empty even though the Apple event succeeds.
            Application: () => ({ running: () => false, windows }),
            scriptArgs: args.slice(scriptAt + 1),
          }),
        )
        return { status: 0, stdout, stderr: "" } as ReturnType<typeof spawnSync>
      }) as typeof spawnSync,
      () => {
        const assertOwner = () => assertOwnedTerminalWindow({ ...owner, windowId }, 141)
        if (refusal === null) expect(assertOwner).not.toThrow()
        else expect(assertOwner).toThrow(refusal)
        expect(spawn).toHaveBeenNthCalledWith(
          1,
          "/usr/bin/pgrep",
          ["-a", "-x", "-U", expect.stringMatching(/^\d+$/u), "Terminal"],
          expect.anything(),
        )
      },
    )
  })

  test("refuses an absent Terminal for this user without sending an Apple event", () => {
    const spawn = vi
      .mocked(spawnSync)
      .mockClear()
      .mockReturnValueOnce({ status: 1, stdout: "", stderr: "" } as ReturnType<typeof spawnSync>)
    expect(() => assertOwnedTerminalWindow(owner, 141)).toThrow(
      "Terminal is not running for this user. No probes started.",
    )
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(
      "/usr/bin/pgrep",
      ["-a", "-x", "-U", expect.stringMatching(/^\d+$/u), "Terminal"],
      expect.anything(),
    )
  })
})

describe("Terminal.app process identity", () => {
  test("uses the live same-user PID to record the executable and bundle over SSH", () => {
    const spawn = vi.mocked(spawnSync).mockClear()
    spawn.mockReturnValueOnce({ status: 0, stdout: "76893\n", stderr: "" } as ReturnType<typeof spawnSync>)
    spawn.mockReturnValueOnce({
      status: 0,
      stdout: `${terminalExecutable}\n`,
      stderr: "",
    } as ReturnType<typeof spawnSync>)
    vi.mocked(realpathSync).mockReturnValueOnce(terminalExecutable)

    const { app, raw } = runningTerminal()
    expect(app).toEqual({ pid: 76893, bundlePath: terminalBundle, executablePath: terminalExecutable })
    expect(JSON.parse(raw)).toEqual([app])
    expect(spawn).toHaveBeenNthCalledWith(2, "/bin/ps", ["-p", "76893", "-o", "comm="], expect.anything())
  })

  test.each([
    ["capture", runningTerminal],
    [
      "ownership preflight",
      () => assertOwnedTerminalWindow({ provider: "terminal-app", windowId: 41, tty: "/dev/ttys008" }, 141),
    ],
  ])("refuses two same-user Terminal PIDs in %s before choosing an executable", (_caller, check) => {
    const spawn = vi
      .mocked(spawnSync)
      .mockClear()
      .mockReturnValueOnce({ status: 0, stdout: "76893\n76894\n", stderr: "" } as ReturnType<typeof spawnSync>)
    expect(check).toThrow(/Expected exactly one running Terminal process for this user, found 2/u)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(
      "/usr/bin/pgrep",
      ["-a", "-x", "-U", expect.stringMatching(/^\d+$/u), "Terminal"],
      expect.anything(),
    )
  })
})

describe("kitty owner identity", () => {
  test("parses the four fields the serve script records", () => {
    expect(parseKittyIdentity("1\n87024\n/dev/ttys004\nxterm-kitty\n")).toEqual({
      windowId: 1,
      kittyPid: 87024,
      tty: "/dev/ttys004",
      term: "xterm-kitty",
    })
  })

  test.each([
    ["missing fields", "1\n87024\n"],
    ["empty window id", "\n87024\n/dev/ttys004\nxterm-kitty"],
    ["zero window id", "0\n87024\n/dev/ttys004\nxterm-kitty"],
    ["non-numeric pid", "1\nnot-a-pid\n/dev/ttys004\nxterm-kitty"],
    ["tty is not a device", "1\n87024\nnot-a-tty\nxterm-kitty"],
    ["another terminal", "1\n87024\n/dev/ttys004\nxterm-256color"],
  ])("refuses %s", (_name, text) => {
    expect(() => parseKittyIdentity(text)).toThrow()
  })
})

describe("descendant walk", () => {
  const parents = new Map([
    [300, 200],
    [200, 100],
    [100, 1],
  ])

  test("accepts a daemon that descends from the recorded kitty pid, including past 64 hops", () => {
    expect(() => descendToOwner(300, 100, (pid) => parents.get(pid) ?? null)).not.toThrow()
    // The removed hop ceiling accepted three hops and refused this one; a valid chain of 71 hops now
    // passes, so a returned cap fails this same accepted case instead of hiding behind a short chain.
    const long = new Map<number, number>()
    for (let pid = 1000; pid < 1070; pid += 1) long.set(pid, pid + 1)
    long.set(1070, 100)
    expect(() => descendToOwner(1000, 100, (pid) => long.get(pid) ?? null)).not.toThrow()
  })

  test("refuses a chain that ends at pid 1 and names the chain it walked", () => {
    expect(() => descendToOwner(300, 999, (pid) => parents.get(pid) ?? null)).toThrow(/300 -> 200 -> 100 -> 1/)
  })

  test("refuses a missing chain instead of passing it", () => {
    expect(() => descendToOwner(300, 100, () => null)).toThrow(/not a descendant/)
  })

  test("refuses a cyclic chain by naming the cycle", () => {
    expect(() => descendToOwner(300, 100, (pid) => (pid === 200 ? 300 : 200))).toThrow(/cycles at pid/)
  })

  test("refuses the owner pid itself as the daemon", () => {
    expect(() => descendToOwner(100, 100, () => 1)).toThrow(/same pid/)
  })
})

describe("provider dispatch", () => {
  const window: OwnedTerminalWindow = {
    provider: "kitty",
    windowId: 1,
    tty: "/dev/ttys004",
    kittyPid: 4321,
    executablePath: "/Applications/kitty.app/Contents/MacOS/kitty",
    instanceGroup: "terminfo-run",
  }

  test("refuses a kitty window whose recorded pid is the daemon itself", () => {
    expect(() => assertOwnedTerminalWindow(window, 4321)).toThrow(/same pid/)
  })

  test.each(["assert", "close"] as const)("%s retains an unreadable executable's identity and cause", (operation) => {
    const cause = new Error("executable lookup denied")
    const result = { status: 0, stdout: `${window.executablePath}\n`, stderr: "" } as ReturnType<typeof spawnSync>
    vi.mocked(spawnSync).mockReturnValue(result)
    if (operation === "assert") vi.mocked(spawnSync).mockReturnValueOnce({ ...result, stdout: "ttys004\n" })
    vi.mocked(realpathSync).mockImplementation(() => {
      throw cause
    })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      const act = () =>
        operation === "assert" ? assertOwnedTerminalWindow(window, 5432) : closeOwnedTerminalWindow(window)
      let failure: unknown
      try {
        act()
      } catch (error) {
        failure = error
      }
      expect(failure).toMatchObject({
        message: expect.stringContaining(`pid ${window.kittyPid}`),
        cause,
      })
      expect(failure).toHaveProperty("message", expect.stringContaining(window.executablePath))
      expect(kill).not.toHaveBeenCalledWith(window.kittyPid, "SIGTERM")
      // Darwin reports an already exited GUI owner as <defunct>, not an executable path.
      vi.mocked(realpathSync).mockClear()
      vi.mocked(spawnSync).mockReturnValue({ ...result, stdout: "<defunct>\n" })
      if (operation === "assert") {
        vi.mocked(spawnSync).mockReturnValueOnce({ ...result, stdout: "ttys004\n" })
        expect(act).toThrow(/not a running process/)
      } else {
        expect(act).not.toThrow()
      }
      expect(realpathSync).not.toHaveBeenCalled()
      expect(kill).not.toHaveBeenCalled()
      if (operation === "close") {
        vi.mocked(spawnSync).mockReturnValue({ ...result, status: 1, stdout: "" })
        kill.mockImplementation(() => {
          throw Object.assign(new Error("gone"), { code: "ESRCH" })
        })
        expect(() => closeOwnedTerminalWindow(window)).not.toThrow()
      }
    } finally {
      kill.mockRestore()
      vi.mocked(spawnSync).mockReset()
      vi.mocked(realpathSync).mockReset()
    }
  })

  test("an unknown provider fails loudly instead of falling through", () => {
    const unknown = { provider: "ghostty", windowId: 1, tty: "/dev/ttys004" } as unknown as OwnedTerminalWindow
    expect(() => assertOwnedTerminalWindow(unknown, 99)).toThrow(/no provider arm/)
  })
})

describe("cli-process ownership", () => {
  const daemonPid = 7300
  const ownerPid = 6200
  const executablePath = "/Applications/WezTerm.app/Contents/MacOS/wezterm-gui"
  const marker = { flag: "--config-file", value: "/run/terminfo-abc9/app.toml" }
  const ownerBirth = {
    pid: ownerPid,
    startedAtEpochSeconds: 1794674011,
    rawLstart: "Sat Nov 14 16:33:31 2026\n",
    observedAt: "2026-11-15T00:34:00.000Z",
    observedByUid: 501,
    observedOnHost: "owned-mac",
  }
  const owner: OwnedTerminalWindow = {
    provider: "cli-process",
    tty: "/dev/ttys009",
    ownerPid,
    executablePath,
    marker,
    ownerBirth,
  }
  const argv = `${executablePath} start --always-new-process --config-file ${marker.value} -- /bin/bash run.sh`

  /** Every ps read the authority makes, answered from one table so a case names only what it varies. */
  function fakeProcessTable(table: {
    command?: Record<number, string>
    comm?: Record<number, string>
    ppid?: Record<number, number>
    tty?: Record<number, string>
    lstart?: Record<number, string>
  }) {
    vi.mocked(spawnSync).mockImplementation(((_command: string, args: readonly string[]) => {
      const field = args[args.indexOf("-o") + 1]
      const pid = Number(args[args.indexOf("-p") + 1])
      const value =
        field === "lstart="
          ? (table.lstart?.[pid] ?? ownerBirth.rawLstart.trimEnd())
          : field === "ppid="
            ? table.ppid?.[pid]
            : field === "comm="
              ? table.comm?.[pid]
              : field === "command="
                ? table.command?.[pid]
                : field === "tty="
                  ? table.tty?.[pid]
                  : undefined
      return (
        value === undefined ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: `${value}\n`, stderr: "" }
      ) as ReturnType<typeof spawnSync>
    }) as unknown as typeof spawnSync)
  }

  const descending = { tty: { [daemonPid]: "ttys009" }, ppid: { [daemonPid]: 7000, 7000: ownerPid } }
  const liveOwner = { comm: { [ownerPid]: executablePath }, command: { [ownerPid]: argv } }

  test("accepts the recorded owner when binary, marker, tty and descent all hold", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({ ...descending, ...liveOwner })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).not.toThrow()
  })

  test("accepts a one-token --flag=value marker as an exact argv token", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({
      ...descending,
      comm: { [ownerPid]: executablePath },
      command: { [ownerPid]: `${executablePath} ${marker.flag}=${marker.value}` },
    })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).not.toThrow()
  })

  test("refuses a marker that only appears as a substring, never as a whole token", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({
      ...descending,
      comm: { [ownerPid]: executablePath },
      command: { [ownerPid]: `${executablePath} --config-file=${marker.value}.bak` },
    })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(/does not carry the launched marker/)
  })

  test("refuses an owner whose pid is now a different binary", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({ ...descending, comm: { [ownerPid]: "/usr/bin/other" }, command: { [ownerPid]: argv } })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(/runs .*not the launched/)
  })

  test("refuses a daemon that is not a descendant of the recorded owner", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({
      ...liveOwner,
      tty: { [daemonPid]: "ttys009" },
      ppid: { [daemonPid]: 9000, 9000: 1 },
    })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(/not a descendant/)
  })

  test("refuses a daemon TTY that is not the owned window's TTY", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({ ...liveOwner, ppid: descending.ppid, tty: { [daemonPid]: "ttys010" } })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(/TTY/)
  })

  test("close signals the recorded owner only, and never a process group", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable(liveOwner)
    // SIGTERM succeeds and the liveness probe (signal 0) then reports the pid gone, so close returns.
    const kill = vi.spyOn(process, "kill").mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      return true
    }) as typeof process.kill)
    try {
      closeOwnedTerminalWindow(owner)
      const terminations = kill.mock.calls.filter(([, signal]) => signal === "SIGTERM")
      expect(terminations).toEqual([[ownerPid, "SIGTERM"]])
      expect(kill.mock.calls.every(([pid]) => pid > 0)).toBe(true)
    } finally {
      kill.mockRestore()
    }
  })

  test("close refuses a pid that no longer carries the marker instead of signalling it", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({ comm: { [ownerPid]: executablePath }, command: { [ownerPid]: `${executablePath} --other` } })
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/does not carry the launched marker/)
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("close escalates to SIGKILL once the owner survives the SIGTERM window", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable(liveOwner)
    const signals: Array<string | number | undefined> = []
    let killed = false
    const kill = vi.spyOn(process, "kill").mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 0) {
        if (killed) throw Object.assign(new Error("gone"), { code: "ESRCH" })
        return true
      }
      signals.push(signal)
      if (signal === "SIGKILL") killed = true
      return true
    }) as typeof process.kill)
    try {
      closeOwnedTerminalWindow(owner)
      expect(signals).toEqual(["SIGTERM", "SIGKILL"])
    } finally {
      kill.mockRestore()
    }
  })

  test("close does not SIGKILL a pid that lost this launch's marker during the SIGTERM window", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    const table = { comm: { [ownerPid]: executablePath }, command: { [ownerPid]: argv } }
    fakeProcessTable(table)
    const kill = vi.spyOn(process, "kill").mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === "SIGTERM") table.command[ownerPid] = `${executablePath} --config-file someone-elses-run`
      return true
    }) as typeof process.kill)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/does not carry the launched marker/)
      expect(kill).not.toHaveBeenCalledWith(ownerPid, "SIGKILL")
    } finally {
      kill.mockRestore()
    }
  })

  test.each(
    (["TERM", "KILL"] as const).flatMap((stage) =>
      (["birth changed", "birth unreadable", "executable unreadable"] as const).map((fault) => [stage, fault] as const),
    ),
  )("%s refuses %s even with the same marker and executable", (stage, fault) => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable(liveOwner)
    const base = vi.mocked(spawnSync).getMockImplementation()!
    let active = stage === "TERM"
    let killed = false
    vi.mocked(spawnSync).mockImplementation(((command: string, args: readonly string[]) => {
      const field = args[args.indexOf("-o") + 1]
      if (
        active &&
        ((field === "lstart=" && fault === "birth unreadable") ||
          (field === "comm=" && fault === "executable unreadable"))
      ) {
        return {
          status: null,
          stdout: "",
          stderr: "",
          error: Object.assign(new Error("inspection timed out"), { code: "ETIMEDOUT" }),
        }
      }
      if (active && field === "lstart=" && fault === "birth changed") {
        return { status: 0, stdout: "Sat Nov 14 16:33:32 2026\n", stderr: "" }
      }
      return base(command, args)
    }) as typeof spawnSync)
    const kill = vi.spyOn(process, "kill").mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 0 && killed) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      if (signal === "SIGTERM") active = true
      if (signal === "SIGKILL") killed = true
      return true
    }) as typeof process.kill)
    try {
      expect(() => closeOwnedTerminalWindow(owner), fault).toThrow(/birth|executable.*(failed|unreadable)/i)
      expect(kill, fault).not.toHaveBeenCalledWith(ownerPid, stage === "TERM" ? "SIGTERM" : "SIGKILL")
    } finally {
      kill.mockRestore()
    }
  })

  test("a proved absent owner sends no signal", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable({})
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" })
    })
    try {
      expect(() => closeOwnedTerminalWindow(owner)).not.toThrow()
      expect(kill).not.toHaveBeenCalledWith(ownerPid, "SIGTERM")
      expect(kill).not.toHaveBeenCalledWith(ownerPid, "SIGKILL")
    } finally {
      kill.mockRestore()
    }
  })

  test("permission failure during exit inspection leaves disposal unproved", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable(liveOwner)
    const kill = vi.spyOn(process, "kill").mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 0) throw Object.assign(new Error("permission denied"), { code: "EPERM" })
      return true
    }) as typeof process.kill)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/permission denied/)
      expect(kill).not.toHaveBeenCalledWith(ownerPid, "SIGKILL")
    } finally {
      kill.mockRestore()
    }
  })

  test.each([
    undefined,
    { ...ownerBirth, pid: ownerPid + 1 },
    { ...ownerBirth, startedAtEpochSeconds: ownerBirth.startedAtEpochSeconds + 1 },
    { ...ownerBirth, rawLstart: "unknown" },
    { ...ownerBirth, observedOnHost: "" },
  ])("missing or inconsistent recorded birth never signals", (birth) => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeProcessTable(liveOwner)
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw new Error("unexpected signal")
    })
    try {
      expect(() => closeOwnedTerminalWindow({ ...owner, ownerBirth: birth } as OwnedTerminalWindow)).toThrow(/birth/i)
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("kitty's close now re-tests its instance-group marker before signalling", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    const kitty: OwnedTerminalWindow = {
      provider: "kitty",
      windowId: 2,
      tty: "/dev/ttys011",
      kittyPid: 8100,
      executablePath: "/Applications/kitty.app/Contents/MacOS/kitty",
      instanceGroup: "terminfo-abc9",
    }
    fakeProcessTable({
      comm: { 8100: kitty.provider === "kitty" ? kitty.executablePath : "" },
      command: { 8100: "/Applications/kitty.app/Contents/MacOS/kitty --detach --instance-group someone-elses" },
    })
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true)
    try {
      expect(() => closeOwnedTerminalWindow(kitty)).toThrow(/does not carry the launched marker/)
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })
})

describe("owner resolution", () => {
  const executablePath = "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
  const marker = { flag: "--user-data-dir", value: "/run/terminfo-abc9" }

  /** A `ps -A` listing whose pid, argv and executable agree, so only the count varies. */
  function fakeListing(pids: readonly number[], executable = executablePath) {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    vi.mocked(spawnSync).mockImplementation(((_command: string, args: readonly string[]) => {
      if (args.includes("-A")) {
        const rows = pids.map((pid) => `${pid} ${executable} ${marker.flag} ${marker.value} --new-window`)
        return { status: 0, stdout: `${rows.join("\n")}\n`, stderr: "" } as ReturnType<typeof spawnSync>
      }
      return {
        status: 0,
        stdout: args.includes("lstart=") ? "Sat Nov 14 16:33:31 2026\n" : `${executable}\n`,
        stderr: "",
      } as ReturnType<typeof spawnSync>
    }) as unknown as typeof spawnSync)
  }

  test("records exactly one live owner carrying the marker", () => {
    fakeListing([5100])
    expect(resolveOwnedProcessByMarker({ executablePath, marker, tty: "/dev/ttys012" })).toEqual({
      provider: "cli-process",
      ownerPid: 5100,
      ownerBirth: {
        pid: 5100,
        startedAtEpochSeconds: 1794674011,
        rawLstart: "Sat Nov 14 16:33:31 2026\n",
        observedAt: expect.any(String),
        observedByUid: process.getuid!(),
        observedOnHost: expect.any(String),
      },
      executablePath,
      marker,
      tty: "/dev/ttys012",
    })
  })

  test("refuses when no live process carries the marker", () => {
    fakeListing([])
    expect(() => resolveOwnedProcessByMarker({ executablePath, marker, tty: "/dev/ttys012" })).toThrow(
      /no live process runs/,
    )
  })

  test("refuses an ambiguous owner rather than picking one of several", () => {
    fakeListing([5100, 5200])
    expect(() => resolveOwnedProcessByMarker({ executablePath, marker, tty: "/dev/ttys012" })).toThrow(
      /2 live processes.*ambiguous/,
    )
  })
})

describe("marker token matching", () => {
  test.each([
    [["--flag", "value"], true],
    [["--flag=value"], true],
    [["--flag", "value2"], false],
    [["--flag=value2"], false],
    [["x--flag", "value"], false],
    [["--flag"], false],
    [[], false],
  ])("%j matches %s", (argv, expected) => {
    expect(argvCarriesMarker(argv as string[], { flag: "--flag", value: "value" })).toBe(expected)
  })
})

describe("run-scoped marker derivation", () => {
  const runId = "0f3c9a7d"

  test("accepts a path-valued marker that carries the run id", () => {
    // The measured WezTerm recipe: the marker value is a run-scoped config path, not a bare token.
    expect(
      runScopedMarker({
        appName: "WezTerm",
        runId,
        flag: "--config-file",
        value: `/tmp/terminfo-${runId}/wezterm.lua`,
      }),
    ).toEqual({ flag: "--config-file", value: `/tmp/terminfo-${runId}/wezterm.lua` })
  })

  test("accepts the one-token form a user-data-dir recipe uses", () => {
    expect(
      runScopedMarker({ appName: "VS Code", runId, flag: "--user-data-dir", value: `/tmp/terminfo-${runId}` }),
    ).toEqual({ flag: "--user-data-dir", value: `/tmp/terminfo-${runId}` })
  })

  test.each([
    ["a value without the run id", "--config-file", "/tmp/wezterm.lua"],
    ["a value containing whitespace", "--config-file", `/tmp/terminfo-${runId} dir/wezterm.lua`],
    ["an empty value", "--config-file", ""],
    ["an empty flag", "", `/tmp/terminfo-${runId}`],
    ["a flag containing whitespace", "--config file", `/tmp/terminfo-${runId}`],
  ])("refuses %s", (_name, flag, value) => {
    expect(() => runScopedMarker({ appName: "WezTerm", runId, flag, value })).toThrow(/owned-process marker/)
  })
})

describe("recorded owner TTY", () => {
  test("normalizes a device path", () => {
    expect(recordedOwnerTty("/dev/ttys005\n")).toBe("/dev/ttys005")
  })

  test("accepts the bare device name a shell prints", () => {
    expect(recordedOwnerTty("ttys005")).toBe("/dev/ttys005")
  })

  test('refuses the literal "not a tty" by name instead of fabricating /dev/not a tty', () => {
    expect(() => recordedOwnerTty("not a tty")).toThrow(/"not a tty"/)
  })

  test("refuses an empty record", () => {
    expect(() => recordedOwnerTty("  \n")).toThrow(/recorded no TTY/)
  })
})

describe("iTerm2 run-scoped marker + sole-instance ownership", () => {
  const daemonPid = 7300
  const ownerPid = 6200
  const executablePath = "/Applications/iTerm.app/Contents/MacOS/iTerm2"
  const started = Date.UTC(2026, 10, 12, 13, 22, 1) / 1000
  const marker = { flag: "-suite", value: "dev.terminfo.iterm2.run123" }
  const owner: OwnedTerminalWindow = {
    provider: "iterm2",
    windowId: 41,
    tty: "/dev/ttys007",
    ownerPid,
    executablePath,
    startedAtEpochSeconds: started,
    marker,
  }
  const cgWindow = {
    id: 41,
    ownerPid,
    layer: 0,
    bounds: { x: 0, y: 25, width: 800, height: 600 },
    alpha: 1,
    onscreen: true,
  }

  /** One host: the uid-scoped iTerm2 listing, the per-pid reads, and successive window-server censuses. */
  function fakeHost(host: {
    second?: number | null
    censuses?: unknown[][]
    tty?: string
    command?: string
    appleEvents?: string[]
  }) {
    const censuses = [...(host.censuses ?? [[cgWindow]])]
    vi.mocked(spawnSync).mockImplementation(((command: string, args: readonly string[]) => {
      const ok = (stdout: string) => ({ status: 0, stdout, stderr: "" }) as ReturnType<typeof spawnSync>
      if (command === "sleep") return ok("")
      if (command === "/usr/bin/osascript" && args.includes("JavaScript")) {
        return ok(JSON.stringify(censuses.length > 1 ? censuses.shift() : censuses[0]))
      }
      if (command === "osascript") {
        host.appleEvents?.push(args.join(" "))
        return ok("")
      }
      if (command !== "/bin/ps") throw new Error(`unexpected command ${command}`)
      if (args.includes("-U")) {
        const second = host.second === undefined ? 1 : host.second
        return ok(second === null ? "" : `${ownerPid} Thu Nov 12 13:22:0${second} 2026 ${executablePath}\n`)
      }
      const field = args[args.indexOf("-o") + 1]
      const pid = Number(args[args.indexOf("-p") + 1])
      if (field === "tty=" && pid === daemonPid) return ok(`${host.tty ?? "ttys007"}\n`)
      if (field === "comm=" && pid === ownerPid) return ok(`${executablePath}\n`)
      if (field === "command=" && pid === ownerPid) {
        return ok(
          `${host.command ?? `${executablePath} ${marker.flag} ${marker.value} --command=/private/run/serve.sh`}\n`,
        )
      }
      if (field === "ppid=" && pid === daemonPid) return ok("7000\n")
      if (field === "ppid=" && pid === 7000) return ok(`${ownerPid}\n`)
      return { status: 1, stdout: "", stderr: "" } as ReturnType<typeof spawnSync>
    }) as unknown as typeof spawnSync)
  }

  test("assert holds on the same pid, binary, exact -suite marker, start time, TTY and owned CG window, with no Apple event", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    const appleEvents: string[] = []
    fakeHost({ appleEvents })
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).not.toThrow()
    expect(appleEvents).toEqual([])
  })

  test.each([
    ["a changed start time", { second: 5 }, /started at .*, not the launched owner's/],
    ["a vanished owner", { second: null }, /no longer runs/],
    ["a daemon TTY that is not the session's", { tty: "ttys009" }, /daemon TTY \/dev\/ttys009 differs/],
    [
      "a missing -suite marker in live argv",
      { command: executablePath },
      /does not carry the launched marker -suite dev\.terminfo\.iterm2\.run123/,
    ],
    [
      "a prefix-only -suite marker in live argv",
      { command: `${executablePath} -suite dev.terminfo.iterm2.run1234` },
      /does not carry the launched marker -suite dev\.terminfo\.iterm2\.run123/,
    ],
    ["a CG window that is gone", { censuses: [[]] }, /names no window with that id/],
    ["a CG window another pid owns", { censuses: [[{ ...cgWindow, ownerPid: 99 }]] }, /owned by PID 99/],
  ])("assert refuses %s", (_name, host, refusal) => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost(host)
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(refusal)
  })

  test("close re-asserts the start time before the signal and signals nothing when it changed", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ second: 5 })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/started at .*; not signaling it/)
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("close re-asserts the exact -suite marker before the signal and signals nothing when absent", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ command: executablePath })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(
        /does not carry the launched marker -suite dev\.terminfo\.iterm2\.run123; not signaling it/,
      )
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("close SIGTERMs only the recorded pid, then proves the window server lists none of its windows", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    const appleEvents: string[] = []
    fakeHost({ censuses: [[cgWindow], []], appleEvents })
    const signals: Array<[number, string | number | undefined]> = []
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      signals.push([pid, signal])
      if (signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      return true
    })
    try {
      expect(closeOwnedTerminalWindow(owner)).toBeUndefined()
      expect(signals[0]).toEqual([ownerPid, "SIGTERM"])
      expect(signals.every(([pid]) => pid === ownerPid)).toBe(true)
      expect(appleEvents).toEqual([])
    } finally {
      kill.mockRestore()
    }
  })

  test("close refuses when the window server still lists a window for the exited pid", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ censuses: [[cgWindow]] })
    const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      if (signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      return true
    })
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/still lists layer-0 windows \[41\]/)
    } finally {
      kill.mockRestore()
    }
  })
})

// #35161 (@cto 58097869): cmux's GUI argv carries no marker, so its owner is the sole-instance basis plus the
// start second; close must return a proof that the pid is gone and owns no window, including when it already exited.
describe("cmux sole-instance ownership", () => {
  const daemonPid = 7300
  const ownerPid = 6200
  const executablePath = "/Applications/cmux.app/Contents/MacOS/cmux"
  const started = Date.UTC(2026, 10, 12, 13, 22, 1) / 1000
  const owner: OwnedTerminalWindow = {
    provider: "cmux",
    ownerPid,
    executablePath,
    startedAtEpochSeconds: started,
    tty: "/dev/ttys007",
  }
  const cgWindow = { id: 41, ownerPid, layer: 0, bounds: { x: 0, y: 25, width: 800, height: 600 }, alpha: 1 }

  /** One host: the uid-scoped cmux listing (empty once the owner has ended), per-pid reads, and censuses. */
  function fakeHost(host: { second?: number; tty?: string; running?: () => boolean; censuses?: unknown[][] }) {
    const reads: string[] = []
    const censuses = [...(host.censuses ?? [[]])]
    vi.mocked(spawnSync).mockImplementation(((command: string, args: readonly string[]) => {
      const ok = (stdout: string) => ({ status: 0, stdout, stderr: "" }) as ReturnType<typeof spawnSync>
      if (command === "sleep") return ok("")
      if (command === "/usr/bin/osascript" && args.includes("JavaScript")) {
        reads.push("census")
        return ok(JSON.stringify(censuses.length > 1 ? censuses.shift() : censuses[0]))
      }
      if (command !== "/bin/ps") throw new Error(`unexpected command ${command}`)
      if (args.includes("-U")) {
        const running = host.running?.() ?? true
        return ok(running ? `${ownerPid} Thu Nov 12 13:22:0${host.second ?? 1} 2026 ${executablePath}\n` : "")
      }
      const field = args[args.indexOf("-o") + 1]
      const pid = Number(args[args.indexOf("-p") + 1])
      reads.push(`${field}${pid}`)
      if (field === "tty=" && pid === daemonPid) return ok(`${host.tty ?? "ttys007"}\n`)
      if (field === "comm=" && pid === ownerPid) return ok(`${executablePath}\n`)
      if (field === "ppid=" && pid === daemonPid) return ok("7000\n")
      if (field === "ppid=" && pid === 7000) return ok(`${ownerPid}\n`)
      return { status: 1, stdout: "", stderr: "" } as ReturnType<typeof spawnSync>
    }) as unknown as typeof spawnSync)
    return reads
  }

  test("assert holds on the same pid, binary, start time, TTY and ancestry, with no argv read", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    const reads = fakeHost({})
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).not.toThrow()
    expect(reads.some((read) => read.startsWith("command="))).toBe(false)
  })

  test.each([
    ["a changed start time", { second: 5 }, /cmux owner assertion: pid 6200 started at .*, not the launched owner's/],
    ["a vanished owner", { running: () => false }, /cmux owner assertion: recorded pid 6200 no longer runs/],
    ["a daemon TTY that is not the surface's", { tty: "ttys009" }, /daemon TTY \/dev\/ttys009 differs/],
  ])("assert refuses %s", (_name, host, refusal) => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost(host)
    expect(() => assertOwnedTerminalWindow(owner, daemonPid)).toThrow(refusal)
  })

  test("close re-asserts the start time and signals nothing when it changed", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ second: 5 })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(
        /cmux owner close: pid 6200 started at .*; not signaling it/,
      )
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("close SIGTERMs only the recorded pid and returns its proof: ended, not running, zero windows", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    let alive = true
    fakeHost({ running: () => alive, censuses: [[cgWindow], []] })
    const signals: Array<[number, string | number | undefined]> = []
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      signals.push([pid, signal])
      if (signal === "SIGTERM") alive = false
      if (signal === 0 && !alive) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      return true
    })
    try {
      const proof = closeOwnedTerminalWindow(owner)
      expect(JSON.parse(String(proof))).toEqual({
        provider: "cmux",
        ownerPid,
        startedAtEpochSeconds: started,
        ended: "SIGTERM",
        ownerRunning: false,
        layerZeroWindows: 0,
      })
      expect(signals[0]).toEqual([ownerPid, "SIGTERM"])
      expect(signals.every(([pid]) => pid === ownerPid)).toBe(true)
    } finally {
      kill.mockRestore()
    }
  })

  test("an owner that already exited is a normal outcome: nothing is signaled and the proof still holds", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ running: () => false })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      expect(JSON.parse(String(closeOwnedTerminalWindow(owner)))).toMatchObject({
        ownerPid,
        ended: "already-exited",
        ownerRunning: false,
        layerZeroWindows: 0,
      })
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  test("close refuses, naming it, when this account still runs the owner pid as cmux after close", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({})
    const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      if (signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" })
      return true
    })
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(
        new RegExp(`cmux owner close: pid 6200 \\(started ${started}\\) still runs ${executablePath} after close`),
      )
    } finally {
      kill.mockRestore()
    }
  })

  test("close refuses when the window server still lists a window for the exited pid", () => {
    vi.mocked(realpathSync).mockImplementation((path) => String(path))
    fakeHost({ running: () => false, censuses: [[cgWindow]] })
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    try {
      expect(() => closeOwnedTerminalWindow(owner)).toThrow(/cmux owner close: .*still lists layer-0 windows \[41\]/)
    } finally {
      kill.mockRestore()
    }
  })
})

describe("37257 Terminal.app close sheet", () => {
  const window = { provider: "terminal-app", windowId: 1380, tty: "/dev/ttys006" } as OwnedTerminalWindow
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: "" }) as ReturnType<typeof spawnSync>

  /** A small Terminal model: two live processes, one sheet per close, Terminate ends one process per press. */
  const scripted = (state: {
    windows: number
    processes: number
    sheet: boolean
    trusted?: boolean
    noSheet?: boolean
    noWindow?: boolean
  }) =>
    vi.fn((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok(state.windows === 0 ? "0\n" : "1\n")
      const script = String(args?.[3] ?? "")
      if (script.includes("System Events")) {
        if (state.windows > 0) {
          state.windows = 0
          state.processes = 0
          state.sheet = false
        }
        return ok(JSON.stringify({ status: "pressed", tabs: 0 }))
      }
      if (script.includes("AXSheet")) {
        if (state.noWindow) {
          return ok(
            JSON.stringify({
              status: "no-window",
              candidates: 0,
              sheets: 0,
              pressed: 0,
              windows: [{ title: "codi — -zsh — 120×30", sheets: 0 }],
            }),
          )
        }
        if (state.noSheet) return ok(JSON.stringify({ status: "no-sheet", candidates: 1, sheets: 0, pressed: 0 }))
        if (state.trusted === false) {
          return ok(JSON.stringify({ status: "refused", reason: "osascript is not trusted for Accessibility" }))
        }
        if (!state.sheet) return ok(JSON.stringify({ status: "no-sheet", candidates: 1, sheets: 0, pressed: 0 }))
        state.sheet = false
        state.processes -= 1
        if (state.processes <= 0) state.windows = 0
        return ok(JSON.stringify({ status: "pressed", candidates: 1, sheets: 1, pressed: 1 }))
      }
      if (script.includes("byId(windowId).close()")) {
        if (state.windows > 0 && !state.noSheet) state.sheet = true
        return ok(state.windows > 0 ? "1" : "0")
      }
      return ok(String(state.windows))
    })

  test("a close that leaves its own terminate sheet closes and dismisses until the id is gone", () => {
    const state = { windows: 1, processes: 2, sheet: false }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(scripted(state) as never)
    const result = JSON.parse(String(closeOwnedTerminalWindow(window))) as {
      remaining: number
      rounds: { dismissal: { status: string } }[]
    }
    expect(state.windows).toBe(0)
    expect(result.remaining).toBe(0)
    expect(result.rounds.map((round) => round.dismissal.status)).toEqual(["pressed", "pressed"])
  })

  test("a sheet that cannot be dismissed still refuses with the rounds in the trace", () => {
    const state = { windows: 1, processes: 2, sheet: false }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok("1\n")
      const script = String(args?.[3] ?? "")
      if (script.includes("AXSheet")) {
        return ok(JSON.stringify({ status: "no-terminate", candidates: 1, sheets: 1, pressed: 0 }))
      }
      return script.includes("byId(windowId).close()") ? ok("1") : ok("1")
    }) as never)
    expect(() => closeOwnedTerminalWindow(window)).toThrow(
      /closing and dismissing its sheets left the window id listed/,
    )
  })

  test.each([
    [
      "the owned window alone",
      [
        ["mine", true],
        ["other", false],
      ],
      "pressed",
      [0],
    ],
    [
      "only another window",
      [
        ["mine", false],
        ["other", true],
      ],
      "no-terminate",
      [],
    ],
    ["only a window with another title", [["other", true]], "no-terminate", []],
    [
      "one of two windows with the owned title",
      [
        ["mine", false],
        ["mine", true],
      ],
      "no-terminate",
      [],
    ],
    [
      "a second window with the owned title, the owned one missing from the accessibility list,",
      [["mine", true]],
      "no-terminate",
      [],
      ["mine", "mine"],
    ],
    [
      "the owned window beside one whose name cannot be read",
      [["mine", true]],
      "no-terminate",
      [],
      ["mine", undefined],
    ],
  ] as [string, [string, boolean][], string, number[], (string | undefined)[]?][])(
    "Terminate is pressed for the owned window only (%s asks)",
    (_, windows, status, expected, own = ["mine", "other"]) => {
      type Element = { [name: string]: unknown }
      const pressed: number[] = []
      const array = (items: unknown[]) => ({ count: items.length, objectAtIndex: (at: number) => items[at] })
      const nsString = (value: string) => ({ value, isKindOfClass: () => true })
      const application: Element = {
        AXWindows: array(
          windows.map(([title, asks], at) => ({
            AXTitle: nsString(title),
            AXChildren: array(
              asks
                ? [
                    {
                      AXRole: nsString("AXSheet"),
                      AXChildren: array([{ AXRole: nsString("AXButton"), AXTitle: nsString("Terminate"), at }]),
                    },
                  ]
                : [],
            ),
          })),
        ),
      }
      const $ = Object.assign((text: string) => text, {
        NSString: {},
        AXIsProcessTrusted: () => true,
        AXUIElementCreateApplication: () => application,
        AXUIElementCopyAttributeValue: (element: Element, name: string, ref: unknown[]) => {
          ref[0] = element[name]
          return ref[0] === undefined ? -25212 : 0
        },
        AXUIElementPerformAction: (button: { at: number }) => {
          pressed.push(button.at)
          return 0
        },
        NSRunningApplication: {
          runningApplicationsWithBundleIdentifier: () => array([{ processIdentifier: 7 }]),
        },
      })
      const reply = dismissTerminalAppCloseSheet(1380, (script, argv) => ({
        status: 0,
        stderr: "",
        stdout: String(
          runInNewContext(`${script}\nrun(argv)`, {
            argv,
            $,
            Ref: () => [],
            ObjC: {
              import: () => {},
              castRefToObject: (value: unknown) => value,
              unwrap: (text: { value: string }) => text.value,
            },
            Application: () => ({
              running: () => true,
              windows: own.map((title, at) => ({
                id: () => 1380 + at,
                name: () => {
                  if (title === undefined) throw new Error("no name")
                  return title
                },
              })),
            }),
          }),
        ),
      }))
      expect(reply.status).toBe(status)
      expect(pressed).toEqual(expected)
    },
  )

  test("an untrusted Accessibility process refuses the dismissal by name", () => {
    const state = { windows: 1, processes: 2, sheet: false, trusted: false }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(scripted(state) as never)
    expect(() => closeOwnedTerminalWindow(window)).toThrow(/not trusted for Accessibility/)
  })

  test("a zero-match on the first close needs no sheet", () => {
    const state = { windows: 0, processes: 0, sheet: false }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(scripted(state) as never)
    const result = JSON.parse(String(closeOwnedTerminalWindow(window))) as { remaining: number; rounds?: unknown }
    expect(result.remaining).toBe(0)
    expect(result.rounds).toBeUndefined()
  })

  test("a window whose tab is already gone is closed with the Window menu shortcut", () => {
    const state = { windows: 1, processes: 0, sheet: false, noSheet: true }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(scripted(state) as never)
    const result = JSON.parse(String(closeOwnedTerminalWindow(window))) as {
      remaining: number
      forced: { status: string }
      rounds: { dismissal: { status: string } }[]
    }
    expect(state.windows).toBe(0)
    expect(result.remaining).toBe(0)
    expect(result.rounds[0]?.dismissal.status).toBe("no-sheet")
    expect(result.forced).toEqual({ status: "pressed", tabs: 0 })
  })

  test("a window AX cannot see at all still closes through the Window menu shortcut", () => {
    const state = { windows: 1, processes: 0, sheet: false, noWindow: true }
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(scripted(state) as never)
    const result = JSON.parse(String(closeOwnedTerminalWindow(window))) as {
      remaining: number
      forced: { status: string }
      rounds: { dismissal: { status: string } }[]
    }
    expect(state.windows).toBe(0)
    expect(result.remaining).toBe(0)
    expect(result.rounds[0]?.dismissal.status).toBe("no-window")
    expect(result.forced).toEqual({ status: "pressed", tabs: 0 })
  })

  test("three windows, ours closes at activate() and a neighbour moves to its slot: no call reaches the neighbour", () => {
    const touched: string[] = []
    const keystrokes: string[] = []
    const makeWindow = (id: number, tabsCount = 1) => ({
      id: () => id,
      get tabs() {
        touched.push(`tabs:${id}`)
        return { length: tabsCount }
      },
      index: {
        set: (value: number) => {
          touched.push(`index.set:${id}:${value}`)
        },
      },
      close: () => {
        touched.push(`close:${id}`)
      },
    })
    const windows = [makeWindow(10), makeWindow(36, 0), makeWindow(20)]
    const windowCollection = Object.assign(windows, {
      id: () => windows.map((win) => win.id()),
      byId: (id: number) => {
        const hit = windows.find((win) => win.id() === id)
        if (!hit) throw new Error(`Error: Can't get window id ${id}. (-1728)`)
        return hit
      },
    })
    const reply = forceCloseTerminalAppWindow(36, (script, argv) => ({
      status: 0,
      stderr: "",
      stdout: String(
        runInNewContext(`${script}\nrun(argv)`, {
          argv,
          Application: (name: string) => {
            if (name === "System Events") {
              return {
                keystroke: (key: string) => {
                  keystrokes.push(key)
                },
              }
            }
            return {
              running: () => true,
              frontmost: () => true,
              windows: windowCollection,
              activate: () => {
                // Owned window 36 closes on activate; neighbour 20 shifts into index 1.
                windows.splice(1, 1)
              },
            }
          },
        }),
      ),
    }))
    expect(reply.status).toBe("absent")
    expect(touched).toEqual(["tabs:36"])
    expect(keystrokes).toEqual([])
  })

  test.each([
    ["-1719", "Error: Invalid index. (-1719)"],
    ["-1728", "Error: Can't get object. (-1728)"],
  ])("force-close catches gone code %s as absent without pressing Cmd-W", (code, message) => {
    const keystrokes: string[] = []
    const windows = [
      { id: () => 10, tabs: { length: 1 }, index: { set: () => {} } },
      {
        id: () => 36,
        tabs: { length: 0 },
        index: {
          set: () => {
            throw new Error(message)
          },
        },
      },
    ]
    const windowCollection = Object.assign(windows, {
      id: () => windows.map((win) => win.id()),
      byId: (id: number) => {
        const hit = windows.find((win) => win.id() === id)
        if (!hit) throw new Error(`Error: Can't get window id ${id}. (-1728)`)
        return hit
      },
    })
    const reply = forceCloseTerminalAppWindow(36, (script, argv) => ({
      status: 0,
      stderr: "",
      stdout: String(
        runInNewContext(`${script}\nrun(argv)`, {
          argv,
          Application: (name: string) =>
            name === "System Events"
              ? { keystroke: (k: string) => keystrokes.push(k) }
              : { running: () => true, frontmost: () => true, windows: windowCollection, activate: () => {} },
        }),
      ),
    }))
    expect(reply.status).toBe("absent")
    if (reply.status === "absent") expect(reply.reason).toContain(code)
    expect(keystrokes).toEqual([])
  })

  test("force-close leaves non-gone errors (e.g. -1743) as errors with their text", () => {
    const windows = [
      {
        id: () => 36,
        tabs: { length: 0 },
        index: {
          set: () => {
            throw new Error("Error: Not authorized to send Apple events to Terminal. (-1743)")
          },
        },
      },
    ]
    const windowCollection = Object.assign(windows, {
      id: () => windows.map((win) => win.id()),
      byId: (id: number) => {
        const hit = windows.find((win) => win.id() === id)
        if (!hit) throw new Error(`Error: Can't get window id ${id}. (-1728)`)
        return hit
      },
    })
    expect(() =>
      forceCloseTerminalAppWindow(36, (script, argv) => {
        try {
          const out = runInNewContext(`${script}\nrun(argv)`, {
            argv,
            Application: () => ({
              running: () => true,
              frontmost: () => true,
              windows: windowCollection,
              activate: () => {},
            }),
          })
          return { status: 0, stderr: "", stdout: String(out) }
        } catch (error) {
          return { status: 1, stderr: String(error), stdout: "" }
        }
      }),
    ).toThrow(/-1743/)
  })

  test("re-counts by id before force-close and skips force-close when the window is already gone", () => {
    let windows = 1
    let forceCalls = 0
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok("1\n")
      const script = String(args?.[3] ?? "")
      if (script.includes("System Events")) {
        forceCalls += 1
        return ok(JSON.stringify({ status: "pressed", tabs: 0 }))
      }
      if (script.includes("AXSheet")) {
        // Window finished closing during the sheet check.
        windows = 0
        return ok(JSON.stringify({ status: "no-window", candidates: 0, sheets: 0, pressed: 0 }))
      }
      if (script.includes("byId(windowId).close()")) return ok("1")
      return ok(String(windows))
    }) as never)
    const result = JSON.parse(String(closeOwnedTerminalWindow(window))) as {
      remaining: number
      forced?: unknown
      rounds: { remainingBeforeForce?: number }[]
    }
    expect(forceCalls).toBe(0)
    expect(result.forced).toBeUndefined()
    expect(result.remaining).toBe(0)
    expect(result.rounds[0]?.remainingBeforeForce).toBe(0)
  })

  test("absent from force-close never counts as closed while the window-list count stays 1", () => {
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok("1\n")
      const script = String(args?.[3] ?? "")
      if (script.includes("System Events")) {
        return ok(JSON.stringify({ status: "absent", reason: "owned window gone (-1719)" }))
      }
      if (script.includes("AXSheet")) {
        return ok(JSON.stringify({ status: "no-sheet", candidates: 1, sheets: 0, pressed: 0 }))
      }
      if (script.includes("byId(windowId).close()")) return ok("1")
      return ok("1")
    }) as never)
    let caught: (Error & { captureCommand?: { rounds?: unknown[] } }) | undefined
    try {
      closeOwnedTerminalWindow(window)
    } catch (error) {
      caught = error as Error & { captureCommand?: { rounds?: unknown[] } }
    }
    expect(caught?.name).toBe("CaptureRestoreFailed")
    expect(caught?.message).toContain("left the window id listed")
    expect(caught?.captureCommand?.rounds?.length).toBeGreaterThan(0)
  })

  test("a force-close failure preserves trace with rounds[] on CaptureRestoreFailed", () => {
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok("1\n")
      const script = String(args?.[3] ?? "")
      if (script.includes("System Events")) {
        return {
          status: 1,
          stdout: "",
          stderr: "execution error: Error: Not authorized (-1743)",
        } as ReturnType<typeof spawnSync>
      }
      if (script.includes("AXSheet")) {
        return ok(JSON.stringify({ status: "no-sheet", candidates: 1, sheets: 0, pressed: 0 }))
      }
      if (script.includes("byId(windowId).close()")) return ok("1")
      return ok("1")
    }) as never)
    let caught: (Error & { captureCommand?: { rounds?: unknown[] } }) | undefined
    try {
      closeOwnedTerminalWindow(window)
    } catch (error) {
      caught = error as Error & { captureCommand?: { rounds?: unknown[] } }
    }
    expect(caught?.name).toBe("CaptureRestoreFailed")
    expect(caught?.message).toContain("-1743")
    expect(caught?.captureCommand?.rounds).toHaveLength(1)
  })

  test("count reads all ids in one app.windows.id() call: [10, 36] losing 10 mid-walk never returns 0", () => {
    // Positional iteration reads index 0 (id 10), then 10 closes so [36] has length 1 and index 1 throws -1719.
    // On 551ee556a9 that skipped -1719 and returned 0 while 36 was still open. Reading app.windows.id() once gets [10, 36] -> 1.
    const list: Array<{ id: () => number }> = [
      {
        id: () => {
          list.splice(0, 1)
          return 10
        },
      },
      { id: () => 36 },
    ]
    const windows = Object.assign(
      new Proxy(list, {
        get(target, prop, receiver) {
          if (prop === "id") return () => [10, 36]
          if (typeof prop === "string" && /^[0-9]+$/.test(prop) && Number(prop) >= target.length) {
            return {
              id: () => {
                throw new Error("Error: Invalid index. (-1719)")
              },
            }
          }
          return Reflect.get(target, prop, receiver)
        },
      }),
    )
    const count = countTerminalAppWindows(36, (script, argv) => ({
      status: 0,
      stderr: "",
      stdout: String(
        runInNewContext(`${script}\nrun(argv)`, {
          argv,
          Application: () => ({ running: () => true, windows }),
        }),
      ),
    }))
    expect(count).toBe(1)
  })

  test("if the very first count fails, trace.remainingAfterDismissal is null (not 0)", () => {
    vi.mocked(spawnSync).mockReset()
    vi.mocked(spawnSync).mockImplementation(((command: string, args?: readonly string[]) => {
      if (command === "sleep") return ok("")
      if (args?.[0] === "-e") return ok("1\n")
      return { status: 1, stdout: "", stderr: "osascript count failed" } as ReturnType<typeof spawnSync>
    }) as never)
    let caught: (Error & { captureCommand?: { remainingAfterDismissal?: number | null } }) | undefined
    try {
      closeOwnedTerminalWindow(window)
    } catch (error) {
      caught = error as Error & { captureCommand?: { remainingAfterDismissal?: number | null } }
    }
    expect(caught?.name).toBe("CaptureRestoreFailed")
    expect(caught?.captureCommand?.remainingAfterDismissal).toBeNull()
  })
})

describe("37257 Terminal.app tab title", () => {
  const composite = "runner — target-A — osascript ◂ collect.command — 120×30"
  const reply = (
    over: Record<string, unknown> = {},
  ): { stdout: string; stderr: string; status: number | null; signal: NodeJS.Signals | null } => ({
    stdout: JSON.stringify({
      status: "read",
      title: "target-A",
      windowTitle: composite,
      windowId: 1349,
      ...over,
    }),
    stderr: "",
    status: 0,
    signal: null,
  })

  test("reads the tab's custom title, keyed on the owned TTY alone", () => {
    const run = vi.fn(() => reply())
    expect(readTerminalAppTabTitle("/dev/ttys006", run)).toMatchObject({ status: "read", title: "target-A" })
    expect(run).toHaveBeenCalledWith(["/dev/ttys006"])
  })

  test("the script reads Terminal's own tab custom title via batched specifiers and never writes a title of its own", () => {
    expect(TERMINAL_APP_TAB_TITLE_SCRIPT).toContain("customTitle")
    expect(TERMINAL_APP_TAB_TITLE_SCRIPT).toContain("app.windows.id()")
    expect(TERMINAL_APP_TAB_TITLE_SCRIPT).toContain("app.windows.tabs.tty()")
    expect(TERMINAL_APP_TAB_TITLE_SCRIPT).not.toContain("]2;")
  })

  test("a tab whose custom title is the window composite is refused by name, never stripped", async () => {
    const reader = createTerminalAppTabTitleReader({
      tty: "/dev/ttys006",
      check: () => {},
      run: () => reply({ title: composite, windowTitle: composite }),
    })
    await expect(reader()).rejects.toThrow(/custom title is the window's composite/)
  })

  test("the live owner is re-proved before and after every read", async () => {
    const checks: string[] = []
    let call = 0
    const reader = createTerminalAppTabTitleReader({
      tty: "/dev/ttys006",
      check: () => checks.push(`check${(call += 1)}`),
      run: () => reply(),
    })
    await reader()
    expect(checks).toEqual(["check1", "check2"])
  })

  test("a reply from another window id is refused by name when the reader is bound", async () => {
    const reader = createTerminalAppTabTitleReader({
      tty: "/dev/ttys006",
      windowId: 1349,
      check: () => {},
      run: () => reply({ windowId: 1350 }),
    })
    await expect(reader()).rejects.toThrow(/in window 1350, not the measured window 1349/)
  })

  test("stdout that is not JSON is a prefixed diagnostic", () => {
    expect(() =>
      readTerminalAppTabTitle("/dev/ttys006", () => ({ stdout: "not json", stderr: "", status: 0, signal: null })),
    ).toThrow(/stdout was not JSON: not json/)
  })

  test("a refusal throws with its phase and reason", async () => {
    const refused = createTerminalAppTabTitleReader({
      tty: "/dev/ttys006",
      check: () => {},
      run: () => ({
        stdout: JSON.stringify({
          status: "refused",
          phase: "custom-title",
          reason: "the owned tab has no readable custom title",
        }),
        stderr: "",
        status: 0,
        signal: null,
      }),
    })
    await expect(refused()).rejects.toThrow(/refused at custom-title: the owned tab has no readable custom title/)
  })

  test.each([
    ["not a TTY", "not-a-tty"],
    ["a TTY-shaped path with a separator", "/dev/ttys006/../x"],
  ])("refuses %s before running osascript", (_label, tty) => {
    const run = vi.fn(() => reply())
    expect(() => readTerminalAppTabTitle(tty, run)).toThrow(/not a device path/)
    expect(run).not.toHaveBeenCalled()
  })

  test("an unknown reply shape is a failure, never a reading", () => {
    expect(() =>
      readTerminalAppTabTitle("/dev/ttys006", () => ({
        stdout: '{"status":"read"}',
        stderr: "",
        status: 0,
        signal: null,
      })),
    ).toThrow(/no known shape/)
  })
})
