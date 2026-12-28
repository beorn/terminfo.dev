---
title: How we measure
description: How a run works, for real terminal apps and for terminal engines, and where the lab stops
prev:
  text: How it works
  link: /how-it-works/
next:
  text: How to read a result
  link: /how-it-works/how-to-read-a-result
---

[How it works](/how-it-works/) › How we measure

# How we measure

We test terminal apps for real. The app runs in a virtual display in our lab, and each probe makes the test its feature needs: a reply, cursor measurement or, for visual effects, before-and-after screenshots. Terminal engines, the parsing cores inside terminals such as xterm.js or libvterm, have no window to capture. Termless, our headless test tool, drives only those, and we read their cells, cursor and modes instead. An engine result says what the engine did, not what a desktop app draws.

Every current result comes from such a run, made in our lab or [contributed](/how-it-works/contribute-a-run) and recorded under the same result model. The [home page](/) shows what we cover now; each terminal's page names the version, configuration and run behind its results.

The seven **assertion types** describe what the probe read.

| Type | Evidence |
| --- | --- |
| `query_reply` | The terminal's answer to a query |
| `buffer_state` | Cells, cursor, modes or state exposed by an app's API |
| `screenshot` | Pixels captured from the app |
| `input_bytes` | Bytes received after an input event |
| `clipboard` | Clipboard contents after an OSC 52 write |
| `process_environment` | An allowlisted variable in the verified child process of the terminal |
| `notification` | A desktop notification that an independent observer matched to this run using a unique token |

A library's card can say two more things. **Callback** means the library handed the copied text to the app, and we read what arrived. **Library state** means we read what it keeps: its cells, cursor, modes, notifications or its list of unknown commands.

A reply can establish a reported value. To check how the app drew a glyph, we need its pixels.

Each result applies to the recorded configuration. For example, some Linux runs of Kitty, Ghostty and Alacritty specify JetBrains Mono, while xterm runs specify DejaVu Sans Mono. One Ghostty configuration also sets FreeType's monochrome flag. The run records observer-only settings separately, such as iTerm2's API server (`EnableAPIServer`), which lets a probe read existing state.

On Windows, the system's own console sits between a program and its terminal. It can change a command on the way, or answer it itself. We therefore leave most Windows results open. Windows Terminal 1.22 [replaced that console layer](https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-22-release/) with one that [hands a program's output to the terminal unmodified](https://github.com/microsoft/terminal/pull/17510), apart from line breaks. We count what we read on its screen only when the same run shows two things: this newer console was in use, and an image sent through it appeared in the window.

Where we can resize the app window and capture the screen, we check how [text reflows](/extensions/text-reflow) as the window narrows and widens. For [font ligatures](/extensions/font-ligatures), we compare screenshots of character pairs with the same characters drawn separately in the same cells. [Multiplexer results](/multiplexers) describe the combination of a multiplexer and its outer terminal.

An **observation** is what the probe recorded. An **assertion** compares expected with actual. The **result** is the reported conclusion. These meanings apply when the decision comes from a valid same-run automatic comparison.

## What one run does

1. **Probe.** The bytes to send and the test to make. The probe set is frozen and named by a hash, so each run names the scheduled tests and records its measurements and coverage.
2. **Run.** The lab records the app configuration. Permission settings can differ between runs. Each probe sends its bytes, then reads the reply, measures behavior or captures frames for a visual test. In an engine, we read the engine's state instead.
3. **Result.** Each current run records the measurement time, target version and configuration, a result for each probe, retained raw replies, assertions and screenshot references. Historical raw files retain their original format. Images are separate artifacts. Identity evidence depends on the target: app provenance can include executable hashes, while engine records identify the loaded source or binary. Missing identity evidence is not filled in. Stored run bytes are not edited.
4. **Finalize.** Automatic comparisons record their results. A visual test that needs a pixel comparison stays [undecided](/how-it-works/how-to-read-a-result) if that comparison cannot be made in the same run.
5. **Publish.** Site, API and CLI show selected stored results. A site rebuild is not a new measurement; a result's time is when it was measured.

Only same-run checks decide a result; no review of retained evidence changes it. Collection, storing a run and selecting results for the site are separate steps.

The home page shows the site's selected configuration. Where available, open **Technical details** on the terminal's page to choose an original run and see its results.

## Where the lab stops

- Terminal apps not yet set up in the lab. The [home page](/) shows which have a current result; older runs stay in the API as history.
- Remote sessions, fonts and settings outside the recorded configurations.
- Resuming a program after a restart (OSC 7577). To verify this, a test must end a session, relaunch the program and read the terminal's resume record. The lab does not run that test.
- Whether the OSC 7577 token changes between panes or launches. The probe checks only that a token is present and well formed.
- Program status (OSC 7501). Checking a stored status requires a way to read the terminal's own record. Checking the visible status requires a screenshot of the terminal controls. The lab measures neither.

For those, see [Contribute a run](/how-it-works/contribute-a-run).
