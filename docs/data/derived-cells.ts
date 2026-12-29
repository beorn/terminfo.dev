/**
 * Unsupported, derived (#33019, @cto 2300c1b4 / 1192f8b5 / 6588ac5f / ed184562): a child feature reads Unsupported
 * when its declared parent is DECIDED Unsupported, with its own direct witness, in the same context. The pairs are
 * data; the reader names no feature. Stored rows stay exactly as measured, and the parent is read live on every
 * projection, so a parent that is reopened or re-measured takes the child with it.
 */
import { READ_ALLOWED } from "./context-supplements.ts"
import type { SelectedContextCell } from "./selected-results.ts"

export interface DerivedPair {
  readonly child: string
  readonly parent: string
  /** The parent as a reader knows it, for the cell's sentence. */
  readonly parentName: string
  /** Why the child needs the parent, completing "because …". */
  readonly needs: string
}

/** Every declared pair. Any pair beyond these goes to @cto first (33019 condition 5). */
export const DERIVED_UNSUPPORTED: readonly DerivedPair[] = [
  {
    child: "extensions.kitty-graphics.display",
    parent: "extensions.kitty-graphics.transmit",
    parentName: "Kitty graphics transmit",
    needs: "an image must be transmitted before it can be displayed",
  },
  {
    child: "extensions.kitty-graphics.animation",
    parent: "extensions.kitty-graphics.transmit",
    parentName: "Kitty graphics transmit",
    needs: "an animation's frames are transmitted images",
  },
  {
    child: "extensions.kitty-graphics.unicode-placeholders",
    parent: "extensions.kitty-graphics.transmit",
    parentName: "Kitty graphics transmit",
    needs: "a placeholder shows a transmitted image",
  },
  {
    child: "extensions.osc117-reset-highlight-bg",
    parent: "extensions.osc17-highlight-bg",
    parentName: "highlight background colour (OSC 17)",
    needs: "there is no highlight background colour to reset",
  },
  {
    child: "extensions.osc119-reset-highlight-fg",
    parent: "extensions.osc19-highlight-fg",
    parentName: "highlight foreground colour (OSC 19)",
    needs: "there is no highlight foreground colour to reset",
  },
]

/** One cell a parts row reads, as a reader knows it. */
export interface DerivedPart {
  readonly feature: string
  readonly name: string
}

/** A part as its context selected it: its own run, status and recorded reason. */
export interface PartReading extends DerivedPart {
  readonly runId: string
  readonly status: string
  readonly reason: string | null
}

/** A parts row's verdict: the status, its words, and the parts that decide it (the first is the cited entry). */
export interface PartsGrade {
  readonly status: "supported" | "unsupported" | "untestable" | "probe-todo"
  readonly words: string
  readonly decidedBy: readonly number[]
}

/**
 * A cell graded only from other cells of the same context by its table (#38772, @cto 8cccf709), never by its own
 * probe. The pairs above are the one-part case: their part is the parent and their table is "refused by its own effect
 * witness entails Unsupported"; they keep their literal shape so their outputs stay byte-identical.
 */
export interface DerivedParts {
  readonly child: string
  readonly parts: readonly DerivedPart[]
  readonly grade: (
    parts: readonly PartReading[],
    kind: string,
    declaredDefault?: string,
    turnsOn?: string,
  ) => PartsGrade
  /** Per App id, the declared setting that turns a part on where it is off by default (ContextSupplement.turnsOn). */
  readonly turnsOn?: Readonly<Record<string, { readonly version: string; readonly setting: string }>>
}

export type DerivedRow = DerivedPair | DerivedParts

const DECIDED_PART = new Set(["supported", "unsupported", "untestable"])

/**
 * The setting a read row names when it read only under a non-default setting, from the fixed phrases our collectors
 * record: an app profile's "allow: <setting>", or a library's "read under harness-supplied <setting>". Anything else
 * reads as defaults.
 */
export function readSetting(reason: string | null): { setting: string; by: "app" | "embedder" } | null {
  if (!reason) return null
  const app = /(?:^|; )allow: ([^;]+)/.exec(reason)?.[1]
  if (app) return { setting: app.trim(), by: "app" }
  const embedder = /read under harness-supplied ([^;]+)/.exec(reason)?.[1]
  if (embedder) return { setting: embedder.trim(), by: "embedder" }
  return null
}

/** A launch command as somebody can paste it: an option value with spaces or quotes stays one argument in the shell. */
export function pasteableCommand(command: string): string {
  return command.replace(/ -o ([^']*[ "][^']*)$/, " -o '$1'")
}

/**
 * Why a read did not answer at defaults, from the cited default our collectors record beside it: "default deny" is a
 * read the app has and keeps off until a setting allows it; "default absent" is an app with no clipboard read at all.
 * Anything else names no default.
 */
export function readDefault(reason: string | null): "deny" | "absent" | null {
  const posture = /(?:^|; )default (deny|absent): /.exec(reason ?? "")?.[1]
  return posture === "deny" || posture === "absent" ? posture : null
}

/**
 * OSC 52's umbrella from its write and read rows (@cpo/term f281df2f, 5483ec82, 3ad6dc0e). An Unsupported half decides
 * first: a refused write, then a read refused at defaults. Then a half not decided leaves it To do, and an Untestable
 * half makes it Untestable. With both Supported it is Supported, on an app as on a library, so the head never
 * contradicts its halves; a read that needs a setting says so in the words. A read refused at defaults says why in
 * the words of its own cited default (#44175 row 11, @cpo/term 928f79a1): off by default, with the declared setting
 * that turns it on, or no clipboard read at all. The result stays Unsupported either way.
 */
export function gradeOsc52Clipboard(
  parts: readonly PartReading[],
  kind: string,
  declaredDefault?: string,
  turnsOn?: string,
): PartsGrade {
  const [write, read] = parts
  if (!write || !read) throw new Error("The OSC 52 umbrella reads exactly two parts: write, then read")
  // A library has no system clipboard: "copy works" there promised something only the app can do (#45888, Dec 28).
  const copies = kind === "lib" ? "the library hands the copied text to the app" : "copy works"
  // @cpo/term 3ad6dc0e: an Unsupported half decides first, either half; the umbrella cannot be Supported once it fails.
  if (write.status === "unsupported") {
    return { status: "unsupported", words: `copy does not work (${write.name})`, decidedBy: [0] }
  }
  if (read.status === "unsupported") {
    const cited = readDefault(read.reason)
    const refusal =
      cited === "absent"
        ? `this ${kind === "lib" ? "library" : "terminal"} has no clipboard read`
        : cited === "deny"
          ? "reading is off by default"
          : "reading gets no answer"
    const setting = cited === "deny" && turnsOn ? `. ${turnsOn} turns it on` : ""
    return {
      status: "unsupported",
      words:
        write.status === "supported"
          ? `${copies} (${write.name}); ${refusal}, see ${read.name}${setting}`
          : `${refusal} (${read.name})${setting}`,
      decidedBy: [1],
    }
  }
  const open = parts.filter((part) => !DECIDED_PART.has(part.status))
  if (open.length > 0) {
    return {
      status: "probe-todo",
      words: `needs both halves measured: ${open.map((part) => part.name).join(" and ")} ${open.length > 1 ? "are" : "is"} not decided`,
      decidedBy: [],
    }
  }
  const untestable = parts.find((part) => part.status === "untestable")
  if (untestable) {
    // The half's own card gives the reason, and the two steps name the halves.
    const words =
      write.status === "supported"
        ? `${copies} (${write.name}); reading is untestable here, see ${read.name}`
        : write.status === "untestable" && read.status === "untestable"
          ? "copying and reading are both untestable here"
          : `${untestable.name} is untestable here`
    return { status: "untestable", words, decidedBy: [parts.indexOf(untestable)] }
  }
  const setting = readSetting(read.reason)
  if (setting && kind === "lib") {
    return {
      status: "supported",
      words: `${copies}; a read gets it back with the app’s setting (${setting.setting})`,
      decidedBy: [0, 1],
    }
  }
  if (setting) {
    // Rule 12: the default sentence comes only from the run's declared defaults, in its own words; with no
    // declared default there is no default sentence. Kitty and Ghostty ask first; they are never "off by default".
    const how = /asks first/i.test(declaredDefault ?? "")
      ? "asks first by default"
      : /read off|off by default/i.test(declaredDefault ?? "")
        ? "is off until you allow it"
        : undefined
    return {
      status: "supported",
      words: `copy and paste-back both work; reading ${how ?? "needs a setting this run turned on"} (tested with ${pasteableCommand(setting.setting)})`,
      decidedBy: [0, 1],
    }
  }
  return {
    status: "supported",
    words:
      kind === "lib"
        ? `${copies} (${write.name}), and a read gets it back in this run (${read.name})`
        : `copy and paste-back both work at default settings (${write.name} and ${read.name})`,
    decidedBy: [0, 1],
  }
}

/** Every parts row. Any row beyond these goes to @cto first, as the pairs do. */
export const DERIVED_FROM_PARTS: readonly DerivedParts[] = [
  {
    child: "extensions.osc52-clipboard",
    parts: [
      { feature: "extensions.osc52-write", name: "OSC 52 write" },
      { feature: "extensions.osc52-read", name: "OSC 52 read" },
    ],
    grade: gradeOsc52Clipboard,
    turnsOn: READ_ALLOWED.turnsOn,
  },
]

/** Every derived row the projection reads by default: the one-part pairs, then the parts rows. */
export const DERIVED_ROWS: readonly DerivedRow[] = [...DERIVED_UNSUPPORTED, ...DERIVED_FROM_PARTS]

/** Set only on a cell graded from parts: each part as read, the verdict's words, and the cell's own stored reading. */
export interface DerivedPartsMarker {
  readonly parts: readonly PartReading[]
  /** The part whose entry the card cites (the first that decided it); absent when no part decided it. */
  readonly cites?: string
  readonly words: string
  readonly ownStatus: string
  readonly ownReason: string | null
}

/** A derived cell's marker: from one refused parent, or from parts. */
export type DerivedMarker = DerivedParentMarker | DerivedPartsMarker

/** Set only on a derived cell: the parent it was read from, and the child's own stored reading kept beside it. */
export interface DerivedParentMarker {
  readonly parent: string
  readonly parentName: string
  readonly parentRunId: string
  readonly parentReason: string | null
  readonly needs: string
  /** The child's own reading before derivation, so the move is visible and reversible. */
  readonly ownStatus: string
  /** The child's own stored refusal or reason, kept as a note (@cto ed184562 answer 3). */
  readonly ownReason: string | null
}

const cellStatus = (cell: SelectedContextCell) => cell.featureResult?.status ?? cell.result.status

/**
 * A parent entails only when it is decided Unsupported by its own direct witness, never by derivation, and that
 * witness read the effect (#38772, @cto b1a8ecea and 7ffb81e4): the effect decides, the reply never does. A
 * query_reply witness is a reply or its absence, never the effect: a fenced silence shows the terminal does not answer
 * the query, not that it lacks the feature, and a state reply that omits an attribute (Ghostty 1.3.1's DECRQSS
 * answering 0;4m with no SGR 58) shows only what the reply can carry. Neither entails anything about the child, which
 * keeps its own reading.
 */
function entailingParent(cell: SelectedContextCell | undefined): cell is SelectedContextCell {
  return (
    cell !== undefined &&
    cell.derived === undefined &&
    cellStatus(cell) === "unsupported" &&
    cell.result.status === "unsupported" &&
    cell.result.assertionType !== undefined &&
    cell.result.assertionType !== "query_reply"
  )
}

/**
 * Derive the declared children of one context in place; returns the child ids it derived. A child already decided
 * Unsupported stays direct. A child reading Supported under an entailing parent throws: the table or a measurement
 * is wrong, and that comes to @cto. A conflicting or reopened child is left as it reads.
 */
export function applyDerived(
  contextKey: string,
  cells: Record<string, SelectedContextCell>,
  rows: readonly DerivedRow[],
): string[] {
  const derived: string[] = []
  for (const row of rows) {
    if (cells[row.child]?.windowsConsoleHold !== undefined) continue
    if ("parts" in row) {
      if (applyParts(cells, row)) derived.push(row.child)
      continue
    }
    const pair = row
    const parent = cells[pair.parent]
    const child = cells[pair.child]
    if (!child || !entailingParent(parent)) continue
    const status = cellStatus(child)
    if (status === "supported") {
      throw new Error(
        `Derived pair ${pair.parent} -> ${pair.child} in ${contextKey}: the child reads Supported while the parent reads Unsupported with its own witness (run ${parent.run.runId}); the pair table or a measurement is wrong, bring it to @cto (#33019)`,
      )
    }
    if (status === "unsupported" || status === "probe-conflict" || child.reopened || !child.featureResult) continue
    cells[pair.child] = {
      ...child,
      featureResult: { ...child.featureResult, status: "unsupported", strength: null },
      derived: {
        parent: pair.parent,
        parentName: pair.parentName,
        parentRunId: parent.run.runId,
        parentReason: parent.result.reason ?? null,
        needs: pair.needs,
        ownStatus: status,
        ownReason: child.result.reason ?? null,
      },
    }
    derived.push(pair.child)
  }
  return derived
}

type PartSubject = {
  readonly version: unknown
  readonly os: unknown
  readonly osVersion?: unknown
  readonly config?: unknown
}

/**
 * Whether the parts were measured on the same app version, OS and profile (@cpo/term 5483ec82). A part that names the
 * setting it was read under (readSetting) was measured on its own profile by design: the grade judges that setting,
 * so its config may differ. Any other config difference, or a missing part, is not comparable.
 */
export function partsComparable(
  subjects: readonly (PartSubject | undefined)[],
  readings: readonly PartReading[],
): boolean {
  const first = subjects[0]
  if (!first) return false
  return subjects.every(
    (subject, index) =>
      subject !== undefined &&
      subject.version === first.version &&
      subject.os === first.os &&
      subject.osVersion === first.osVersion &&
      (subject.config === first.config || readSetting(readings[index]?.reason ?? null) !== null),
  )
}

/**
 * Grade one parts row in place; true when it graded the child. Every part must be present and measured on the same app
 * version, OS and profile as the others, or the child reads To do (@cpo/term 5483ec82). The child's own probe never
 * decides it; its stored reading stays beside the grade.
 */
function applyParts(cells: Record<string, SelectedContextCell>, row: DerivedParts): boolean {
  const child = cells[row.child]
  if (!child?.featureResult) return false
  const present = row.parts.map((part) => cells[part.feature])
  const readings: PartReading[] = row.parts.map((part, index) => {
    const cell = present[index]
    return {
      ...part,
      runId: cell?.run.runId ?? "",
      status: cell ? cellStatus(cell) : "probe-todo",
      reason: cell?.result.reason ?? null,
    }
  })
  const same = partsComparable(
    present.map((cell) => cell?.run.subject),
    readings,
  )
  // A declared setting counts only for the version it was read from, as a cited default does.
  const declared = row.turnsOn?.[child.run.subject.id]
  const turnsOn =
    declared !== undefined && declared.version === child.run.subject.version ? declared.setting : undefined
  const grade: PartsGrade = same
    ? row.grade(readings, child.run.subject.kind, child.supplement?.declaredDefault, turnsOn)
    : {
        status: "probe-todo",
        words: "needs both halves measured on the same app version, OS and profile",
        decidedBy: [],
      }
  const first = grade.decidedBy[0]
  const cited = first === undefined ? undefined : row.parts[first]
  // A second launch may have filled the child's own open cell, but the grade comes from the parts. Where a part read
  // at defaults decided a No, that launch's marker goes: its card would say "Tested with clipboard access allowed"
  // about a copy that was refused without it (#45920, xterm).
  const { supplement, ...own } = child
  const decider = first === undefined ? undefined : present[first]
  const foreign = supplement?.filled && grade.status === "unsupported" && !decider?.supplement?.filled
  cells[row.child] = {
    ...own,
    ...(supplement && !foreign && { supplement }),
    featureResult: { ...child.featureResult, status: grade.status, strength: null },
    derived: {
      parts: readings,
      ...(cited && { cites: cited.feature }),
      words: grade.words,
      ownStatus: cellStatus(child),
      ownReason: child.result.reason ?? null,
    },
  }
  return true
}

/** The words a derived cell shows wherever it is displayed. */
export function publicDerivedReason(marker: DerivedMarker): string {
  if ("parts" in marker) {
    return `Graded from ${marker.parts.map((part) => part.name).join(" and ")} in this context: ${marker.words}.`
  }
  const witness = marker.parentReason ? ` (${marker.parentReason})` : ""
  return `Unsupported, derived: ${marker.parentName} was refused in run ${marker.parentRunId}${witness}; ${marker.needs}.`
}
