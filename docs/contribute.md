---
title: Test Your Terminal
description: Run the terminfo.dev tests in your own terminal, and report a wrong result
---

# Test Your Terminal

Run our tests in your own terminal, or tell us that a result is wrong.

```bash
npx terminfo.dev
```

This lists the commands. You need [Node.js](https://nodejs.org/en/download) 24 or newer, and Linux or macOS: on Windows, `test` writes no file. `npx` downloads the program the first time. No result is sent anywhere: `test --output` writes a file, and `submit … --draft` writes a text you can post yourself.

## Commands

```bash
npx terminfo.dev test --json > raw.json                        # One raw run on stdout
npx terminfo.dev test --output /tmp/terminfo-run.json         # New private file at an absolute path
npx terminfo.dev submit /tmp/terminfo-run.json --draft /tmp/terminfo-draft.md # Offline draft and adjacent raw attachment
npx terminfo.dev detect         # Check what terminal was detected
npx terminfo.dev --version      # Record the CLI version
```

Start `test` in the terminal you want to test, not through a script. `--output` doesn't overwrite a file. The command runs only tests that ask the terminal a question. Tests that change its state need a window made for them, so they are left out.

## What a test can show {#what-a-probe-can-establish}

| Kind | What we look at | What it doesn't show |
| --- | --- | --- |
| Answer | What the terminal replies to a question | Whether the feature works |
| Effect | For example, where the cursor stands after some text | What the text looks like |
| Library state | Cells, modes and answers of a library | What an application draws |
| Picture | A screenshot of the window | What happens over time |
| Input | Keys and clicks, and what the program received | |

No answer counts as Unsupported only if the terminal answered another question in the same run. [How we measure](/how-it-works/how-we-measure)

## Reading results

**Supported**, **Unsupported** or **Untestable**; without a decision there is no result. [How to read a result](/how-it-works/how-to-read-a-result)

## Report a wrong result

Open an [issue](https://github.com/beorn/terminfo.dev/issues) with:

- the terminal, its version, and your system,
- settings that matter, and whether tmux or SSH is involved,
- the command you sent, what you expected and what happened,
- the draft and the file beside it, both from `submit`, and a picture if the point is how something looks.

Look through both files first: they must not contain anything private.

## Source Code

Everything is [open source](https://github.com/beorn/terminfo.dev). The repository is under CC BY 4.0, the CLI package under MIT:

- [CLI source](https://github.com/beorn/terminfo.dev/tree/main/packages/terminfo.dev) — the version we're working on; `npx` runs the [last release](https://www.npmjs.com/package/terminfo.dev), which can have fewer options
- [Probe definitions](https://github.com/beorn/terminfo.dev/tree/main/packages/probe-defs) — the shared feature tests
- [npm package](https://www.npmjs.com/package/terminfo.dev) — `terminfo.dev` on npm

