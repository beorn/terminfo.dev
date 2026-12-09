/**
 * @failure The cmux launcher can overwrite a foreign initial command, fail to restore its own line,
 *   or accept a started process outside the acquired cmux ancestry.
 * @level l1
 * @consumer Shared cmux initial-command launcher used by admin and measurement workflows.
 * @testonly none
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { cmuxCommandFile, launchCmuxInitialCommand, type CmuxLaunchDeps } from "./cmux-initial-command-launch.ts"

const RUN_ID = "0123456789abcdef0123456789abcdef"
const OPERATOR_CONFIG = "theme = espresso\nforeground = #ffffff\nfont-size = 12\n"

function fixture(config: string | null) {
  const dir = mkdtempSync(join(tmpdir(), "cmux-launch-"))
  const configPath = join(dir, "config")
  if (config !== null) writeFileSync(configPath, config)
  const commandPath = join(dir, "cmux-command.sh")
  const startedMarkerPath = join(dir, "started.txt")
  const payloadPath = join(dir, "payload.sh")
  writeFileSync(payloadPath, "#!/bin/bash -p\nexit 0\n")
  return { dir, configPath, commandPath, startedMarkerPath, payloadPath }
}

function deps(overrides: Partial<CmuxLaunchDeps>): CmuxLaunchDeps {
  return {
    openApp: () => {},
    isRunning: () => false,
    sleep: async () => {},
    parentChain: () => [4242],
    executableOf: () => "/Applications/cmux.app/Contents/MacOS/cmux",
    now: () => 1_794_489_720_400,
    ...overrides,
  }
}

function baseOpts(f: ReturnType<typeof fixture>) {
  return {
    configPath: f.configPath,
    appBundle: "/Applications/cmux.app",
    cmuxExecutable: "/Applications/cmux.app/Contents/MacOS/cmux",
    cmuxConfigDir: f.dir,
    commandPath: f.commandPath,
    startedMarkerPath: f.startedMarkerPath,
    payloadPath: f.payloadPath,
    runId: RUN_ID,
    timeoutMs: 50,
  }
}

test("the command file carries the literal run id and writes the started marker once", () => {
  const content = cmuxCommandFile({
    runId: "run-34302-test",
    startedMarkerPath: "/tmp/runs/x/started.txt",
    payloadPath: "/tmp/runs/x/serve.sh",
  })
  expect(content).toContain("TERMINFO_RUN_ID='run-34302-test'")
  expect(content).toContain("# terminfo-cmux-initial-command run-34302-test")
  expect(content).toContain("cmux-initial-command-already-started")
  expect(content).toContain("exec /bin/bash -p '/tmp/runs/x/serve.sh'")
})

test("launch appends one line, and restore puts the prior bytes back exactly", async () => {
  const f = fixture(OPERATOR_CONFIG)
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      openApp: () => writeFileSync(f.startedMarkerPath, "777 4242\n"),
    }),
  )
  expect(readFileSync(f.configPath, "utf8")).toBe(`${OPERATOR_CONFIG}initial-command = /bin/bash '${f.commandPath}'\n`)
  expect(launch.startedPid).toBe(777)
  expect(launch.removedStaleKey).toBe(false)
  launch.restore()
  expect(readFileSync(f.configPath, "utf8")).toBe(OPERATOR_CONFIG)
})

test("restore removes only our line when the config changed meanwhile", async () => {
  const f = fixture(OPERATOR_CONFIG)
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      openApp: () => writeFileSync(f.startedMarkerPath, "777 4242\n"),
    }),
  )
  writeFileSync(f.configPath, `${readFileSync(f.configPath, "utf8")}font-size = 14\n`)
  const outcome = launch.restore()
  expect(outcome).toBe("line-removed")
  expect(readFileSync(f.configPath, "utf8")).toBe(`${OPERATOR_CONFIG}font-size = 14\n`)
})

test("a key this launcher wrote in an earlier run is recognised, removed, and reported", async () => {
  const f = fixture(null)
  const staleCommand = join(f.dir, "old-command.sh")
  writeFileSync(
    staleCommand,
    cmuxCommandFile({
      runId: "run-old",
      startedMarkerPath: join(f.dir, "old-started.txt"),
      payloadPath: f.payloadPath,
    }),
  )
  writeFileSync(f.configPath, `${OPERATOR_CONFIG}initial-command = /bin/bash '${staleCommand}'\n`)
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      openApp: () => writeFileSync(f.startedMarkerPath, "777 4242\n"),
    }),
  )
  expect(launch.removedStaleKey).toBe(true)
  expect(readFileSync(f.configPath, "utf8")).toContain(`initial-command = /bin/bash '${f.commandPath}'`)
  expect(readFileSync(f.configPath, "utf8")).not.toContain("old-command")
  launch.restore()
  expect(readFileSync(f.configPath, "utf8")).toBe(OPERATOR_CONFIG)
})

test("a key this launcher did not write refuses by name and changes nothing", async () => {
  const f = fixture(`${OPERATOR_CONFIG}initial-command = /bin/zsh -l\n`)
  await expect(launchCmuxInitialCommand(baseOpts(f), deps({}))).rejects.toThrow("cmux-initial-command-foreign")
  expect(readFileSync(f.configPath, "utf8")).toBe(`${OPERATOR_CONFIG}initial-command = /bin/zsh -l\n`)
  expect(existsSync(f.commandPath)).toBe(false)
})

test("no started marker within the bound refuses not-run and restores the config", async () => {
  const f = fixture(OPERATOR_CONFIG)
  await expect(launchCmuxInitialCommand(baseOpts(f), deps({}))).rejects.toThrow("cmux-initial-command-not-run")
  expect(readFileSync(f.configPath, "utf8")).toBe(OPERATOR_CONFIG)
})

test("a started pid whose parents never reach the cmux process refuses and closes nothing", async () => {
  const f = fixture(OPERATOR_CONFIG)
  await expect(
    launchCmuxInitialCommand(
      baseOpts(f),
      deps({
        openApp: () => writeFileSync(f.startedMarkerPath, "777 999\n"),
        parentChain: () => [999, 1],
        executableOf: () => "/bin/zsh",
      }),
    ),
  ).rejects.toThrow("cmux-initial-command-parent-mismatch")
  expect(readFileSync(f.configPath, "utf8")).toBe(OPERATOR_CONFIG)
})

test("#38933: the open carries this run's marker, and a running cmux or a malformed run id refuses before any open", async () => {
  const f = fixture(OPERATOR_CONFIG)
  const opened: (readonly string[])[] = []
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      openApp: (_bundle, marker) => {
        opened.push(marker)
        writeFileSync(f.startedMarkerPath, "777 4242\n")
      },
    }),
  )
  expect(opened).toEqual([[`TERMINFO_TERM_FEATURES_LAUNCH=${RUN_ID}`, `TERMINFO_RUN_ID=${RUN_ID}`]])
  launch.restore()

  const running = fixture(OPERATOR_CONFIG)
  let openedRunning = false
  await expect(
    launchCmuxInitialCommand(baseOpts(running), deps({ isRunning: () => true, openApp: () => (openedRunning = true) })),
  ).rejects.toThrow("cmux is running immediately before open")
  expect(openedRunning).toBe(false)
  // The refusal restores the operator's config: our line never outlives a launch that did not happen.
  expect(readFileSync(running.configPath, "utf8")).toBe(OPERATOR_CONFIG)

  // A malformed id and an empty one (the hosted step passes `?? ""` when TERMINFO_LAUNCH_RUN_ID is unset) both refuse
  // before any open, any config write or any command file.
  for (const runId of ["workflow-123", ""]) {
    const malformed = fixture(OPERATOR_CONFIG)
    let openedMalformed = false
    await expect(
      launchCmuxInitialCommand({ ...baseOpts(malformed), runId }, deps({ openApp: () => (openedMalformed = true) })),
    ).rejects.toThrow("cmux clean-launch marker: no receipt run id")
    expect(openedMalformed, JSON.stringify(runId)).toBe(false)
    expect(readFileSync(malformed.configPath, "utf8")).toBe(OPERATOR_CONFIG)
    expect(existsSync(malformed.commandPath)).toBe(false)
  }
})

test("a key whose command file is gone is refused by name and left in place, whatever its file name (34302 finding 2, @cto 7a21b97a)", async () => {
  const f = fixture(null)
  const goneRun = join(f.dir, "runs", "gone-run")
  mkdirSync(goneRun, { recursive: true })
  const goneCommand = join(goneRun, "cmux-command.sh")
  const config = `${OPERATOR_CONFIG}initial-command = /bin/bash '${goneCommand}'\n`
  writeFileSync(f.configPath, config)
  rmSync(goneRun, { recursive: true })
  await expect(launchCmuxInitialCommand(baseOpts(f), deps({}))).rejects.toThrow("cmux-initial-command-unproven")
  expect(readFileSync(f.configPath, "utf8")).toBe(config)
  expect(existsSync(f.commandPath)).toBe(false)
})

test("a key whose command file exists but cannot be read refuses by name and changes nothing (34302 finding 2)", async () => {
  const f = fixture(null)
  const locked = join(f.dir, "locked-command.sh")
  writeFileSync(locked, "# terminfo-cmux-initial-command run-locked\n")
  chmodSync(locked, 0o000)
  const config = `${OPERATOR_CONFIG}initial-command = /bin/bash '${locked}'\n`
  writeFileSync(f.configPath, config)
  try {
    await expect(launchCmuxInitialCommand(baseOpts(f), deps({}))).rejects.toThrow("cmux-initial-command-unreadable")
    expect(readFileSync(f.configPath, "utf8")).toBe(config)
    expect(existsSync(f.commandPath)).toBe(false)
  } finally {
    chmodSync(locked, 0o600)
  }
})

test("restore removes a config the run created, leaving no file behind (34302 finding 3)", async () => {
  const f = fixture(null)
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      openApp: () => writeFileSync(f.startedMarkerPath, "777 4242\n"),
    }),
  )
  expect(readFileSync(f.configPath, "utf8")).toBe(`initial-command = /bin/bash '${f.commandPath}'\n`)
  expect(launch.restore()).toBe("removed")
  expect(existsSync(f.configPath)).toBe(false)
})

// #35161 (@cto 58097869): the owner is resolved from what the launch proves, so the launch must hand back the
// cmux pid its parent-chain walk reached and the second of its not-running preflight, and must open only once the
// clock is past that second (whole-second lstart then orders the new cmux strictly after the preflight).
test("#35161: the launch returns the chain's cmux pid and its preflight second, and opens only past that second", async () => {
  const f = fixture(OPERATOR_CONFIG)
  const events: string[] = []
  let clock = 1_794_489_720_400
  const launch = await launchCmuxInitialCommand(
    baseOpts(f),
    deps({
      now: () => clock,
      isRunning: () => {
        events.push(`preflight at ${clock}`)
        return false
      },
      sleep: async (ms) => {
        if (events.length === 1) events.push(`wait ${ms}`)
        clock += ms
      },
      openApp: () => {
        events.push(`open at ${clock}`)
        writeFileSync(f.startedMarkerPath, "777 4242\n")
      },
      parentChain: () => [900, 1],
      executableOf: (pid) => (pid === 900 ? "/Applications/cmux.app/Contents/MacOS/cmux" : "/usr/bin/login"),
    }),
  )
  expect(events).toEqual(["preflight at 1794489720400", "wait 600", "open at 1794489721000"])
  expect(launch.preflightAtEpochSeconds).toBe(1_794_489_720)
  expect(launch.cmuxPid).toBe(900)
  expect(launch.startedPid).toBe(777)
  launch.restore()
})
