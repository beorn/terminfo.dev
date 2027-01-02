import type { AppSemanticReading, ProbeCallbackResult, ProbeDefinition } from "./types.ts"
import { decidedOn } from "./deciding-calls.ts"
import { declaredUntestableResult, parserStateResult, reportsDecidedOutcome } from "./helpers.ts"

/** Why OSC 0 reads Untestable when it set the title on a terminal that keeps no icon label (#38772, the probe's text). */
const OSC0_NO_ICON_LABEL =
  "OSC 0 set the window title; this terminal keeps no icon label apart from the title, so the icon half cannot be read"

const reportFeatures = new Set([
  "extensions.osc9-progress",
  "extensions.osc720-scroll-up",
  "extensions.osc176-app-id",
  "extensions.osc3008-context",
  "extensions.osc440-audio",
  "extensions.osc666-termprop",
  "extensions.osc555-flash",
  "extensions.osc710-font-normal",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc117-reset-highlight-bg",
  "extensions.osc119-reset-highlight-fg",
])

/** The owned icon read returned unavailable. No observation, so an exact-version declaration can still replace it. */
function iconReaderGap(reason: string): ProbeCallbackResult {
  return {
    pass: false,
    note: reason,
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  }
}

function iconPair(value: string): [string, string | null] {
  const parsed = JSON.parse(value) as unknown
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string") {
    throw new Error("Icon observation pair is not [title, icon]")
  }
  if (parsed[1] !== null && typeof parsed[1] !== "string") throw new Error("Icon observation pair is not [title, icon]")
  return [parsed[0], parsed[1]]
}

/**
 * OSC 2 sets title A, then the row sends B. Icon name B is supported. An OSC 0 icon name that
 * reads as some other C is supported. Absent, still A, or unchanged is unsupported. OSC 1 whose
 * title becomes B is unsupported. OSC 1 with no icon name before or after is unsupported while the
 * title is still A, and open only when the title moved elsewhere. @cto 09e1912c, 366c2acb.
 */
export function gradeIconNameReading(featureId: string, reading: AppSemanticReading): ProbeCallbackResult {
  if (reading.status !== "measured" || reading.reader !== "state") return gradeAppSemanticState(reading)
  let titleA: string
  let iconBefore: string | null
  let titleAfter: string
  let iconAfter: string | null
  let payloadB: string | null
  try {
    ;[titleA, iconBefore] = iconPair(reading.target.before)
    ;[titleAfter, iconAfter] = iconPair(reading.target.after)
    ;[, payloadB] = iconPair(reading.target.expected)
  } catch (error) {
    return gradeAppSemanticState({
      status: "invalid",
      reason: error instanceof Error ? error.message : String(error),
    })
  }
  if (payloadB === null) {
    return gradeAppSemanticState({ status: "invalid", reason: "Icon payload B is missing" })
  }
  const seen = { titleA, iconBefore, titleAfter, iconAfter, payloadB }
  const note = `Seen title ${JSON.stringify(titleAfter)}, icon ${JSON.stringify(iconAfter)}`
  const osc1 = featureId === "extensions.osc1-icon"
  // OSC 0's title clause first (#38772, card audit review-7): the probe's text makes a title OSC 0 left unset
  // Unsupported whatever the icon reads, and a set title over a declared icon absence Untestable with that cause.
  if (!osc1 && titleAfter !== payloadB) {
    return parserStateResult(false, "OSC 0 must set the window title to its payload", seen, note)
  }
  if (!osc1 && iconAfter === null) {
    // An independently observed same-window icon before OSC 0 is evidence the command cleared it.
    if (
      iconBefore !== null &&
      reading.handled.after === reading.target.before &&
      reading.handled.after === reading.handled.expected &&
      reading.handled.before !== reading.handled.after
    ) {
      return parserStateResult(false, "OSC 0 set the window title but cleared the icon label", seen, note)
    }
    return declaredUntestableResult(OSC0_NO_ICON_LABEL, seen)
  }
  if (osc1 && titleAfter === payloadB) {
    return parserStateResult(false, "OSC 1 must not change the window title to its icon payload", seen, note)
  }
  // A window with no icon name before or after, and the title still the one we set, is the absence the page
  // promises to call Unsupported. Only a title that moved to something other than A or B stays open, because the
  // reader may then be looking at another window. @cto 366c2acb.
  if (osc1 && iconBefore === null && iconAfter === null && titleAfter !== titleA) {
    return iconReaderGap("The owned reader returned no icon label before or after OSC 1")
  }
  if (iconAfter === payloadB && (!osc1 || titleAfter === titleA)) {
    return parserStateResult(
      true,
      osc1 ? "OSC 1 set the icon name to B and left title A" : "OSC 0 icon name reads B",
      seen,
    )
  }
  if (!osc1 && iconAfter !== null && iconAfter !== iconBefore && iconAfter !== titleA) {
    return parserStateResult(true, "OSC 0 icon name reads C", seen, note)
  }
  if (osc1 && titleAfter === titleA && iconAfter !== null && iconAfter !== iconBefore && iconAfter !== titleA) {
    return parserStateResult(true, "OSC 1 changed the icon name and left the window title unchanged", seen, note)
  }
  if (iconAfter === null || iconAfter === titleA || iconAfter === iconBefore) {
    return parserStateResult(false, "Icon name is absent, still A, or unchanged", seen, note)
  }
  return parserStateResult(false, "OSC 1 icon name was not B", seen, note)
}

/** App-only alternative. Existing effects win; a qualified report beats a no-setup fallback. */
export function withAppSemanticObservation(definition: ProbeDefinition): ProbeDefinition {
  const term = definition.term
  const icon = definition.id === "extensions.osc0-icon-title" || definition.id === "extensions.osc1-icon"
  const semantic =
    icon ||
    /^extensions\.osc(?:133|633)-[abcdep]$/.test(definition.id) ||
    definition.id === "extensions.osc7-cwd" ||
    definition.id === "extensions.osc8" ||
    definition.id === "extensions.semantic-prompts" ||
    definition.id === "extensions.osc-633-vscode"
  if (!term || (!semantic && !reportFeatures.has(definition.id))) return definition
  // The reader sends the command and reads the state inside its one call.
  const graded = (reading: AppSemanticReading) =>
    decidedOn({ read: reading }, icon ? gradeIconNameReading(definition.id, reading) : gradeAppSemanticState(reading))
  return {
    ...definition,
    term: async (ctx) => {
      if (icon) {
        if (!ctx.readAppSemanticState) return term(ctx)
        const reading = await ctx.readAppSemanticState(definition.id, ctx.write)
        if (reading.status === "unavailable") return iconReaderGap(reading.reason)
        return graded(reading)
      }
      if (!ctx.readAppSemanticState) return term(ctx)
      if (semantic) {
        // #34529 Piece 123: tmux 3.8a and Herdr 0.9.5 read OSC 633;E from the outer Kitty command record
        // (extensions.ts:11918), not through readAppSemanticState. Bypass the semantic wrapper when the
        // outer log is ready so mux runs reach extensions.ts's outerCommandLog branch instead of being
        // intercepted here.
        if (definition.id === "extensions.osc633-e" && ctx.outerCommandLog === true) return term(ctx)
        const reading = await ctx.readAppSemanticState(definition.id, ctx.write)
        if (
          (definition.id === "extensions.osc7-cwd" || definition.id === "extensions.osc8") &&
          reading.status === "unavailable" &&
          !(
            definition.id === "extensions.osc7-cwd" &&
            (reading.reason.startsWith("OSC 7 did not reach shellIntegration.cwd") ||
              reading.reader === "mac-osc7" ||
              reading.reader === "warp-new-tab-osc7")
          ) &&
          !(definition.id === "extensions.osc8" && reading.reader === "link-click")
        ) {
          return term(ctx)
        }
        return graded(reading)
      }
      const previous = await term(ctx)
      if (reportsDecidedOutcome(previous)) return previous
      const reading = await ctx.readAppSemanticState(definition.id, ctx.write)
      if (reading.status === "unavailable") {
        // When an owned report-log reader ran for this row and failed (unreadable log or missing control),
        // stay Open with that reason rather than falling back to "untestable" (#34529 Piece 139).
        return reading.reader === "report" ? graded(reading) : previous
      }
      const result = graded(reading)
      return result.observation?.outcome === "unsupported" ||
        reading.status === "invalid" ||
        result.tests?.some((test) => test.status === "probe-invalid")
        ? result
        : previous
    },
  }
}

/** One grader for the owned reader. An App's identity selects its reader outside this package. */
export function gradeAppSemanticState(reading: AppSemanticReading): ProbeCallbackResult {
  const pending = (reason: string, invalid = false): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(reading),
    note: reason,
    tests: [{ id: "criterion", status: invalid ? "probe-invalid" : "probe-todo", reason }],
  })
  if (reading.status !== "measured") return pending(reading.reason, reading.status === "invalid")
  if (reading.reader === "report") {
    if (
      reading.unknown.reports.length === 0 ||
      reading.unknown.reports.some((code) => code !== reading.unknown.code) ||
      !reading.handled.applied ||
      reading.handled.reports.length !== 0
    ) {
      return pending("App exact-command log controls failed in this row", true)
    }
    if (reading.target.reports.length > 0 && reading.target.reports.every((code) => code === reading.target.code)) {
      // The raw report log does not explain the grade to a reader; this note does (#33594, @cto d03af07e).
      const controlDesc =
        reading.unknown.kind === "unimplemented-real"
          ? `another unimplemented reset command (OSC ${reading.unknown.code})`
          : `made-up OSC ${reading.unknown.code}`
      return parserStateResult(
        false,
        "App reported this exact command as unhandled",
        reading,
        `App reported OSC ${reading.target.code} as unhandled ` +
          `(${controlDesc} also reported unhandled; handled control applied)`,
      )
    }
    return pending("App log has no qualified exact-command refusal; silence does not decide support")
  }
  if (reading.reader === "mac-osc0") {
    const { controls, unknown, target, editorOnly } = reading
    if (
      controls.first !== controls.expectedFirst ||
      controls.second !== controls.expectedSecond ||
      unknown.after !== controls.second
    ) {
      return pending("OSC 0 title controls (OSC 2 or made-up OSC 7999) failed in this row", true)
    }
    if (target.after === target.expected) {
      const cardNote = editorOnly
        ? "The editor has one title per terminal and no icon name."
        : "macOS uses the window title for the minimized window too."
      return parserStateResult(true, cardNote, reading, cardNote)
    }
    if (target.after === controls.second) {
      const cardNote = editorOnly
        ? "OSC 0 did not change the terminal's title, though OSC 2 changed it in the same run."
        : "OSC 0 did not change the window title, though OSC 2 changed it in the same run."
      return parserStateResult(false, cardNote, reading, cardNote)
    }
    return pending(
      `OSC 0 changed the title to ${JSON.stringify(target.after)} instead of ${JSON.stringify(target.expected)}`,
      true,
    )
  }
  if (reading.reader === "mac-osc1") {
    const {
      editorOnly,
      titleA,
      payloadB,
      unknown,
      windowTitle,
      tabTitle,
      minimizedTitle,
      shownTitle,
      outerWindowTitle,
    } = reading
    if (windowTitle.afterA !== titleA || unknown.after !== titleA) {
      return pending("OSC 1 controls (OSC 2 title A or made-up OSC 7999) failed in this row", true)
    }
    if (editorOnly) {
      if (outerWindowTitle?.unreadableReason) {
        return pending(`Open: outer editor window title could not be read (${outerWindowTitle.unreadableReason})`)
      }
      if (minimizedTitle.unreadableReason) {
        return pending(`Open: minimized window title could not be read (${minimizedTitle.unreadableReason})`)
      }
      if (outerWindowTitle?.matchedB) {
        return pending("Open: OSC 1 payload B appeared in the editor's outer window title")
      }
      if (minimizedTitle.matchedB) {
        return pending("Open: OSC 1 payload B appeared under the editor's minimized window")
      }
      if (windowTitle.afterB === payloadB) {
        const card = "The command changes the terminal's title instead."
        return parserStateResult(false, card, reading, card)
      }
      if (windowTitle.afterB === titleA) {
        const card = "The command doesn't change the terminal's title, and the editor has no icon name."
        return parserStateResult(false, card, reading, card)
      }
      return pending(
        `OSC 1 changed the terminal's title to ${JSON.stringify(windowTitle.afterB)} instead of ${JSON.stringify(titleA)} or ${JSON.stringify(payloadB)}`,
        true,
      )
    }
    if (windowTitle.afterB === payloadB) {
      const card = "The command changes the window title instead."
      return parserStateResult(false, card, reading, card)
    }
    if (tabTitle.chromeChangedAfterB) {
      return pending(
        `Open: ${tabTitle.unreadableReason ?? "pixels outside the text area changed after OSC 1 payload B; inspect the pictures"}`,
      )
    }
    if (shownTitle?.afterB.includes(payloadB)) {
      if (shownTitle.afterB.includes(titleA) && minimizedTitle.matchedB && !tabTitle.matchedB) {
        const card =
          "The command's text appears beside the window title, in the title bar and in the name of the minimized window."
        return parserStateResult(true, card, reading, card)
      }
      return pending(
        "Open: OSC 1 payload B appeared in the title bar in a way this test doesn't know; inspect the values",
      )
    }
    if (windowTitle.afterB === titleA && (tabTitle.matchedB || minimizedTitle.matchedB)) {
      const card =
        tabTitle.matchedB && minimizedTitle.matchedB
          ? "The command changes the tab's title and the name of the minimized window, not the window title."
          : tabTitle.matchedB
            ? "The command changes the tab's title, not the window title."
            : "The command changes the name of the minimized window, not the window title."
      return parserStateResult(true, card, reading, card)
    }
    if (tabTitle.hasPlace && tabTitle.unreadableReason) {
      return pending(`Open: tab title could not be read (${tabTitle.unreadableReason})`)
    }
    if (tabTitle.hasPlace && !tabTitle.matchedA) {
      return pending("Open: tab title did not show OSC 2 title A in the same run")
    }
    if (minimizedTitle.unreadableReason) {
      return pending(`Open: minimized window title could not be read (${minimizedTitle.unreadableReason})`)
    }
    if (!minimizedTitle.matchedA) {
      return pending("Open: minimized window title did not show OSC 2 title A in the same run")
    }
    if (windowTitle.afterB === titleA) {
      const card = "The command changes neither the window title, the tab nor the name of the minimized window."
      return parserStateResult(false, card, reading, card)
    }
    return pending(
      `OSC 1 changed the window title to ${JSON.stringify(windowTitle.afterB)} instead of ${JSON.stringify(titleA)} or ${JSON.stringify(payloadB)}`,
      true,
    )
  }
  if (reading.reader === "link-click") {
    if (reading.bare !== "" || reading.unknown !== "" || reading.beside !== "") {
      return pending(
        "App link-click controls failed: clicking plain text, a made-up OSC, or the plain word beside the link opened an address",
        true,
      )
    }
    if (reading.target.opened === reading.target.expected) {
      return parserStateResult(
        true,
        "Clicking the OSC 8 link opened the exact address; clicking beside it opened nothing",
        reading,
      )
    }
    if (
      reading.target.opened === "" &&
      reading.visible !== undefined &&
      reading.visible.opened === reading.visible.expected
    ) {
      return parserStateResult(
        false,
        "Clicking the plain address opened it; clicking the OSC 8 link opened nothing",
        reading,
      )
    }
    if (reading.target.opened !== "") {
      return pending(
        `App link click opened ${JSON.stringify(reading.target.opened)} instead of ${JSON.stringify(reading.target.expected)}`,
        true,
      )
    }
    return pending("Neither the OSC 8 link nor the plain address opened with this gesture")
  }
  if (reading.reader === "mac-osc7") {
    const { programFolderUnchanged, expectedA, expectedB, before, unknown, targetA, targetB, routeControl } = reading
    if (programFolderUnchanged !== "yes") {
      return pending("The test program's own working directory changed during the OSC 7 probe", true)
    }
    if (expectedA === expectedB) {
      return pending("OSC 7 folders A and B were not distinct", true)
    }
    if (before[0] !== before[1]) {
      return pending("Baseline working directory changed between two reads 1 s apart")
    }
    if (unknown[0] !== unknown[1]) {
      return pending("Working directory after made-up OSC 7654 changed between two reads 1 s apart")
    }
    if (unknown[0] !== before[0]) {
      return pending("Made-up OSC 7654 changed the reported working directory", true)
    }
    if (before[0] === expectedA || before[0] === expectedB) {
      return pending("OSC 7 target folder matched the baseline before the command ran", true)
    }
    if (targetA[0] !== targetA[1]) {
      return pending("Working directory after OSC 7 folder A changed between two reads 1 s apart")
    }
    if (targetB[0] !== targetB[1]) {
      return pending("Working directory after OSC 7 folder B changed between two reads 1 s apart")
    }
    if (targetA[0] === expectedA && targetB[0] === expectedB) {
      return parserStateResult(
        true,
        "OSC 7 updates the reported working directory to each distinct run-owned folder across two reads 1 s apart; made-up OSC 7654 leaves it unchanged while the test program stays in its own folder",
        reading,
      )
    }
    if (targetA[0] === before[0] && targetB[0] === before[0]) {
      if (routeControl.verified) {
        return parserStateResult(
          false,
          "The read route worked in this run, and OSC 7 changed the reported working directory for neither folder",
          reading,
        )
      }
      return pending("OSC 7 moved neither folder, and no same-run read-route control was proved")
    }
    return pending("OSC 7 moved the reported working directory to an unexpected or partial value")
  }
  if (reading.reader === "warp-new-tab-osc7") {
    const {
      programFolderUnchanged,
      sameAsOurTab,
      control,
      unknown,
      targetA,
      targetB,
      allStepsOurTabActive,
      allTabsClosedBySighup,
    } = reading
    if (programFolderUnchanged !== "yes") {
      return pending("The test program's own working directory changed during the Warp new-tab OSC 7 probe", true)
    }
    if (!allTabsClosedBySighup) {
      return pending("A verified new Warp shell did not exit after SIGHUP", true)
    }
    if (!allStepsOurTabActive) {
      return pending("Our Warp tab was not proved active before every new tab")
    }
    if (control !== "start folder") {
      return pending("Warp control new tab did not establish a distinct non-home start folder")
    }
    if (unknown !== "start folder") {
      return pending("Made-up OSC 7654 changed the folder a new Warp tab started in", true)
    }
    if (targetA === "A" && targetB === "B") {
      return parserStateResult(
        true,
        "A new Warp tab starts in the folder set by OSC 7 (both A and B); the control tab and made-up OSC 7654 stay in the start folder.",
        reading,
      )
    }
    if (targetA === "start folder" && targetB === "start folder") {
      if (sameAsOurTab !== "yes") {
        return pending("new tabs don't start in the folder of the tab in front")
      }
      return parserStateResult(
        false,
        "A new Warp tab stayed in the start folder after OSC 7 for both A and B (same as our tab's shell folder, the control tab, and made-up OSC 7654).",
        reading,
      )
    }
    return pending(
      `Warp new-tab OSC 7 gave an unexpected or partial folder sequence (control=${control}, osc7654=${unknown}, osc7A=${targetA}, osc7B=${targetB})`,
    )
  }
  if (
    reading.unknown.before !== reading.unknown.after ||
    reading.handled.before === reading.handled.expected ||
    reading.handled.after !== reading.handled.expected
  ) {
    return pending("App semantic-state controls failed in this row", true)
  }
  if (reading.target.before === reading.target.expected) {
    return pending("App target state was already present before this row's command")
  }
  if (reading.target.after === reading.target.expected) {
    return parserStateResult(
      true,
      "App stores this row's semantic state; unknown command leaves it unchanged",
      reading,
      reading.note,
    )
  }
  if (reading.target.after === reading.target.before) {
    return parserStateResult(
      false,
      "App semantic control changes its own state; this command leaves it unchanged",
      reading,
      reading.note,
    )
  }
  // Published rows call a third value "no result" (osc633-p, osc133-a, osc633-a, semantic-prompts),
  // which is probe-todo. A failed control is already probe-invalid above.
  return pending("App semantic target changed to an unexpected state")
}
