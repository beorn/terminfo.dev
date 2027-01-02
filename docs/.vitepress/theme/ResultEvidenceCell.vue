<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Ref } from "vue"
import { useData, withBase } from "vitepress"
import type { FeatureResultStatus } from "@terminfo/probe-defs"
import type {
  PublicProbeResult,
  PublicRunMetadata,
  PublicContextSummary,
  PublicFeatureResult,
} from "../../data/public-results"
import { describeTracePanes, readCellTrace, type LoadedCellTrace } from "../../data/evidence-reader"
import { data } from "../../data/probes.data"
import {
  askedApart,
  describeReplyBytes,
  describeSentBytes,
  describeStepTable,
  type StepSource,
} from "../../data/step-table"
import { contextLine } from "./context-label"
import {
  conditionCardNote,
  evenWithSettingNote,
  animationEffectsNote,
  hiddenScrollbarNote,
  ligatureFontNote,
  secondProfileSentence,
  testedWithSentence,
} from "../../data/non-default-setting"
import { APP_ONLY, DIFFERS_BY_CONTEXT, type AppCellStatus } from "../../data/app-cells"
import { evidenceStatus, HOST_GAP_WORDS, NO_RESULT_STATUS, plainExpectedSentence } from "./evidence-status"
import { blankResultSentence } from "../../data/result-categories.ts"
import { handsUnhandledToApp, noteFromSource, takesHandlersFromApp } from "../../data/app-supplies.ts"
import { offByDefaultOf, profileNoteOf } from "../../data/off-by-default.ts"
import { supportNote } from "../../data/row-note.ts"
import { carriesNoResultStopgap, NO_RESULT_STOPGAP, stopgap } from "../../data/stopgaps.ts"
import { displayMeasuredDate, displayOs, displayVersion } from "./display-version"
import { partRunDays, partRunLines, runsBehindParts } from "./part-runs"
import {
  buildCardModel,
  expectedCaptureFor,
  expectedVisualSpecimen,
  type CardModel,
  cardStepCode,
  effectStepIndex,
  firstStepInSight,
  judgedStepIndex,
  type CardStepRow,
  shortTerminalName,
  storedScreenText,
  vendorExtensionOrigin,
  capitalizeFirst,
  testedMethodOf,
  unshownScreenshotNote,
  methodDetailsTextFor,
  oneBoxAsExpected,
  OSC99_OTHER_FORM_SENTENCE,
  whoLineParts,
} from "./card-explain"
import { proveRedCard } from "./card-proof"
import {
  cardPlacement,
  cardPlaceStyle,
  type CardPlace,
  clearActivePopover,
  HOVER_CLOSE_GRACE_MS,
  HOVER_OPEN_DELAY_MS,
  registerActivePopover,
} from "./bar-layout"
import { isMeasuredSoon } from "./row-facts"
import { screenBackground, type ScreenBackground } from "./screen-background"
import { fitCodeLayout, type CodeNeed, type CodeSize, type CodeFit } from "./code-fit"
import ResultSteps from "./ResultSteps.vue"
import { fetchAhead, fetchWhenIdle, forgetIdleRuns, readyTrace, traceDocument } from "./trace-documents"

const props = withDefaults(
  defineProps<{
    featureId: string
    featureName: string
    probeGuidance?: string
    subjectName: string
    version?: PublicRunMetadata | PublicContextSummary
    cell?:
      | PublicProbeResult
      | (PublicFeatureResult & {
          joined?: { status: AppCellStatus; from: Array<{ context: string; status: FeatureResultStatus }> }
          derived?:
            | { parent: string; parentRunId: string; reason?: string }
            | {
                parts: readonly { feature: string; name: string; status?: string }[]
                words: string
              }
          outerAbsent?: { terminalId: string; version: string; runId: string; measured: string; reason: string }
        })
    /** compact: the mark alone (matrices); text: mark and word; label: the word alone, for a list whose bullet is the mark (#37761). */
    display?: "compact" | "text" | "label"
    /** Render the result card directly inline (used by SupportBar's cascading detail pane, #37631). */
    inline?: boolean
    /** Show a close button on an inline card and emit `close` when dismissed. */
    closable?: boolean
    /** An inline card's title links where the list item it opened from links, and emits `title` on click. */
    titleHref?: string
    /**
     * #45920: the pill says the result alone, and a setting the run turned on stands in small type under the row's name
     * instead. Set only by a terminal page; every other surface keeps the qualifier in the pill as #44175 left it.
     */
    plainPill?: boolean
    /** A comparison's table: the mark, and under it the condition the result carries (#45888). */
    noteBelow?: boolean
    /**
     * #45920 (@cpo/term 24 Dec, point 4): how many tests a combined line holds — its own and the shell marks standing
     * inside it — so a list of 25 red rows under a header of 30 red tests says where the other five went.
     */
    testsInLine?: number
    /** #45888: the system whose result this is, where the row names it because the list stands under another one's name. */
    systemInHead?: string
  }>(),
  { display: "compact", inline: false, closable: false, plainPill: false },
)

const emit = defineEmits<{
  close: []
  title: [event: MouseEvent]
  /** The reader opened or closed "Technical details": the frame around this card may place itself again. */
  unfold: []
}>()

/** A terminal's results; a single run's facts carry no results and no page. */
const contextOf = (selection: typeof props.version) =>
  selection && "featureResults" in selection ? selection : undefined
const sourceRun = computed<PublicRunMetadata | undefined>(() => {
  const selection = props.version
  if (!selection || !("featureResults" in selection)) return selection
  const cell = selection.featureResults[props.featureId]
  if (!cell) return undefined
  const source = selection.sources[cell.origin.runId]
  if (!source) throw new Error(`Context feature ${props.featureId} lacks source ${cell.origin.runId}`)
  return source
})
const sourceFeatureId = computed(() =>
  props.version && "featureResults" in props.version
    ? (props.version.featureResults[props.featureId]?.origin.resultId ?? props.featureId)
    : props.featureId,
)
const currentResult = computed(() => (props.cell && "status" in props.cell ? props.cell : undefined))
/** A withdrawn cell keeps no grade, but its context publishes the sentence that took the grade away. */
const withdrawnReason = computed(() =>
  props.version && "reopened" in props.version ? props.version.reopened?.[props.featureId] : undefined,
)

const trigger = ref<HTMLButtonElement | null>(null)
const preview = ref<HTMLElement | null>(null)
const PREVIEW_WIDTH = 430
const fullShotDialog = ref<HTMLDialogElement | null>(null)
let previewOpenTimer: ReturnType<typeof setTimeout> | undefined
let previewHideTimer: ReturnType<typeof setTimeout> | undefined
const previewVisible = ref(false)
const previewPinned = ref(false)
const previewPosition = ref<Record<string, string>>({})
const cellTrace = ref<LoadedCellTrace | null>(null)
const evidenceError = ref<string | null>(null)
const detailsOpen = ref(false)
let evidenceRequest = 0
const id = useId()
const tooltipId = `${id}-preview`

// #38772: only a cell read from a refused parent is shown as derived; one graded from parts shows its own status and reason.
const derivedInfo = computed(() =>
  props.cell && "derived" in props.cell && props.cell.derived && "parent" in props.cell.derived
    ? props.cell.derived
    : undefined,
)
const derived = computed(() => Boolean(derivedInfo.value))
const derivedParentName = computed(() => {
  const parentId = derivedInfo.value?.parent
  if (!parentId) return undefined
  return data.featureDescriptions[parentId]?.name ?? parentId
})
const derivedParentHref = computed(() => {
  const parentId = derivedInfo.value?.parent
  if (!parentId) return undefined
  const cat = parentId.split(".")[0]
  const slug = data.featureDescriptions[parentId]?.slug ?? parentId.replaceAll(".", "-")
  return cat ? withBase(`/${cat}/${slug}`) : undefined
})

const derivedPartsInfo = computed(() =>
  props.cell && "derived" in props.cell && props.cell.derived && "parts" in props.cell.derived
    ? props.cell.derived
    : undefined,
)
const isDerivedParts = computed(() => Boolean(derivedPartsInfo.value))
const isOuterAbsent = computed(() => Boolean(props.cell && "outerAbsent" in props.cell && props.cell.outerAbsent))
const derivedPartLinks = computed(() =>
  (derivedPartsInfo.value?.parts ?? []).map((part) => {
    const cat = part.feature.split(".")[0]
    const slug = data.featureDescriptions[part.feature]?.slug ?? part.feature.replaceAll(".", "-")
    return { href: cat ? withBase(`/${cat}/${slug}`) : undefined }
  }),
)

const joined = computed(() => (props.cell && "joined" in props.cell ? props.cell.joined : undefined))
const effectiveStatus = computed(() => joined.value?.status ?? currentResult.value?.status)
const status = computed(() =>
  evidenceStatus(props.featureId, joined.value?.status ?? currentResult.value?.status, derived.value),
)
const blank = computed(() => status.value === NO_RESULT_STATUS)
// #45920 A4 (@cpo/term 2026-12-25): a cell with no result for its position wears the one stopgap mark, in the same
// red on the row and on the card. The set is the data's own (`carriesNoResultStopgap`), which is exactly what the
// lists draw as "No result yet"; scripts/stopgap-marks.test.ts holds that equality over every published cell.
const carriesStopgap = computed(() =>
  carriesNoResultStopgap(effectiveStatus.value as Parameters<typeof carriesNoResultStopgap>[0]),
)
const stopgapSentence = computed(() => stopgap(NO_RESULT_STOPGAP).sentence)
const noResultSentenceOf = computed(() => blankResultSentence(props.version, props.featureId))
/** What stands under the mark: the cell's own reason, when the card has one. */
const blankReason = computed(() => cardModel.value.closing)
const blankTitle = computed(() => noResultSentenceOf.value ?? status.value.title)
const isUntestable = computed(() => effectiveStatus.value === "untestable")
const isDiffers = computed(() => effectiveStatus.value === DIFFERS_BY_CONTEXT)
const isAppOnly = computed(
  () => effectiveStatus.value === APP_ONLY || Boolean(props.cell && "appOnly" in props.cell && props.cell.appOnly),
)

const STATUS_WORD: Record<string, string> = {
  supported: "Supported",
  unsupported: "Unsupported",
  untestable: "Untestable",
  [APP_ONLY]: "App only",
}
const joinedGrades = computed(() =>
  contextLine(
    joined.value?.from,
    props.version && "contexts" in props.version ? (props.version.contexts ?? []).length : 0,
    joined.value?.status === DIFFERS_BY_CONTEXT,
    (grade) => STATUS_WORD[grade] ?? grade,
  ),
)
const showJoinedGrades = computed(
  () =>
    Boolean(joinedGrades.value) &&
    (joined.value?.status === DIFFERS_BY_CONTEXT || (joined.value?.from.length ?? 0) > 1),
)
/** #45920 item 5: the setting a red result's program ships off, with the documentation that names it. */
const offByDefault = computed(() => offByDefaultOf(props.featureId, contextOf(props.version), props.cell))
// #44175: a Supported row its run reached only by turning on an off-by-default setting says so.
const settingQualifier = computed(() =>
  supportNote({
    run: sourceRun.value,
    featureId: props.featureId,
    storedId: sourceFeatureId.value,
    status: effectiveStatus.value,
    result: currentResult.value,
  }),
)
const shortLabel = computed(() => {
  const tests = props.testsInLine ?? 0
  return tests > 1 ? `${status.value.text} · ${tests} tests` : status.value.text
})
// #44175 row 8: what a second declared profile answered where the default result differs, in the profile's words.
const profileNote = computed(() =>
  profileNoteOf(
    props.featureId,
    effectiveStatus.value,
    currentResult.value,
    props.version && "featureResults" in props.version ? props.version : undefined,
  ),
)
/** The pill's second half: its condition, on a line of its own where the row is narrow. A page that says it under the
    row's name or under the pill asks for the plain one (#45920). */
const shownCondition = computed(() => (props.plainPill ? undefined : besideMark.value))
// #45888: a red result whose run had the setting on says so, or the reader thinks we left it off.
const evenWithSetting = computed(() =>
  evenWithSettingNote(
    effectiveStatus.value,
    sourceRun.value?.nonDefaultSetting,
    sourceFeatureId.value ?? props.featureId,
  ),
)
const settingThatWasOn = computed(() =>
  evenWithSetting.value === undefined ? undefined : `Tested ${evenWithSetting.value.replace("even ", "")}.`,
)
// The row names the condition ("only with enable_kitty_keyboard = true"); the opened card left it out (#45888, Dec 28).
const conditionNote = computed(() =>
  effectiveStatus.value === "supported"
    ? conditionCardNote(
        settingQualifier.value,
        sourceRun.value?.nonDefaultSetting,
        sourceFeatureId.value ?? props.featureId,
      )
    : undefined,
)
const ligatureFontOf = computed(() => {
  const ev = cellTrace.value?.cell.evidence as
    | { configuredLigatureFont?: unknown; qualifiedLigatureFont?: unknown }
    | undefined
  if (typeof ev?.configuredLigatureFont === "string" && ev.configuredLigatureFont) return ev.configuredLigatureFont
  if (typeof ev?.qualifiedLigatureFont === "string" && ev.qualifiedLigatureFont) return ev.qualifiedLigatureFont
  return sourceRun.value?.subject.config
})
const ligatureFont = computed(() => ligatureFontNote(ligatureFontOf.value, sourceFeatureId.value ?? props.featureId))
// #44175: a result a profile's run filled that is not Supported says in its card which setting it was tested with.
// A card graded from its parts already says in its own words what asks first.
const testedWith = computed(() =>
  derivedPartsInfo.value && effectiveStatus.value === "supported"
    ? undefined
    : (testedWithSentence(effectiveStatus.value, currentResult.value?.supplement) ??
      settingThatWasOn.value ??
      conditionNote.value ??
      hiddenScrollbarNote(sourceRun.value?.subject.config, sourceFeatureId.value ?? props.featureId) ??
      animationEffectsNote(sourceRun.value?.subject, props.featureId, effectiveStatus.value)),
)

// #45070 (@cto d54497f6): a cell carried over a typed host refusal names the older measurement and the refusal.
const carriedAttempt = computed(() =>
  props.cell && "refusedAttempt" in props.cell ? props.cell.refusedAttempt : undefined,
)
const carriedNote = computed(() => {
  const gap = carriedAttempt.value?.hostGap
  if (!gap) return undefined
  const run = sourceRun.value
  const measured = [
    run ? displayVersion(run.subject.version) : undefined,
    run?.subject.os ? displayOs(run.subject.os) : undefined,
    run?.measuredAt ? displayMeasuredDate(run.measuredAt) : undefined,
  ]
    .filter(Boolean)
    .join(", ")
  return `${status.value.text}, last measured${measured ? ` on ${measured}` : ""}. A newer attempt was refused: ${HOST_GAP_WORDS[gap]}.`
})

const legacyStatusWords = /\b(?:inconclusive|conclusive|conclusively|untested)\b|\bnot[ -]tested\b/i
function readerSafeExplanation(value?: string): string | undefined {
  if (!value) return undefined
  return legacyStatusWords.test(value) ? "The original wording is preserved in the downloadable record." : value
}

const featureMeta = computed(() => data.featureDescriptions[props.featureId])
// The public command skips every test that changes the terminal, and it can't run a library (reviews of Dec 28, #45888).
const selfRun = computed(
  () => featureMeta.value?.selfRun === true && (sourceRun.value ?? props.version)?.subject?.kind !== "lib",
)
const shortName = computed(() => shortTerminalName(props.subjectName, sourceRun.value?.subject.kind))
const vendorTag = computed(() => vendorExtensionOrigin(props.featureId, undefined, shortName.value))

const who = computed(() => {
  const run = sourceRun.value
  const osName = run?.subject.os ? displayOs(run.subject.os) : undefined
  const version = run ? displayVersion(run.subject.version) : undefined
  const measuredDate = !blank.value && run?.measuredAt ? displayMeasuredDate(run.measuredAt) : undefined
  return whoLineParts({
    subjectName: props.subjectName,
    version,
    subjectKind: run?.subject.kind,
    os: run?.subject.os ?? undefined,
    osName,
    measuredDate,
  })
})

const partRuns = computed(() => {
  const selection = props.version
  if (!selection || !("featureResults" in selection)) return []
  return runsBehindParts(derivedPartsInfo.value?.parts ?? [], selection)
})

const detailsEnvironment = computed(() => {
  const run = sourceRun.value
  if (!run) return undefined
  const osName = run.subject.os ? displayOs(run.subject.os) : ""
  const osWithKernel = osName ? (run.subject.osVersion ? `${osName} ${run.subject.osVersion}` : osName) : ""
  if (partRuns.value.length > 0) return [osWithKernel, ...partRunLines(partRuns.value)].filter(Boolean).join(" · ")
  const date = run.measuredAt ? displayMeasuredDate(run.measuredAt) : ""
  const shortRun = run.runId ? `run ${run.runId.slice(0, 8)}` : ""
  return [osWithKernel, date, shortRun].filter(Boolean).join(" · ") || undefined
})

const captures = computed(() => cellTrace.value?.cell.captures)
/** A picture stands on its terminal's own background: on black, a piece of a light screen reads as inverse text. */
const screen = ref<ScreenBackground>()
watch(
  () => (captures.value?.observed ? captures.value.full?.url : undefined),
  async (url) => {
    screen.value = undefined
    if (!url || typeof window === "undefined") return
    const found = await screenBackground(withBase(url))
    if (captures.value?.full?.url === url) screen.value = found
  },
  { immediate: true },
)
const expectedVisual = computed(() => expectedVisualSpecimen(props.featureId, cardModel.value.steps))
const expectedIllustration = computed(() =>
  props.featureId === "charsets.utf8" ? withBase("/illustrations/utf8-cells.svg") : undefined,
)
const hasObservedPicture = computed(() => Boolean(captures.value?.observed || captures.value?.textCells))
const showShots = computed(
  () =>
    !blank.value &&
    !isUntestable.value &&
    !isAppOnly.value &&
    !derived.value &&
    (hasObservedPicture.value || Boolean(expectedIllustration.value)),
)

const expectedSentence = computed(() =>
  plainExpectedSentence({
    body: featureMeta.value?.body,
    probeGuidance: (props.probeGuidance ?? featureMeta.value?.probe)?.replace(/<\/?code>/g, ""),
    featureName: props.featureName,
  }),
)

const builtCardModel = computed(() => {
  if (blank.value) {
    return buildCardModel({
      status: undefined,
      featureId: props.featureId,
      featureName: props.featureName,
      reopenedReason: withdrawnReason.value,
      noResultReason: noResultSentenceOf.value,
      measuredSoon: isMeasuredSoon(props.version),
    })
  }
  const reason = readerSafeExplanation(currentResult.value?.reason)
  return buildCardModel({
    status: effectiveStatus.value,
    featureId: props.featureId,
    featureName: props.featureName,
    shortSubjectName: shortName.value,
    subjectKind: sourceRun.value?.subject.kind,
    subjectPage: contextOf(props.version)?.page ?? sourceRun.value?.subject.id,
    subjectVersion: sourceRun.value?.subject.version,
    subjectOs: sourceRun.value?.subject.os,
    nonDefaultSetting: sourceRun.value?.nonDefaultSetting,
    assertionType: currentResult.value?.assertionType,
    declaredSequence: featureMeta.value?.sequence,
    expectedSentence: expectedSentence.value,
    derived: derived.value,
    derivedParts: derivedPartsInfo.value,
    reason,
    untestableCause: cellTrace.value?.cell.untestableCause,
    traceEvidence: cellTrace.value?.cell.evidence,
    logLine: cellTrace.value?.cell.logLine,
    clipboardRead: cellTrace.value?.cell.clipboardRead,
    identityDa1: cellTrace.value?.identity.currentRuleCheck?.da1,
    exchange: cellTrace.value?.cell,
    parserState: cellTrace.value?.cell.parserState,
    captures: captures.value,
    hasPicture: showShots.value,
    joinedFrom: joined.value?.from,
    handsUnhandledToApp: handsUnhandledToApp(sourceRun.value?.subject),
    takesHandlersFromApp: takesHandlersFromApp(sourceRun.value?.subject),
  })
})

/**
 * #45920 part C (@cpo/term 2026-12-25): a red card shows a detail only if the stored run proves it. The run arrives
 * with the trace, so until it is read the card stands as built; once it is, the mark stands only where a stored reply,
 * a person-read row or the test's own command proves it, the two sides never read the same characters, and a reply that
 * is there is shown instead of "doesn't answer". Nothing here adds a step, a sentence or an example.
 */
const cardModel = computed(() => {
  const built = builtCardModel.value
  const trace = cellTrace.value
  if (effectiveStatus.value !== "unsupported" || !trace) return built
  return proveRedCard(built, props.featureId, {
    events: trace.cell.events,
    assertionType: currentResult.value?.assertionType,
    subject: sourceRun.value?.subject.id,
    status: effectiveStatus.value,
  }).model
})

/**
 * A captured expected frame that only repaints the color under test shows the requested color instead (#38777):
 * the card model names the specimen, and the repaint is not shown as Expected.
 */
const expectedCapture = computed(() =>
  cardModel.value.expectedPicture ? undefined : expectedCaptureFor(effectiveStatus.value, captures.value),
)
const expectedSpecimen = computed(() => cardModel.value.expectedPicture ?? expectedVisual.value)
const hasExpectedPicture = computed(() =>
  Boolean(expectedCapture.value || expectedSpecimen.value || expectedIllustration.value),
)

const card = computed(() => ({ expected: cardModel.value.expected, actual: cardModel.value.received }))
const withoutCode = (text: string) =>
  text.replace(/\s*\([^()]*\)$/, "").replace(/^[A-Z0-9][A-Z0-9 ]*\s—\s(\S)/, (_, first: string) => first.toUpperCase())
const cardTitle = computed(() => withoutCode(props.featureName))
const cardTitleParts = computed(() => cardTitle.value.split(/(?<=_)/))
const stateText = computed(() =>
  storedScreenText(props.featureId, (cellTrace.value?.cell.parserState as { after?: unknown } | undefined)?.after),
)
const actualHasStrip = computed(() =>
  Boolean(
    captures.value?.observed ||
    captures.value?.textCells ||
    stateText.value ||
    (card.value.actual?.code && !card.value.actual.codeMuted),
  ),
)
const answerExpected = computed(() => Boolean(card.value.expected?.code || card.value.actual?.codeMuted))
// #45920 item 3: a passed card whose two sides read the same says it once, in one box titled "As expected".
const oneBox = computed(() =>
  oneBoxAsExpected({
    verdict: cardModel.value.verdict,
    expected: cardModel.value.expected,
    received: cardModel.value.received,
  }),
)
const showStrips = computed(() => actualHasStrip.value || answerExpected.value)
const codeFit = ref<CodeFit>({ size: 16, stacked: false })
const expectedCodeEl = ref<HTMLElement>()
const actualCodeEl = ref<HTMLElement>()
const cmpEl = ref<HTMLElement>()
/** A ref inside v-for is collected into an array; a function ref keeps the one element (#45920). */
const bindRef = (target: Ref<HTMLElement | undefined>) => (el: unknown) => {
  target.value = el instanceof HTMLElement ? el : undefined
}
const bindExpectedCode = bindRef(expectedCodeEl)
const bindActualCode = bindRef(actualCodeEl)
const bindCmp = bindRef(cmpEl)
let codeProbe: HTMLSpanElement | undefined
let codeObserver: ResizeObserver | undefined

const codeNeed = (el: HTMLElement): CodeNeed => ({
  text: el.textContent ?? "",
  marked: el.querySelector("mark")?.textContent ?? undefined,
})

function codeWidth(need: CodeNeed, size: CodeSize, sample: HTMLElement): number {
  if (!codeProbe) {
    codeProbe = document.createElement("span")
    codeProbe.setAttribute("aria-hidden", "true")
    codeProbe.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden;white-space:pre"
    document.body.append(codeProbe)
  }
  const style = getComputedStyle(sample)
  codeProbe.style.fontFamily = style.fontFamily
  codeProbe.style.fontWeight = style.fontWeight
  codeProbe.style.letterSpacing = style.letterSpacing
  codeProbe.style.fontSize = `${size}px`
  codeProbe.textContent = need.text
  const mark = sample.querySelector("mark")
  const padding = mark
    ? parseFloat(getComputedStyle(mark).paddingLeft) + parseFloat(getComputedStyle(mark).paddingRight)
    : 0
  return codeProbe.getBoundingClientRect().width + padding
}

/** Both widths come from the card's own box, so the answer is the same whether it is stacked now or not. */
function codeWidths(): { side: number; full: number } {
  const cmp = cmpEl.value
  const half = cmp?.querySelector<HTMLElement>(".rc-half")
  const strip = half?.querySelector<HTMLElement>(".rc-strip")
  if (!cmp || !half || !strip) return { side: 0, full: 0 }
  const style = getComputedStyle(strip)
  const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
  return { side: cmp.clientWidth / 2 - padding, full: cmp.clientWidth - padding }
}

function fitCodes() {
  if (typeof window === "undefined" || typeof document === "undefined") return
  const sample = expectedCodeEl.value ?? actualCodeEl.value
  const els = [expectedCodeEl.value, actualCodeEl.value].filter((el): el is HTMLElement => Boolean(el))
  if (!sample || els.length === 0) return
  const widths = codeWidths()
  if (!(widths.side > 0) || !(widths.full > 0)) return
  const fit = fitCodeLayout(els.map(codeNeed), widths, (need, size) => codeWidth(need, size, sample))
  if (fit.size !== codeFit.value.size || fit.stacked !== codeFit.value.stacked) codeFit.value = fit
}

function observeCodeStrips() {
  codeObserver?.disconnect()
  if (typeof ResizeObserver === "undefined") return
  codeObserver ??= new ResizeObserver(() => fitCodes())
  for (const el of [expectedCodeEl.value, actualCodeEl.value])
    if (el) codeObserver.observe(el.closest(".rc-strip") ?? el)
}

watch(
  [expectedCodeEl, actualCodeEl, cmpEl],
  () => {
    observeCodeStrips()
    fitCodes()
  },
  { flush: "post" },
)
watch(
  () => [card.value.expected?.code, card.value.expected?.differs, card.value.actual?.code, card.value.actual?.differs],
  () => fitCodes(),
  { flush: "post", deep: true },
)
const testedDate = computed(() => {
  if (blank.value) return undefined
  if (partRuns.value.length > 0) return partRunDays(partRuns.value)
  return sourceRun.value?.measuredAt ? displayMeasuredDate(sourceRun.value.measuredAt) : undefined
})
/** The same date in the card's foot, held together on a phone: "Dec 23, 2026" broke before the year. */
const testedDay = computed(() => testedDate.value?.replace(/([A-Z][a-z]{2}) (\d+), (\d{4})/g, "$1\u00a0$2,\u00a0$3"))
const testedMethod = computed(() =>
  testedMethodOf(
    // A row judged from two others was measured in two ways: the ways stand on their cards.
    isDerivedParts.value ? undefined : (currentResult.value?.assertionType ?? props.cell?.assertionType),
    sourceRun.value?.subject.kind,
    cardModel.value,
  ),
)
// #45920 B6 (@cpo/term 2026-12-25): a reader who thinks a result is wrong has somewhere to take it with the facts
// filled in, and a reader who wants to check us can run the same test themselves. It was on every card on Dec 22.
const WRONG_RESULT_ISSUE = "https://github.com/beorn/terminfo.dev/issues/new"
const { page } = useData()
const pageUrl = computed(
  () => `https://terminfo.dev${withBase(`/${(page.value.relativePath ?? "").replace(/\.md$/u, "")}`)}`,
)
const wrongResultHref = computed(() => {
  const subject = sourceRun.value?.subject
  const version = subject?.version ? displayVersion(subject.version) : ""
  const title = `Wrong result: ${props.featureName} on ${props.subjectName}${version ? ` ${version}` : ""}`
  const body = [
    `Test id: ${props.featureId}`,
    `Feature: ${props.featureName}`,
    `Terminal: ${props.subjectName}`,
    `Version: ${version || "not recorded"}`,
    `OS: ${subject?.os ? displayOs(subject.os) : "not recorded"}`,
    `Result: ${[shortLabel.value, besideMark.value].filter(Boolean).join(" · ")}`,
    `Test date: ${testedDate.value ?? "not recorded"}`,
    `Page: ${pageUrl.value}`,
    "",
    "What looked wrong:",
  ].join("\n")
  return `${WRONG_RESULT_ISSUE}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
})
/** #45920: the listening check's reply is proof, not a sentence under the step; it reads in Technical details. */
const listeningStep = computed(() =>
  cardModel.value.steps.find((step) => step.words === "Check that the terminal is listening"),
)
const listeningNote = computed(() => listeningStep.value?.note ?? "")
const whoDetails = computed(() => [
  ...(props.systemInHead ? [props.systemInHead] : []),
  ...who.value.details
    .filter((detail) => !detail.startsWith("tested "))
    .map((detail) => (detail === "library (no window)" ? "library" : detail)),
  ...(vendorTag.value ? [vendorTag.value.replace(/, tested in .*$/, "")] : []),
])
const hasFrame = computed(() => {
  const { verdict } = cardModel.value
  if (!card.value.expected || !card.value.actual || !verdict) return false
  if (verdict.tone === "no" || captures.value?.observed || card.value.actual.value) return true
  // Without a picture a passed card still says what came back: on the question's own line, or else in the box.
  return verdict.tone === "ok" && Boolean(cellTrace.value) && !answered.value
})
const judgedStep = computed(() => cardModel.value.steps[judgedStepIndex(cardModel.value.steps)])
/** A passed question without a picture shows its answer, as the listening check does. */
const answered = computed(() => {
  const { actual } = card.value
  if (cardModel.value.verdict?.tone !== "ok" || captures.value?.observed || actual?.value) return ""
  if (!actual?.code || actual.codeMuted || !/^Ask\b/.test(judgedStep.value?.words ?? "")) return ""
  // Only where the question itself is under test: elsewhere it shows what a command did, and the box says what.
  if (!judgedStep.value?.underTest) return ""
  // Only a passed card gets here: without "as expected" readers took the bare answer for a result still to be judged.
  return `It answered, as expected: ${actual.code}`
})
const expectedShown = computed(() =>
  Boolean(
    expectedCapture.value ||
    expectedSpecimen.value ||
    expectedIllustration.value ||
    card.value.expected?.code ||
    card.value.expected?.codeNote,
  ),
)
const allSteps = ref(false)
/** Fold setup and follow-up steps. On the entry card, keep the switch visible through the judged restore. */
const stepLines = computed<{ step?: CardStepRow; fold?: string; cmp?: boolean }[]>(() => {
  const { steps } = cardModel.value
  // #45920: the comparison sits under the step that produced it, in run order. A fold line carries no
  // step, so `step === judgedStep` was all the old `!fold` guard could ever mean; this line says it once.
  const cmp = hasFrame.value && judgedStep.value ? [{ cmp: true }] : []
  if (steps.length === 0) return cmp
  const judged = steps.indexOf(judgedStep.value!)
  // The comparison stands where the effect shows: under the printed letter, not under the command before it.
  const byReply =
    cardModel.value.verdict?.tone === "ok" && !captures.value?.observed && Boolean(card.value.actual?.code)
  const { expected, received } = cardModel.value
  const said = [expected?.words, received?.words, received?.value].join(" ")
  const shows = cmp.length ? effectStepIndex(props.featureId, steps, judged, byReply, said, received?.code) : judged
  // Where it moved up, past a later repeat of the command, the command before it stays in sight too.
  const lead = steps.findLastIndex((step, i) => i <= shows && step.underTest === true)
  const at = shows >= judged ? judged : lead >= 0 ? lead : shows
  if (allSteps.value) {
    return [
      ...steps.slice(0, shows + 1).map((step) => ({ step })),
      ...cmp,
      ...steps.slice(shows + 1).map((step) => ({ step })),
    ]
  }
  const entry =
    props.featureId === "modes.alt-screen.enter"
      ? steps.findLastIndex((step, i) => i < at && /^ESC \[ \?1049 h(?: ×\d+)?$/.test(step.code))
      : -1
  const start = entry < 0 ? firstStepInSight(steps, at, said) : entry
  const before = steps.slice(0, start)
  const after = steps.slice(shows + 1)
  const between = steps.slice(at + 1, shows)
  const betweenLines =
    between.length > 3 ? [{ fold: `${between.length} steps in between` }] : between.map((step) => ({ step }))
  const effect = shows > at ? [{ step: steps[shows]! }] : []
  const afterLines = after.length > 1 ? [{ fold: `${after.length} more steps` }] : after.map((step) => ({ step }))
  const prepare = before.every((step) => step.setup) ? "Prepare the screen, " : "First "
  const beforeLines =
    before.length > 1 && at + afterLines.length > 3
      ? [{ fold: `${prepare}${before.length} steps` }]
      : before.map((step) => ({ step }))
  return [
    ...beforeLines,
    ...steps.slice(start, at + 1).map((step) => ({ step })),
    ...betweenLines,
    ...effect,
    ...cmp,
    ...afterLines,
  ]
})
/** A strip's code in three pieces, the middle one being what differs. */
const pieces = (row: { code?: string; differs?: readonly [number, number] }) => {
  const code = row.code ?? ""
  const [from, to] = row.differs ?? [code.length, code.length]
  return [code.slice(0, from), code.slice(from, to), code.slice(to)]
}
const longCodes = computed(() => cardModel.value.steps.filter((step) => step.code !== "" && !cardStepCode(step).whole))
const expectedZoom = computed(() =>
  Boolean(expectedCapture.value && (captures.value?.observed || captures.value?.full)),
)
const actualZoom = computed(() => Boolean(captures.value?.observed || captures.value?.full))

/** "?47" and "#2" stay on one line, and several blanks stay several: a page draws them as one. */
function keepCodes(words: string): string {
  return words.replace(/([?#])(?=\d)/g, "$1\u2060").replace(/ {2,}/g, (run) => "\u00a0".repeat(run.length))
}

function pictureStyle(shot: { width: number; height: number }): Record<string, string> {
  const region = captures.value?.regionText
  const span = region?.match(/rows (\d+)\D(\d+)/)
  const rows = span ? Number(span[2]) - Number(span[1]) + 1 : region ? 1 : undefined
  const height = rows === undefined ? 104 : Math.min(104, rows * 28)
  return shot.height > 0 ? { width: `min(100%, ${(height * shot.width) / shot.height}px)` } : {}
}

const tracePaneCopy = computed(() => {
  if (!cellTrace.value) return undefined
  return describeTracePanes(cellTrace.value, {
    sequence: featureMeta.value?.sequence,
    probeGuidance: props.probeGuidance ?? featureMeta.value?.probe,
    subjectKind: sourceRun.value?.subject.kind,
    hasReferenceImage: hasExpectedPicture.value,
  })
})

const stepSource = computed<StepSource | undefined>(() => {
  const screen = sourceRun.value?.screen
  const statusKeyword = currentResult.value?.status
  const cell = cellTrace.value?.cell
  if (cell && statusKeyword !== undefined) {
    return {
      status: statusKeyword,
      assertions: cell.assertions ?? [],
      ...(cell.queries && { queries: cell.queries }),
      ...(cell.events && { events: cell.events }),
      ...(cell.writes && { writes: cell.writes }),
      ...(screen && { screen }),
    }
  }
  return undefined
})
const stepTable = computed(() => (stepSource.value ? describeStepTable(stepSource.value) : undefined))
const sentBytes = computed(() => (stepSource.value ? describeSentBytes(stepSource.value) : undefined))
const replyBytes = computed(() => (stepSource.value ? describeReplyBytes(stepSource.value) : undefined))
const parserStatePre = computed(() => {
  // The harness ends each question with a second one (ESC [ c) to see where the answers stop. A list of nothing but its
  // answers is no state of the library, and beside "doesn't answer" it reads as a contradiction.
  const state = cellTrace.value?.cell.parserState
  if (Array.isArray(state) && state.every((one) => typeof one === "string" && /^\x1b\[\?[\d;]*c$/.test(one)))
    return undefined
  return tracePaneCopy.value?.tested.items.find((item) => item.label === "Observed")?.pre
})
const methodDetailsText = computed(() => methodDetailsTextFor(cellTrace.value?.cell.evidence))
const sentFromTrace = computed(
  () => sentBytes.value?.full ?? tracePaneCopy.value?.tested.items.find((item) => item.label === "Sent")?.code,
)

const askedBytes = computed(() => (stepSource.value ? askedApart(stepSource.value) : undefined))
const sentLabel = computed(() =>
  stepSource.value?.events?.some((event) => event.kind === "write") ? "What we sent, in order" : "Commands we sent",
)

/** The line beside a picture of the screen is our own sentence, nothing read back, and the card already shows it. */
const readBack = computed(() =>
  captures.value?.observed || captures.value?.textCells ? undefined : cardModel.value.received?.value,
)
const noPictureNote = computed(() => unshownScreenshotNote(testedMethod.value, captures.value))
const hasDetails = computed(() =>
  Boolean(
    captures.value?.full ||
    noPictureNote.value ||
    methodDetailsText.value ||
    stepTable.value ||
    sentFromTrace.value ||
    askedBytes.value ||
    replyBytes.value?.full ||
    parserStatePre.value ||
    showJoinedGrades.value ||
    detailsEnvironment.value ||
    readBack.value ||
    longCodes.value.length > 0,
  ),
)
/**
 * #48209 (@cpo/term 109b574b, yes to @dev/36): VS Code's and Cursor's OSC 99 answer carries one sentence about the other
 * form. It stands under the result word, in the same place as the off-by-default line, and not in Technical details —
 * said once, where a reader sees it without opening anything.
 */
const sourceNote = computed(() => noteFromSource(sourceRun.value?.subject, props.featureId, effectiveStatus.value))
const osc99OtherForm = computed(() =>
  props.featureId === "extensions.osc99-kitty-notify" &&
  Boolean(cardModel.value.closing?.includes(OSC99_OTHER_FORM_SENTENCE))
    ? cardModel.value.closing
    : undefined,
)

const pillClass = computed(() => {
  if (blank.value) return "rc-pill--none"
  if (status.value.tone === "yes") return "rc-pill--ok"
  if (status.value.tone === "no") return "rc-pill--no"
  if (status.value.tone === "ungraded") return "rc-pill--unt"
  if (status.value.tone === "differs") return "rc-pill--diff"
  return "rc-pill--none"
})

const pillLabel = computed(() => {
  if (blank.value) return "No result yet"
  if (isDiffers.value) return "Differs"
  if (derived.value && !isAppOnly.value) return "Unsupported"
  return status.value.text
})

const pillIcon = computed(() => {
  if (blank.value) return "◌"
  if (isAppOnly.value) return status.value.icon
  if (status.value.tone === "no") return "✕"
  if (status.value.tone === "ungraded") return "!"
  return status.value.icon
})

const besideMark = computed(
  () =>
    profileNote.value ??
    (effectiveStatus.value === "supported"
      ? settingQualifier.value
      : (evenWithSetting.value ?? offByDefault.value?.note)),
)
const actionLabel = computed(() => (props.cell ? "Opens how this was tested" : "No evidence in current selection"))
const accessibleName = computed(() => {
  const who = `${props.featureName} in ${props.subjectName}${sourceRun.value ? ` ${displayVersion(sourceRun.value.subject.version)}` : ""}`
  if (blank.value) return `${who}: ${noResultSentenceOf.value ?? NO_RESULT_STATUS.title} Opens why there is no result.`
  // A matrix's cell is only a mark, so its name carries the setting a wider cell prints beside "Supported".
  const profile = besideMark.value ? `, ${besideMark.value}` : ""
  return `${who}: ${status.value.text}${profile}. ${actionLabel.value}`
})
const evidenceIdentity = computed(() =>
  JSON.stringify([
    props.featureId,
    sourceFeatureId.value,
    sourceRun.value?.runId,
    sourceRun.value?.sha256,
    sourceRun.value?.subject.version,
    currentResult.value?.status,
    props.cell?.reason,
    props.cell?.assertionType,
    sourceRun.value?.trace,
  ]),
)

function invalidateEvidence(): void {
  evidenceRequest += 1
  cellTrace.value = null
  evidenceError.value = null
  detailsOpen.value = false
}

function toggleDetails(): void {
  detailsOpen.value = !detailsOpen.value
  emit("unfold")
}

/** The run file this card reads, or nothing where the card is complete without one. */
const traceReceipt = computed(() => {
  const cell = props.cell
  if (blank.value || !cell || ("declared" in cell && cell.declared) || isAppOnly.value) return undefined
  if (isOuterAbsent.value || isDerivedParts.value) return undefined
  return sourceRun.value?.trace
})
/** Until the run file is here the card shows only its head: nothing it says later replaces what already stood there. */
const waiting = computed(() => Boolean(traceReceipt.value) && !cellTrace.value && !evidenceError.value)

async function loadEvidence(): Promise<void> {
  const receipt = traceReceipt.value
  const version = sourceRun.value
  const cell = props.cell
  if (!receipt || !version || !cell || cellTrace.value) return
  const request = ++evidenceRequest
  try {
    if ("chain" in cell && (cell.chain.runId !== version.runId || cell.chain.runSha256 !== version.sha256)) {
      throw new Error("Result and run identities disagree")
    }
    const document = readyTrace(receipt) ?? (await traceDocument(receipt))
    if (request !== evidenceRequest) return
    cellTrace.value = readCellTrace(document.parsed, {
      schemaVersion: version.schemaVersion,
      runId: version.runId,
      runSha256: version.sha256,
      featureId: sourceFeatureId.value,
      expectedSha256: receipt.sha256,
      actualSha256: document.actualSha256,
    })
  } catch (error) {
    if (request === evidenceRequest) evidenceError.value = error instanceof Error ? error.message : String(error)
  }
}

function openFullShot(): void {
  fullShotDialog.value?.showModal()
}

function closeFullShot(): void {
  fullShotDialog.value?.close()
}

function onTriggerClick(): void {
  void focusPreview()
}

function onInlineKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && props.closable) {
    if (fullShotDialog.value?.open) {
      closeFullShot()
      return
    }
    emit("close")
  }
}

function cancelOpenTimer(): void {
  clearTimeout(previewOpenTimer)
  previewOpenTimer = undefined
}

function keepPreview(): void {
  clearTimeout(previewHideTimer)
  previewHideTimer = undefined
}

function scheduleOpenPreview(): void {
  keepPreview()
  fetchAhead(traceReceipt.value)
  if (previewVisible.value) return
  cancelOpenTimer()
  previewOpenTimer = setTimeout(() => {
    previewOpenTimer = undefined
    showPreview(false)
  }, HOVER_OPEN_DELAY_MS)
}

function scheduleHidePreview(event?: FocusEvent): void {
  cancelOpenTimer()
  if (previewPinned.value || fullShotDialog.value?.open) return
  const next = event?.relatedTarget
  if (next instanceof Node && (preview.value?.contains(next) || trigger.value?.contains(next))) return
  keepPreview()
  previewHideTimer = setTimeout(hidePreview, HOVER_CLOSE_GRACE_MS)
}

function containerBounds(): { left: number; right: number } {
  const doc = trigger.value?.closest(".vp-doc")
  if (doc) {
    const rect = doc.getBoundingClientRect()
    const left = Math.max(8, Math.floor(rect.left))
    const right = Math.min(window.innerWidth - 8, Math.ceil(rect.right))
    if (right - left >= 320) return { left, right }
  }
  return { left: 8, right: window.innerWidth - 8 }
}

let standing: CardPlace | undefined

function positionPreview(): void {
  if (!previewVisible.value || !trigger.value || !preview.value) return
  const box = trigger.value.getBoundingClientRect()
  const bounds = containerBounds()
  const width = Math.min(PREVIEW_WIDTH, bounds.right - bounds.left)
  // Beside the badge where it fits, so the badges above and below stay in reach; under or over it otherwise.
  const beside =
    box.right + 8 + width <= window.innerWidth - 8
      ? box.right + 8
      : box.left - 8 - width >= bounds.left
        ? box.left - 8 - width
        : undefined
  const left = beside ?? Math.max(bounds.left, Math.min(box.left, bounds.right - width))
  standing = cardPlacement({
    anchorTop: box.top,
    anchorBottom: box.bottom,
    beside: beside !== undefined,
    height: preview.value.getBoundingClientRect().height,
    viewportHeight: window.innerHeight,
    standing,
  })
  previewPosition.value = { left: `${left}px`, width: `${width}px`, ...cardPlaceStyle(standing, window.innerHeight) }
}

function replacePreview(): void {
  standing = undefined
  repositionPreview()
}

/** Measured at its full height first, then placed. */
function repositionPreview(): void {
  keepPreview()
  if (!previewVisible.value || !trigger.value) return
  const bounds = containerBounds()
  const { left, top } = previewPosition.value
  previewPosition.value = {
    ...(left && top ? { left, top } : {}),
    width: `${Math.min(PREVIEW_WIDTH, bounds.right - bounds.left)}px`,
  }
  void nextTick(positionPreview)
}

function onDocKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (fullShotDialog.value?.open) {
      closeFullShot()
      return
    }
    closePreview()
  }
}

function showPreview(pin = false): void {
  cancelOpenTimer()
  keepPreview()
  if (!trigger.value || typeof window === "undefined") return
  registerActivePopover(hidePreview)
  if (pin) previewPinned.value = true
  // A click on the badge of a card that already stands keeps it open, where it is.
  if (previewVisible.value) return
  previewVisible.value = true
  previewPosition.value = {}
  document.addEventListener("pointerdown", outsidePreview)
  document.addEventListener("keydown", onDocKeydown)
  document.addEventListener("terminfo:close-previews", hidePreview)
  window.addEventListener("resize", replacePreview)
  replacePreview()
}

function previewFocusables(): HTMLElement[] {
  if (!preview.value) return []
  return Array.from(
    preview.value.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null)
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (!previewVisible.value) return
  if (event.key === "Tab" && !event.shiftKey) {
    event.preventDefault()
    previewPinned.value = true
    const first = previewFocusables()[0] ?? preview.value
    first?.focus({ preventScroll: true })
  }
}

function onPreviewKeydown(event: KeyboardEvent): void {
  if (event.key !== "Tab") return
  const focusables = previewFocusables()
  const active = document.activeElement as HTMLElement | null
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  if (event.shiftKey && (active === preview.value || active === first || focusables.length === 0)) {
    event.preventDefault()
    closePreview()
  } else if (!event.shiftKey && (active === last || focusables.length === 0)) {
    event.preventDefault()
    closePreview()
  }
}

async function focusPreview(): Promise<void> {
  showPreview(true)
  await nextTick()
  const first = previewFocusables()[0] ?? preview.value
  first?.focus({ preventScroll: true })
}

let suppressFocusOpen = false

function onTriggerFocus(): void {
  if (suppressFocusOpen) {
    suppressFocusOpen = false
    return
  }
  showPreview(false)
}

function closePreview(): void {
  hidePreview()
  suppressFocusOpen = true
  trigger.value?.focus({ preventScroll: true })
}

function outsidePreview(event: PointerEvent): void {
  if (fullShotDialog.value?.open) return
  if (event.target instanceof Node && (preview.value?.contains(event.target) || trigger.value?.contains(event.target)))
    return
  hidePreview()
}

function hidePreview(): void {
  cancelOpenTimer()
  document.removeEventListener("pointerdown", outsidePreview)
  document.removeEventListener("keydown", onDocKeydown)
  document.removeEventListener("terminfo:close-previews", hidePreview)
  window.removeEventListener("resize", replacePreview)
  keepPreview()
  previewVisible.value = false
  previewPinned.value = false
  clearActivePopover(hidePreview)
}

onMounted(() => {
  if (props.inline) void loadEvidence()
  else fetchWhenIdle(traceReceipt.value)
  fitCodes()
  void document.fonts?.ready.then(() => fitCodes())
})

watch(evidenceIdentity, () => {
  if (props.inline) {
    invalidateEvidence()
    void loadEvidence()
    return
  }
  hidePreview()
  invalidateEvidence()
})

onBeforeUnmount(() => {
  hidePreview()
  invalidateEvidence()
  if (!props.inline) forgetIdleRuns()
  codeObserver?.disconnect()
  codeProbe?.remove()
  codeProbe = undefined
})
</script>

<template>
  <div v-if="inline" class="rc-card rc-card--inline" @keydown="onInlineKeydown">
    <div class="rc-top">
      <p class="rc-title">
        <a v-if="titleHref" class="rc-title-link" :href="titleHref" @click="emit('title', $event)"
          ><template v-for="(part, index) in cardTitleParts" :key="index"
            >{{ part }}<wbr v-if="index < cardTitleParts.length - 1" /></template></a
        ><template v-else
          ><template v-for="(part, index) in cardTitleParts" :key="index"
            >{{ part }}<wbr v-if="index < cardTitleParts.length - 1" /></template
        ></template>
      </p>
      <div class="rc-top-right">
        <span class="rc-state" :class="pillClass"><span aria-hidden="true">{{ pillIcon }}</span> {{ pillLabel }}</span>
        <button
          v-if="closable"
          type="button"
          class="rc-close-mini"
          :aria-label="`Close ${featureName} result for ${subjectName}`"
          @click="emit('close')"
        >
          ×
        </button>
      </div>
    </div>

    <div class="rc-who">
      <span class="rc-who-name"
        >{{ who.name }} <span v-if="who.version" class="term-version">{{ who.version }}</span></span
      >
      <span v-for="detail in whoDetails" :key="detail">· {{ detail }}</span>
    </div>

    <p v-if="waiting" class="rc-muted rc-waiting">Loading…</p>
    <!-- Our own loading error never stands where the test's result belongs. -->
    <p v-else-if="evidenceError" class="rc-said" role="alert" :title="evidenceError">
      The details of this result didn’t load. Close the card and open it again to retry.
    </p>
    <template v-else>
      <p v-if="profileNote" class="rc-profile">{{ secondProfileSentence(profileNote) }}</p>
      <p v-else-if="testedWith" class="rc-tested">{{ testedWith }}</p>
      <p v-if="ligatureFont" class="rc-tested">{{ ligatureFont }}</p>

      <p v-if="carriedNote" class="rc-carried">{{ carriedNote }}</p>

      <!-- #45920 item 5 (@cpo/term's sheet): a red result says which setting its program ships off, in the program's own
         documentation's words. The result stays Unsupported: we measure the settings a program ships with. -->
      <p v-if="osc99OtherForm" class="rc-said">{{ osc99OtherForm }}</p>
      <p v-if="sourceNote" class="rc-said">{{ sourceNote }}</p>

      <p v-if="offByDefault" class="rc-off-by-default">
        {{ capitalizeFirst(offByDefault.note) }}. {{ offByDefault.whoNamesIt }} names the setting:
        <a :href="offByDefault.url" target="_blank" rel="noopener" :title="`Read on ${offByDefault.readOn}`">{{
          offByDefault.setting
        }}</a
        >. {{ offByDefault.tried }}
      </p>

      <!-- The mark and the sentence are two spans with a margin between them, so the line carries its own words. -->
      <p v-if="carriesStopgap" class="rc-stopgap-line" :aria-label="`${NO_RESULT_STOPGAP}: ${stopgapSentence}`">
        <span class="rc-stopgap">{{ NO_RESULT_STOPGAP }}</span>
        <!-- #45920 (@cpo/term 25 Dec): on a card with no result the sentence stands in the body, under the mark, so it is
           said once there and the mark stays the mark. A cell the contexts disagree on keeps its words beside the mark. -->
        <span v-if="!blank" class="rc-stopgap-words">&#32;{{ stopgapSentence }}</span>
      </p>

      <!-- #45920 (@cpo/term 15:54Z): a card that has a reason says the reason, and the standing sentence is NOT repeated
         above it; a card with no reason keeps the one sentence that means it. -->
      <template v-if="blank || isUntestable || isDiffers || isAppOnly">
        <p v-if="blank && !blankReason" class="rc-answer">{{ stopgapSentence }}</p>
        <p v-if="!blank || blankReason" class="rc-answer">{{ blankReason }}</p>
      </template>
      <p v-else-if="derived" class="rc-answer">
        Unsupported because
        <a v-if="derivedParentHref" :href="derivedParentHref" class="rc-parent-link">{{ derivedParentName }}</a>
        <span v-else>{{ derivedParentName || "its required parent feature" }}</span>
        is unsupported here.
      </p>
      <template v-else-if="isDerivedParts">
        <ol class="rc-run">
          <li v-for="(step, index) in cardModel.steps" :key="step.num" class="rc-run-st">
            <span
              v-if="step.result"
              class="rc-run-mark"
              :class="`rc-run-mark--${step.result}`"
              role="img"
              :aria-label="step.result === 'pass' ? 'Passed' : 'Failed'"
              >{{ step.result === "pass" ? "✓" : "✕" }}</span
            >
            <span v-else class="rc-run-mark">{{ step.num }}</span>
            <span class="rc-run-w">
              <a v-if="derivedPartLinks[index]?.href" :href="derivedPartLinks[index].href" class="rc-parent-link">{{
                step.words
              }}</a>
              <template v-else>{{ step.words }}</template>
            </span>
          </li>
        </ol>
        <p class="rc-answer">{{ cardModel.closing }}</p>
      </template>

      <template v-else>
        <ol v-if="stepLines.length > 0" class="rc-run">
          <template v-for="({ step, fold, cmp }, line) in stepLines" :key="cmp ? 'cmp' : (step?.num ?? `fold-${line}`)">
            <li v-if="cmp" class="rc-cmp-row" role="presentation">
              <div
                :ref="bindCmp"
                class="rc-cmp"
                :class="[
                  `rc-cmp--${cardModel.verdict.tone}`,
                  { 'rc-cmp--stacked': codeFit.stacked, 'rc-cmp--one': oneBox },
                ]"
              >
                <div v-if="!oneBox" class="rc-half">
                  <div class="rc-lbl">Expected</div>
                  <p class="rc-w">{{ keepCodes(card.expected.words) }}</p>
                  <div
                    v-if="showStrips && expectedShown"
                    class="rc-strip"
                    :class="{ 'rc-strip--zoom': expectedZoom, 'rc-strip--light': expectedCapture && screen?.light }"
                    :style="expectedCapture && screen ? { background: screen.color } : undefined"
                    :role="expectedZoom ? 'button' : undefined"
                    :tabindex="expectedZoom ? 0 : undefined"
                    :aria-label="
                      expectedZoom ? `Enlarge the expected picture for ${featureName} in ${shortName}` : undefined
                    "
                    :title="expectedZoom ? 'Click to enlarge' : undefined"
                    @click="expectedZoom ? openFullShot() : undefined"
                    @keydown.enter.prevent="expectedZoom ? openFullShot() : undefined"
                    @keydown.space.prevent="expectedZoom ? openFullShot() : undefined"
                  >
                    <img
                      v-if="expectedCapture"
                      :src="withBase(expectedCapture.url)"
                      :width="expectedCapture.width"
                      :height="expectedCapture.height"
                      :style="pictureStyle(expectedCapture)"
                      alt="Expected terminal rendering"
                    />
                    <span
                      v-else-if="expectedSpecimen"
                      class="rc-line rc-line--fit"
                      :style="[expectedSpecimen.style, { '--rc-chars': expectedSpecimen.text.length }]"
                      >{{ expectedSpecimen.text }}</span
                    >
                    <img
                      v-else-if="expectedIllustration"
                      :src="expectedIllustration"
                      alt="Illustrative expected Unicode cells"
                    />
                    <code
                      v-else-if="card.expected.code"
                      :ref="bindExpectedCode"
                      class="rc-line"
                      :style="{ fontSize: `${codeFit.size}px` }"
                      :title="card.expected.fullCode || undefined"
                      >{{ pieces(card.expected)[0]
                      }}<mark v-if="card.expected.differs">{{ pieces(card.expected)[1] }}</mark
                      >{{ pieces(card.expected)[2] }}</code
                    >
                    <span v-if="card.expected.codeNote" class="rc-none rc-code-note">{{ card.expected.codeNote }}</span>
                  </div>
                </div>
                <div class="rc-half rc-half--actual">
                  <div class="rc-lbl">{{ oneBox ? "As expected" : "Actual" }}</div>
                  <p v-if="card.actual.words" class="rc-w" :class="{ 'rc-w--log': card.actual.isLog }">
                    {{ keepCodes(card.actual.words) }}
                  </p>
                  <p v-if="card.actual.value" class="rc-val" :title="card.actual.value">
                    {{ keepCodes(card.actual.value) }}
                  </p>
                  <div
                    v-if="showStrips"
                    class="rc-strip"
                    :class="{ 'rc-strip--zoom': actualZoom, 'rc-strip--light': captures?.observed && screen?.light }"
                    :style="captures?.observed && screen ? { background: screen.color } : undefined"
                    :role="actualZoom ? 'button' : undefined"
                    :tabindex="actualZoom ? 0 : undefined"
                    :aria-label="actualZoom ? `Enlarge the ${shortName} picture for ${featureName}` : undefined"
                    :title="actualZoom ? 'Click to enlarge' : undefined"
                    @click="actualZoom ? openFullShot() : undefined"
                    @keydown.enter.prevent="actualZoom ? openFullShot() : undefined"
                    @keydown.space.prevent="actualZoom ? openFullShot() : undefined"
                  >
                    <img
                      v-if="captures?.observed"
                      :src="withBase(captures.observed.url)"
                      :width="captures.observed.width"
                      :height="captures.observed.height"
                      :style="pictureStyle(captures.observed)"
                      :alt="`${shortName} screen crop${captures.regionText ? ` (${captures.regionText})` : ''}`"
                    />
                    <pre v-else-if="captures?.textCells" class="rc-textcells">{{ captures.textCells }}</pre>
                    <pre v-else-if="stateText" class="rc-textcells">{{ stateText }}</pre>
                    <code
                      v-else-if="card.actual.code && !card.actual.codeMuted"
                      :ref="bindActualCode"
                      class="rc-line"
                      :style="{ fontSize: `${codeFit.size}px` }"
                      :title="card.actual.fullCode || undefined"
                      >{{ pieces(card.actual)[0] }}<mark v-if="card.actual.differs">{{ pieces(card.actual)[1] }}</mark
                      >{{ pieces(card.actual)[2] }}</code
                    >
                    <span v-else-if="!card.actual.codeNote" class="rc-none">No answer</span>
                    <span v-if="card.actual.codeNote" class="rc-none rc-code-note">{{ card.actual.codeNote }}</span>
                  </div>
                  <p v-else-if="card.actual.codeNote" class="rc-none rc-code-note">{{ card.actual.codeNote }}</p>
                </div>
              </div>
            </li>
            <li v-else class="rc-run-st">
              <button v-if="fold" type="button" class="rc-run-prep" @click="allSteps = true">{{ fold }} ⌄</button>
              <template v-if="step">
                <!-- #45888: no ✓ here. A run doesn't store which step decided a pass, and the guess was wrong on one in five. -->
                <span v-if="step.result === 'fail'" class="rc-run-mark rc-run-mark--fail" role="img" aria-label="Failed"
                  >✕</span
                >
                <span v-else class="rc-run-mark">{{ step.num }}</span>
                <span class="rc-run-w">{{ keepCodes(withoutCode(step.words.split(" → ")[0]!)) }}</span>
                <code v-if="cardStepCode(step).code" :class="{ 'rc-run-long': cardStepCode(step).ownLine }"
                  >{{ cardStepCode(step).code
                  }}<span v-if="cardStepCode(step).size" class="rc-run-size"> {{ cardStepCode(step).size }}</span></code
                >
                <span v-if="step.note && step !== listeningStep" class="rc-run-note">{{ step.note }}</span>
                <span v-else-if="step.words.includes(' → ')" class="rc-run-note">{{
                  `Answer: ${step.words.split(" → ").slice(1).join(", ")}`
                }}</span>
                <span v-else-if="step === judgedStep && answered" class="rc-run-note">{{ answered }}</span>
              </template>
            </li>
          </template>
        </ol>

        <div class="rc-end">
          <span>
            <template v-if="testedDate">
              <template v-if="testedMethod"
                >Tested by <a :href="withBase('/how-it-works/how-we-measure')">{{ testedMethod }}</a> ·
                {{ testedDay }}</template
              >
              <template v-else>Tested {{ testedDay }}</template>
            </template>
          </span>
          <button v-if="hasDetails" type="button" class="rc-dl" :aria-expanded="detailsOpen" @click="toggleDetails">
            Technical details {{ detailsOpen ? "⌃" : "⌄" }}
          </button>
          <span class="rc-end-links">
            <a class="rc-end-link" :href="wrongResultHref" target="_blank" rel="noopener">Wrong result?</a>
            <a v-if="selfRun" class="rc-end-link" :href="withBase('/contribute')" title="npx terminfo.dev test"
              >Run it yourself</a
            >
            <a v-else class="rc-end-link" :href="withBase('/how-it-works/how-we-measure')">How we test</a>
          </span>
        </div>

        <p v-if="detailsOpen && cardModel.stepsNote" class="rc-muted rc-steps-note">{{ cardModel.stepsNote }}</p>

        <div v-if="hasDetails && detailsOpen" class="rc-details-body">
          <p v-if="listeningNote" class="rc-muted">{{ listeningNote }}</p>
          <div v-for="step in longCodes" :key="step.num" class="rc-bytes">
            <span class="rc-bytes-label">{{ keepCodes(withoutCode(step.words)) }}</span>
            <pre>{{ step.fullCode || step.codeMuted || step.code }}</pre>
          </div>
          <p v-if="showJoinedGrades" class="result-evidence__contexts">{{ joinedGrades }}</p>
          <p v-if="methodDetailsText" class="rc-muted">{{ methodDetailsText }}</p>
          <div v-if="captures?.full" class="rc-detail-sec">
            <div class="rc-detail-row">
              <span class="rc-bytes-label">Full terminal screenshot</span>
              <button type="button" class="rc-link-btn" @click="openFullShot">Enlarge ›</button>
            </div>
            <span v-if="captures.regionText" class="rc-muted">Read region: {{ captures.regionText }}</span>
            <img
              class="rc-fullshot-thumb"
              :src="withBase(captures.full.url)"
              :alt="`${shortName} full terminal grid screenshot`"
              @click="openFullShot"
            />
          </div>
          <p v-else-if="noPictureNote" class="rc-muted">{{ noPictureNote }}</p>
          <div v-if="readBack" class="rc-bytes">
            <span class="rc-bytes-label">What we read back</span>
            <p class="rc-val-full">{{ keepCodes(readBack) }}</p>
          </div>
          <ResultSteps v-if="stepTable" :rows="stepTable.rows" />
          <div v-if="sentFromTrace" class="rc-bytes">
            <span class="rc-bytes-label">{{ sentLabel }}</span>
            <pre>{{ sentFromTrace }}</pre>
          </div>
          <div v-if="askedBytes" class="rc-bytes">
            <span class="rc-bytes-label">Questions we asked</span>
            <pre>{{ askedBytes }}</pre>
          </div>
          <div v-if="replyBytes?.full" class="rc-bytes">
            <span class="rc-bytes-label">Replies to our questions</span>
            <pre>{{ replyBytes.full }}</pre>
          </div>
          <div v-if="parserStatePre" class="rc-bytes">
            <span class="rc-bytes-label">Parser state</span>
            <pre>{{ parserStatePre }}</pre>
          </div>
          <span v-if="detailsEnvironment" class="rc-muted">{{ detailsEnvironment }}</span>
        </div>
      </template>

      <!-- #45920 (@cpo/term 25 Dec): a card with no result gets a foot too, and it offers the one thing a reader can do
         about it — run the test themselves. It never offers "Wrong result?", because there is no result to fault. It
         stands beside the other cards' feet, outside the steps chain, so a blank card reaches it. -->
      <div v-if="blank" class="rc-end rc-end--blank">
        <span class="rc-end-links">
          <a v-if="selfRun" class="rc-end-link" :href="withBase('/contribute')" title="npx terminfo.dev test"
            >Run it yourself</a
          >
          <a v-else class="rc-end-link" :href="withBase('/how-it-works/how-we-measure')">How we test</a>
        </span>
      </div>

      <details v-if="!cardModel.measured && !blank && hasDetails" class="rc-details">
        <summary class="rc-foot rc-end">
          <span>
            <template v-if="testedDate">
              <template v-if="testedMethod"
                >Tested by <a :href="withBase('/how-it-works/how-we-measure')">{{ testedMethod }}</a> ·
                {{ testedDay }}</template
              >
              <template v-else>Tested {{ testedDay }}</template>
            </template>
          </span>
          <span class="rc-dl">Technical details ⌄</span>
        </summary>
        <div class="rc-details-body">
          <p v-if="showJoinedGrades" class="result-evidence__contexts">{{ joinedGrades }}</p>
          <p v-if="methodDetailsText" class="rc-muted">{{ methodDetailsText }}</p>
          <div v-if="captures?.full" class="rc-detail-sec">
            <div class="rc-detail-row">
              <span class="rc-bytes-label">Full terminal screenshot</span>
              <button type="button" class="rc-link-btn" @click="openFullShot">Enlarge ›</button>
            </div>
            <span v-if="captures.regionText" class="rc-muted">Read region: {{ captures.regionText }}</span>
            <img
              class="rc-fullshot-thumb"
              :src="withBase(captures.full.url)"
              :alt="`${shortName} full terminal grid screenshot`"
              @click="openFullShot"
            />
          </div>
          <p v-else-if="noPictureNote" class="rc-muted">{{ noPictureNote }}</p>
          <div v-if="readBack" class="rc-bytes">
            <span class="rc-bytes-label">What we read back</span>
            <p class="rc-val-full">{{ keepCodes(readBack) }}</p>
          </div>
          <ResultSteps v-if="stepTable" :rows="stepTable.rows" />
          <div v-if="sentFromTrace" class="rc-bytes">
            <span class="rc-bytes-label">{{ sentLabel }}</span>
            <pre>{{ sentFromTrace }}</pre>
          </div>
          <div v-if="askedBytes" class="rc-bytes">
            <span class="rc-bytes-label">Questions we asked</span>
            <pre>{{ askedBytes }}</pre>
          </div>
          <div v-if="replyBytes?.full" class="rc-bytes">
            <span class="rc-bytes-label">Replies to our questions</span>
            <pre>{{ replyBytes.full }}</pre>
          </div>
          <div v-if="parserStatePre" class="rc-bytes">
            <span class="rc-bytes-label">Parser state</span>
            <pre>{{ parserStatePre }}</pre>
          </div>
          <span v-if="detailsEnvironment" class="rc-muted">{{ detailsEnvironment }}</span>
        </div>
      </details>

      <Teleport to="body">
        <dialog
          v-if="captures?.observed || captures?.full"
          ref="fullShotDialog"
          class="rc-fullshot-dialog"
          @click.self="closeFullShot"
        >
          <div class="rc-fullshot-head">
            <strong>{{ shortName }} — {{ featureName }}</strong>
            <button type="button" class="rc-close-mini" aria-label="Close screenshot" @click="closeFullShot">×</button>
          </div>
          <div v-if="captures?.observed" class="rc-zoom-grid" :class="{ 'rc-zoom-grid--single': !hasExpectedPicture }">
            <div v-if="hasExpectedPicture" class="rc-zoom-pane">
              <span class="rc-bytes-label">Expected</span>
              <div class="rc-term rc-term--enlarged">
                <img
                  v-if="expectedCapture"
                  :src="withBase(expectedCapture.url)"
                  :width="expectedCapture.width"
                  :height="expectedCapture.height"
                  alt="Expected terminal rendering (enlarged)"
                />
                <span v-else-if="expectedSpecimen" :style="expectedSpecimen.style">{{ expectedSpecimen.text }}</span>
                <img
                  v-else-if="expectedIllustration"
                  :src="expectedIllustration"
                  alt="Illustrative expected Unicode cells"
                />
              </div>
            </div>
            <div class="rc-zoom-pane">
              <span class="rc-bytes-label">Actual</span>
              <div class="rc-term rc-term--enlarged">
                <img
                  :src="withBase(captures.observed.url)"
                  :width="captures.observed.width"
                  :height="captures.observed.height"
                  :alt="`${shortName} screen crop (enlarged)`"
                />
              </div>
            </div>
          </div>
          <template v-if="captures?.full">
            <p v-if="captures.regionText" class="rc-muted">
              Whole terminal cell grid (window chrome excluded). Read region: {{ captures.regionText }}.
            </p>
            <img
              :src="withBase(captures.full.url)"
              :width="captures.full.width"
              :height="captures.full.height"
              :alt="`${shortName} terminal cell grid screenshot`"
            />
          </template>
        </dialog>
      </Teleport>
    </template>
  </div>

  <span v-else class="result-evidence" :class="`result-evidence--${display}`">
    <button
      v-if="blank"
      ref="trigger"
      type="button"
      class="result-evidence__blank"
      :class="{ 'result-evidence__blank--pill': display === 'label' }"
      :title="blankTitle"
      :aria-label="accessibleName"
      :aria-expanded="previewVisible"
      :aria-controls="previewVisible ? tooltipId : undefined"
      :aria-describedby="previewVisible ? tooltipId : undefined"
      @pointerenter="scheduleOpenPreview"
      @pointerleave="scheduleHidePreview()"
      @focus="onTriggerFocus"
      @blur="scheduleHidePreview"
      @keydown.esc.stop="closePreview"
      @keydown="onTriggerKeydown"
      @click="onTriggerClick"
    >
      <span v-if="display === 'label' && carriesStopgap" class="rc-stopgap">{{ NO_RESULT_STOPGAP }}</span>
      <template v-else>{{ display === "label" ? "No result yet" : status.icon }}</template>
    </button>
    <button
      v-else
      ref="trigger"
      type="button"
      class="result-evidence__trigger"
      :class="[
        `result-evidence__trigger--${status.tone}`,
        {
          'result-evidence__trigger--active': previewVisible,
          'result-evidence__trigger--profile': shownCondition && display !== 'compact',
        },
      ]"
      :aria-label="accessibleName"
      :aria-expanded="previewVisible"
      :aria-controls="previewVisible ? tooltipId : undefined"
      :aria-describedby="previewVisible ? tooltipId : undefined"
      @pointerenter="scheduleOpenPreview"
      @pointerleave="scheduleHidePreview()"
      @focus="onTriggerFocus"
      @blur="scheduleHidePreview"
      @keydown.esc.stop="closePreview"
      @keydown="onTriggerKeydown"
      @click="onTriggerClick"
    >
      <span v-if="display !== 'label'" aria-hidden="true">{{ status.icon }}</span>
      <!-- #44175 row 8: the space between the two halves is an interpolation, because the template compiler drops a
           line break between two elements. -->
      <span v-if="display !== 'compact' && !shownCondition" class="result-evidence__label">{{ shortLabel }}</span>
      <span v-else-if="display !== 'compact'" class="result-evidence__label result-evidence__label--profile"
        ><span class="result-evidence__default">{{ shortLabel }}</span>{{ " "
        }}<span class="result-evidence__profile"
          ><span class="result-evidence__dot">· </span>{{ shownCondition }}</span
        ></span
      >
    </button>
    <small v-if="noteBelow && besideMark && !blank" class="result-evidence__below">{{ besideMark }}</small>

    <Teleport to="body">
      <div
        v-if="previewVisible"
        ref="preview"
        :id="tooltipId"
        class="result-evidence__preview result-evidence__preview--card"
        role="region"
        tabindex="-1"
        :aria-label="`${featureName} result for ${subjectName}`"
        :style="previewPosition"
        @pointerenter="keepPreview"
        @pointerleave="scheduleHidePreview()"
        @focusin="keepPreview"
        @focusout="scheduleHidePreview"
        @keydown.esc.stop="closePreview"
        @keydown="onPreviewKeydown"
        @toggle.capture="repositionPreview"
      >
        <!-- #45920: a several-system page hands its list of systems in here; every other page leaves it empty. -->
        <slot name="above-card" />
        <ResultEvidenceCell
          inline
          closable
          :feature-id="featureId"
          :feature-name="featureName"
          :probe-guidance="probeGuidance"
          :subject-name="subjectName"
          :version="version"
          :cell="cell"
          :system-in-head="systemInHead"
          @close="closePreview"
          @unfold="repositionPreview"
        />
        <!-- #45920 (@cpo/term 2026-12-25): the systems whose result the line does not show stand below the card, after
             its title and result, never above it and never the line's own system again. -->
        <slot name="below-card" />
      </div>
    </Teleport>
  </span>
</template>
