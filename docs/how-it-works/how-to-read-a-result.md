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

A condition can stand beside the word. "Off by default" means that the program has a switch for it, but ships with it off. "Only with" names the setting our test used when it passed.

## The card

Select a result to open its card. Most cards show the steps of the test. At the step that decides, they show what we expected and what happened, or both in one box if they're the same. **Technical details** can have the bytes, the system and the date of the test. Other cards give a reason, or lead to the tests that the result is made of.

## What the test looked at {#assertion-types}

| In the data | What we looked at | What it can't show |
| --- | --- | --- |
| `query_reply` | The terminal's answer | Whether the feature works as the answer says |
| `buffer_state` | Text, cursor or modes, read back | How it looks on the screen |
| `screenshot` | Pictures of the app's window | Anything outside the picture |
| `input_bytes` | The bytes after a key, a click, a paste or a change of focus | Other keys and clicks |
| `clipboard` | The clipboard after the command | Other kinds of content |
| `process_environment` | A variable the terminal sets for its programs | Whether the terminal does what it announces |
| `notification` | Whether a desktop notification arrived in time | How it looks |

## Untestable, and no result yet {#untestable-and-blank-results}

**Untestable** means that our setup can't check it in this terminal. The card says why. For example, a library has no window, or the effect shows outside the part we can capture.

**No result yet** means that we haven't tested it, or that the test didn't decide it. It is not a No.

**Libraries.** For many commands we also send a made-up one and one that the library knows. If it reports ours as unknown, just like the made-up one, the feature is Unsupported. If it reports nothing, that alone decides nothing.

## A terminal's bar {#a-terminals-bar}

The bar at the top of a terminal's page counts its features by these words, without App only. Hover over or tap a part of it to see which ones.

If a result looks wrong to you, use **Wrong result?** on its card, or [tell us](/contribute#report-a-wrong-result).
