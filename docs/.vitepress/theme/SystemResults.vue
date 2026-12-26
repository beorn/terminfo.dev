<script setup lang="ts">
/**
 * #45920, layout B: the opened card on a several-system page ends with one line naming the systems whose result the
 * line above does not show (@cpo/term's 2026-12-25 look: "On other systems: macOS: Supported, 20240203…, Dec 23"). Only
 * systems that have a result are named — "No result yet" said nothing the score cards do not — and with none the line
 * goes. The line's own system is not repeated — its card stands above with its reason. Display only: every system's
 * result keeps its own test, page and count, so this line never adds or takes one away.
 */
export interface SystemResultRow {
  readonly label: string
  readonly word: string
  readonly tone?: string
  /** The version the run measured, shortened where it only carries a build's date ("20240203…"). */
  readonly version?: string
  /** The day the run was measured: "Dec 23". */
  readonly measured?: string
  /** Why, where the system says no in one short sentence. */
  readonly note?: string
}

defineProps<{ rows: readonly SystemResultRow[] }>()
</script>

<template>
  <p v-if="rows.length" class="rc-systems">
    <span class="rc-systems-lead">On other systems:</span>{{ " " }}
    <template v-for="(row, at) in rows" :key="row.label">
      <span v-if="at > 0" class="rc-systems-dot" aria-hidden="true">·</span>
      <span class="rc-systems-row" :class="row.tone && `rc-systems-row--${row.tone}`">
        <span class="rc-systems-name">{{ row.label }}:</span>{{ " " }}
        <span class="rc-systems-word">{{ row.word }}</span>
        <!-- #45920 (@cpo/term 2026-12-25): the version and the day travel together, so "Dec 23" never breaks between
             Dec and 23 and a build's day never stands away from its version. -->
        <span v-if="row.version || row.measured" class="rc-systems-when"
          ><template v-if="row.version">, {{ row.version }}</template
          ><template v-if="row.measured">, {{ row.measured }}</template></span
        >
        <span v-if="row.note" class="rc-systems-note"> — {{ row.note }}</span>
      </span>
    </template>
  </p>
</template>

<style scoped>
.rc-systems {
  margin: 0.5rem 0 0;
  padding: 0.5rem 0 0;
  border-top: 1px solid var(--vp-c-divider);
  font-size: 13px;
  line-height: 20px;
  color: var(--vp-c-text-2);
}
.rc-systems-lead {
  color: var(--vp-c-text-2);
}
.rc-systems-dot {
  margin-inline: 0.35rem;
}
.rc-systems-when {
  white-space: nowrap;
}
.rc-systems-name {
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.rc-systems-row--yes .rc-systems-word {
  color: var(--vp-c-green-1);
}
.rc-systems-row--no .rc-systems-word {
  color: var(--vp-c-red-1);
}
</style>
