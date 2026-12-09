import {
  aggregateCurrentResults,
  currentCoverageSentence,
  currentSupportedShare,
} from "../../../docs/data/release-scope.ts"
/**
 * Server probe mechanism — daemon mode for real terminal probing.
 *
 * --start: run a daemon in the current terminal (accepts HTTP probe requests)
 * --all:   probe all running daemons
 * <name>:  probe a specific daemon
 * bare:    list running daemons
 */

import { readRetainedDaemonProbeResponse, requestDaemonProbe } from "../../terminfo.dev/src/daemon-client.ts"
import { shadowCollectedRun, writeCollectedRun } from "./collected-run.ts"

export async function handleServer(
  daemon: string | undefined,
  opts: { start?: boolean; port?: number; all?: boolean },
): Promise<void> {
  if (opts.start) {
    // Start daemon in this terminal
    const { startDaemon } = await import("../../terminfo.dev/src/serve.ts")
    startDaemon(opts.port ?? 0)
    return
  }

  // Import daemon listing
  const { listDaemons } = await import("../../terminfo.dev/src/serve.ts")
  const daemons = listDaemons()

  if (!opts.all && !daemon) {
    // Bare: list running daemons
    if (daemons.length === 0) {
      console.log("\nNo daemons running.\n")
      console.log("Start one: terminfo probe server --start")
      return
    }

    console.log(`\n${daemons.length} daemon(s) running:\n`)
    for (const d of daemons) {
      const label = `${d.terminal}${d.terminalVersion ? ` ${d.terminalVersion}` : ""}`
      console.log(`  ${label.padEnd(25)} port ${d.port}  (pid ${d.pid})`)
    }
    console.log("\nProbe all: terminfo probe server --all")
    return
  }

  // Filter daemons if a specific name was given
  let targets = daemons
  if (daemon) {
    targets = daemons.filter(
      (d) =>
        d.terminal.toLowerCase() === daemon.toLowerCase() || d.terminal.toLowerCase().includes(daemon.toLowerCase()),
    )
    if (targets.length === 0) {
      const running =
        daemons.length > 0
          ? `Running: ${daemons.map((d) => d.terminal).join(", ")}`
          : "No daemons running. Start one: terminfo probe server --start"
      throw new Error(`No daemon found matching "${daemon}". ${running}`)
    }
  }

  if (targets.length === 0) {
    console.log("No daemons found.")
    console.log("Start a daemon in each terminal: terminfo probe server --start")
    return
  }

  console.log(`terminfo.dev — testing ${targets.length} terminal(s)\n`)
  const failures: string[] = []
  let saved = 0

  for (const d of targets) {
    const label = `${d.terminal}${d.terminalVersion ? ` ${d.terminalVersion}` : ""}`

    try {
      const res = await requestDaemonProbe(d)
      const retained = await readRetainedDaemonProbeResponse(res)
      console.log(`  Retained private HTTP response ${retained.path}; SHA256 ${retained.sha256}`)
      if (retained.kind === "empty-selection") throw new Error("Empty selection where a capture was required")
      const data = retained.run
      const catalogIds = data.results.map((result) => result.featureId)
      const aggregate = aggregateCurrentResults(data.results, catalogIds)
      console.log(
        `  ${label.padEnd(25)} ${currentSupportedShare(aggregate)} · ${currentCoverageSentence(aggregate, catalogIds)} (identity unverified)`,
      )

      const { verifyTerminalIdentity } = await import("../../terminfo.dev/src/identity-guard.ts")
      const identityCheck = verifyTerminalIdentity(data.subject.id, data.rawReplies)
      const run = {
        ...data,
        rawReplies: { ...data.rawReplies, "collector.identityCheck": JSON.stringify(identityCheck) },
      }
      const { retained: retainedRun } = await writeCollectedRun(run, retained.path)
      saved++
      // #30932 S2: from the saved private run; it never changes what was saved or counted.
      await shadowCollectedRun(retainedRun)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      failures.push(`${label}: ${msg}`)
      if (msg.includes("ECONNREFUSED")) {
        console.error(`  ${label.padEnd(25)} not running (stale daemon file)`)
      } else {
        console.error(`  ${label.padEnd(25)} ${msg}`)
      }
    }
  }

  if (saved > 0) console.log(`\n${saved} result(s) written to content/probes-apps/`)
  if (failures.length > 0) throw new Error(`Daemon collection failed: ${failures.join("; ")}`)
}
