<script setup lang="ts">
/**
 * #45920, layout B: the opened card on a several-system page lists each system with its result, version and date, the
 * system whose result the line shows first (@dev/36's point 3). Display only: every system's result keeps its own test,
 * page and count, so this list never adds or takes one away. A one-system page hands nothing in.
 */
export interface SystemResultRow {
  readonly label: string
  readonly word: string
  readonly tone?: string
  /** The version the run measured, in the site's own words (displayVersion). */
  readonly version?: string
  /** The date the run was measured, in the site's own words (displayMeasuredDate). */
  readonly measured?: string
  /** Why, where it is one short sentence the row can carry; the full text stays in the card below. */
  readonly note?: string
}

defineProps<{ rows: readonly SystemResultRow[] }>()
</script>

<template>
  <ul class="rc-systems">
    <li v-for="row in rows" :key="row.label" class="rc-systems-row" :class="row.tone && `rc-systems-row--${row.tone}`">
      <span class="rc-systems-name">{{ row.label }}</span>
      <span class="rc-systems-word">{{ row.word }}</span>
      <span v-if="row.version" class="rc-systems-meta">{{ row.version }}</span>
      <span v-if="row.measured" class="rc-systems-meta">{{ row.measured }}</span>
      <span v-if="row.note" class="rc-systems-note">{{ row.note }}</span>
    </li>
  </ul>
</template>

<style scoped>
.rc-systems {
  margin: 0 0 0.75rem;
  padding: 0 0 0.75rem;
  list-style: none;
  border-bottom: 1px solid var(--vp-c-divider);
}
.rc-systems-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.5rem;
  align-items: baseline;
  font-size: 0.85rem;
  line-height: 1.4;
}
.rc-systems-row + .rc-systems-row {
  margin-top: 0.2rem;
}
.rc-systems-name {
  font-weight: 600;
}
.rc-systems-word {
  color: var(--vp-c-text-1);
}
.rc-systems-row--yes .rc-systems-word {
  color: var(--vp-c-green-1);
}
.rc-systems-row--no .rc-systems-word {
  color: var(--vp-c-red-1);
}
.rc-systems-meta {
  color: var(--vp-c-text-2);
}
.rc-systems-note {
  flex-basis: 100%;
  color: var(--vp-c-text-2);
}
</style>
