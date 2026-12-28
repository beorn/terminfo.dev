---
outline: [2, 3]
prev: false
next: false
---

<script setup>
import { useData } from 'vitepress'
import { computed, ref } from 'vue'
import { data } from '../data/probes.data'
import { aggregateCurrentResults, publicResultFor, rollupInputs } from '../data/release-scope.ts'
import { terminalSummary } from '../data/result-summary'
import { contextLabel } from '../.vitepress/theme/context-label.ts'
import { displayVersion, displayVersions, displayMeasuredDate as plainMeasuredDate, displayShortMeasuredDate, displayMeasuredRange, displayOs } from '../.vitepress/theme/display-version.ts'
import { bucketWord, categoryIds, categoryOf } from '../data/result-categories.ts'
import { NO_RESULT_STOPGAP } from '../data/stopgaps.ts'
import { rowFacts } from '../.vitepress/theme/row-facts.ts'
import { featureAnchorId } from '../.vitepress/theme/bar-layout.ts'
import { cardOrder, featureLines, leadingSystem } from '../.vitepress/theme/feature-lines.ts'
import { evidenceStatus, evidenceStatusWords } from '../.vitepress/theme/evidence-status.ts'
import { evenWithSettingNote, filledSupportNote, nonDefaultSettingQualifier, rowSettingQualifier } from '../data/non-default-setting.ts'
import { appSuppliesNote, libraryRunNote } from '../data/app-supplies.ts'
import { tmuxVariant } from '../data/tmux-settings.ts'
import { outerDependentNote } from '../data/mux-outer-demotion.ts'
import { offByDefaultOf, profileNoteOf } from '../data/off-by-default.ts'
import { markWordGroups, shortBuildVersion, withResults } from '../.vitepress/theme/card-systems.ts'
import SystemResults from '../.vitepress/theme/SystemResults.vue'
import { foldMarks, marksOfLine } from '../.vitepress/theme/shell-marks.ts'
import { reflowHistoryWords } from '../data/reflow-history.ts'
import { listedSourceRuns, measuredSourceRuns } from '../data/measured-sources.ts'
import { appOfLibrary, linkAppWords } from '../.vitepress/theme/app-links.ts'
import PlatformIcon from '../.vitepress/theme/PlatformIcon.vue'
const { params } = useData()
const p = params.value
const osColumns = JSON.parse(p.osBackends || '[]').map(name => {
  const selected = data.selectedByBackend[name].selected
  return {
    name,
    label: data.meta[name]?.label ?? name,
    selected,
    // #38806: the release bar, folded over the live public catalogue like every other current readout.
    bar: data.releaseBars[name],
    summary: terminalSummary(data.releaseBars[name], data.releaseCatalogIds),
    sources: listedSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults)),
    // #45920 B1 (@cpo/term 2026-12-25): the header names the runs that supply a shown result, never one whose cells
    // were superseded; iTerm2 said "3.7.9, 3.7.10 · Nov 24 – Dec 24" over 216 results that are all 3.7.10, Dec 23 – 24.
    measured: measurementLine(
      measuredSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults)),
      selected.subject?.os ?? null,
    ),
    // #45920 B5 (@cpo/term 2026-12-25): a system with too few results for a bar still names each of them, and each one
    // opens its own card — Kitty's two macOS results could not be opened from this page at all.
    results: Object.entries(selected.featureResults ?? {}).map(([id, cell]) => ({
      featureId: id,
      name: data.featureDescriptions[id]?.name ?? id,
      cell,
    })),
  }
})
const multipleSystems = osColumns.length > 1
// #45920 (@cpo/term 2026-12-25, K18 revised): one short line above the first group says which system the rows below it
// are. The counts the page used to repeat here stand in each system's own count line, where a small system's count
// opens the rows it counts. It stands below the box: inside, it headed the macOS counts as well (#45888).
const resultsOnSystem = osColumns[0]
  ? `The results below are from ${displayOs(osColumns[0].measured.os)}, unless a row names another system. Click a row’s name to see the others.`
  : ''
// #45920 A4 (@cpo/term 2026-12-25): the count line's "no result yet" bucket is the stopgap, so a page that carries one
// says the mark there, in the same red the cell wears, and keeps the number. Zero keeps the plain words: a page with
// nothing to flag must not carry a mark that refuses its own publish.
// #45920 (@cpo/term 2026-12-25): "2 results" opens the fold it counts. A fragment alone does not expand a closed
// <details> in Chrome, so the click opens it first and the browser's own jump then lands on the rows, in view.
function openSystemResults(anchor) {
  const fold = document.querySelector('details.run-context')
  if (fold && !fold.open) fold.open = true
}
const STOPGAP_BUCKET_WORD = bucketWord("no-result")
function countSegments(text) {
  return text.split(' · ').map((segment) => {
    if (!segment.endsWith(STOPGAP_BUCKET_WORD)) return { text: segment, stopgap: false }
    const number = Number(segment.slice(0, segment.length - STOPGAP_BUCKET_WORD.length).trim())
    return number > 0 ? { text: `${number} ${NO_RESULT_STOPGAP}`, stopgap: true } : { text: segment, stopgap: false }
  })
}
// #45920 B7 (@cpo/term 2026-12-25): the About text names its author, so the link line repeats it only where the body does not.
const authorInBody = computed(() => Boolean(p.terminalAuthor) && (p.terminalBody ?? '').includes(p.terminalAuthor))
// @cpo/term 24 Dec (point 9): a configuration the run was given ("focus-events on; default off") is said once, in the
// header beside the version and the date. The title, the breadcrumb and every card name the terminal itself.
const pageName = p.pageName ?? p.terminalName
// @cpo/term 00:39Z: where the systems disagree, the small type names the version too, because the version is what
// differs (WezTerm's DECRQCRA: macOS Feb 2024 says Supported, the Linux Dec 2026 build says Unsupported). The version
// is the one the result's own run measured; `selected.subject` carries the system, not a version.
function versionOf(column, featureId) {
  const result = publicResultFor(column.selected, featureId)
  const runId = result?.origin?.runId
  const run = runId ? column.selected?.sources?.[runId] : undefined
  if (run) return displayVersion(run.subject.version)
  return displayVersions(Object.values(column.selected?.sources ?? {})).join(', ') || undefined
}
const oneVersion = (featureId) =>
  new Set(osColumns.map(column => versionOf(column, featureId)).filter(version => version !== undefined)).size <= 1
// @cpo/term 24 Dec (point 10): the line under a split row names the system ("Linux"), as the card's "On other
// systems" line does, never the terminal and its system again ("WezTerm (Linux)").
const systemWord = (system) => (system.selected?.subject?.os ? displayOs(system.selected.subject.os) : system.label)
const underOf = (system, featureId) => system === undefined ? undefined
  : oneVersion(featureId) || versionOf(system, featureId) === undefined ? systemWord(system)
  : systemWord(system) + ' · ' + versionOf(system, featureId)
// #45920 item 1: a setting the run turned on stands in small type under the row's name, not in the pill. The words and
// their inputs are the ones ResultEvidenceCell's pill uses (#44175), so the two can never disagree about a run.
function smallTypeUnder(featureId, subject) {
  const result = publicResultFor(subject, featureId)
  if (!result) return undefined
  const origin = result.origin
  const status = statusOfResult(result)
  // An original run picked below is its own source.
  const run = origin ? subject?.sources?.[origin.runId] : subject && 'sources' in subject ? undefined : subject
  const setting = nonDefaultSettingQualifier(run?.nonDefaultSetting, origin?.resultId ?? featureId)
  // Red with the setting on is plainly Unsupported: the setting's name alone would sound as if it helped (@cto, #45888).
  const own = status === 'unsupported'
    ? evenWithSettingNote(status, run?.nonDefaultSetting, origin?.resultId ?? featureId)
    : setting ?? rowSettingQualifier(result) ?? appSuppliesNote(run?.subject, featureId, status)
      ?? outerDependentNote(run?.subject?.kind, featureId, status, run?.subject?.id)
  return own ?? filledSupportNote(result.status, result.supplement)
    ?? profileNoteOf(featureId, result.status, result, subject)
    ?? offByDefaultOf(p.backendId, featureId, subject, result)?.note
}
// A joined context carries its verdict in `joined`; the stored status is the fallback (public-results.ts). Reading the
// bare `status` alone is why a split line drew nothing the first time.
function statusOfResult(result) {
  return result?.joined?.status ?? result?.status
}
// #45920 item 1: the opened card lists each system with its result, version and date (@dev/36 point 3).
function readingsOf(featureId) {
  return osColumns.map(column => {
    const result = publicResultFor(column.selected, featureId)
    return { system: column, status: statusOfResult(result) }
  })
}
// #45920 (@cpo/term 2026-12-25): the card names only the systems it does NOT draw — "On other systems:" — so the line's
// own system is never said twice. A build's version shortens to the day it carries ("20240203…"), the same shape
// @cpo/term asked for; anything else stays as stored.
function cardRows(featureId, front) {
  const ordered = cardOrder(readingsOf(featureId), front)
  // #45920 (@cpo/term 2026-12-25): the line names only the systems that have a result. "No result yet" would stand
  // on nearly every other system's card and says no more than the score cards already do; when none is left, no line.
  const rows = ordered.slice(1).map(({ system, status }) => {
    const result = publicResultFor(system.selected, featureId)
    const shown = evidenceStatus(featureId, status)
    const version = result ? versionOf(system, featureId) : undefined
    return {
      hasResult: result !== undefined,
      // The card is about this terminal, so the system is enough: "macOS", not "WezTerm (macOS)".
      label: system.selected?.subject?.os ? displayOs(system.selected.subject.os) : system.label,
      word: evidenceStatusWords(shown),
      tone: shown.tone,
      version: version === undefined ? undefined : shortBuildVersion(version),
      measured: result?.measuredAt ? displayShortMeasuredDate(result.measuredAt) : undefined,
      // A system that says no keeps its one-sentence reason here; where it says yes there is nothing to explain.
      note: shown.tone === 'fail' ? result?.reason || undefined : undefined,
    }
  })
  return withResults(rows).map(({ hasResult, ...row }) => row)
}

const categories = p.categories ? JSON.parse(p.categories) : []
const defaultRun = data.selectedByBackend[p.backendId]?.selected
const recordedRuns = JSON.parse(p.otherRuns || '[]')
const historySubjects = JSON.parse(p.historySubjects || '[]')
// Empty selection explicitly means composed context; run hashes select original documents only.
const runSha = ref('')
const selectedRun = computed(() => runSha.value ? recordedRuns.find(run => run.sha256 === runSha.value) : defaultRun)
// A run picked below has its own settings, not the newest run's (page review of Dec 28, #45888).
const runVariant = computed(() =>
  selectedRun.value === defaultRun || selectedRun.value?.subject?.id !== 'tmux' ? p.terminalVariant : tmuxVariant([selectedRun.value.subject.config]))
const selectedTerminalName = computed(() => selectedRun.value?.terminalName ?? p.terminalName)
const sourceRuns = computed(() => !selectedRun.value ? [] : 'sources' in selectedRun.value ? Object.values(selectedRun.value.sources) : [selectedRun.value])
const listedRuns = computed(() => listedSourceRuns(sourceRuns.value, Object.values(selectedRun.value?.featureResults ?? {})))
// #37761 (@cto e81def55): observer-only switches sit beside the configuration, never in it.
const observerSwitches = computed(() => [...new Set(sourceRuns.value.flatMap(run => data.observers[run.runId] ?? []))].join(', '))
// #38806: the current selection reads its release bar over the live catalogue; an older run picked below keeps the
// catalogue it recorded (D132 B), so its readout counts the positions that run measured.
const measuredCatalogIds = computed(() => selectedRun.value === defaultRun ? data.releaseCatalogIds : selectedRun.value?.catalogIds)
const measuredBar = computed(() => {
  const selection = selectedRun.value
  if (!selection) return undefined
  if (selection === defaultRun) return data.releaseBars[p.backendId]
  return aggregateCurrentResults(rollupInputs(p.backendId, selection), selection.catalogIds)
})
const summary = computed(() => measuredBar.value && terminalSummary(measuredBar.value, measuredCatalogIds.value))
// #45557: a reflow cell's history stands beside its status, in its own sentence; every other cell has none.
const historyNote = (history) => history ? `History ${reflowHistoryWords(history)}.` : ''
function featureNote(id, subject = selectedRun.value) {
  const result = publicResultFor(subject, id)
  return [result?.reason, historyNote(result?.history)].filter(Boolean).join(' ')
}
// #37761: the shared bar, popover and result list. A popover or list row names the feature, links to its result and,
// unless Supported, carries the selected run's own reason.
const facts = rowFacts(data)
function describeIn(selection) {
  return (featureId, category) => ({
    id: featureId,
    name: data.featureDescriptions[featureId]?.name ?? featureId,
    href: facts.featureHref(featureId),
    note: category === 'supported' || category === 'no-result'
      ? undefined
      : (() => { const result = publicResultFor(selection, featureId); return [result?.reason, historyNote(result?.history)].filter(Boolean).join(' ') || undefined })(),
  })
}
const measuredIds = computed(() => measuredBar.value ? categoryIds(measuredBar.value) : undefined)
// #48209 A (layout B): OSC 133's A to D and OSC 633's A to E stand inside their line. A mark keeps a line of its own
// where it contradicts its line, or where there is no line result to stand in, so nothing decided is ever hidden
// behind another word. A split line carries no marks: its two rows would print the same mark twice, and one address
// cannot be two elements.
const markLetter = (markId) => (markId.split('-').pop() ?? '').toUpperCase()
function marksFor(featureId, subject) {
  const group = marksOfLine(featureId)
  if (!group) return undefined
  const lineStatus = statusOfResult(publicResultFor(subject, featureId))
  if (lineStatus === undefined) return undefined
  const kept = group.map(id => {
    const status = statusOfResult(publicResultFor(subject, id))
    const contradicts = lineStatus === 'supported' ? status === 'unsupported' : lineStatus === 'unsupported' ? status === 'supported' : false
    if (contradicts) return undefined
    const shown = evidenceStatus(id, status)
    return { id, letter: markLetter(id), word: evidenceStatusWords(shown), tone: shown.tone, anchor: featureAnchorId(id), href: facts.featureHref(id) }
  }).filter(Boolean)
  // #45920 (@cpo/term 2026-12-25): "Marks: A, B, C, D": what agrees with the line is said once, in the pill, so a mark
  // whose word matches its line's carries letters alone. The word stays where it differs — Untestable, No result yet.
  const groups = markWordGroups(kept, evidenceStatusWords(evidenceStatus(featureId, lineStatus)))
  return groups.length ? groups : undefined
}
// #48209: "Clipboard access" says its own contradiction on the line, and only where reading is Unsupported.
function clipboardWords(subject) {
  const write = statusOfResult(publicResultFor(subject, 'extensions.osc52-write'))
  const read = statusOfResult(publicResultFor(subject, 'extensions.osc52-read'))
  return write === 'supported' && read === 'unsupported' ? 'Write works, read doesn’t' : undefined
}
// #45888: OSC 0 names two things. A terminal that sets the title and not the icon name says so on the line, as the
// clipboard does; a plain "Unsupported" read as "OSC 0 can't set the title".
function titleWords(subject) {
  const [both, title] = ['extensions.osc0-icon-title', 'extensions.osc2-title'].map(id => statusOfResult(publicResultFor(subject, id)))
  return both === 'unsupported' && title === 'supported' ? 'Title works, icon name doesn’t' : undefined
}
// The marks a category folds into its lines, read through the page's first system: one decision for the whole list, so
// a mark is drawn once — inside its line or on a line of its own, never both.
function foldedMarks(features) {
  return foldMarks(features, f => statusOfResult(publicResultFor(osColumns[0]?.selected, f.id)))
}
function featureRows(features) {
  const folding = foldedMarks(features)
  const absorbed = new Set([...folding.inside.values()].flatMap(marks => marks.map(one => one.mark.id)))
  return featureLines(features.filter(f => !absorbed.has(f.id)), osColumns, (column, f) => statusOfResult(publicResultFor(column.selected, f.id))).map(({ feature: f, system, split, anchor }) => {
    // A page with several systems draws the line of the system that answered it; one system reads exactly as before.
    const bySystem = multipleSystems && system !== undefined
    // @dev/36 point 3 (@cpo/term yes): the card puts the line's own system in front, and where the systems agree the
    // page's first one (#45888); the outer cell is that system's, so pill and card always describe the same run.
    const leading = bySystem && !split ? leadingSystem(readingsOf(f.id), statusOfResult(publicResultFor(system.selected, f.id))) ?? system : system
    const subject = bySystem ? leading.selected : selectedRun.value
    const category = categoryOf(bySystem ? leading.bar : measuredBar.value, f.id)
    // The list stands under the first system's name, so a line that shows another system's result names that system
    // (Ghostty's OSC 633;P is Untestable on Linux; its red is the Mac's), and its card says the same word in its head.
    const namesSystem = bySystem && (split || (leading !== osColumns[0] && publicResultFor(subject, f.id) !== undefined))
    return {
      id: split && system !== undefined ? f.id + '@' + system.name : f.id,
      featureId: f.id,
      anchor: anchor ? featureAnchorId(f.id) : undefined,
      name: f.name,
      under: namesSystem
        ? [underOf(leading, f.id), smallTypeUnder(f.id, subject)].filter(Boolean).join(' · ')
        : smallTypeUnder(f.id, subject),
      href: '/' + f.category + '/' + f.slug,
      mark: category.mark,
      tone: category.style,
      note: featureNote(f.id, subject) || undefined,
      subject,
      subjectName: bySystem ? leading.label : pageName,
      systemInHead: namesSystem ? systemWord(leading) : undefined,
      cell: publicResultFor(subject, f.id),
      systems: bySystem ? cardRows(f.id, leading) : undefined,
      offByDefault: offByDefaultOf(p.backendId, f.id, subject, publicResultFor(subject, f.id)),
      marks: !split && folding.inside.has(f.id) ? marksFor(f.id, subject) : undefined,
      // @cpo/term 24 Dec (point 4): a line that carries shell marks says how many tests it stands for, so the list's
      // row count and the header's test count can be read together. Every mark with a result counts, whatever it says,
      // because the header counts it too; a mark with no result of its own is a test the header leaves out.
      testsInLine: !split && folding.inside.has(f.id)
        ? 1 + (folding.inside.get(f.id) ?? []).filter(one => ['supported', 'unsupported', 'untestable'].includes(one.status)).length
        : undefined,
      comment: f.id === 'extensions.osc52-clipboard' ? clipboardWords(subject)
        : f.id === 'extensions.osc0-icon-title' ? titleWords(subject) : undefined,
    }
  })
}
// The page's title is the terminal, so the line names the system instead: icon, system, version, date (@cpo/design).
// "version" stands before the number, or "Linux 0.17.0" reads as a version of Linux. A library runs in our own test
// program, so its system says nothing, and its line keeps the name.
const namesSystemOfRun = computed(() => Boolean(measured.value.os) && selectedRun.value?.subject?.kind !== 'lib')
function measurementLine(runs, os) {
  return {
    os,
    platform: displayOs(os),
    versions: displayVersions(runs).join(', '),
    when: runs.length ? displayMeasuredRange(runs.map(run => run.measuredAt)) : 'measurement date not recorded',
  }
}
// #45920 B1: the same rule for the page's own header, so a chosen run's date range counts only runs a row shows.
const measured = computed(() => measurementLine(
  measuredSourceRuns(sourceRuns.value, Object.values(selectedRun.value?.featureResults ?? {})),
  selectedRun.value?.subject?.os ?? facts.os(p.backendId),
))
function runLabel(run) {
  return `${run.terminalName ? `${run.terminalName} ` : ''}${displayVersion(run.subject.version)} · ${run.subject.os || 'OS not recorded'} · ${run.subject.permissions || 'No permission override recorded'} · ${run.sha256.slice(0, 8)}`
}

function featureTooltip(f) {
  const parts = [f.name]
  if (f.tags?.length) parts.push('Tags: ' + f.tags.join(', '))
  if (f.specUrl) parts.push('Spec: ' + f.specUrl.replace(/^https?:\/\//, ''))
  return parts.join('\n')
}

// #45920 item 4: a headless library's page says whose library it is, and the app's name in any page's prose opens
// the app's results. Only the two apps with a page of their own are named; every other page is left as it was.
const libraryApp = appOfLibrary(p.id)
const libraryRun = libraryRunNote(p.backendId)
// The About text of these pages describes the app around the library (page review of Dec 27); libghostty has its own.
const aboutApp = p.id === 'headless-ghostty-native' ? undefined : libraryApp?.word
const bodyHtml = computed(() => linkAppWords(p.terminalBody ?? '', p.id))

const isHistorical = p.historical === 'true'
const isCurrentApp = !isHistorical && (p.terminalType === 'term' || p.terminalType === 'term+lib')
// #45920 B3/B4 (@cpo/term 2026-12-25): the page top carries the title, the badge and the Feature support card; the
// description, the links, the see-also line and the About text stand in one fold under the rows, on every page kind.
const hasAbout = computed(() => Boolean(
  p.terminalBody || p.terminalDescription || p.terminalUrl || p.terminalRepo
  || relatedPages.length || comparisons.length
  || (!isHistorical && !isCurrentApp && p.backendDescription),
))

const typeBadge = (() => {
  const t = p.terminalType
  if (t === 'historical') return { label: 'Historical Terminal', cls: 'badge-historical', note: 'Reference entry \u2014 no automated probe data' }
  if (t === 'mux') return { label: 'Multiplexer', cls: 'badge-mux', note: '' }
  if (t === 'lib') return { label: 'Headless Backend', cls: 'badge-backend', note: '' }
  if (t === 'term+lib') return { label: 'App Terminal + Parser Backend', cls: 'badge-dual', note: '' }
  return { label: 'App Terminal', cls: 'badge-app', note: '' }
})()

const crossLinks = {
  'vt100-historical': [
    { text: 'VT100 standard features', link: '/vt100' },
    { text: 'vt100.js (headless backend)', link: '/terminals/vt100-js' },
  ],
  'vt100-js': [
    { text: 'VT100 standard features', link: '/vt100' },
    { text: 'DEC VT100 (historical)', link: '/terminals/vt100-historical' },
  ],
  'vt220-historical': [
    { text: 'VT220 standard features', link: '/vt220' },
  ],
  'xterm-historical': [
    { text: 'Xterm Extensions standard', link: '/xterm-extensions' },
    { text: 'xterm.js (headless backend)', link: '/terminals/xterm-js' },
  ],
  'xterm-js': [
    { text: 'Xterm Extensions standard', link: '/xterm-extensions' },
    { text: 'xterm (historical)', link: '/terminals/xterm-historical' },
  ],
  'kitty': [
    { text: 'Kitty Extensions standard', link: '/kitty-extensions' },
  ],
  'headless-kitty': [
    { text: 'Kitty application results', link: '/terminals/kitty' },
  ],
}
const relatedPages = crossLinks[p.id] ?? []
const options = JSON.parse(p.comparisons ?? '[]')
const comparisons = options.filter(other => other.id)

const breadcrumbParent = (() => {
  const t = p.terminalType
  if (t === 'lib') return { label: 'Parser Backends', link: '/backends' }
  if (t === 'mux') return { label: 'Multiplexers', link: '/multiplexers' }
  if (t === 'historical') return { label: 'Historical', link: '/terminals' }
  return { label: 'Terminals', link: '/terminals' }
})()
</script>

<div class="backend-page">

<nav class="breadcrumb">
  <a href="/terminals">Terminals</a>
  <template v-if="breadcrumbParent.label !== 'Terminals'">
    <span class="sep">›</span>
    <a :href="breadcrumbParent.link">{{ breadcrumbParent.label }}</a>
  </template>
  <span class="sep">›</span>
  <span>{{ pageName }}</span>
</nav>

<h1>{{ pageName }}</h1>

<p v-if="libraryApp" class="library-app">This is {{ libraryApp.copy ? 'a changed copy of ' : '' }}the library inside {{ libraryApp.word }}. Results for the app: <a :href="'/terminals/' + libraryApp.page">{{ libraryApp.word }}</a>.</p>

<p v-if="libraryRun" class="library-app">{{ libraryRun }}</p>

<span :class="['terminal-type-badge', typeBadge.cls]">{{ typeBadge.label }}</span>

<p v-if="typeBadge.note" class="badge-note">{{ typeBadge.note }}</p>

<div v-if="isHistorical" class="historical-badge">
  <span class="historical-icon">&#x1F4DC;</span>
  <span>Historical Terminal · {{ p.year }} · {{ p.manufacturer }}</span>
</div>

<div v-if="isHistorical && p.significance" class="historical-significance">
  <strong>Significance:</strong> {{ p.significance }}
</div>

<p v-if="p.backendCaveat" class="backend-caveat">&#x26A0; {{ p.backendCaveat }}</p>

<p v-if="p.inheritedFrom" class="inherited-note">
  Feature results inherited from
  <a :href="'/terminals/' + p.inheritedFromSlug">{{ p.inheritedFromLabel }}</a>
  &mdash; this terminal uses the same underlying engine and is not probed separately.
</p>

<!-- #45920 (@cpo/term 25 Dec): a page with no selected run has no recorded runs at all (`otherRuns` is [] in that
     case), so the honest sentence is that this terminal has not been tested — not a word about an empty table. -->
<p v-if="!defaultRun && !isHistorical">We haven&rsquo;t tested {{ pageName }} yet.</p>

<section v-if="multipleSystems" class="score-card">
  <h2 class="results-heading">Feature support</h2>
  <div v-for="column in osColumns" :key="column.name" class="measurement-system">
    <p class="selected-run"><PlatformIcon :os="column.measured.os" aria-hidden="true" /> <strong class="run-system">{{ column.measured.platform }}</strong><template v-if="column.measured.versions"> · version <span class="term-version">{{ column.measured.versions }}</span></template> · {{ column.measured.when }}</p>
    <p class="result-share-label"><template v-if="column.summary.results"><a :href="'#system-results-' + column.name" @click="openSystemResults('system-results-' + column.name)">{{ column.summary.results }}</a>{{ column.summary.rest }}</template><template v-else><template v-for="(segment, at) in countSegments(column.summary.text)" :key="at"><span v-if="at > 0"> · </span><span :class="{ 'count-stopgap': segment.stopgap }">{{ segment.text }}</span></template></template></p>
    <SupportBar v-if="column.summary.showBar" :label="facts.name(column.name)" :ids="categoryIds(column.bar)" :describe="describeIn(column.selected)" :version="column.selected" :term-slug="p.id"
      :readout="column.summary.text" />
  </div>
</section>
<p v-if="multipleSystems" class="systems-line">{{ resultsOnSystem }}</p>

<section v-if="measuredBar && !multipleSystems" class="score-card">
  <h2 class="results-heading">Feature support</h2>
  <p class="selected-run"><template v-if="namesSystemOfRun"><PlatformIcon :os="measured.os" aria-hidden="true" /> <strong class="run-system">{{ measured.platform }}</strong><template v-if="measured.versions"> · version <span class="term-version">{{ measured.versions }}</span></template></template><template v-else>{{ pageName }} <span v-if="measured.versions" class="term-version">{{ measured.versions }}</span></template><template v-if="runVariant"> · {{ runVariant }}</template> · {{ measured.when }}</p>
  <p class="result-share-label"><template v-for="(segment, at) in countSegments(summary.text)" :key="at"><span v-if="at > 0"> · </span><span :class="{ 'count-stopgap': segment.stopgap }">{{ segment.text }}</span></template></p>
  <div v-if="summary.showBar" class="term-rows term-rows-single">
    <SupportBar :label="selectedTerminalName" :ids="measuredIds" :describe="describeIn(selectedRun)" :version="selectedRun" :term-slug="p.id"
      :readout="summary.text" />
  </div>
</section>

<div v-for="cat in selectedRun ? categories : []" :key="cat.name" class="category-section">

<h2 :id="cat.name">{{ cat.label }}</h2>

<ResultList :items="featureRows(cat.features)" technical-notes>
  <template #after="{ item }">
    <ResultEvidenceCell :feature-id="item.featureId" :probe-guidance="data.featureDescriptions[item.featureId]?.probe" :feature-name="item.name" :subject-name="item.subjectName"
      :version="item.subject" :cell="item.cell" :off-by-default="item.offByDefault" :tests-in-line="item.testsInLine" :system-in-head="item.systemInHead" display="label" plain-pill>
      <template v-if="item.systems?.length" #below-card>
        <SystemResults :rows="item.systems" />
      </template>
    </ResultEvidenceCell>
  </template>
  <template #marks="{ item }">
    <span v-if="item.comment" class="result-comment">{{ item.comment }}</span>
    <template v-if="item.marks?.length">
      <span class="result-marks-lead">Marks:</span>
      <span v-for="(group, at) in item.marks" :key="at" class="result-mark-group">
        <span v-if="at > 0" class="result-marks-dot" aria-hidden="true">·</span>
        <a v-for="mark in group.marks" :id="mark.anchor" :key="mark.id" class="result-mark-link" :class="'result-mark-link--' + group.tone" :href="mark.href"><span class="result-mark-letter">{{ mark.letter }}</span></a>
        <span v-if="group.word" class="result-mark-word">: {{ group.word }}</span>
      </span>
    </template>
  </template>
</ResultList>

</div>

<details v-if="selectedRun" class="run-context">
  <summary>Technical details</summary>

  <p>Each feature retains its original run, version, suite and measurement date. Source comparison follows the feature's recorded execution and criterion; its suite label stays unchanged.</p>
  <div v-if="recordedRuns.length" class="run-picker">
    <label for="reviewed-run">Composed context or original run</label>
    <select id="reviewed-run" v-model="runSha">
      <option v-if="defaultRun" value="">Composed context (default)</option>
      <option v-for="run in recordedRuns" :key="run.sha256" :value="run.sha256">Original run · {{ runLabel(run) }}</option>
    </select>
    <p>Choosing another record updates this page's counts and evidence. Choices include current configurations and older measurements; the matrix uses the default context.</p>
  </div>

  <ul>
    <li v-for="run in listedRuns" :key="run.runId">Original run <code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · measured {{ plainMeasuredDate(run.measuredAt) }} · suite <code>{{ run.suiteId }}</code> · {{ run.suiteFreshness }} · SHA-256 <code>{{ run.sha256 }}</code></li>
  </ul>
  <div v-for="column in multipleSystems ? osColumns : []" :key="'runs-' + column.name" class="run-context-system">
    <p class="selected-run">{{ column.label }} · {{ column.measured.when }}</p>
    <ul>
      <li v-for="run in column.sources" :key="run.runId">Original run <code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · measured {{ plainMeasuredDate(run.measuredAt) }} · suite <code>{{ run.suiteId }}</code></li>
    </ul>
    <!-- #45920 B5: a system too small for a bar names its results here, and each one opens its own card. -->
    <ul v-if="!column.summary.showBar" :id="'system-results-' + column.name" class="systems-results">
      <li v-for="result in column.results" :key="result.featureId">
        <span class="systems-result-name">{{ result.name }}</span>
        <ResultEvidenceCell :feature-id="result.featureId" :feature-name="result.name" :subject-name="pageName" :version="column.selected" :cell="result.cell" display="label" plain-pill />
      </li>
    </ul>
  </div>
  <dl>
    <dt>Terminal</dt><dd>{{ selectedTerminalName }}</dd>
    <dt>OS</dt><dd>{{ displayOs(selectedRun.subject?.os) }} {{ selectedRun.subject?.osVersion || '' }}</dd>
    <template v-if="observerSwitches"><dt>Observer-only switches</dt><dd><code>{{ observerSwitches }}</code> <a href="/how-it-works/how-we-measure">(changes nothing measured)</a></dd></template>
  </dl>
</details>

<details v-if="hasAbout" class="terminal-about">
  <summary>About {{ aboutApp ? `${aboutApp}, the app` : pageName }}</summary>

  <p v-if="p.terminalDescription" class="terminal-desc">{{ p.terminalDescription }}</p>

  <div v-if="p.terminalBody" class="terminal-body" v-html="bodyHtml"></div>

  <div v-if="!isHistorical && !isCurrentApp && p.backendDescription && p.backendDescription !== p.terminalDescription" class="backend-info">
    <strong>Backend:</strong> {{ p.backendDescription }}
    <span v-if="p.backendType"> ({{ p.backendType }})</span>
    <span v-if="selectedRun || p.version"> · {{ p.version }}</span>
  </div>

  <div class="terminal-links">
    <span v-if="p.terminalUrl"><a :href="p.terminalUrl" target="_blank" rel="noopener">Website</a></span>
    <span v-if="p.terminalRepo"> · <a :href="p.terminalRepo" target="_blank" rel="noopener">Source</a></span>
    <span v-if="p.terminalAuthor && !authorInBody"> · by {{ p.terminalAuthor }}</span>
  </div>

  <div v-if="relatedPages.length" class="see-also">
    See also: <span v-for="(r, i) in relatedPages"><a :href="r.link">{{ r.text }}</a><span v-if="i < relatedPages.length - 1"> · </span></span>
  </div>

  <div v-if="comparisons.length" class="see-also">
    Compare with <span v-for="other in comparisons" :key="other.id"><a :href="'/compare/' + other.id">{{ other.label }}</a> · </span><a href="/compare">All comparisons</a>
  </div>
  <p v-else class="see-also"><a href="/compare">Compare measured terminals</a></p>
</details>

<p class="back-link">
  <a href="/">← Back to matrix</a>
</p>

</div>

<RunHistory v-if="(data.hasWorkingHistory || data.workingHistory) && historySubjects.length" :available="data.hasWorkingHistory" :history="data.workingHistory" :states="data.workingStates" :originals="data.workingOriginals" :subjects="historySubjects" />

<style>
.backend-page {
  max-width: 800px;
}

.run-picker { margin: 1.5rem 0; }
.run-picker label { display: block; font-weight: 600; margin-bottom: 0.5rem; }
.run-picker select { width: 100%; padding: 0.6rem; border: 1px solid var(--vp-c-divider); border-radius: 6px; background: var(--vp-c-bg); }
.run-picker p { font-size: 0.85rem; color: var(--vp-c-text-2); }
.run-context { margin: 1rem 0; }
.run-context summary { cursor: pointer; font-weight: 600; }
.run-context dt { font-weight: 600; margin-top: 0.6rem; }
.run-context dd { margin: 0; overflow-wrap: anywhere; }

.terminal-desc {
  font-size: 1.1em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
  line-height: 1.6;
}

.see-also {
  color: var(--vp-c-text-3);
  font-size: 0.9em;
  margin: 0.5em 0 1em;
}

.see-also a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.see-also a:hover {
  text-decoration: underline;
}

.terminal-links {
  color: var(--vp-c-text-3);
  font-size: 0.9em;
  margin: 0.5em 0 1em;
}

.terminal-links a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.terminal-links a:hover {
  text-decoration: underline;
}

.backend-desc {
  font-size: 1.1em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
}

.backend-meta {
  color: var(--vp-c-text-3);
  font-size: 0.9em;
  margin: 0.5em 0;
}

.backend-meta a {
  color: var(--vp-c-brand-1);
}

.backend-meta code {
  font-size: 0.9em;
}

.terminal-body {
  margin: 1.5em 0;
  color: var(--vp-c-text-2);
  line-height: 1.7;
}

.terminal-body p {
  margin: 0.75em 0;
}

.backend-info {
  color: var(--vp-c-text-3);
  font-size: 0.9em;
  margin: 1em 0;
}

.backend-caveat {
  background: var(--vp-c-warning-soft);
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 0.9em;
  margin: 1em 0;
}

.inherited-note {
  background: var(--vp-c-brand-soft);
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 0.9em;
  margin: 1em 0;
  color: var(--vp-c-text-2);
  border-left: 3px solid var(--vp-c-brand-1);
}

.inherited-note a {
  color: var(--vp-c-brand-1);
  font-weight: 600;
  text-decoration: none;
}

.inherited-note a:hover {
  text-decoration: underline;
}

.score-card {
  background: var(--vp-c-bg-soft);
  border-radius: 8px;
  padding: 1.5em;
  margin: 1.5em 0;
}

.score-card .results-heading {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.25em;
  font-weight: 600;
}

.tier-line { margin: 0.75em 0 0.25em; font-weight: 600; }
.unmeasured { margin: 1em 0; }
.selected-run { margin: 0.5em 0 1em; color: var(--vp-c-text-2); }
.run-system { font-weight: 600; color: var(--vp-c-text-1); }
/* One system's name, count and bar stand together; the space is between the systems. */
.score-card .selected-run { margin: 12px 0 4px; line-height: 1.5; }
.score-card .result-share-label { margin: 0 0 8px; line-height: 1.5; }
.measurement-system + .measurement-system { margin-top: 24px; }
/* #45920 (@cpo/term 2026-12-25): a page that measured two versions says both, and the line may wrap between them; the
   page never scrolls sideways for it. The mono span is nowrap everywhere else, so this is the one place it may break. */
.selected-run .term-version { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: break-word; }
.terminal-about summary { cursor: pointer; font-weight: 600; }
/* #45920 B5: a system too small for a bar lists its results beside their words, each opening its own card. */
.systems-results { margin: 0.4em 0 0; padding-left: 1.1em; }
.systems-results li { margin: 0.2em 0; }
.systems-result-name { margin-right: 0.5em; }

.score-card .run-picker { margin: 1em 0; }
.result-verdict { margin: 1em 0 0.35em; font-weight: 600; }
.result-verdict-detail { font-weight: 400; color: var(--vp-c-text-2); }
.result-share-label { margin: 0 0 0.35em; font-weight: 400; color: var(--vp-c-text-2); }
/* #45920 A4: the count line's stopgap bucket is the same red as the chip it counts. */
.count-stopgap { color: #b91c1c; font-weight: 600; }
.dark .count-stopgap { color: #f87171; }
.term-rows-single { margin: 0.4em 0 0.8em; }
.category-section .result-list { margin: 0.4em 0 1.2em; }

.score-card .result-counts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(95px, 1fr));
  gap: 0.5em 1em;
  padding: 0;
  list-style: none;
}

.score-card .result-counts li {
  margin: 0;
  padding-top: 0.35em;
  border-top: 3px solid;
}
.score-card .result-counts li:nth-child(1) { border-color: #10b981; }
.score-card .result-counts li:nth-child(2) { border-color: #ef4444; }
.score-card .result-counts li:nth-child(3) { border-color: #8b5cf6; }
.score-card .result-counts li:nth-child(4) { border-color: var(--vp-c-text-3); }
.score-card .result-counts li:nth-child(5) { border-color: #a34620; }
.score-card .result-counts strong { display: block; font-size: 1.35em; }
.score-card .result-counts small { display: block; color: var(--vp-c-text-2); font-size: 0.8em; }

.result-counting summary {
  cursor: pointer;
}

.score-detail,
.result-counting {
  margin-top: 0.5em;
  font-size: 0.95em;
}

.category-section {
  margin-top: 2em;
}

/* cell-yes, cell-partial, cell-no, cell-unknown: use shared result-cells.css */

.back-link {
  margin-top: 2em;
  font-size: 0.9em;
}

.back-link a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.back-link a:hover {
  text-decoration: underline;
}

.historical-badge {
  display: flex;
  align-items: center;
  gap: 0.5em;
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 0.75em 1em;
  margin: 0.75em 0 1em;
  font-size: 0.95em;
  color: var(--vp-c-text-2);
}

.historical-icon {
  font-size: 1.3em;
}

.historical-significance {
  color: var(--vp-c-text-2);
  font-size: 0.95em;
  margin: 1em 0;
  padding: 0.75em 1em;
  background: var(--vp-c-bg-soft);
  border-radius: 6px;
  border-left: 3px solid var(--vp-c-brand-1);
}

.terminal-type-badge {
  display: inline-block;
  font-size: 0.8em;
  font-weight: 600;
  padding: 2px 10px;
  border-radius: 999px;
  margin-top: -0.5em;
  margin-bottom: 0.25em;
  line-height: 1.6;
}

.badge-app {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.badge-dual {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.badge-backend {
  background: var(--vp-c-indigo-soft);
  color: var(--vp-c-indigo-1);
}

.badge-mux {
  background: var(--vp-c-purple-soft);
  color: var(--vp-c-purple-1);
}

.badge-historical {
  background: var(--vp-c-yellow-soft);
  color: var(--vp-c-yellow-1);
}

.badge-note {
  font-size: 0.85em;
  color: var(--vp-c-text-3);
  margin-top: 0;
  margin-bottom: 0.5em;
  font-style: italic;
}

.version-history {
  margin-top: 2em;
}

.version-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  margin: 1em 0;
}

.version-table th,
.version-table td {
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.version-table th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
}

.version-name {
  font-family: var(--vp-font-family-mono);
  font-size: 0.95em;
  white-space: nowrap;
}

.version-current .version-name {
  font-weight: 700;
}

.version-bar-cell {
  width: 40%;
}

.version-bar {
  width: 100%;
  height: 12px;
  background: var(--vp-c-bg-soft);
  border-radius: 6px;
  overflow: hidden;
}

.version-bar-fill {
  height: 100%;
  background: #10b981;
  border-radius: 6px;
  transition: width 0.3s ease;
}

.version-pct {
  font-weight: 600;
  white-space: nowrap;
  text-align: right;
}

.version-pct-header {
  text-align: right;
}

.version-counts {
  color: var(--vp-c-text-3);
  white-space: nowrap;
  text-align: right;
}

.version-counts-header {
  text-align: right;
}
</style>
