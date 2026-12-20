<script setup lang="ts">
// Rule 16 (@cpo/term): terminals with under half their tests decided stand on one line below the ranked ones.
defineProps<{ rows: readonly { name: string; platform?: string; href: string }[] }>()
</script>

<template>
  <p v-if="rows.length > 0" class="measured-soon">
    <strong>Not enough results to rank</strong>
    <a v-for="row in rows" :key="row.href" :href="row.href"
      >{{ row.name }}<template v-if="row.platform"> ({{ row.platform }})</template></a
    >
  </p>
</template>
