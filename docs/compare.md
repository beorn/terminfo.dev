---
title: Compare Terminal Features
description: Compare measured feature support for two terminal emulators, libraries, or multiplexers.
---

<script setup>
import { computed, ref } from 'vue'
import { data } from './compare.data.ts'
import { MIN_SUMMARY_RESULTS } from './data/result-summary'

const first = ref('')
const second = ref('')
const pair = computed(() => data.routes[first.value]?.[second.value])
</script>

# Compare terminal features

<div class="compare-picker">
  <label>First terminal
    <select v-model="first">
      <option disabled value="">Choose a terminal</option>
      <option v-for="terminal in data.terminals" :key="terminal.key" :value="terminal.key" :disabled="terminal.key === second">{{ terminal.label }}</option>
    </select>
  </label>
  <label>Second terminal
    <select v-model="second">
      <option disabled value="">Choose a terminal</option>
      <option v-for="terminal in data.terminals" :key="terminal.key" :value="terminal.key" :disabled="terminal.key === first">{{ terminal.label }}</option>
    </select>
  </label>
  <a v-if="pair" :href="'/compare/' + pair">Compare features</a>
  <span v-else-if="first && second" role="status">These terminals have fewer than {{ MIN_SUMMARY_RESULTS }} results we can compare on the same system.</span>
</div>

## Popular comparisons

<ul>
  <li v-for="pair in data.popular" :key="pair.id"><a :href="'/compare/' + pair.id">{{ pair.label }}</a></li>
</ul>

<style scoped>
.compare-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 16px;
  margin: 24px 0;
}

.compare-picker select {
  display: block;
  margin-top: 4px;
  padding: 6px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-soft);
}
</style>
