# Probe definitions and collected evidence

`@terminfo/probe-defs` defines the probes Terminfo runs, the observations they retain,
and the records shared by collectors and readers. Start with the
[probe registry](src/index.ts) to find a definition or
[the result guide](../../docs/how-it-works/how-to-read-a-result.md) to interpret a
published cell.

Probe what the terminal or library does on its own. Test behavior specific to our tools in those tools.

A feature's callback and its row in [the feature catalogue](../../content/features.json)
own the grading rule. The row's `probe` field describes the stimulus and the evidence
that decides it. Change the callback and that criterion together. The catalogue's
`probeStatus` and `probeStatusReason` describe features that cannot be graded by an
automated probe.

Use source code to troubleshoot a probe. Only observations from the probe's run decide a
measured result.

```text
feature and callback → collector → ordered call log → replay → recorded result
recorded result → canonical run reader → selected evidence → published cell
```

## Vocabulary and current code

[The record types](src/types.ts) define the names shared by the code, evidence and this
guide. These terms map to the implemented identifiers. A proposed rename or refactoring
is a separate change to that model.

| Term           | What it identifies                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Probe subject  | The exact terminal app, library or multiplexer at its recorded path, OS and version. `ProbeSubject.kind` is `term`, `lib` or `mux`.                                                                          |
| Term feature   | A behaviour identified by `featureId`. A `ProbeDefinition` supplies its library or terminal callback. A mux uses the terminal path.                                                                          |
| Probe source   | The source of answers, either a live subject or a retained trace. Schema 4 trace references bind the artifact to its capture run, suite and source revision.                                                 |
| Probe trace    | The ordered record of a probe's captured calls and observations, with references to other evidence. Replayable calls use the canonical log. The run can also retain private or live-only apparatus evidence. |
| Test           | One required condition with its status and assertion references. Callbacks provide `ProbeTestInput` and the record stores `ProbeTestResult`.                                                                 |
| Assertion      | An expected-versus-observed comparison. `ProbeAssertion` records polarity separately from its observation type. `decidingCalls` names the calls it was decided on.                                           |
| Probe result   | The result of one probe on one subject. The callback returns `ProbeCallbackResult` and the run stores `ProbeResult`.                                                                                         |
| Feature result | The result selected across eligible evidence for a feature and context. Release scope and placement determine where it may appear.                                                                           |

The assertion type names the deciding read.

- `query_reply` reads a query response.
- `buffer_state` reads cells, cursor or mode state.
- `screenshot` reads captured pixels.
- `input_bytes` reads the bytes received after an input event.
- `clipboard` reads what a clipboard write installed.
- `process_environment` reads an allowlisted export from the verified terminal child.
- `notification` reads a notification from an independent observer carrying the run
  nonce.

Setup and stimulus writes retain their order and bytes. They supply context for
assertions about what the subject subsequently did.

## Per-probe source and runtime comparisons

The [manifest writer](../admin/versions.ts) records per-probe identity in
`collector.probeDigests`. The ordered registry supplies the declaring module. The
manifest separates the definition digest (`own`), the declaring-module closure
(`closure`) and kind-specific static execution facts (`execution`). Preserve callback
and wrapper order when changing registration.

Compare only facts recorded with compatible algorithms. Older manifest versions can
leave execution identity unknown. A declaring-module change can affect several probes
even when their own definitions hash the same. The
[selected-result reader](../../docs/data/selected-results.ts) compares the source and
runtime separately and preserves the run's measured suite. It can identify differences
with a partial runtime receipt. Runtime equality requires the fields that establish a
match. App and mux execution derivation refuse an unaccounted external input by name.
Library manifests record unknown execution identity with the reason. Engine identity by
itself cannot attest to resources dynamically loaded during a probe.

## From definition to recorded result

1. Resolve the feature in the [registry](src/index.ts) and read its criterion in the
   catalogue.
2. Choose the callback arm for the recorded subject and the source that can supply its
   required observations.
3. Run the callback inside the collector with the geometry, ownership and read
   prerequisites established for that route.
4. Retain the ordered call log and replay it through the same callback. Record the
   resulting tests and observations through [`recordExecutedProbe`](src/helpers.ts).
5. Send the stored record through the
   [canonical run reader](../run-parser/src/index.ts). Keep coverage, execution-only
   information and measured results distinct at the publication boundary.

`ProbeDefinition.lib` and `.term` hold the library and terminal callbacks. A null callback
arm is absent. `libAssertionType` and `termAssertionType` declare the deciding observation
class for an arm. A null declaration means the arm runs without a typed deciding
observation. An undefined declaration means its type is still undeclared. A library arm can
use `{ when, then, otherwise }` to select an allowed set for the measured source. The
collector evaluates that predicate before the callback. A retained observation or assertion
carries a single concrete type. The run stores that type only when an observation supplies
it.

The [headless collector](../probes/headless-batch.ts) and
[native collector](../terminfo.dev/src/probes/unified.ts) retain an ordered
`viprobe.call-log` v1 artifact for each executed probe. The headless repeat retains its
own log under `collector.repeatCallLog.<id>`. The record uses the result of offline
replay. The replay reader validates artifact bindings and passes the observations
through the callback and the shared grader. A capture can retain private feeds or
apparatus data outside the publishable log. Those inputs remain separately bound to the
run, and an offline comparison names any missing evidence.

`ProbeAssertion.decidingCalls` names the two calls in that log a check was decided on:
`sent` sent the command and `read` read its effect. One call that did both stands there
twice. [`callLogKey`](src/deciding-calls.ts) finds the log from the check's `rawReplyRef`,
because a repeat counts its calls from 0 again.

No test types a number. The code that writes a verdict wraps it in
`decidedOn({ sent, read }, result)`: the exact text it sent, and the value or object a
context call returned to it. Leave `sent` out when the reading call asked its own question.
The collector finds both calls in the replayed log, an object by identity and never by its
contents. What the verdict compared stands under the symbol `DECIDED_ON`, so no JSON text of
a result holds it.

Name the reading that can turn the verdict around by itself:

- A reading that can only void the test is a control. Don't name it.
- A grid is many calls, and its last one stands for it. Of several steps, `tested: true` marks the one that
  writes the command; without it the row names no calls.
- A verdict that needs several separate answers names none. `decidedOn(undefined, result)`
  takes off what a shared grader handed over for one of them.
- Where any of several readings can say no, name the first one that did.
- Saving and restoring run together. Each feature names its own command and the reading of its
  own fixture.
- A callback inside a recorded call, such as `withClipboardFixture`, returns a stored copy on a
  replay, and a copy names no reading. Name it outside that call.

[The readings test](../probes/headless-batch-deciding-readings.test.ts) runs a feature on a real
library, as an app and as a library, and checks both calls. Add a row for each new place.

When the log does not settle which calls decided, the check has no `decidingCalls` and a
reader names no step. Runs collected before the field stay without it, and so does an
offline replay of them. The run reader stops on a number the log does not hold, on a reading
before its command, and on a check whose `rawReplyRef` leads to no log.

Collection stores raw replies as inline strings.
[Corpus placement](../admin/corpus-placement.ts) may externalize a large reply's JSON
literal as a SHA-256 reference in `content/raw-replies/`. The
[artifact reader](../admin/raw-reply-artifacts.ts) verifies and restores the exact bytes
before the stored run is decoded. Missing or altered artifacts fail by name.

The approved callback contract supports measured, coverage and execution-only results. A
control can prove that a route executed while leaving the feature unmeasured. Supply a
deciding comparison for a measured result. Preserve the reason when the route cannot
make that comparison.

## Evidence, capture and assertion

The callback owns its criterion and required controls. Observe the exact subject through
the declared route and retain the evidence needed to reconstruct the decision. In
particular, confirm the expected reference changes before treating a target that stayed
the same as a negative.

The [capture route guide](../../docs/capture-routes.private.md) covers launch ownership,
pixel calibration, TTY and clipboard controls, mux boundaries, and native qualification.
The [region readback implementation](src/region-readback.ts) owns the frame rules.

- Tie reads and writes to the verified terminal, pane or child in this run.
- For both paste tests the collector supplies the selection, the reviewed action and
  its label. An app's own clipboard must match the operating system and app in the run.
  Require the plain-key control and raw, framed, raw paste reads. Keep a missing
  action or an incomplete frame open.
- Keep a measured declaration that an observation is unavailable separate from a failed
  attempt to reach a reader.
- Retain the reason for a failed control, missing read, unqualified route or
  inconclusive comparison.
- Restore the state the route changes and retain the limits of what restoration proves.
- A text colour that no reply can show back needs a picture of it. Without one the row calls
  `refuseLaterCaptures`: the run takes no later picture and says why. Such rows run after the
  other picture rows, except the ones that can cover or resize the window (`scheduleAppProbes`).
  In iTerm2 the two rows that read the clipboard come last of all: its question stays open.
- A colour reset (OSC 104, 110, 112) can be decided by pictures of the same cells in one run: before
  the set, after it, and of a sample painted again behind the reset. Like the first is Supported,
  exactly the second is Unsupported, anything else is no result (`resetPictureResult`). The set must
  show and the made-up OSC must not, and the row must not have set the colour before its first picture.
  Inside a multiplexer these pictures give no result, except OSC 112's Supported from the cursor cell.
- When OSC 10 gives no reply but its setter changes the text, an app outside a multiplexer
  can show OSC 30001 and 30101 in pictures. Three colours must differ from one another and
  from the starting sample. Paint after each change and after each pop. Both fixtures must
  show the intervening change before `decideStackOperation` can grade the two returns.
  A failed reset after the test still rules out later pictures.
- Qualify actual native observations separately from hermetic source tests.

Geometry, masks, normalization, tolerance and fallback order are part of the route or
callback that uses them. A title match, input dispatch, collector bus or child reply can
be a prerequisite without deciding the claimed feature. The catalogue row and callback
say what wins when several genuine observations disagree.

Pixel frames and text-cell frames have distinct rectangles and digests. For a declared
pixel criterion, the region reader qualifies the same crop with a space → glyph → space
→ glyph paint witness. It retains the digests supporting the assertion and names missing
geometry, freshness or reference evidence. A retained image can be opened for inspection
while the corresponding test remains pending.

Decided App and mux visual results generally require both the row's own matching pixel
frame and a deciding `screenshot` assertion. [`finalizeVisualResult`](src/sgr.ts) handles
the four Screen underline-colour branches decided by the outer terminal's command record.

For Apps and muxes, `cursor.shape` measures the cursor cell in controlled screenshots.
A usable DECRQSS style reply alone leaves the result at `probe-todo`, whether it matches
or differs from the requested style. Without a screenshot, a missing or unusable
reply leaves the result at `probe-invalid` and preserves the failed query evidence.

For Apps and muxes, `extensions.truecolor` uses the pixel controls for `sgr.fg.truecolor`.
A matching or mismatching DECRQSS reply stays in the record. Without a deciding
screenshot from that run, the result stays at `probe-todo`. Libraries use the two
foreground cell samples.

An App may answer that it knows a command and still show no effect. Its pictures then
decide Unsupported for `modes.decsclm`, `modes.synchronized-output`, `sgr.blink` and
the line styles, under two conditions in the same run. The same reading saw such an
effect: our own paced scroll, our own text switched on and off, or a single underline.
A key pressed after the pictures arrived, so the window had the focus. Without either,
the result stays open. For synchronized output the effect is the same half-drawn text
without the mode, and both pictures must be taken within 100 ms, because an App may
stop holding by itself.
`extensions.kitty-graphics.unicode-placeholders` follows the same two conditions when an
App neither draws the image nor refuses it: the same image, placed the ordinary way, was
drawn.
Two equal runs and the App's own documentation are checked before such a No is placed.
An App may also scroll line by line without a pause, as xterm does, and no picture falls in between. When it says it
knows `modes.decsclm` and the text jumped, the test times 400 lines three times with the mode off and on. At least twice
as long with it on, every time, is Supported. Anything else stays open, with the times in the reason: a No against the
App's own answer needs someone who has read its documentation.

Silence under mode 1003 decides Unsupported only after the same row has seen the pointer
move: with a button held, mode 1002 must report the movement. A click proves only the
button. Without that movement the row stays open on every system.

Mode 2031 is measured on its effect only in a Linux run that names the row: the launcher starts a desktop portal on the
run's own bus, and the test switches light and dark four times, the first and the last with the mode off. Supported needs
the right report at both switches with the mode on and none at the other two. Unsupported also needs the terminal's own
answer to `CSI ? 996 n` to follow every switch; otherwise nothing shows that the terminal saw them. Kitty follows the
desktop only with a dark and a light theme file, so its run has both, records `dark-and-light-theme-files`, and names
the files it found as its `nonDefaultSetting`. Ghostty follows the desktop as delivered. A multiplexer hears of the
switch from the Kitty around it. The files are then Kitty's setting: the row's reply names them, the result doesn't, and
an answer handed on by Kitty doesn't show that the multiplexer saw the switch. Kitty and Ghostty have
the portal in their image; another app gets it with its own first run of the row.

Whether a multiplexer passes a command on is read from the log of the Kitty around it (`mux-outer-rows.ts`). The test
writes the command, then a text with a name used once, then a title of that name. A No needs the text in the log, one
command passed on the same way (the title), and no line that names the command. Herdr shows the pane's title only
through a setting that the launcher writes under Kitty, and tmux only in a run with `--mux-profile set-titles`; both
results say so. If the text or the title is missing, the row stays open; so does a line that names the command.

Some of these rows need more than the missing line. Focus reports (mode 1004) need a mouse mode of the same program in
the log. In GNU Screen the terminal around it makes the wheel's arrow keys, so mode 1007 needs the row's own mouse mode
switched on and off again there. The color stack needs the picture where a background color (OSC 11) gets through: set
after the push, it has to stay after the pop, and the pane has to name it too. A checksum request (DECRQCRA) goes with a
made-up one of the same form, and the record names whether that got through.

The question for the background color is a Yes in a multiplexer when the terminal around it answers with the color this
run started it with, and the log shows the question. The launcher gives Kitty that color of its own only in a run that
selects nothing but `extensions.osc11-bg-color` and the two color stack rows, or some of these three.

tmux hands overline and the palette number of an underline color only to a terminal it knows to take them
(`tmux-client.ts`). A Yes needs the picture, tmux's own list of that terminal's features, a made-up number that changes
nothing, and for the color a palette clearly different from the fixed colors tmux uses otherwise. No picture there
gives a No.

Smooth scrolling (mode 4) with about the same time for a long scroll is open when the app names the mode itself, except
for the versions in `SCROLL_MODE_READ` (`helpers.ts`), whose source somebody has read.

Titles and icon names have a reading of their own from that log (`mux-title-rows.ts`), and the multiplexer's own title
query isn't asked for them. Each step gives a name used once: a first title, a made-up command, the command itself and a
last title. OSC 0 needs the title and the icon name, OSC 1 the icon name with the title left alone. For push and pop the
first title has to arrive again after the second one; a No needs the last title to arrive with nothing in between. tmux,
Zellij and Herdr set the icon name with every title they pass on, also with one from OSC 2. The OSC 2 and push and pop
rows are read this way in GNU Screen only, because it passes titles on without a setting.

Ghostty's prompt marks are read by a triple click, which selects a line only up to a change of prompt, input or
output (`ghostty-shell-marks.ts`). D is sent after A and B without C, as a shell does it for an aborted prompt: the text
after it counts as output again. A missing effect leaves D open, because it says nothing about the exit code, and no
result speaks about that code. `extensions.semantic-prompts` reads A, B, C and D in one run and is Supported only when
each of them is.

Herdr passes no links on as delivered: it opens them itself on Ctrl-click, with `xdg-open`. Its `extensions.osc8` run
puts a recorder of that name on the client's `PATH` and clicks a visible address, a word inside OSC 8 and the same word
without a link (`herdr-links.ts`).

Herdr's shell marks show when the window changes size (`herdr-output.ts`): it clears a marked prompt, from the row where
the prompt starts down to the cursor, and leaves output alone. OSC 133 C and D keep the text after them. A and P set the
row it clears from; the column isn't tested, and P is measured before the run sends an A. B makes text after C count as
input again. A No for OSC 633 needs the same OSC 133 mark to work at the same places in the same run.
The whole OSC 133 cycle needs all four marks in one run; the OSC 633 set is a No when its A, C and D each do nothing.

A No for `extensions.font-ligatures` needs a font with ligatures. Alacritty names it in
its launch arguments. On Linux xterm gets JetBrains Mono only in a run of that test alone.

SGR 2 on black text can look unchanged because black cannot get darker. `sgr.faint`
then takes its samples again in light text on black and decides by those.

For app and mux SGR pictures, brighter ink can demonstrate bold when the strokes
and background stay the same and contrast increases. For inverse, the more frequent colour wins a
tie in distance from the background. A regular underline with three pixels of ink
and one of space counts as dashed only when a dotted sample in that capture
shows shorter marks. [SGR picture readers](src/sgr-attribute-pixels.ts)

Library SGR decisions describe the measured cells. See the
[contributor guide](../../docs/contribute.md#what-a-probe-can-establish) for the boundary
between cell state and rendered pixels.

Text-frame observers use the
[shared recipe and witness table](src/text-qualification.ts). The run retains its recipe
and raw witnesses. New suites use version 2. Version 1 qualifies only the recorded macOS
snapshot. Unknown versions or recipes remain readable as evidence and cannot qualify a
text frame. The canonical parser checks the declared context against the same table.
Version-specific launch, ownership, geometry and cleanup belong to the
[capture route guide](../../docs/capture-routes.private.md) and the relevant collector.
Text frames carry no cell attributes.

Window-footprint cells are graded only under a process-owned basis: the collector issues a
grant for the whole instance the run started, never for one window. A `window` footprint
records the reach a cell has, not a grant. See
[Mutation scope and restoration](../../docs/capture-routes.private.md#mutation-scope-and-restoration).

## How execution becomes status

Observation outcomes are `supported`, `unsupported`, `inconclusive` and `error`.

Recorded probe statuses are `supported`, `unsupported`, `untestable`, `probe-todo`, `probe-invalid` and `probe-conflict`.

[`recordExecutedProbe` and `finalizeProbeResult`](src/helpers.ts) own the fold. Explicit
valid tests carry their own status and reasons. An invalid test takes precedence over a
conflict, and a recorded contradiction takes precedence over pending tests. Missing
capture and coverage-only observations remain open.

Unsupported requires an observed negative and a passing control on the same path in the
same run. Silence can decide Unsupported only when the control replied on that path.
Without a passing control, an undecided observation stays PROBE TODO. The zero-reply
library path records [`NO_SAME_PATH_CONTROL`](src/helpers.ts). A probe leaves the
feature's implementation to the subject.

A declared Untestable result uses [`declaredUntestableResult`](src/helpers.ts) and retains
the callback's required evidence. The reason names the cause using **no way**, **no way to
tell**, **app**, **no setup** or **no observer**. A library that reports a command as unknown,
as it does the made-up one in the same run, is Unsupported, not Untestable. A step blocked by an Unsupported prerequisite in
the same run names that prerequisite and its recorded result under **no setup**. A plain
inconclusive observation stays unmeasured.
A reason that goes by the library's name alone names no version: the run carries the measured one, and the next
version's card would repeat the old number ([`library-text-versions.test.ts`](src/library-text-versions.test.ts)).

The emoji width tests (`text.wide.emoji-vs16`, `text.wide.emoji-zwj`, `unicode.grapheme-cursor`) measure a subject as it
ships. Only a miss asks for mode 2027, and only a subject that knows the mode and has it off is measured once more with
it on. A sample that joins then is Supported with the note `off by default (CSI ? 2027 h)`; a second try that can't be
read decides nothing. [`measureUnderGraphemeMode`](src/helpers.ts) does this for libraries,
[`triedUnderGraphemeMode`](src/helpers.ts) for apps. The flag test does it only in a library: in an app, one result
would hold the pictures of both tries.

A reason prepared for one App version in
[`app-semantic-state.ts`](../terminfo.dev/src/app-semantic-state.ts) decides only when its entry
names a review: the date and the exact build examined. Without one, a test that ends with no
result, cut off at its time limit or without a reader, stays PROBE TODO with its own reason.
A measurement always wins over such an entry, and so does a reply the test couldn't use. A wait that
ended with no reply is no measurement, even when a picture was taken then.

An App's own log decides a row in the same file (`reader: "report"`): a line that names the exact
command as unhandled is Unsupported, if the same run's log also named a made-up command and the App
applied a title. Silence about the command decides nothing. On Linux, WezTerm and Alacritty are
launched with that log turned on.

The classic Windows console decides the OSC rows in [`console-facts.ts`](src/console-facts.ts) from its own
parser's trace, which the collector records before the tests, on GitHub's machines only. A command is Unsupported
when the trace reports it as not handled both with BEL and with `ESC \`, if the same trace reports a window title
as handled (and Windows then shows that title) and a made-up command as not handled. "Handled" is never a Yes. A row
whose effect the run saw stays open against such a report. A picture refused because its background isn't the
calibrated one says nothing either way, so the trace decides that row too.

For the four fixed bare-number reset rows (`OSC 113`, `114`, `117`, and `119` — `CONHOST_BARE_OSC_COMMANDS`, nowhere
else; `111` and `555` stay on the direct `FAIL` rule above), the classic Windows console uses a second form of
parser-trace evidence (#34529, `@cpo/term`, `@dev/43` `4b16324a`). Microsoft's parser drops an OSC containing only a
number before any command is looked up (`_EventOscParam` in `src/terminal/parser/stateMachine.cpp`, read at
`v1.18.10301.0`, `v1.19.11213.0`, and `v1.20.11781.0`; from `v1.21.3231.0` on it dispatches). Observation on the
classic console (run `53335887097`): Only the trailing backslash appeared, as with a made-up number. No reset command
reached dispatch in the trace. What we do not claim: no verified source version of GitHub's console, no color looked
at, and no direct "no" (`FAIL`) for each ending. Source alone gives no result; one of these four rows counts as
Unsupported (`BARE_NUMBER_IGNORED`: `"The console ignores this command, exactly as it ignores a made-up number."`)
only when ALL of the following hold in the same run: the title command (`OSC 2`) is logged as handled and Windows
shows that title; the made-up `OSC 7779;<text>` is logged as not handled for both endings; `0` events are lost
(`lost === 0`); neither a direct `OK` nor a direct `FAIL` line appeared for the command (which would contradict this
console); and the made-up bare `OSC 7779` and the target command both leave exactly one entry between their unique
`;`-delimited fences with `handled === true` and `text === "\\"`. Any loss, unknown loss, missing control,
contradiction, missing entry, extra entry, or different entry leaves the row Open.

On macOS, hosted VS Code and Cursor runs that include any of the log-traced OSC rows (`EDITOR_LOG_TRACED_PROBES`)
pass `--log debug` (which only changes what the editor writes to its own `terminal.log` and counts as delivered) and
use the same `gradeParserTrace` rules through [`editor-parser-log.ts`](../terminfo.dev/src/editor-parser-log.ts). Each
command is sent with BEL and with `ESC \`, bracketed by unique per-run made-up numeric OSC fence markers (`markerBase + 1 + k`);
the known control sets palette index 200 with OSC 4 (verified by readback for both endings and restored with OSC 104) while the
made-up `markerBase;<nonce>` control must be logged as unknown for both endings. Readable logs (`"text"`) match exact payload
strings and Cursor's `<N chars>` redacted logs (`"length"`) match exact payload lengths; the retained `collector.editorParserLog`
records which mode was read (`"text"` or `"length"`), keeping only parsed unknown-OSC entries between this test's own fence
markers for sent OSC numbers, with no host paths.

A window on Windows has one title and no icon name. There OSC 0 is Supported when it sets the title. OSC 1 is
Unsupported when it changes the title; if it leaves the title alone, the row is open until the trace decides.

On Windows, the [capture writer](../terminfo.dev/src/capture-writer.ts) keeps an app
or mux result at PROBE TODO when the console host could have answered, filtered the
commands, or redrawn the screen. The recorded observations remain with the result.
A positive query reply attributed to the terminal can decide the result. The hold
exempts `conhost`'s own measurements. It also exempts an App result read from the
terminal child's environment (`process_environment`) when the same reading found this
run's launch marker: such a test sends the terminal nothing that the host could change.

Classic conhost title tests read the visible caption of the captured console
window. The reader checks the console handle and window owner before and
after each read. It compares the first caption with the internal console
title for diagnostics. The visible caption decides the title checks.
Windows Terminal's title tests read the caption of its own captured window the same way, never the hidden console's.
An icon name needs separate evidence.
Keys that Windows Terminal keeps for itself, by its measured version's defaults, are refused before they are sent.
The Kitty test for alternate keys therefore presses Ctrl+Shift+G there, not Ctrl+Shift+D.
A plain a that brings back nothing at all ends the whole run: the keys may be going to another tab.

For the App colour reset route, only an unchanged measured setup qualifies for the
**Untestable (no setup)** declaration. The callback retains the attempted set and its
readback as evidence for that reason. [Colour reset implementation](src/extensions.ts)

After a verified temporary change, OSC 104, 110, 111, and 112 are Supported when
the original colour returns and Unsupported when the temporary colour remains. A
third colour leaves the result at PROBE TODO because it may be the configured default.
When pictures decide OSC 110, 111, or 112, text written after the reset must stand in the picture before the row
can be Unsupported: an old picture would show the temporary colour too. OSC 11 colours the whole window, so OSC
111's pictures may have the calibrated background or the one the test set. Any other background stops the read.

The Kitty graphics transmit query can use two fenced silences where the library
route exposes both replies. The transfer and the canonical graphics query each
need their own DA1 control. A route that supplies neither measurement leaves
transmit at PROBE TODO. Display still requires an image that the probe can place.

Default tmux needs a printed forwarding control through its own pane for OSC 701,
702, 776 and 7770. The absence of a forwarded title leaves these rows at PROBE TODO.

A multiplexer answers the DA1 sentinel itself. Inside any multiplexer, a matched reply to
an OSC colour query, a plain OSC query, the OSC 21 or OSC 99 query, the Kitty
graphics query or the Sixel geometry query that arrives after that DA1 answer was passed on
and answered by the outer terminal, so the result stays at PROBE TODO. A colour reset or a
colour-stack operation whose earlier colour returns in such a reply stays at PROBE TODO as
well; a colour that stays changed is still Unsupported.
An answer to the OSC 52 query counts in either order: the clipboard belongs to nobody in between, and a write that is
passed on counts too. Without an answer, Zellij and Herdr are a No only when the same run saw their own write reach the
clipboard, Kitty allowed reading, and Kitty's log shows the text and title sent afterwards but no question.
Mode 1007 in Zellij: arrow keys that come whether the mode is on or off are a No only when Kitty's log, read from the
start of the run, shows mouse reports switched on for the multiplexer and no mode 1007. OSC 104 inside a multiplexer can
be a Yes from pictures, never a No.
OSC 99 goes on after such a reply: the test sends a notification, and whether it reaches the run's own desktop
through the multiplexer decides the row.
`TermProbeSource.insideMultiplexer` carries the fact for all four multiplexers; `mux`
names only tmux and Screen.

tmux's stored progress is read from outside the pane, so the pane answers a cursor-position
query before each reading. Without that answer the row stays at PROBE TODO.

A key or click goes through the window system and can overtake a mode switch written just
before it. So the collector asks the cursor position before it presses a key, clicks, moves
the pointer or drags, and presses only after the answer. The question goes out before a
press-and-read is armed, or before a press that no read waits for, and never while a read is
open. With no answer nothing is pressed, and the result stays at PROBE TODO with the reason
`POSITION_UNANSWERED`. Inside a multiplexer the multiplexer answers, which shows only that
the multiplexer itself has read the switch. Focus changes, window resizes and the viewport
route get no question.

A desktop notification can come late, and a record that has stopped is as empty as one that got nothing. So the
notification rows ask the cursor position right after the command and count their second from the answer. After the
wait one more control notification must reach the record. Without the answer or without that control the result stays
at PROBE TODO, and an earlier result stands.

On GitHub's rented Mac a run refuses every click, move and wheel until it has proved one. Once its text grid is
measured, it clicks at two points far apart with mouse reports on, and each must come back as a press and a release
in the cell it was aimed at, at most one cell off. Then, with mouse reports off, the same click and a key must bring
the key alone. Without that proof the click tests stay PROBE TODO with the reason. A move gets a proof of its own
afterwards: with every movement reported, one move must come back from the cell it was aimed at, or moves alone stay
refused. A drag is one post of press, steps and release and needs its proof too: the held movement must be reported, and
press and release in the two cells it was aimed at. A window lying over the run's own stops the run.

Two more steps there count only once the helper has shown that they happened. A new window size is what the program
in the terminal then reads as its own size, and a run whose window does not get its old size back ends there. Window
switching brings a small window of the helper's own to the front and gives the front back; both changes are read from
the window server. `modes.focus-tracking` is Unsupported only when three such round trips, each followed by a key that
arrived, brought no report; inside a multiplexer, or when the terminal answers that it knows mode 1004, that silence
decides nothing. A step without its proof is PROBE TODO.

A flags reply shows only that a terminal stored a Kitty keyboard setting. The six Kitty
keyboard rows and `input.csi-u` therefore decide by a key. `keyUnderKittyFlags` presses a
plain a as the control, then the one key that shows that setting's effect, once before the
row's flags and once under them, and reads its bytes: the changed form only under the flags
is Supported, the old form under them is Unsupported. The changed form both times, or a key
that never arrives under the flags, is PROBE TODO. Flag 1 is shown with Escape, because
Ghostty sends `CSI 105;5u` for Ctrl+I without any command; the other keys are in
`KITTY_KEY_CHECKS`. A row's changed form
covers every right way to send its key, not one terminal's way: a modifier field written
out as 1, and a release that names whichever modifiers were still held. A run with no key
route records PROBE TODO with the reason "The terminal stored the setting; no key was
pressed." and the host gap `no-owned-input-route`. A library uses its own encoder after
the flags reply. The events test records the press and release separately. A delivered
release may produce zero bytes. A refusal to deliver it cannot establish a negative.
If the app must encode the key or copy the flags to a separate encoder, the library
row is Untestable. A flag the terminal does not store stays Unsupported without a key.

`input.csi-u` presses Ctrl+I before any command. A terminal that already sends CSI u is
Supported, and the result names no command. Otherwise it also asks xterm's own way (#45888,
@cto 48e073eb): Kitty's flags push is
sent first, and when it brings a form other than CSI u the probe sends `CSI > 4 ; 1 f`
(XTFMTKEYS formatOtherKeys 1) with `CSI > 4 ; 2 m` (modifyOtherKeys 2) and presses Ctrl+I
again. A key that does not arrive ends the row with no result, and xterm's commands are not
sent under Kitty's flags. The result names the command that brought the answer, Kitty's or
xterm's, and a terminal that still sends only `CSI 27 ; 5 ; 105 ~` stays
Unsupported. The other Kitty keyboard rows keep Kitty's command only.

For `input.csi-u`, the library's own key encoder receives plain a, then Ctrl+I under
the same settings. CSI 105;5u shows that the encoder can send the key in this form,
even if it already did so by default. Two old forms after a successful control show
Unsupported. An absent or unrecognized key leaves the measurement open. Where the
library takes bytes and the app encodes keys, the row is Untestable unless the parser
itself reports all three commands as unhandled with a passing control.

For `modes.application-keypad` inside a Linux multiplexer, XTEST first delivers a plain
`a` and an ordinary `+`. The numeric, application and restored numeric modes must then
give `+`, `SS3 k` and `+`, each followed by the boundary key `a`. Three identical
replies show a failed switch only when the same outer terminal and settings passed
the three steps directly. Missing, mixed or extra bytes leave the row undecided.

The default recorder leaves `FrameUnavailable` and coverage at PROBE TODO. Errors and
diagnostics become PROBE INVALID. The callback can attach a validated explicit test to
an inconclusive observation. A retained, fenced silence can decide Unsupported when a
qualified sentinel reaches its grace window. A silence is the DA1 answer and nothing else
(`onlySentinelAnswered`): bytes that start a reply and cannot be read are PROBE INVALID,
never Unsupported. A terminal may also send its reply with the DA1 answer inside it. xterm
does so for an OSC 52 read, because it fetches the clipboard while it already answers DA1;
that read takes one complete DA1 answer out of the reply before reading it. The recorder's
`switchable` rule would make that same silence PROBE INVALID. The
[catalogue reader](../catalog/src/index.ts) currently
refuses every declared silence rule until the suite manifest carries it to the collectors.
For XTGETTCAP, a refused terminal name followed by silence on the color count stays To do.
When both are refused, the row also asks for the clipboard entry, Ms. A proper value for it is Supported; without one
the row stays To do.
Both replies are retained. A valid color count still establishes support.
Untestable still uses its separate declared-result path.

An answer can come after its question has run out of time, and it would then be read as the
answer to the next one. So the reader in [tty.ts](../terminfo.dev/src/tty.ts) remembers an
unanswered question for the rest of the run, also when its row was cut off. Before the next
question or key it sends a marker, the status question `CSI 5 n`. Terminals answer in order,
so the marker's answer shows that the late one has come or never will. Until then nothing
else goes out, and every row that held a question or a key back stays To do, whatever its
callback returned.

The canonical reader decodes stored results through
[run-parser](../run-parser/src/index.ts). The result may later contribute to the public
[status categories and API](../../docs/api.md#five-recorded-statuses). Keep the status
of an execution, an individual test, a recorded probe and a displayed feature distinct
when explaining a result.

The [feature rollup](../../docs/data/release-scope.ts) uses observed results. One
conflicting probe or disagreement among decided probes produces PROBE CONFLICT at
feature level. Otherwise the strongest agreeing decision wins. In the absence of a
decision, the rollup checks for invalid evidence, then for a pending or unobserved
result. Untestable requires the remaining observations to be Untestable.

[Catalogue coverage](../../docs/data/probe-status.ts) describes the available
definitions, with labels such as automated, partial and manual. Terminal progress uses
tiers 0 missing, 1 incomplete, 2 broken and 3 done. A scored TODO gives tier 1. With
coverage complete, a scored INVALID or CONFLICT gives tier 2. Colour depth is tracked
separately.

For feature-specific sent bytes, same-run comparison order, error precedence and version
limits, use the feature's registry entry and catalogue row. A missing observer does not
produce a synthetic negative. A real measured absence only decides the statuses its
callback declares.

## Collector routes and persistence

[Selected collection](../../docs/collect-selected-probes.md) explains how to select a
context and probe IDs.
[The private capture guide](../../docs/capture-routes.private.md#existing-route-entry-points)
lists the route entry points and runtime prerequisites.

| Route    | Execution and persistence                                                                                                                                            |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headless | [Admin Termless](../admin/src/termless.ts) calls the [headless collector](../probes/collect-headless.ts). Isolated engine workers retain private runs.               |
| App      | [The App launcher](../admin/src/app.ts) starts an owned terminal and daemon. The retained response includes launch and measured identity evidence.                   |
| Server   | [The daemon route](../admin/src/server.ts) starts or contacts a daemon. [The server](../terminfo.dev/src/serve.ts) owns `collectProbeRun` and uses the native batch. |
| Inline   | [The inline route](../admin/src/here.ts) calls `collectProbeRun`, finalizes the draft and prints the run or summary. Placement is a separate operation.              |
| Mux      | [The mux route](../admin/src/mux.ts) runs the daemon inside the multiplexer and supplies its intended configuration to the writer.                                   |

Multiplexer expectations describe where the stimulus and observer are routed.
`pass-through` sends the stimulus to the outer terminal and returns its reply to the
pane. `mux-answered` covers tmux answering from its own state or consuming the stimulus
without a reply. `unresolved` means the route has yet to be established at the pin. The
[owned-terminal collector](../terminfo.dev/src/owned-terminal.ts) binds ownership to the
proved attached client and capture pane before reading native evidence.

The registry's `resolveProbeIds` handles selection across collectors. Selection changes
the callback schedule while an initialized draft retains its catalogue and original
suite hash. `collector.selection` captures intent, `collector.selectionSource` records
cohort or explicit provenance, `collector.cohortMissingIds` records cohort IDs omitted
by an explicit list, and `collector.collectionAttempt` records the start and outcome.
Older records without the source read as unknown. A repeated selection preserves
attempted results, labels untouched unselected rows, and restores the reason for
selected rows yet to start. The [canonical draft reader](../run-parser/src/index.ts)
accepts the writer's defined empty shape and annotations without rewriting historical
captures.

Record the suite, subject, source, run identity and applicable launch and collection
facts before comparing a result. Reader rules distinguish a captured run from an
initialized empty draft, and stored source identities from claims about runtime
equality. A missing or malformed declared artifact produces a named read failure.

`terminfo report --reassert <run.json...> [--json]` reads retained logs offline through
the row's callback and grader. It reports agreement, disagreement, incomplete and
not-comparable rows. A missing canonical log is incomplete. Live-only apparatus inputs
are named when the offline route cannot compare them.

The [capture writer](../terminfo.dev/src/capture-writer.ts) compares intended ID and
version with known measured values, preserves the measured identity and retains
`intendedSubject` separately. `subject.kind` comes from the intended context. The writer
receives the source and suite explicitly. The cited manifest records each catalogue
entry's `catalogEntrySha256`.

[The collected-run writer](../admin/src/collected-run.ts) retains the private response
and normalized snapshot before any placement. Explicit App and mux `--output` stops
after private retention. Default App, mux and server collection also asks
[corpus placement](../admin/corpus-placement.ts) to verify and place the run, trusted
suite and cited artifacts. Release collection remains private. The
[public result reader](../../docs/data/public-results.ts) and
[release scope](../../docs/data/release-scope.ts) determine which placed records are
eligible to publish. The package and repository instructions govern changes to served
results.

## How a collected run becomes a measured cell

The [remeasure route](../admin/src/termless.ts) reads the collector's `collection.json`,
parses every named run with its suite and copies its feature IDs and recorded statuses.
The [retention writer](../admin/src/remeasure-runs.ts) saves `cells.json` or
`cells.partial.json`. Failed engine runs remain explicit refusals. An empty capture
supplies no measured cells. Incomplete output stays distinct from a complete collection.

New headless collections retain their schema 4 suite declaration once before workers
start. `collection.json` names the private `suites/<probeHash>.json` file with
`suiteManifest`. The [working-run reader](../../docs/data/working-runs.ts),
[private report](../admin/src/report.ts) and [Termless tool](../admin/src/termless.ts),
and [unplaced-run selection reader](../../docs/data/write-selection.ts) all read the
declared suite. Readers that accept a private pass or working run confine its manifest
path to the producer's directory. The canonical reader checks suite identity. A declared
file that cannot be read or validated fails by name. Legacy runs keep the trust and
diagnostics their format supplies.

The working-run reader serves private, unreviewed evidence. Selected results, public
results, admission and release scope continue to consume their own accepted corpus
authorities. Retaining a private suite manifest preserves readability after source
changes.
