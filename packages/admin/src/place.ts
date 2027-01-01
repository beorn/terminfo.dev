/** `terminfo place`: place retained runs that collection kept, with an exact-count downgrade override (#37245). */
import { resolve } from "node:path"
import {
  assertAuthoringBranch,
  placeCheckedRuns,
  refusalLine,
  stagePlacement,
  type AcceptDowngrades,
} from "../placement-checks.ts"
import { getTrustedSuiteReceipt } from "../../terminfo.dev/src/serve.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

/** `<count>` for the only run, `<run>=<count>` for one of several. */
function acceptedDowngrades(values: readonly string[], sources: readonly string[], reason: string) {
  const accept = new Map<string, AcceptDowngrades>()
  for (const value of values) {
    const at = value.lastIndexOf("=")
    const source = at !== -1 ? resolve(value.slice(0, at)) : sources.length === 1 ? sources[0]! : undefined
    if (source === undefined) {
      throw new Error(`--accept-downgrades ${value}: with several runs, say which: <run>=<count>`)
    }
    if (!sources.includes(source)) throw new Error(`--accept-downgrades ${value}: ${source} is not one of the runs`)
    if (accept.has(source)) throw new Error(`--accept-downgrades names ${source} twice`)
    const count = value.slice(at + 1)
    if (!/^(0|[1-9]\d*)$/.test(count)) throw new Error(`--accept-downgrades takes a whole number, not ${count}`)
    accept.set(source, { count: Number(count), reason })
  }
  return accept
}

export async function handlePlace(
  runs: readonly string[],
  opts: { acceptDowngrades?: string[]; reason?: string; skipRefused?: boolean },
): Promise<void> {
  if (opts.reason !== undefined && opts.acceptDowngrades === undefined) {
    throw new Error("--reason is the reason for --accept-downgrades; give the count too")
  }
  const sources = [...new Set(runs.map((run) => resolve(run)))]
  const accept = acceptedDowngrades(opts.acceptDowngrades ?? [], sources, opts.reason ?? "")
  assertAuthoringBranch(REPO_ROOT)
  const { placements, refused } = await placeCheckedRuns(
    sources,
    (await getTrustedSuiteReceipt()).manifest,
    undefined,
    {
      accept,
      skipRefused: opts.skipRefused,
    },
  )
  for (const { prepared, report } of placements) {
    if (sources.length > 1) {
      console.log(`  ${prepared.source}: placed, ${report.downgrades.length} accepted downgrade(s)`)
    }
    if (report.flips.length > 0) {
      console.log(`  ${report.flips.length} decided value(s) change (listed in the commit message, not refused)`)
    }
  }
  for (const one of refused) console.error(`  REFUSED, not placed: ${refusalLine(one)}`)
  const { command, staged } = stagePlacement(REPO_ROOT, ...placements)
  console.log(`  Staged ${staged} path(s); commit with: ${command}  (no pathspec)`)
}
