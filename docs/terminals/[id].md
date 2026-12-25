---
outline: [2, 3]
prev: false
next: false
---

<script setup>
import { useData } from 'vitepress'
import { computed, ref } from 'vue'
import { data } from '../data/probes.data'
import { aggregateCurrentResults, hasCurrentSource, staleCaption, publicResultFor, rollupInputs } from '../data/release-scope.ts'
import { MIN_SUMMARY_RESULTS, terminalSummary, unclearResults } from '../data/result-summary'
import { contextLabel } from '../.vitepress/theme/context-label.ts'
import { displayVersion, displayVersions, displayMeasuredDate as plainMeasuredDate, displayMeasuredRange, displayOs } from '../.vitepress/theme/display-version.ts'
import { categoryIds, categoryOf } from '../data/result-categories.ts'
import { rowFacts } from '../.vitepress/theme/row-facts.ts'
import { featureAnchorId } from '../.vitepress/theme/bar-layout.ts'
import { reflowHistoryWords } from '../data/reflow-history.ts'
import { measuredSourceRuns } from '../data/measured-sources.ts'
import PlatformIcon from '../.vitepress/theme/PlatformIcon.vue'
const { params } = useData()
const p = params.value
const osColumns = JSON.parse(p.osBackends || '[]').map(name => {
  const selected = data.selectedByBackend[name].selected
  return {
    name,
    label: data.meta[name]?.label ?? name,
    selected,
    // #45920 B5 (@cpo/term 2026-12-25): a column with no shown result is not a system this list shows; it is dropped.
    shown: Object.keys(selected?.featureResults ?? {}).length,
    // #38806: the release bar, folded over the live public catalogue like every other current readout.
    bar: data.releaseBars[name],
    summary: terminalSummary(data.releaseBars[name], data.releaseCatalogIds),
    sources: Object.values(selected.sources),
    measured: measurementLine(
      measuredSourceRuns(Object.values(selected.sources), Object.values(selected.featureResults)),
      selected.subject?.os ?? null,
    ),
  }
}).filter((column) => column.shown > 0).sort((a, b) => b.shown - a.shown)
const multipleSystems = osColumns.length > 1
// #45920 B5 (@cpo/term 2026-12-25): the page says which systems its rows carry, and how many results each one has.
const measuredSystems = computed(() =>
  osColumns.map((column) => `${column.shown} on ${displayOs(column.measured.os)}`).join(', ').replace(/,([^,]*)$/, ' and$1'),
)
// #45920 B7 (@cpo/term 2026-12-25): the About text names its author, so the link line repeats it only where the body does not.
const authorInBody = computed(() => Boolean(p.terminalAuthor) && (p.terminalBody ?? '').includes(p.terminalAuthor))

const categories = p.categories ? JSON.parse(p.categories) : []
const defaultRun = data.selectedByBackend[p.backendId]?.selected
const recordedRuns = JSON.parse(p.otherRuns || '[]')
const historySubjects = JSON.parse(p.historySubjects || '[]')
// Empty selection explicitly means composed context; run hashes select original documents only.
const runSha = ref('')
const selectedRun = computed(() => runSha.value ? recordedRuns.find(run => run.sha256 === runSha.value) : defaultRun)
const selectedTerminalName = computed(() => selectedRun.value?.terminalName ?? p.terminalName)
const sourceRuns = computed(() => !selectedRun.value ? [] : 'sources' in selectedRun.value ? Object.values(selectedRun.value.sources) : [selectedRun.value])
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
function featureNote(id) {
  const result = publicResultFor(selectedRun.value, id)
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
function featureRows(features) {
  return features.map(f => {
    const category = categoryOf(measuredBar.value, f.id)
    return {
      id: f.id,
      anchor: featureAnchorId(f.id),
      name: f.name,
      href: '/' + f.category + '/' + f.slug,
      mark: category.mark,
      tone: category.style,
      note: featureNote(f.id) || undefined,
    }
  })
}
const sourceCells = computed(() => Object.values(selectedRun.value?.featureResults ?? {}))
const stale = computed(() => !hasCurrentSource(sourceCells.value))
const staleText = computed(() => !stale.value ? '' : sourceCells.value.some(cell => cell.sourceComparison?.state === 'changed')
  ? 'The test code has changed since these results were recorded. Running the tests again may give different results.'
  : 'We can’t tell whether these results used the current test code.')
const runtimeDetails = computed(() => [...new Set(sourceCells.value.map(cell => cell.runtimeComparison?.detail ?? 'Collector runtime: unknown (not recorded)'))])
// #38757: the line names the terminal as the home list does (name, platform icon, version in mono), then the date.
function measurementLine(runs, os) {
  return {
    os,
    platform: displayOs(os),
    versions: displayVersions(runs).join(', '),
    when: runs.length ? `measured ${displayMeasuredRange(runs.map(run => run.measuredAt))}` : 'measurement date not recorded',
  }
}
// #45920 B1 (@cpo/term 2026-12-25): the version and date line names only runs that supply a shown result.
const headerRuns = computed(() =>
  measuredSourceRuns(
    sourceRuns.value,
    selectedRun.value?.featureResults ? Object.values(selectedRun.value.featureResults) : undefined,
  ),
)
const measured = computed(() => measurementLine(headerRuns.value, selectedRun.value?.subject?.os ?? facts.os(p.backendId)))
function runLabel(run) {
  return `${run.terminalName ? `${run.terminalName} ` : ''}${displayVersion(run.subject.version)} · ${run.subject.os || 'OS not recorded'} · ${run.subject.permissions || 'No permission override recorded'} · ${run.sha256.slice(0, 8)}`
}

function featureTooltip(f) {
  const parts = [f.name]
  if (f.tags?.length) parts.push('Tags: ' + f.tags.join(', '))
  if (f.specUrl) parts.push('Spec: ' + f.specUrl.replace(/^https?:\/\//, ''))
  return parts.join('\n')
}

const isHistorical = p.historical === 'true'
const isCurrentApp = !isHistorical && (p.terminalType === 'term' || p.terminalType === 'term+lib')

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
const unavailable = options.filter(other => !other.id).map(other => other.label)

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
  <span>{{ p.terminalName }}</span>
</nav>

# {{ p.terminalName }}

<span :class="['terminal-type-badge', typeBadge.cls]">{{ typeBadge.label }}</span>

<p v-if="typeBadge.note" class="badge-note">{{ typeBadge.note }}</p>

<div v-if="isHistorical" class="historical-badge">
  <span class="historical-icon">&#x1F4DC;</span>
  <span>Historical Terminal · {{ p.year }} · {{ p.manufacturer }}</span>
</div>

<p v-if="p.inheritedFrom" class="inherited-note">
  Feature results inherited from
  <a :href="'/terminals/' + p.inheritedFromSlug">{{ p.inheritedFromLabel }}</a>
  &mdash; this terminal uses the same underlying engine and is not probed separately.
</p>

<p v-if="!defaultRun && !isHistorical">No result is selected for the main {{ p.terminalType === 'lib' ? 'library' : p.terminalType === 'mux' ? 'multiplexer' : 'application' }} table.</p>

<section v-if="multipleSystems" class="score-card">
  <h2 class="results-heading">Feature support</h2>
  <p class="systems-line">Results: {{ measuredSystems }}.</p>
  <div v-for="column in osColumns.slice(0, 1)" :key="column.name" class="measurement-system">
    <p class="selected-run">{{ p.terminalName }} <PlatformIcon :os="column.measured.os" :platform="column.measured.platform">({{ column.measured.platform }})</PlatformIcon> <span v-if="column.measured.versions" class="term-version">{{ column.measured.versions }}</span> · {{ column.measured.when }}</p>
    <p class="result-share-label">{{ column.summary.text }}</p>
    <p v-if="column.summary.showBar" class="result-detail">{{ unclearResults(column.bar.counts) }}</p>
    <SupportBar v-if="column.summary.showBar" :label="facts.name(column.name)" :ids="categoryIds(column.bar)" :describe="describeIn(column.selected)" :version="column.selected" :term-slug="p.id"
      :readout="column.summary.text" />
  </div>
</section>

<section v-if="measuredBar && !multipleSystems" class="score-card">
  <h2 class="results-heading">Feature support</h2>
  <p class="selected-run">{{ selectedTerminalName }} <PlatformIcon :os="measured.os" :platform="measured.platform">({{ measured.platform }})</PlatformIcon> <span v-if="measured.versions" class="term-version">{{ measured.versions }}</span> · {{ measured.when }}</p>
  <p class="result-share-label">{{ summary.text }}<template v-if="summary.showBar"> · {{ unclearResults(measuredBar.counts) }}</template></p>
  <div v-if="summary.showBar" class="term-rows term-rows-single">
    <SupportBar :label="selectedTerminalName" :ids="measuredIds" :describe="describeIn(selectedRun)" :version="selectedRun" :term-slug="p.id"
      :readout="summary.text" />
  </div>
</section>

<div v-for="cat in selectedRun ? categories : []" :key="cat.name" class="category-section">

<h2 :id="cat.name">{{ cat.label }}</h2>

<ResultList v-if="!multipleSystems" :items="featureRows(cat.features)" technical-notes>
  <template #after="{ item }">
    <ResultEvidenceCell :feature-id="item.id" :probe-guidance="data.featureDescriptions[item.id]?.probe" :feature-name="item.name" :subject-name="selectedRun.terminalName ?? p.backendName"
      :version="selectedRun" :cell="publicResultFor(selectedRun, item.id)" display="label" />
  </template>
</ResultList>
<table v-else class="feature-table">
  <thead>
    <tr>
      <th>Feature</th>
      <th v-for="column in osColumns" :key="column.name">{{ column.label }}</th>
    </tr>
  </thead>
  <tbody>
    <tr v-for="f in cat.features" :key="f.id" :id="featureAnchorId(f.id)">
      <td :data-tooltip="featureTooltip(f)"><a :href="'/' + f.category + '/' + f.slug">{{ f.name }}</a></td>
      <td v-for="column in osColumns" :key="column.name" class="result-cell"><ResultEvidenceCell :feature-id="f.id" :probe-guidance="data.featureDescriptions[f.id]?.probe" :feature-name="f.name" :subject-name="column.label"
        :version="column.selected" :cell="publicResultFor(column.selected, f.id)" display="text" /></td>
    </tr>
  </tbody>
</table>

</div>

<details v-if="selectedRun" class="run-context">
  <summary>Technical details</summary>

  <p>Each feature retains its original run, version, suite and measurement date. Source comparison follows the feature's recorded execution and criterion; its suite label stays unchanged.</p>
  <p v-if="stale" class="stale-line">{{ staleText }}</p>
  <p v-for="detail in runtimeDetails" :key="detail">{{ detail }}</p>
  <div v-if="recordedRuns.length" class="run-picker">
    <label for="reviewed-run">Composed context or original run</label>
    <select id="reviewed-run" v-model="runSha">
      <option v-if="defaultRun" value="">Composed context (default)</option>
      <option v-for="run in recordedRuns" :key="run.sha256" :value="run.sha256">Original run · {{ runLabel(run) }}</option>
    </select>
    <p>Choosing another record updates this page's counts and evidence. Choices include current configurations and older measurements; the matrix uses the default context.</p>
  </div>

  <ul>
    <li v-for="run in sourceRuns" :key="run.runId">Original run <code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · measured {{ plainMeasuredDate(run.measuredAt) }} · suite <code>{{ run.suiteId }}</code> · {{ run.suiteFreshness }} · SHA-256 <code>{{ run.sha256 }}</code></li>
  </ul>
  <div v-for="column in multipleSystems ? osColumns : []" :key="column.name" class="run-context-system">
    <p class="selected-run">{{ column.label }} · {{ column.measured.when }}</p>
    <ul>
      <li v-for="run in column.sources" :key="run.runId">Original run <code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · measured {{ plainMeasuredDate(run.measuredAt) }} · suite <code>{{ run.suiteId }}</code></li>
    </ul>
  </div>
  <dl>
    <dt>Terminal</dt><dd>{{ selectedTerminalName }}</dd>
    <dt>OS</dt><dd>{{ displayOs(selectedRun.subject?.os) }} {{ selectedRun.subject?.osVersion || '' }}</dd>
    <template v-if="observerSwitches"><dt>Observer-only switches</dt><dd><code>{{ observerSwitches }}</code> <a href="/how-it-works/how-we-measure">(changes nothing measured)</a></dd></template>
  </dl>
</details>

<details v-if="p.terminalBody" class="terminal-about">
  <summary>About {{ p.terminalName }}</summary>

  <p v-if="p.terminalDescription" class="terminal-desc">{{ p.terminalDescription }}</p>

  <div v-html="p.terminalBody" class="terminal-body"></div>

  <div v-if="isHistorical && p.significance" class="historical-significance">
    <strong>Significance:</strong> {{ p.significance }}
  </div>

  <div v-if="!isHistorical && !isCurrentApp && p.backendDescription" class="backend-info">
    <strong>Backend:</strong> {{ p.backendDescription }}
    <span v-if="p.backendType"> ({{ p.backendType }})</span>
    <span v-if="selectedRun || p.version"> · {{ p.version }}</span>
  </div>

  <p v-if="p.backendCaveat" class="backend-caveat">&#x26A0; {{ p.backendCaveat }}</p>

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
  <p v-else><a href="/compare">Compare measured terminals</a></p>
  <p v-if="unavailable.length">We have fewer than {{ MIN_SUMMARY_RESULTS }} results to compare with {{ comparisons.length ? unavailable.join(', ') : 'any other terminal' }} on the same system.</p>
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
.stale-line { margin: 0 0 0.5em; color: var(--vp-c-text-2); }
.unmeasured { margin: 1em 0; }
.selected-run { margin: 0.5em 0 1em; color: var(--vp-c-text-2); }
.terminal-about summary, .analysis summary { cursor: pointer; font-weight: 600; }

.score-card .run-picker { margin: 1em 0; }
.result-verdict { margin: 1em 0 0.35em; font-weight: 600; }
.result-verdict-detail { font-weight: 400; color: var(--vp-c-text-2); }
.score-card .result-detail { font-size: 0.9em; margin: 0; }
.result-share-label { margin: 0 0 0.35em; font-weight: 400; color: var(--vp-c-text-2); }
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

.feature-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  margin: 1em 0;
}

.feature-table th,
.feature-table td {
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.feature-table th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
}

.feature-table a {
  color: inherit;
  text-decoration: none;
}

.feature-table a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.result-cell {
  font-weight: 600;
  white-space: nowrap;
}


@media (max-width: 640px) {
  .backend-page .feature-table td:first-child {
    overflow-wrap: anywhere;
  }

  .backend-page .feature-table th:last-child,
  .backend-page .feature-table .note-cell {
    display: none;
  }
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
