import type { AppSemanticReading } from "@terminfo/probe-defs"

const effects = {
  "extensions.osc7-cwd": "cwd",
  "extensions.osc133-a": "position",
  "extensions.osc133-b": "position",
  "extensions.osc133-c": "phase",
  "extensions.osc133-d": "exit",
  "extensions.osc133-p": "position",
  "extensions.semantic-prompts": "cycle",
  "extensions.osc633-a": "position",
  "extensions.osc633-b": "position",
  "extensions.osc633-c": "phase",
  "extensions.osc633-d": "exit",
  "extensions.osc633-e": "command",
  "extensions.osc633-p": "cwd",
  "extensions.osc-633-vscode": "cycle",
} as const

/**
 * Keep both readings in the existing state format. The reader projects only the effect in question:
 * a position includes the column, a cycle includes prompt, execution and exit status. Each sample
 * retains its own inert command and a working mark or native action that moves the same display.
 * Neither a failed experiment nor the absence of such an action can establish Untestable here.
 */
export function shellMarkReading(input: {
  featureId: string
  effect: (typeof effects)[keyof typeof effects] | "command-phase"
  control: "mark" | "display"
  settings: "default" | { required: string }
  history: { before: string; after: string }
  samples: readonly [AppSemanticReading, AppSemanticReading]
  note?: string
}): AppSemanticReading {
  const { featureId, effect, control, settings, history, samples, note } = input
  const open = (reason: string): AppSemanticReading => ({ status: "unavailable", reason, detail: input })
  if (settings !== "default") return open(`This effect needs a setting changed: ${settings.required}`)
  // D can also show by what the text after it counts as. That proves D, and its absence says nothing about D's exit code.
  const endsInput = /^extensions\.osc[16]33-d$/.test(featureId) && effect === "phase"
  // B can show the same way: the text after it counts as input. Its column needs a reading of its own.
  const startsInput = /^extensions\.osc[16]33-b$/.test(featureId) && effect === "phase"
  // #34529 Piece 43 Step 4 (@cpo/term): Zellij tracks command_state.phase (Running -> AtPrompt for A/P, AtPrompt -> Typing for B).
  const commandPhase =
    (featureId === "extensions.osc133-a" ||
      featureId === "extensions.osc133-b" ||
      featureId === "extensions.osc133-p" ||
      featureId === "extensions.osc633-a" ||
      featureId === "extensions.osc633-b") &&
    effect === "command-phase"
  if (effects[featureId as keyof typeof effects] !== effect && !endsInput && !startsInput && !commandPhase)
    return open("The reader did not measure this mark's effect")
  if (!history.before || history.before !== history.after) return open("Earlier history was not preserved")
  if (control !== "mark" && control !== "display") return open("No working control on the same display")
  const [a, b] = samples
  if (a.status !== "measured") return { ...a, detail: input }
  if (b.status !== "measured") return { ...b, detail: input }
  if (a.reader !== "state" || b.reader !== "state") return open("A report did not show the state of the mark")
  for (const sample of [a, b]) {
    const { unknown, handled, target } = sample
    if (unknown.before !== unknown.after) return open("The made-up command changed the reading")
    if (handled.before === handled.expected || handled.after !== handled.expected) {
      return open("The working control did not produce the expected change")
    }
    if (!target.expected || target.before === target.expected) return open("The target was not a distinct new value")
    // OSC 633 D is compared with OSC 133 D as its control, so its missing effect is about this effect alone.
    if (featureId === "extensions.osc133-d" && endsInput && target.after !== target.expected)
      return open("The text after D did not count as output, which says nothing about its exit code")
    if (featureId === "extensions.osc133-b" && startsInput && target.after !== target.expected)
      return open("The text after B did not count as input, which says nothing about its column")
  }
  if (!a.runId || a.runId !== b.runId) return open("The two readings did not come from one run")
  if (commandPhase) {
    const cmdA = (a.detail as { command?: unknown } | undefined)?.command
    const cmdB = (b.detail as { command?: unknown } | undefined)?.command
    if (typeof cmdA !== "string" || typeof cmdB !== "string" || !cmdA || cmdA === cmdB) {
      return open("The two command-phase trials did not use distinct commands")
    }
  } else if (a.target.expected === b.target.expected) {
    return open("The two positions or values were the same")
  }
  // The existing grader compares the pairs as a whole. Mixed results match neither pair.
  const pair = (first: string, second: string) => JSON.stringify([first, second])
  const both = (key: "unknown" | "handled" | "target") => ({
    before: pair(a[key].before, b[key].before),
    after: pair(a[key].after, b[key].after),
  })
  return {
    status: "measured",
    reader: "state",
    runId: a.runId,
    unknown: both("unknown"),
    handled: { ...both("handled"), expected: pair(a.handled.expected, b.handled.expected) },
    target: { ...both("target"), expected: pair(a.target.expected, b.target.expected) },
    ...(note !== undefined && { note }),
    detail: input,
  }
}

/**
 * Several marks judged as one set, each read in this run. "each works": the whole cycle, Supported only when every mark
 * showed its effect. "none works": a set that lacks all of these parts is Unsupported. Any other mixture stays open.
 */
export async function shellMarkSet(
  runId: string,
  marks: readonly string[],
  want: "each works" | "none works",
  read: (mark: string) => Promise<AppSemanticReading>,
): Promise<AppSemanticReading> {
  const readings: Extract<AppSemanticReading, { reader: "state" }>[] = []
  for (const mark of marks) {
    const reading = await read(mark)
    if (reading.status !== "measured") return reading
    const works = reading.reader === "state" && reading.target.after === reading.target.expected
    if (reading.reader !== "state" || works !== (want === "each works")) {
      const why = works ? "showed its effect" : "showed no effect"
      return { status: "unavailable", reason: `The cycle stays open: mark ${mark} ${why}`, detail: reading }
    }
    readings.push(reading)
  }
  const all = <Key extends "unknown" | "handled" | "target">(key: Key, side: keyof (typeof readings)[number][Key]) =>
    JSON.stringify(readings.map((reading) => reading[key][side]))
  return {
    status: "measured",
    reader: "state",
    runId,
    unknown: { before: all("unknown", "before"), after: all("unknown", "after") },
    handled: { before: all("handled", "before"), after: all("handled", "after"), expected: all("handled", "expected") },
    target: { before: all("target", "before"), after: all("target", "after"), expected: all("target", "expected") },
    detail: { marks, readings: readings.map(({ detail }) => detail) },
  }
}
