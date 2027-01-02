---
outline: [2, 3]
prev: false
next: false
---

<script setup>
import { publicResultFor } from '/data/release-scope'
import { resultNote } from '/data/row-note'
import { terminalSummary } from '/data/result-summary'
import { useData } from 'vitepress'
import { data } from '/data/probes.data'
import { displayVersion, displayMeasuredDate, displayOs } from '/.vitepress/theme/display-version.ts'
import { featureAnchorId } from '/.vitepress/theme/bar-layout.ts'
import AppComparison from '/.vitepress/theme/AppComparison.vue'
const { params } = useData()
const p = params.value
const osColumns = JSON.parse(p.osBackends || '[]').map(name => ({
  name,
  label: data.meta[name]?.label ?? name,
  selected: data.selectedByBackend[name].selected,
  bar: data.releaseBars[name],
}))
// Several runs of one day and version are one line.
const measured = ({ selected }) => [...new Set(Object.values(selected.sources).map(({ measuredAt, subject }) =>
  [displayMeasuredDate(measuredAt), displayVersion(subject.version), displayOs(subject.os)].join(' · ')))]
const multipleSystems = osColumns.length > 2
const comparisonPairs = JSON.parse(p.comparisonPairs || '[]')

const categories = JSON.parse(p.categories)
// Rows a library isn't graded on: its count line leaves them out, so the page says what their mark is.
const appOnly = Math.max(...[p.termAId, p.termBId].map(id => data.releaseBars[id]?.idsByState['app-only']?.length ?? 0))

function diffClass(f) {
  return f.comparable && ((f.resultA === 'yes' && f.resultB === 'no') || (f.resultA === 'no' && f.resultB === 'yes')) ? 'diff-row' : ''
}

function featureTooltip(f) {
  const { tags, url } = data.featureDescriptions[f.id] ?? {}
  const parts = [f.name]
  if (tags?.length) parts.push('Tags: ' + tags.join(', '))
  if (url) parts.push('Spec: ' + url.replace(/^https?:\/\//, ''))
  return parts.join('\n')
}

function termTooltip(label, description, type, url) {
  const parts = []
  if (description) parts.push(description)
  if (type) parts.push('Type: ' + type)
  if (url) parts.push(url)
  return parts.join('\n') || label
}

// Only opposing results with a recorded value, measured by the same method, establish a difference.
const onlyAFeatures = []
const onlyBFeatures = []
for (const cat of categories) {
  for (const f of cat.features) {
    if (f.comparable && f.resultA === 'yes' && f.resultB === 'no') onlyAFeatures.push({ ...f, categoryLabel: cat.label })
    if (f.comparable && f.resultB === 'yes' && f.resultA === 'no') onlyBFeatures.push({ ...f, categoryLabel: cat.label })
  }
}
// #37761: compare's feature lists are result lists; the words stay in the script, away from the glossary linker.
/** Under which condition this side has the feature or not: "off by default", "the app supplies the color". */
function noteOf(featureId, id) {
  const selected = data.selectedByBackend[id]?.selected
  return resultNote(featureId, selected, publicResultFor(selected, featureId))
}
function onlyRows(features) {
  return features.map(f => {
    const sides = [[p.termAId, p.termALabel], [p.termBId, p.termBLabel]].flatMap(([id, label]) => {
      const note = noteOf(f.id, id)
      return note ? [label + ': ' + note] : []
    })
    return { id: f.id, name: f.name, href: '/' + f.category + '/' + f.slug, note: [f.categoryLabel, ...sides].join(' · ') }
  })
}
function differenceRows(pair) {
  const word = (feature, result, id) => [result === 'yes' ? 'Supported' : 'Unsupported', noteOf(feature.id, id)].filter(Boolean).join(', ')
  return pair.differences.map(feature => ({
    id: feature.id,
    name: feature.name,
    href: '/' + feature.category + '/' + feature.slug,
    mark: feature.resultA === 'yes' ? '✓' : '✗',
    tone: feature.resultA === 'yes' ? 'yes' : 'fail',
    note: pair.labelA + ': ' + word(feature, feature.resultA, pair.idA) + ' · ' + pair.labelB + ': ' + word(feature, feature.resultB, pair.idB),
  }))
}
</script>

<AppComparison v-if="p.appPair === 'true'" :comparison="p" />

<div v-else class="compare-page">

<nav class="breadcrumb">
  <a href="/compare">Compare</a>
  <span class="sep">›</span>
  <span>{{ multipleSystems ? p.pairTitle : p.termALabel + ' vs ' + p.termBLabel }}</span>
</nav>

<h1>{{ multipleSystems ? p.pairTitle : p.termALabel + ' vs ' + p.termBLabel }}</h1>

<p v-if="multipleSystems" class="compare-scope">Each column shows results for one operating system. We count differences only when both tests used the same setup and method.</p>
<p v-else-if="p.comparableScope === 'true'" class="compare-scope">
  Each total covers the features tested at the time. We count differences only when both tests used the same setup and method.
</p>
<p v-else class="compare-scope compare-scope--limited">
  The tests used different setups, or some setup details are missing. We show the results side by side because we can’t tell whether the setup explains a difference.
</p>

## Summary

<div v-if="multipleSystems" class="compare-table-scroll">
  <table class="compare-table">
    <thead><tr><th>Measurement</th><th v-for="column in osColumns" :key="column.name">{{ column.label }}</th></tr></thead>
    <tbody>
      <tr><th>Results</th><td v-for="column in osColumns" :key="column.name">{{ terminalSummary(column.bar, data.releaseCatalogIds).text }}</td></tr>
      <tr><th>Measured</th><td v-for="column in osColumns" :key="column.name"><ul><li v-for="line in measured(column)" :key="line">{{ line }}</li></ul></td></tr>
    </tbody>
  </table>
</div>

<div v-else class="compare-summary">
  <div class="compare-card">
    <a :href="'/terminals/' + p.termASlug" class="compare-card-link">
      <h3>{{ p.termALabel }}</h3>
    </a>
    <p class="compare-context"><strong>Source versions: {{ p.termAVersion }}</strong> · {{ p.termAKind }} · {{ displayOs(p.termAOs) }} {{ p.termAOsVersion }}</p>
    <div class="compare-score">{{ p.termAReadout }}</div>
    <details class="compare-run-details"><summary>Technical details</summary><dl class="compare-context-details">
      <dt>Source suites</dt><dd>{{ p.termASuite }} · {{ p.termASuiteComplete === 'true' ? 'complete' : 'incomplete' }}</dd>
      <dt>Original sources</dt><dd><ul><li v-for="run in JSON.parse(p.termASources)" :key="run.runId"><code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · {{ run.measuredAt }} · suite <code>{{ run.suiteId }}</code></li></ul></dd>
    </dl></details>
  </div>
  <div class="compare-vs">vs</div>
  <div class="compare-card">
    <a :href="'/terminals/' + p.termBSlug" class="compare-card-link">
      <h3>{{ p.termBLabel }}</h3>
    </a>
    <p class="compare-context"><strong>Source versions: {{ p.termBVersion }}</strong> · {{ p.termBKind }} · {{ displayOs(p.termBOs) }} {{ p.termBOsVersion }}</p>
    <div class="compare-score">{{ p.termBReadout }}</div>
    <details class="compare-run-details"><summary>Technical details</summary><dl class="compare-context-details">
      <dt>Source suites</dt><dd>{{ p.termBSuite }} · {{ p.termBSuiteComplete === 'true' ? 'complete' : 'incomplete' }}</dd>
      <dt>Original sources</dt><dd><ul><li v-for="run in JSON.parse(p.termBSources)" :key="run.runId"><code>{{ run.runId }}</code> · {{ displayVersion(run.subject.version) }} · {{ run.measuredAt }} · suite <code>{{ run.suiteId }}</code></li></ul></dd>
    </dl></details>
  </div>
</div>

<p v-if="!multipleSystems && p.comparableScope === 'true' && p.jointConclusive !== '0'" class="compare-diff-summary">{{ p.differ }} {{ Number(p.differ) === 1 ? 'difference' : 'differences' }} among {{ p.jointConclusive }} shared {{ Number(p.jointConclusive) === 1 ? 'feature' : 'features' }} measured by the same method</p>

## Feature Comparison

<p v-if="appOnly">□ marks the {{ appOnly }} {{ appOnly === 1 ? 'feature' : 'features' }} only an app can show; a library has no result there.</p>

<div v-for="cat in categories" :key="cat.name" class="compare-category">

<h3 :id="cat.name">{{ cat.label }}</h3>

<div class="compare-table-scroll">
<table class="compare-table">
  <thead>
    <tr>
      <th class="feature-col">Feature</th>
      <template v-if="multipleSystems"><th v-for="column in osColumns" :key="column.name">{{ column.label }}</th></template>
      <template v-else>
      <th :data-tooltip="termTooltip(p.termALabel, p.termADescription, p.termAType, p.termAUrl)">
        <a :href="'/terminals/' + p.termASlug">{{ p.termALabel }}</a>
      </th>
      <th :data-tooltip="termTooltip(p.termBLabel, p.termBDescription, p.termBType, p.termBUrl)">
        <a :href="'/terminals/' + p.termBSlug">{{ p.termBLabel }}</a>
      </th>
      </template>
    </tr>
  </thead>
  <tbody>
    <tr v-for="f in cat.features" :key="f.id" :id="featureAnchorId(f.id)" :class="multipleSystems ? '' : diffClass(f)">
      <td class="feature-name" :data-tooltip="featureTooltip(f)"><a :href="'/' + f.category + '/' + f.slug">{{ f.name }}</a></td>
      <template v-if="multipleSystems"><td v-for="column in osColumns" :key="column.name"><ResultEvidenceCell note-below :feature-id="f.id" :probe-guidance="data.featureDescriptions[f.id]?.probe" :feature-name="f.name" :subject-name="column.label"
        :version="column.selected" :cell="publicResultFor(column.selected, f.id)" /></td></template>
      <template v-else>
      <td><ResultEvidenceCell note-below :feature-id="f.id" :probe-guidance="data.featureDescriptions[f.id]?.probe" :feature-name="f.name" :subject-name="p.termALabel"
        :version="data.selectedByBackend[p.termAId]?.selected" :cell="publicResultFor(data.selectedByBackend[p.termAId]?.selected, f.id)" /></td>
      <td><ResultEvidenceCell note-below :feature-id="f.id" :probe-guidance="data.featureDescriptions[f.id]?.probe" :feature-name="f.name" :subject-name="p.termBLabel"
        :version="data.selectedByBackend[p.termBId]?.selected" :cell="publicResultFor(data.selectedByBackend[p.termBId]?.selected, f.id)" /></td>
      </template>
    </tr>
  </tbody>
</table>
</div>

</div>

<div v-if="!multipleSystems && onlyAFeatures.length > 0">

<h2 id="only-left">Supported in {{ p.termALabel }}, unsupported in {{ p.termBLabel }}</h2>

<p class="only-in-desc">{{ onlyAFeatures.length }} comparable observations support this difference:</p>

<ResultList :items="onlyRows(onlyAFeatures)" mark="✓" tone="yes" />

</div>

<div v-if="!multipleSystems && onlyBFeatures.length > 0">

<h2 id="only-right">Supported in {{ p.termBLabel }}, unsupported in {{ p.termALabel }}</h2>

<p class="only-in-desc">{{ onlyBFeatures.length }} comparable observations support this difference:</p>

<ResultList :items="onlyRows(onlyBFeatures)" mark="✓" tone="yes" />

</div>

<div v-if="multipleSystems">
  <section v-for="pair in comparisonPairs" :key="pair.labelA + pair.labelB">
    <h2>{{ pair.labelA }} vs {{ pair.labelB }}</h2>
    <p v-if="pair.comparable">{{ pair.differ }} {{ pair.differ === 1 ? 'difference' : 'differences' }} among {{ pair.conclusive }} shared {{ pair.conclusive === 1 ? 'feature' : 'features' }} measured by the same method.</p>
    <p v-else>We can’t confirm that both tests used the same setup.</p>
    <ResultList v-if="pair.differences.length" :items="differenceRows(pair)" />
  </section>
</div>

<p class="back-link">
  <a href="/">← Back to matrix</a>
</p>

</div>

<style>
.compare-page {
  max-width: 900px;
}

.compare-scope {
  padding: 0.75em 1em;
  border-left: 3px solid var(--vp-c-brand-1);
  background: var(--vp-c-bg-soft);
}

.compare-scope--limited {
  border-left-color: var(--vp-c-warning-1);
}

.compare-summary {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 2em;
  margin: 2em 0;
}

.compare-card {
  flex: 1 1 0;
  min-width: 0;
  box-sizing: border-box;
  text-align: center;
  padding: 1.5em 2em;
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}

.compare-context {
  overflow-wrap: anywhere;
}

.compare-run-details {
  margin-top: 0.75em;
  text-align: left;
  font-size: 0.9em;
}

.compare-run-details summary {
  cursor: pointer;
}

.compare-context-details {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.25em 0.5em;
  text-align: left;
  font-size: 0.8em;
}

.compare-context-details dt {
  color: var(--vp-c-text-2);
}

.compare-context-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.compare-card h3 {
  margin: 0 0 0.5em;
  font-size: 1.2em;
}

.compare-card-link {
  color: inherit;
  text-decoration: none;
}

.compare-card-link:hover h3 {
  color: var(--vp-c-brand-1);
}

.compare-score {
  font-size: 1.4em;
  font-weight: 700;
  color: var(--vp-c-brand-1);
  line-height: 1;
}

.compare-pct {
  font-size: 0.4em;
  color: var(--vp-c-text-3);
}

.compare-detail {
  margin-top: 0.3em;
  font-size: 0.9em;
  color: var(--vp-c-text-2);
}

.compare-partial {
  font-size: 0.85em;
  color: #f59e0b;
}

.compare-vs {
  flex: 0 0 auto;
  align-self: center;
  font-size: 1.2em;
  color: var(--vp-c-text-3);
  font-weight: 600;
}

.compare-diff-summary {
  text-align: center;
  color: var(--vp-c-text-3);
  font-size: 0.95em;
}

.compare-category {
  margin-top: 2em;
}

.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  margin: 1em 0;
}

.compare-table-scroll {
  max-width: 100%;
  overflow-x: auto;
}

@media (max-width: 640px) {
  .compare-summary {
    flex-direction: column;
    gap: 0.75em;
  }

  .compare-card {
    flex: 0 0 auto;
    width: 100%;
    min-width: 0;
  }
}

.compare-table th,
.compare-table td {
  padding: 6px 12px;
  border: 1px solid var(--vp-c-divider);
}

.compare-table th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
  text-align: center;
  font-size: 0.95em;
}

.compare-table th a {
  color: inherit;
  text-decoration: none;
}

.compare-table th a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.feature-col {
  text-align: left !important;
}

.feature-name {
  text-align: left !important;
  white-space: nowrap;
}

.feature-name a {
  color: inherit;
  text-decoration: none;
}

.feature-name a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.compare-table td {
  text-align: center;
}

.compare-table .result-evidence:has(.result-evidence__below) {
  align-items: center;
}

/* cell-yes, cell-no, cell-partial, cell-unknown, cell-link, diff-row
   are in shared theme/result-cells.css */

.only-in-desc {
  color: var(--vp-c-text-2);
  font-size: 0.95em;
}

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
</style>
