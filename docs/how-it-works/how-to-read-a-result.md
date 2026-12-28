---
title: How to read a result
description: What the words mean, what a card shows, and what a test can’t show
prev:
  text: How we measure
  link: /how-it-works/how-we-measure
next:
  text: Contribute a run
  link: /how-it-works/contribute-a-run
---

<script setup>
// #37761: the one home of what each bar category means; every bar's popover reads the same lines.
import { RESULT_CATEGORIES } from '../data/result-categories.ts'
</script>

[How it works](/how-it-works/) › How to read a result

# How to read a result

## The words

<ul class="result-list bar-categories">
  <li v-for="category in RESULT_CATEGORIES" :key="category.id"><span class="result-row"><span class="result-mark" aria-hidden="true">{{ category.mark }}</span><span><strong>{{ category.label }}</strong> — {{ category.meaning }}</span></span></li>
</ul>

A condition can stand beside the word, for example "off by default" or "only with" a setting. Then the result holds only with it.

## The card

Select a result to open its card. It shows the steps of the test. At the step that decides, it shows what we expected and what happened, or both in one box if they're the same. **Technical details** has the bytes, the system and the date of the test.

## What the test looked at {#assertion-types}

| In the data | What we looked at | What it can't show |
| --- | --- | --- |
| `query_reply` | The terminal's answer | Whether the feature works as the answer says |
| `buffer_state` | Text, cursor or modes, read back | How it looks on the screen |
| `screenshot` | Pictures of the app's window | Anything outside the picture |
| `input_bytes` | The bytes that a key or the mouse sent | Other keys |
| `clipboard` | The clipboard after the command | Other kinds of content |
| `process_environment` | A variable the terminal sets for its programs | Whether the terminal does what it announces |
| `notification` | A desktop notification that arrived | How it looks |

## Untestable, and no result yet {#untestable-and-blank-results}

**Untestable** means that our setup can't check it in this terminal. The card says why. For example, a library has no window, or the effect shows outside the part we can capture.

**No result yet** means that we haven't tested it, or that the test didn't decide it. It is not a No.

**Libraries.** We also send a made-up command. If a library says of both that it doesn't know them, the feature is Unsupported. If it says nothing about either, we can't tell.

## A terminal's bar {#a-terminals-bar}

The bar at the top of a terminal's page counts its features by these words. Hover over or tap a part of it to see which ones.

If a result looks wrong to you, open its card and use **Wrong result?**
