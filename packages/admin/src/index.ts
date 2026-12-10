#!/usr/bin/env bun
/**
 * terminfo CLI — unified terminal feature testing.
 *
 * Four probe mechanisms:
 *   termless   Headless library probes via Termless backends (Vitest)
 *   server     Probe running daemons (HTTP servers in real terminals)
 *   app        Launch and probe macOS terminal apps (AppleScript)
 *   here       Probe this terminal inline (raw TTY I/O)
 *
 * @example
 * ```bash
 * terminfo                          # show help
 * terminfo probe                    # list probe mechanisms
 * terminfo probe termless --all     # run all headless probes
 * terminfo probe server --start     # start daemon in this terminal
 * terminfo probe app --all          # probe all installed terminals
 * terminfo probe here               # probe this terminal inline
 * terminfo report                   # show saved results
 * terminfo submit                   # probe + upload to terminfo.dev
 * terminfo status                   # config, cache, backends
 * terminfo detect                   # what terminal am I in?
 * ```
 */

import { Command, json } from "@silvery/commander"
import { collectorIds } from "@terminfo/probe-defs"
import { ensureSourceSuiteEnvironment } from "../versions.ts"

const program = new Command()
  .name("terminfo")
  .description("Terminal feature testing for terminfo.dev")
  .showHelpAfterError()

program.addHelpSection("Examples:", [
  ["$ terminfo probe termless --all", "Run all headless probes"],
  ["$ terminfo probe server --start", "Start daemon in this terminal"],
  ["$ terminfo probe app --all", "Probe all installed terminals"],
  ["$ terminfo probe here", "Probe this terminal inline"],
  ["$ terminfo report", "Show saved results"],
  ["$ terminfo submit", "Probe + upload to terminfo.dev"],
  ["$ terminfo status", "Config, cache, backends"],
  ["$ terminfo detect", "What terminal am I in?"],
])

// ── probe ──

const probe = program.command("probe").description("Run terminal probes (termless, server, app, mux, here)")

probe.addHelpSection("Examples:", [
  ["$ terminfo probe termless --all", "Probe all headless backends"],
  ["$ terminfo probe termless xtermjs", "Probe specific backend"],
  ["$ terminfo probe server --start", "Start daemon in this terminal"],
  ["$ terminfo probe server --all", "Probe all running daemons"],
  ["$ terminfo probe app ghostty", "Probe specific terminal app"],
  ["$ terminfo probe mux tmux", "Probe through tmux"],
  ["$ terminfo probe here", "Probe this terminal inline"],
])

// ── probe termless ──

probe
  .command("termless")
  .description("Headless library probes via Termless backends")
  .argument("[selectors...]", "Backend selectors to probe")
  .option("--all", "Probe all backends")
  .option("--probe-ids <json>", "Exact probe IDs as a JSON array; [] executes none", json)
  .option("-f, --force", "Re-run even if cached")
  .option(
    "--runs <dir>",
    "Hourly re-measure: skip when the latest run is complete and measured this revision, suite and both library pins, else measure every engine into a new run (needs --all, --keep and KITTY_BINARY; exit 4 when an engine refused)",
  )
  .option("--keep <n>", "With --runs: complete runs to keep, newest first", (value: string) => Number(value))
  .actionMerged(
    async (opts: {
      selectors: string[]
      all?: boolean
      force?: boolean
      probeIds?: unknown
      runs?: string
      keep?: number
    }) => {
      const { runTermlessProbes } = await import("./termless.ts")
      const probeIds = opts.probeIds === undefined ? undefined : collectorIds(opts.probeIds, "--probe-ids")
      if (opts.runs !== undefined && !opts.all) throw new Error("--runs needs --all")
      await runTermlessProbes(opts.all ? [] : opts.selectors, { ...opts, probeIds })
    },
  )

// ── probe server ──

probe
  .command("server")
  .description("Probe running daemon servers")
  .argument("[daemon]", "Daemon name to probe")
  .option("--start", "Start daemon in this terminal")
  .option("-p, --port <port>", "Port for --start", parseInt)
  .option("--all", "Probe all running daemons")
  .actionMerged(async (opts: { daemon?: string; start?: boolean; port?: number; all?: boolean }) => {
    ensureSourceSuiteEnvironment()
    const { handleServer } = await import("./server.ts")
    await handleServer(opts.daemon, opts)
  })

// ── probe witness ──

probe
  .command("witness")
  .description("Run the read-only loopback witness responder inside Terminal.app witness window B (#34080)")
  .option("--run-id <id>", "Launch run id (32 lowercase hex characters)")
  .option("--registration <path>", "Absolute path to write the witness registration JSON")
  .actionMerged(async (opts: { runId?: string; registration?: string }) => {
    if (!opts.runId || !opts.registration) {
      throw new Error("probe witness requires both --run-id and --registration")
    }
    const { execFileSync } = await import("node:child_process")
    const { startWitnessResponder } = await import("../../terminfo.dev/src/witness-window.ts")
    const ttyPath = String(
      execFileSync("/usr/bin/tty", [], { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"], timeout: 5_000 }),
    ).trim()
    const responder = await startWitnessResponder({
      runId: opts.runId,
      registrationPath: opts.registration,
      ttyPath,
    })
    await responder.closed
  })

// ── probe app ──

probe
  .command("app")
  .description("Launch and probe macOS terminal apps")
  .argument("[terminal]", "Terminal app to probe")
  .option("--all", "Probe all installed terminals")
  .option("--hand-read", "Launch one owned WezTerm, read its pane once, and close without probing")
  .option("-f, --force", "Re-run even if cached")
  .option("--output <directory>", "Retain the collected run and original HTTP response privately")
  .option("--probe-ids <json>", "Exact probe IDs as a JSON array; [] executes none", json)
  .option("--run-id <id>", "Carry this run identity instead of minting one; 32 lowercase hex characters (#34018)")
  .actionMerged(
    async (opts: {
      terminal?: string
      all?: boolean
      force?: boolean
      output?: string
      probeIds?: unknown
      runId?: string
      handRead?: boolean
    }) => {
      ensureSourceSuiteEnvironment()
      const { handleApp } = await import("./app.ts")
      const probeIds = opts.probeIds === undefined ? undefined : collectorIds(opts.probeIds, "--probe-ids")
      await handleApp(opts.terminal, { ...opts, probeIds })
    },
  )

// ── probe mux ──

probe
  .command("mux")
  .description("Probe through terminal multiplexers (tmux, screen)")
  .argument("[multiplexer]", "Multiplexer to probe (tmux, screen)")
  .option("--output <directory>", "Retain collected runs and original HTTP responses privately")
  .option("--all", "Probe through all installed multiplexers")
  .option("-f, --force", "Re-run even if cached")
  .actionMerged(async (opts: { multiplexer?: string; all?: boolean; force?: boolean; output?: string }) => {
    ensureSourceSuiteEnvironment()
    const { handleMux } = await import("./mux.ts")
    await handleMux(opts.multiplexer, opts)
  })

// ── probe here ──

probe
  .command("here")
  .description("Probe this terminal inline")
  .option("--json", "Output results as JSON")
  .action(async (opts: { json?: boolean }) => {
    const { handleHere } = await import("./here.ts")
    await handleHere(opts)
  })

// ── report ──

program
  .command("report")
  .description("Show saved probe results")
  .option(
    "--scoreboard <inputs...>",
    "Show context progress from explicit raw captures or collection pass files/directories",
    (value: string, previous: string[] = []) => [...previous, value],
  )
  .option(
    "--reassert <runs...>",
    "Replay saved runs offline against this checkout's suite and compare each row with its stored status; exits 2 on a refused or incomplete run, else 1 on a disagreement, else 0",
    (value: string, previous: string[] = []) => [...previous, value],
  )
  .option("--json", "With --reassert: one JSON document for every run on stdout")
  .action(async (opts: { scoreboard?: string[]; reassert?: string[]; json?: boolean }) => {
    const { handleReport } = await import("./report.ts")
    await handleReport(opts)
  })

// ── place ──

program
  .command("place")
  .description(
    "Place a retained collected run into this checkout's corpus, stage exactly what it wrote and print the commit command",
  )
  .argument("<run>", "The retained run JSON, with its artifacts/ directory beside it")
  .option(
    "--accept-downgrades <count>",
    "Place a run that turns this exact number of served decided cells undecided (the refusal prints the number)",
  )
  .option("--reason <text>", "Why the downgrades are accepted; recorded in the commit message")
  .action(async (run: string, opts: { acceptDowngrades?: string; reason?: string }) => {
    const { handlePlace } = await import("./place.ts")
    await handlePlace(run, opts)
  })

// ── submit ──

program
  .command("submit")
  .description("Probe and submit results to terminfo.dev")
  .option("--terminal-name <name>", "Override detected terminal name")
  .option("--terminal-version <version>", "Override detected terminal version")
  .action(async (opts: { terminalName?: string; terminalVersion?: string }) => {
    const { handleSubmit } = await import("./submit.ts")
    await handleSubmit(opts)
  })

// ── status ──

program
  .command("status")
  .description("Show config, cache, backends")
  .action(async () => {
    const { handleStatus } = await import("./status.ts")
    await handleStatus()
  })

// ── detect ──

program
  .command("detect")
  .description("Detect current terminal")
  .option("--json", "Output as JSON")
  .action(async (opts: { json?: boolean }) => {
    const { handleDetect } = await import("./detect.ts")
    await handleDetect(opts)
  })

await program.parseAsync()
