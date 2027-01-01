---
outline: [2, 3]
prev: false
next: false
---

<script setup>
import { ref, computed } from 'vue'
import { data } from './data/probes.data'
import { isMeasuredSoon } from './.vitepress/theme/row-facts.ts'
import { compareSupport, rowCountsLine } from './data/result-categories.ts'
import { visibleCategoryIds } from './data/release-scope.ts'

const categoryLabels = data.categoryLabels ?? {}

const categoryMeta = {
  sgr: {
    icon: '🎨',
    tagline: 'Bold, italic, underlines and colors',
  },
  cursor: {
    icon: '▮',
    tagline: 'Move the cursor, save its place, change its shape',
  },
  text: {
    icon: '📝',
    tagline: 'The fundamentals: output, wrapping, wide characters, tabs',
  },
  erase: {
    icon: '🧹',
    tagline: 'Surgical removal of characters, lines, and screens',
  },
  editing: {
    icon: '✂️',
    tagline: 'Insert and delete characters and lines',
  },
  modes: {
    icon: '⚙️',
    tagline: "The terminal's settings panel, controllable via escape sequences",
  },
  scrollback: {
    icon: '📜',
    tagline: 'Lines that have scrolled off the screen, and scroll regions',
  },
  reset: {
    icon: '🔄',
    tagline: 'Returning the terminal to a known state',
  },
  extensions: {
    icon: '🚀',
    tagline: 'Where the standard ends and innovation begins',
  },
  charsets: {
    icon: '🔤',
    tagline: 'Box-drawing characters from the VT100 era',
  },
  device: {
    icon: '📡',
    tagline: 'How applications ask "who are you?" and "where am I?"',
  },
  input: {
    icon: '⌨️',
    tagline: 'Enhanced keyboard and mouse reporting beyond VT100',
  },
  unicode: {
    icon: '🌐',
    tagline: 'UTF-8 is table stakes; width is where terminals disagree',
  },
}

// Get categories that actually have features in probe data
const activeCategories = computed(() => visibleCategoryIds(data.categoryOrder, data.categories))

function catLabel(cat) {
  return categoryLabels[cat] ?? cat.charAt(0).toUpperCase() + cat.slice(1)
}

function featureCount(cat) {
  return (data.categories[cat] ?? []).length
}

function topTerminals(cat) {
  const features = data.categories[cat] ?? []
  return data.backends
    .filter(b => b.type === 'term' && !isMeasuredSoon(data.selectedByBackend[b.name]?.selected))
    .map(b => {
      const results = features.map(f => data.results[b.name]?.[f.id])
      const yes = results.filter(r => r === 'supported').length
      const no = results.filter(r => r === 'unsupported').length
      const untestable = results.filter(r => r === 'untestable').length
      // #45920: the same row words every list under the count prints, with "no result yet" and "untestable" apart.
      const text = rowCountsLine({ supported: yes, unsupported: no, noResult: results.length - yes - no - untestable, untestable }, true)
      return { name: data.meta[b.name]?.label ?? b.name, supported: yes, unsupported: no, text }
    })
    .filter(t => t.supported + t.unsupported > 0)
    .sort((a, b) => compareSupport(a, b, a.name, b.name))
    .slice(0, 3)
}

const totalFeatures = computed(() => data.features.length)
const totalCategories = computed(() => activeCategories.value.length)
</script>

# Terminal Features

<p class="page-tagline">{{ totalFeatures }} {{ totalFeatures === 1 ? 'feature' : 'features' }} across {{ totalCategories }} categories </p>

A program controls a terminal with **escape sequences**: bytes that start with `ESC` and that the terminal carries out instead of showing. `ESC [ 1 m`, for example, makes the next text bold. Other features need no command, such as wrapping a long line. The [glossary](/glossary) explains the short names.

## Some examples

<div class="escape-examples">
<table>
  <thead><tr><th>Sequence</th><th>Renders</th><th>Feature</th></tr></thead>
  <tbody>
    <tr><td><code>ESC[1m</code>Hello<code>ESC[0m</code></td><td><strong>Hello</strong></td><td><a href="/sgr/1-bold">Bold (SGR 1)</a></td></tr>
    <tr><td><code>ESC[3m</code>Hello<code>ESC[0m</code></td><td><em>Hello</em></td><td><a href="/sgr/3-italic">Italic (SGR 3)</a></td></tr>
    <tr><td><code>ESC[4m</code>Hello<code>ESC[0m</code></td><td><u>Hello</u></td><td><a href="/sgr/4-underline">Underline (SGR 4)</a></td></tr>
    <tr><td><code>ESC[38;2;255;100;0m</code>Hello<code>ESC[0m</code></td><td><span style="color:#ff6400">Hello</span></td><td><a href="/sgr/38-2-truecolor-fg">Truecolor</a></td></tr>
    <tr><td><code>ESC[5;10H</code></td><td><em>cursor jumps to row 5, col 10</em></td><td><a href="/cursor/cup-cursor-position">Cursor Position</a></td></tr>
    <tr><td><code>ESC[?1049h</code></td><td><em>screen clears</em></td><td><a href="/modes/decset-1049-alt-screen-enter">Alternate Screen</a></td></tr>
    <tr><td><code>ESC[6n</code></td><td>terminal replies <code>ESC[</code>row<code>;</code>column<code>R</code></td><td><a href="/cursor/dsr-6-cursor-position-report">Cursor Report</a></td></tr>
    <tr><td><code>ESC[&gt;1u</code></td><td><em>requests unambiguous key reporting</em></td><td><a href="/extensions/kitty-keyboard-protocol">Kitty Keyboard</a></td></tr>
  </tbody>
</table>
</div>

## Categories

<div class="category-grid">
  <a v-for="cat in activeCategories" :key="cat" class="category-card category-card-link" :href="'/' + cat">
    <div class="category-header">
      <span class="category-icon">{{ categoryMeta[cat]?.icon ?? '📋' }}</span>
      <span class="category-name">{{ catLabel(cat) }}</span>
      <span class="category-count">{{ featureCount(cat) }} {{ featureCount(cat) === 1 ? 'feature' : 'features' }}</span>
    </div>
    <p v-if="categoryMeta[cat]?.tagline" class="category-tagline">{{ categoryMeta[cat]?.tagline }}</p>
    <div v-if="topTerminals(cat).length > 0" class="category-top">
      <span class="category-top-label">Top:</span>
      <span v-for="t in topTerminals(cat)" :key="t.name" class="category-top-terminal">{{ t.name }} · {{ t.text }}</span>
    </div>
  </a>
</div>

A measured result opens to show what we sent, what we expected and what we saw. [How we measure](/how-it-works/how-we-measure) describes the tests.

---

<p class="back-link">
  <a href="/">&#8592; Back to matrix</a>
</p>

<style>
.beginner-intro {
  background: var(--vp-c-bg-soft);
  border-radius: 8px;
  padding: 1em 1.25em;
  margin-bottom: 1.5em;
  font-size: 0.95em;
  line-height: 1.6;
}

.beginner-intro a {
  color: inherit;
  text-decoration: none;
  font-weight: 600;
}

.beginner-intro a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}

.page-tagline {
  font-size: 1.15em;
  color: var(--vp-c-text-2);
  margin-top: -0.5em;
  margin-bottom: 1.5em;
}

.category-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin: 1.5em 0 2.5em;
}

@media (max-width: 768px) {
  .category-grid {
    grid-template-columns: 1fr;
  }
}

.category-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 16px;
  background: var(--vp-c-bg-soft);
}

.category-card-link,
.category-card-link:link,
.category-card-link:visited {
  color: inherit;
  text-decoration: none !important;
  display: block;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
  cursor: pointer;
}

.category-card-link:hover {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
}

.category-card-link:hover .category-name {
  color: var(--vp-c-brand-1) !important;
}

.category-card-link:hover,
.category-card-link:hover * {
  text-decoration: none !important;
}

.category-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.category-icon {
  font-size: 1.1em;
}

.category-name {
  font-weight: 700;
  font-size: 1em;
  transition: color 0.2s ease;
}

.category-count {
  margin-left: auto;
  font-size: 0.8em;
  color: var(--vp-c-text-3);
  font-weight: 600;
  flex-shrink: 0;
}

.category-tagline {
  font-size: 0.85em;
  color: var(--vp-c-text-2);
  margin: 0 0 8px;
  line-height: 1.4;
}

.category-top {
  font-size: 0.8em;
  color: var(--vp-c-text-3);
}

.category-top-label {
  font-weight: 600;
}

.category-top-terminal {
  display: block;
  margin-top: 4px;
  color: var(--vp-c-text-2);
}

.category-link {
  margin-top: 0.5em;
  font-size: 0.9em;
}

/* Hover-links: look like normal text, reveal as links on hover */
.hover-link,
.hover-link:link,
.hover-link:visited {
  color: inherit !important;
  text-decoration: none !important;
  font-weight: inherit;
}

.hover-link:hover {
  color: var(--vp-c-brand-1) !important;
  text-decoration: underline !important;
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

.escape-examples table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  margin: 1.5em 0;
}

.escape-examples th,
.escape-examples td {
  padding: 8px 12px;
  border: 1px solid var(--vp-c-divider);
  text-align: left;
}

.escape-examples th {
  background: var(--vp-c-bg-soft);
  font-weight: 600;
}

.escape-examples code {
  font-size: 0.85em;
  background: var(--vp-c-bg-soft);
  padding: 1px 4px;
  border-radius: 3px;
}

.escape-examples td:nth-child(2) {
  font-size: 1.05em;
}

.escape-examples a {
  color: inherit;
  text-decoration: none;
}

.escape-examples a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
</style>
