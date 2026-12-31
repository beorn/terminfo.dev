/**
 * Titles and icon names a multiplexer passes on, read from the log of the Kitty around it (#34529).
 *
 * This is a reading of its own, never a fallback: the multiplexer's own title query is not asked for these rows. Which
 * rows a multiplexer takes is declared in the collector; every other run keeps the row's own callback.
 *
 * Every step carries its own name, so each title line in the log belongs to one step. A pause follows each step, because
 * a multiplexer that redraws once for several titles shows only the last one. The printed text and one last title close
 * the reading: a No needs both, since they show that the log reaches past the command and that titles still came through.
 */
import { parserStateResult } from "./helpers.ts"
import {
  MUX_OUTER_NO_READER,
  MUX_OUTER_NO_RECORD,
  muxPrintedControlWrite,
  muxTitleControlNonce,
} from "./mux-outer-rows.ts"
import type { OuterCommandRead, ProbeCallbackResult, ProbeDefinition, TermProbeSource } from "./types.ts"

export const MUX_TITLE_STEPS = ["first", "made", "second", "last"] as const
export type MuxTitleStep = (typeof MUX_TITLE_STEPS)[number]

/** The name one step gives the title or the icon. */
export const muxTitleStepName = (step: MuxTitleStep, nonce: string): string => `tdv-${step}-${nonce}`

const STEP_PAUSE_MS = 300

export type MuxTitleRow = {
  /** The criterion branch the multiplexer arm returns. */
  branch: string
  /** The command's name in reason text. */
  label: string
  /** What the row asks: which names a command sets, whether a title arrives, or whether a pop brings the first back. */
  asks: "title-and-icon" | "icon" | "title" | "restore"
  /** The writes between the start and the closing text, in order. */
  writes(name: (step: MuxTitleStep) => string): readonly string[]
}

const setTitle = (name: string) => `\u001b]2;${name}\u001b\\`
/** No terminal knows this command. A title of its name would mean that any command changes the title. */
const madeUp = (name: string) => `\u001b]7654;${name}\u0007`

const naming = (code: 0 | 1 | 2): MuxTitleRow["writes"] => {
  return (name) => [setTitle(name("first")), madeUp(name("made")), `\u001b]${code};${name("second")}\u0007`]
}
const pushAndPop: MuxTitleRow["writes"] = (name) => [
  setTitle(name("first")),
  "\u001b[22;0t",
  setTitle(name("second")),
  "\u001b[23;0t",
]

export const MUX_TITLE_ROWS: Readonly<Record<string, MuxTitleRow>> = {
  "extensions.osc0-icon-title": {
    branch: "osc0-mux-outer-title",
    label: "OSC 0",
    asks: "title-and-icon",
    writes: naming(0),
  },
  "extensions.osc1-icon": { branch: "osc1-mux-outer-title", label: "OSC 1", asks: "icon", writes: naming(1) },
  "extensions.osc2-title": { branch: "osc2-mux-outer-title", label: "OSC 2", asks: "title", writes: naming(2) },
  "device.xtwinops-22": {
    branch: "title-push-mux-outer-title",
    label: "title push and pop",
    asks: "restore",
    writes: pushAndPop,
  },
  "device.xtwinops-23": {
    branch: "title-pop-mux-outer-title",
    label: "title push and pop",
    asks: "restore",
    writes: pushAndPop,
  },
}

/** What the outer log shows, by step. */
export type MuxTitleFindings = {
  /** The title set first arrived, before the second one. */
  first: boolean
  /** The made-up command's name arrived as a title or an icon name. */
  made: boolean
  /** The second name arrived as the window title. */
  title: boolean
  /** The second name arrived as the icon name. */
  icon: boolean
  /** The first title arrived again after the second one was done, and before the last. */
  restored: boolean
  /** Another title or a title-stack command arrived there. */
  other: boolean
  /** The text printed after all steps arrived, and the last title too. */
  closed: boolean
}

const FINDINGS = ["first", "made", "title", "icon", "restored", "other", "closed"] as const

function titleFindings(read: Extract<OuterCommandRead, { status: "measured" }>): MuxTitleFindings | undefined {
  const found = read.findings
  return found !== undefined && FINDINGS.every((key) => typeof found[key] === "boolean")
    ? (found as MuxTitleFindings)
    : undefined
}

type Verdict = { pass: boolean; expected: string; reason: string } | { open: string }

function titleVerdict(row: MuxTitleRow, seen: MuxTitleFindings, bySetting: string): Verdict {
  const no = (expected: string, reason: string): Verdict =>
    seen.closed
      ? { pass: false, expected, reason: `Unsupported: ${reason}${bySetting}` }
      : { open: `Open: the text and the title sent after ${row.label} didn't both arrive, so a gap says nothing.` }
  const yes = (expected: string, reason: string): Verdict => ({
    pass: true,
    expected,
    reason: `Supported: ${reason}${bySetting}`,
  })
  if (!seen.first) return { open: `Open: the title set before ${row.label} didn't arrive at the outer terminal.` }
  switch (row.asks) {
    case "title-and-icon": {
      const expected = "OSC 0 reaches the outer terminal as the window title and as the icon name"
      if (seen.title && seen.icon) return yes(expected, "the multiplexer passes on the title and the icon name.")
      if (seen.title) return no(expected, "the multiplexer passes the title on, but not the icon name.")
      return { open: "Open: the title OSC 0 sets didn't arrive at the outer terminal." }
    }
    case "icon": {
      const expected = "OSC 1 reaches the outer terminal as the icon name and leaves the window title alone"
      // A title of the second name is seen, not missing, so this No needs no closing text.
      if (seen.title) {
        return {
          pass: false,
          expected,
          reason: `Unsupported: the command changes the window title instead.${bySetting}`,
        }
      }
      if (seen.icon) return yes(expected, "the multiplexer passes the icon name on and leaves the title alone.")
      return no(expected, "the multiplexer doesn't pass the icon name on.")
    }
    case "title":
      return seen.title
        ? yes(
            "OSC 2 reaches the outer terminal as the window title",
            "the multiplexer passes the title on to the terminal around it.",
          )
        : { open: "Open: the title OSC 2 sets didn't arrive at the outer terminal." }
    case "restore": {
      const expected = "the first title reaches the outer terminal again after the pop"
      if (!seen.title) return { open: "Open: the title set after the push didn't arrive at the outer terminal." }
      if (seen.restored) return yes(expected, "the multiplexer brings the first title back after the pop.")
      if (seen.other) {
        return { open: "Open: another title or a title command arrived after the pop, but not the first title." }
      }
      return no(expected, "the multiplexer doesn't bring the first title back after the pop.")
    }
  }
}

/** Grades one title row from the outer terminal's log alone. */
export function muxTitleRowGrade(row: MuxTitleRow) {
  return (read: OuterCommandRead): ProbeCallbackResult => {
    const state = { readFrom: "the outer terminal's log", outerCommands: read }
    const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
      pass: false,
      response: JSON.stringify(state),
      criterionBranch: row.branch,
      tests: [{ id: "outer-command-record", status, reason }],
    })
    if (read.status !== "measured") {
      return read.noReader
        ? open("probe-todo", MUX_OUTER_NO_READER)
        : open("probe-invalid", `${MUX_OUTER_NO_RECORD} ${read.reason}`)
    }
    const seen = titleFindings(read)
    if (seen === undefined) return open("probe-invalid", `${MUX_OUTER_NO_RECORD} The reading has no title findings.`)
    if (seen.made) return open("probe-invalid", "A made-up command set a title too, so a title proves nothing.")
    const bySetting =
      read.passedOn === "title-by-setting" ? " This multiplexer shows titles because a setting asks for it." : ""
    const verdict = titleVerdict(row, seen, bySetting)
    if ("open" in verdict) return open("probe-todo", verdict.open)
    return {
      ...parserStateResult(verdict.pass, verdict.expected, state, verdict.reason),
      criterionBranch: row.branch,
    }
  }
}

/** The arm for one title row; only a run whose collector reads the outer log takes it. */
export function withMuxTitleRows(definition: ProbeDefinition): ProbeDefinition {
  const row = MUX_TITLE_ROWS[definition.id]
  const term = definition.term
  if (row === undefined || typeof term !== "function") return definition
  return {
    ...definition,
    term: async (ctx: TermProbeSource) => {
      if (ctx.outerCommandLog !== true) return term(ctx)
      const nonce = muxTitleControlNonce(ctx)
      const name = (step: MuxTitleStep) => muxTitleStepName(step, nonce)
      for (const write of [...row.writes(name), muxPrintedControlWrite(nonce), setTitle(name("last"))]) {
        ctx.write(write)
        await new Promise<void>((resolve) => {
          setTimeout(resolve, STEP_PAUSE_MS)
        })
      }
      return {
        pass: false,
        criterionBranch: row.branch,
        tests: [
          {
            id: "outer-command-record",
            status: "probe-todo",
            reason: `Waiting for the outer terminal's log for ${row.label}.`,
          },
        ],
      }
    },
    outerCommands: { branch: row.branch, grade: muxTitleRowGrade(row) },
  }
}
