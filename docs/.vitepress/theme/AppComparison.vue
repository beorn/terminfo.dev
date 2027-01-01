<script setup lang="ts">
import { computed, ref } from "vue"
import { data } from "../../data/probes.data"
import { publicResultFor } from "../../data/release-scope"
import { resultNote } from "../../data/row-note"
import { displayOs } from "./display-version"
import { featureAnchorId } from "./bar-layout"
import ResultEvidenceCell from "./ResultEvidenceCell.vue"
import ResultList from "./ResultList.vue"

type CompareParams = Readonly<Record<string, string>>
type Row = {
  id: string
  name: string
  slug: string
  category: string
  resultA: "yes" | "no" | "unknown"
  resultB: "yes" | "no" | "unknown"
  comparable: boolean
}

const props = defineProps<{ comparison: CompareParams }>()
const platform = ref(props.comparison.termAOs)
const platforms = computed<CompareParams[]>(() => [props.comparison, ...JSON.parse(props.comparison.appAlternates)])
const current = computed(() => platforms.value.find((pair) => pair.termAOs === platform.value) ?? props.comparison)
const categories = computed<{ name: string; label: string; features: Row[] }[]>(() =>
  JSON.parse(current.value.categories),
)
const matched = computed(() => categories.value.flatMap(({ features }) => features.filter((row) => row.comparable)))
const bothSupport = computed(() => matched.value.filter((row) => row.resultA === "yes" && row.resultB === "yes"))
const neitherSupports = computed(() => matched.value.filter((row) => row.resultA === "no" && row.resultB === "no"))
const onlyA = computed(() => Number(current.value.supportedA) - bothSupport.value.length)
const onlyB = computed(() => Number(current.value.supportedB) - bothSupport.value.length)
const differences = computed(() =>
  categories.value.flatMap((category) => {
    const rows = category.features.filter((row) => row.comparable && row.resultA !== row.resultB)
    return rows.length ? [{ ...category, rows }] : []
  }),
)
const omissions = computed<Record<string, number>>(() => JSON.parse(current.value.omitted))
const omittedCount = computed(() => Object.values(omissions.value).reduce((total, count) => total + count, 0))
const sides = computed(() =>
  (["A", "B"] as const).map((side) => {
    const pair = current.value
    return {
      side,
      label: pair[`appLabel${side}`],
      slug: pair[`term${side}Slug`],
      version: pair[`term${side}Version`],
      selected: data.selectedByBackend[pair[`term${side}Id`]].selected,
      configurationRuns: JSON.parse(pair[`configurationRuns${side}`]) as (string | null)[],
      measuredPlatforms: (JSON.parse(props.comparison[`measuredPlatforms${side}`]) as string[]).map(displayOs),
    }
  }),
)

/**
 * #45920 (@cpo/term 09:11Z, P3): where both numbers are the same, the two sentences said one thing twice ("a yes or no
 * for 193 … we compared 193"). One sentence then; where they differ the second number is news and stays.
 */
const countSentence = computed(() => {
  const decided = Number(current.value.bothDecided)
  const compared = Number(current.value.jointConclusive)
  const differ = Number(current.value.differ)
  const featureWord = decided === 1 ? "feature" : "features"
  return decided === compared
    ? `Both apps gave a yes or no for ${decided} ${featureWord}, measured by the same method; ${differ} differ.`
    : `Both apps gave a yes or no for ${decided} ${featureWord}. We compared the ${compared} measured by the same method. The results differ for ${differ}.`
})

function featureLink(row: Row) {
  return `/${row.category}/${row.slug}`
}

/** "iTerm2: off by default" beside a name both lists give without a card: under which condition each app has it, or not. */
function sideNotes(row: Row): string | undefined {
  const notes = sides.value.flatMap(({ label, selected }) => {
    const note = resultNote(row.id, selected, publicResultFor(selected, row.id))
    return note ? [`${label}: ${note}`] : []
  })
  return notes.length > 0 ? notes.join(" · ") : undefined
}

function featureLinks(rows: Row[]) {
  return rows.map((row) => ({ id: row.id, name: row.name, href: featureLink(row), note: sideNotes(row) }))
}
</script>

<template>
  <article class="app-comparison">
    <nav aria-label="Breadcrumb" class="breadcrumb">
      <a href="/compare">Compare</a><span aria-hidden="true">›</span><span>{{ current.pairTitle }}</span>
    </nav>
    <h1>{{ current.pairTitle }}</h1>

    <div v-if="comparison.appSharedOs === 'true'" class="comparison-platform">
      <label v-if="platforms.length > 1">
        Operating system
        <select v-model="platform">
          <option v-for="pair in platforms" :key="pair.termAOs" :value="pair.termAOs">
            {{ displayOs(pair.termAOs) }}
          </option>
        </select>
      </label>
      <span v-else>{{ displayOs(current.termAOs) }}</span>
      <span class="comparison-versions">{{ sides[0].version }} vs {{ sides[1].version }}</span>
    </div>

    <p v-if="Number(current.jointConclusive)" class="comparison-lead">
      <strong>{{ current.appLabelB }}</strong> alone supports <strong>{{ onlyB }}</strong>
      {{ onlyB === 1 ? "feature" : "features" }}, <strong>{{ current.appLabelA }}</strong> alone supports
      <strong>{{ onlyA }}</strong>, and <strong>{{ bothSupport.length + neitherSupports.length }}</strong> match.
    </p>
    <div v-if="comparison.appSharedOs !== 'true'" class="comparison-unavailable">
      <p>The apps have no recorded measurements on a shared operating system.</p>
      <ul>
        <li v-for="side in sides" :key="side.side">
          <a :href="'/terminals/' + side.slug">{{ side.label }}</a> was measured
          {{ side.measuredPlatforms.length === 1 && side.measuredPlatforms[0] !== "Not recorded" ? "only " : "" }}on
          {{ side.measuredPlatforms.join(", ") }}.
        </li>
      </ul>
    </div>
    <p v-else-if="!Number(current.jointConclusive)">The available measurements yielded zero comparable results.</p>
    <p class="comparison-count" data-comparison-count>{{ countSentence }}</p>

    <section v-if="differences.length" aria-labelledby="difference-heading" class="comparison-differences">
      <h2 id="difference-heading">Where do {{ current.appLabelA }} and {{ current.appLabelB }} differ?</h2>
      <section v-for="category in differences" :key="category.name" class="comparison-category">
        <h3 :id="category.name">{{ category.label }}</h3>
        <ul>
          <li v-for="row in category.rows" :id="featureAnchorId(row.id)" :key="row.id" class="comparison-row">
            <a :href="featureLink(row)" class="comparison-feature">{{ row.name }}</a>
            <div v-for="side in sides" :key="side.side" class="comparison-result">
              <span>{{ side.label }}</span>
              <ResultEvidenceCell
                note-below
                plain-pill
                :feature-id="row.id"
                :feature-name="row.name"
                :probe-guidance="data.featureDescriptions[row.id]?.probe"
                :subject-name="side.label"
                :version="side.selected"
                :cell="publicResultFor(side.selected, row.id)"
                display="text"
              />
            </div>
          </li>
        </ul>
      </section>
    </section>

    <div v-if="Number(current.jointConclusive)" class="comparison-details">
      <details>
        <summary>Both support ({{ bothSupport.length }})</summary>
        <ResultList :items="featureLinks(bothSupport)" mark="✓" tone="yes" />
      </details>
      <details>
        <summary>Neither supports ({{ neitherSupports.length }})</summary>
        <ResultList :items="featureLinks(neitherSupports)" mark="✗" tone="fail" />
      </details>
    </div>

    <div class="comparison-details">
      <details v-if="omittedCount">
        <summary>Omitted measurements ({{ omittedCount }})</summary>
        <p>
          Decided pairs have a Supported or Unsupported result on both sides. Comparable pairs also share scope and
          method.
        </p>
        <ul>
          <li v-for="(count, reason) in omissions" :key="reason">{{ reason }} ({{ count }})</li>
        </ul>
      </details>
      <details v-if="matched.length">
        <summary>Configurations used in the comparison</summary>
        <dl>
          <template v-for="side in sides" :key="side.side">
            <dt>
              <a :href="'/terminals/' + side.slug">{{ side.label }}</a>
            </dt>
            <dd v-for="runId in side.configurationRuns" :key="runId ?? 'unrecorded'">
              <template v-if="runId">Configuration recorded in run <code>{{ runId }}</code></template>
              <template v-else>Some measurements have no recorded configuration</template>
            </dd>
          </template>
        </dl>
      </details>
    </div>
  </article>
</template>

<style scoped>
.app-comparison .breadcrumb,
.comparison-platform {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 12px;
  color: var(--vp-c-text-2);
  font-size: 0.875rem;
}

.app-comparison h1 {
  margin-top: 20px;
}

.comparison-platform {
  margin-top: 12px;
}

.comparison-platform select {
  margin-left: 6px;
  padding: 2px 7px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
}

.comparison-versions {
  font-family: var(--vp-font-family-mono);
}

.comparison-lead {
  margin: 20px 0 6px;
  font-size: 1.125rem;
  line-height: 1.55;
}

.comparison-count {
  margin: 0;
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}

.comparison-category h3 {
  margin: 24px 0 8px;
}

.comparison-category ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.comparison-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(110px, 0.52fr) minmax(110px, 0.52fr);
  align-items: baseline;
  gap: 8px 12px;
  margin: 0;
  padding: 9px 0;
  border-bottom: 1px solid var(--vp-c-divider);
  scroll-margin-top: calc(var(--vp-nav-height) + 12px);
}

.comparison-feature {
  font-weight: 550;
}

.comparison-result {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 6px;
  font-size: 0.825rem;
}

.comparison-details {
  margin-top: 24px;
}

.comparison-details details {
  border-top: 1px solid var(--vp-c-divider);
  padding: 10px 0;
}

.comparison-details summary {
  cursor: pointer;
  font-weight: 550;
}

.comparison-details dd {
  margin: 4px 0 12px;
  overflow-wrap: anywhere;
}

@media (max-width: 600px) {
  .comparison-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 2px 10px;
  }

  .comparison-feature {
    grid-column: 1 / -1;
  }

  /* #45920 (@cpo/term 09:11Z, P3): half a phone's width cannot hold a system's name and its pill side by side, so one
     side's answer wrapped under its name and the other's stood beside it — the same pair drawn two ways. Both answers
     now stand under their own name. */
  .comparison-result {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px 0;
  }
}
</style>
