# Probe definitions and collected evidence

`@terminfo/probe-defs` defines term feature probes, their observations and the shared run model. Start at the [exports and probe registry](src/index.ts); [types.ts](src/types.ts) owns the record types.

**Where a grading rule lives.** Each feature's grading rule has one home, in code: its probe callback in this package (reached from the [registry](src/index.ts) and recorded through `recordExecutedProbe` in [helpers.ts](src/helpers.ts)) plus that feature's row in [content/features.json](../../content/features.json), keyed by the probe's dot-path id. The row's `probe` field is the criterion in words: what is sent and what readback counts as supported. Rows that no automated probe can grade say so in `probeStatus` and `probeStatusReason`. Change a rule by changing the probe and its features.json criterion together; no other document restates it.

This describes the implemented system. The private viprobe package supplies the ordered record/read/replay core with zero dependency on Terminfo or Termless. Both production collectors — `packages/probes/headless-batch.ts` (library/headless) and `packages/terminfo.dev/src/probes/unified.ts` (app, mux, server, here, native-batch) — record a complete ordered canonical `viprobe.call-log` v1 artifact for every executed probe (including second-pass `collector.repeatCallLog.<id>` on headless repeats), discard the live callback return value, and derive each row's domain result strictly from offline replay of that canonical log (#30932 AC1–AC4, #30933 live grading deleted). Both TTY recording owners derive their legacy display events from validated call logs with full TTY field retention. The selected eleven-probe erase runner captures actual xterm.js effects once and reasserts them twice offline with task-owned checks, bound artifact provenance and domain reporting under the fixed private `~/.terminfo-dev/replays` root. `terminfo report --reassert <run.json...> [--json]` replays retained library, app and mux runs offline through the bound reader, the row's own callback and the one grader, reporting agreement, disagreement, incomplete and not-comparable rows; a row without its log is incomplete, never excluded, and live-only apparatus inputs are named not comparable (#30932 AC5). Deleting unused result helpers (#30935) stays a separate follow-up. No stored results change.

Window-basis admission reads a deliberately frozen trace selection, independent of corpus placement.
Ordinary selection keeps the newest completed run per exact subject and cell. A reviewed entry in
`window-basis-rulings.ts` may replace named historical paths for one cell with one exact newer witness.
Every explicit replacement must resolve in the committed corpus and retain a completed probe attempt
with nonempty callback writes; an invalid replacement rejects the entire batch. Original run files,
other cells and unrelated subjects remain intact. The frozen inputs and generated table change together.

The hosted Mac Alacritty launcher explicitly sets one pixel of window padding on both axes.
Its measured launch receipt retains the actual invocation and a plain `launchDeviation` sentence
when the recorded GUI arguments carry that override; padding-like child arguments do not qualify.
The shared run parser preserves this optional Mac receipt field in `origin.appLaunch`.
Unchanged columns/rows and clean pixel calibration remain fresh-run requirements, not receipt claims.

On an owned Mac, the Warp worker writes a run-specific OSC 2 title to its verified terminal output before installing pixel capture. The Darwin census requires one visible window owned by the verified Warp PID whose title contains that token. Zero or multiple matching titles refuse with the owned window census before measuring a probe. Later reads keep the resolved window ID even if the probe changes its title.

## Vocabulary and current code

For libvterm, vt100 and vt220 underline-colour probes, optional `nativeCellKeys(row, col)`
reads the live native cell before adapter normalization. The field mapping lives beside
the SGR callbacks. Measured absence retains the keys and adapter blob identity and can
decide Untestable; an absent or failing reader stays Open. A present field follows the
ordinary probe, and decided cell observations take precedence. SGR59 uses this absence
route only for libvterm; existing vt100/vt220 reset decisions retain their criteria.

- **Probe subject**: the exact terminal app, emulator library or multiplexer being probed, at a recorded path, OS and version. `ProbeSubject.kind` is `term`, `lib` or `mux`.
- **Term feature**: one terminal behaviour being tested, identified by `featureId`, with one `ProbeDefinition` supplying lib and/or term paths. A mux uses the term path.
- **Probe source**: where answers come from. Existing collectors supply `live` answers. Schema 4 also retains a `trace` artifact reference and its capture run, suite and source revision; the offline runner must validate those bindings against retained artifact bytes before replay.
- **Probe trace**: everything one probe run did and saw, entry by entry, including referenced files. Current collectors retain subsets, not a complete replayable record.
- **Test**: one required condition of a probe, with its own status and assertion references. `ProbeTestResult` is stored; `ProbeTestInput` is supplied by a callback.
- **Assertion**: one expected-versus-observed comparison. `ProbeAssertion` carries positive/negative polarity independently of its `assertionType`.
- **Probe result**: one probe on one subject, with its status, tests, assertions and retained evidence. Stored `ProbeResult` and callback `ProbeCallbackResult` are separate shapes.

The seven assertion types classify the deciding observation: `query_reply` reads a query reply; `buffer_state` reads cells, cursor or modes; `screenshot` reads captured pixels; `input_bytes` reads bytes received for an OS input event; `clipboard` reads what an OSC 52 write put on the clipboard; `process_environment` reads a terminal child's allowlisted export with its same-run launch, PID and TTY controls; `notification` reads an independent desktop service Notify carrying the App run nonce. Probe setup and feed writes retain their existing order and bytes; they are not assertion types.

The owned App source may supply `getScrollback`, as an async `TerminalScrollbackReading` (total lines, optional screen rows and top-relative viewport offset; unreported fields are absent), and an optional `resetScrollback` hook returning `TerminalScrollbackReset` (`{ status: "reset", capacity }`) when the owned multiplexer can empty its window history back to the run's configured capacity after the baseline clear fence and before the baseline read; `appHistory` retains `historyReset` in evidence and refuses with `owned history reset left N lines` when post-reset baseline history is non-zero. Its history callbacks use rows from run geometry and require an unchanged no-overflow count and a changed overflow count before applying the existing history criteria. Without a complete owned reading, the existing named observation gaps remain.

A collector that has measured that its subject app exposes no permitted read of its own pane declares that
absence instead of leaving the row open: it sets `scrollbackUnavailable` to a named reason (today exactly
`no pane read on this app`, @cto 20b9ffed), carries it on `OwnedTerminal.scrollbackUnavailable`, the verified
batch handoff copies it onto the `TermProbeSource` it hands each callback, and the four app callbacks
(`appHistory` behind `scrollback.accumulate` and `scrollback.total-lines`,
`erase.screen.scrollback`'s app path and `extensions.osc720-scroll-up`) return it as `declaredUntestableResult` — a row
whose single declared-Untestable test carries that reason and whose branch is the headless observable review,
never a blank row and never a decided outcome. The approved scope is Alacritty, Visual Studio Code and Cursor
on the four rows `scrollback.accumulate`, `scrollback.total-lines`, `erase.screen.scrollback` and
`extensions.osc720-scroll-up`; `scrollback.viewport-hold-output` is outside it. A declared-untestable app still
carries the feature's static rows, OSC 720's geometry row included: `termNeedsGeometry` says what a definition
needs when it can run, not what one run could measure. When that run's geometry is unavailable or conflicting, the row reads the geometry refusal instead of the declaration, like every flagged geometry probe. The declaration is field-driven and reversible — without
the field every row keeps its existing reader and screenshot behaviour, and an app version that grows a read
removes it (`erase.screen.scrollback`'s frame-only non-mux XTEST path, with no mux and no owned reader, also
returns `declaredUntestableResult` when `wheel-up did not change captured pixels; cannot observe history`,
while its mux and owned-reader paths remain count-decided — a context carrying both frames and a reader hands
a collapsed frame to that reader, #34563 @cto 34448). A missing, failed or unimplemented reader is never a
declaration: it stays PROBE TODO.

On macOS, VS Code 1.147.0 and Cursor 3.32.4 leave OSC 720 at PROBE TODO when the owned viewport
observer is missing (#44175). The same rule reopens the corresponding retained declarations with
their reasons and run bytes intact. The other scrollback probes still receive the declaration.
The measurement routes send OSC 720 with an explicit count of three lines. The library retains
the sent command with its controlled viewport readings. The App fallback leaves an unmeasured
viewport open without sending the command.
Six retained Linux App and mux negatives recorded the bare command. Their matching feature and
version rows stay at PROBE TODO until measured with the explicit count. The original reasons and
captured bytes remain available.

The library-engine counterpart is `noHostHistoryResult`: a headless source whose capabilities declare
`hostHistory` absent (vt100.js and vt220.js from 0.17.0, #34453) and that measured zero retained rows grades
`scrollback.accumulate`, `scrollback.total-lines`, `scrollback.viewport-hold-output`, `erase.screen.scrollback`
and `extensions.osc720-scroll-up` Unsupported, reason `engine keeps no host history: <the declaration's reason>`
(#43042, #43083, extending #41708's reflow rule, @cto f5c8857d). An undeclared source keeps its can't-tell grade, and a
declaring source that retained any count other than zero grades by its rows.

An arm that cannot reach a read the app does expose names its own missing prerequisite instead:
`scrollbackProbeTodo` on the probe source (copied from `OwnedTerminal.scrollbackProbeTodo`) makes the same
four history rows PROBE TODO carrying that text verbatim — today `hosted WezTerm pane published no socket`,
`hosted WezTerm pane published no pane id` and `hosted WezTerm pane has no measured tty to match` on the
hosted Darwin arm, whose receipt records the socket and pane-id presence as two booleans and never their
values (@cto 8c084f05). It is deliberately not the declaration above: that one says the app exposes no read
and is removed by a later app version; this one says this run could not reach the read and is removed by a
later arm. Neither is ever inferred from a failed screenshot.

A pixels-only source may expose `viewportScroll` with portable `pageUp`, `pageDown`, `top` and `bottom` steps, owned dispatch/restoration and a qualified route identity. `readHeldViewport` and `readViewportReference` reuse the calibrated owned window and recorded raw capture route. The reader returns a candidate, never a grade; each history row qualifies it against its own observed model reference. These routes take precedence over an absence declaration when present. Missing routes or unmet reading prerequisites remain named PROBE TODO.

The application arm of `scrollback.viewport-hold-output` uses this same reader on qualified Linux Alacritty 0.17.0 and xterm 411/412 routes. Its criterion lives in the callback and catalogue row, including the processed-output witness and three outcomes. Other application routes remain unmeasured in this slice; library grading and Mac route installation are unchanged. The tests in [held-viewport-rows.test.ts](../terminfo.dev/src/held-viewport-rows.test.ts) exercise the actual reader and the run-parser boundary.

The owned App collector supplies an optional semantic-state reader. Linux's exact-version
table beside the child-environment reader selects tmux's public diagnostic grid/formats or fresh
Kitty/Ghostty/WezTerm command-report bytes. Each row retains its own report-path and handled-command controls;
a WezTerm OSC8 row uses the existing owned pane CLI with escaped attributes and the shared OSC8 span controls,
including unknown/handled steps and unlinked text after close. OSC133 zones are outside that text/attribute route;
a failed control is PROBE INVALID. Qualified state transitions can decide support. An exact-command
refusal can establish only Unsupported, takes precedence over a no-setup fallback, and retains the
appended bytes through its row-bounded completion marker. Silence supplies no positive answer.
App identity stays in the collector; the shared probe package grades these readings without an App switch.
WezTerm CWD uses one pane-list parser and one controlled sequence through the Linux and Mac owners.
The Mac WezTerm owner declares the two CWD rows its reader serves; the collector asks that owner and leaves other
rows on their existing terminal callbacks. OSC633 P reuses the owned pane read behind same-pane text checkpoints,
compares decoded paths with retained raw URI/host and records an undetermined initial source kind. Its unknown,
OSC7 handled and OSC633 P target phases run last among directory/prompt rows; the disposable pane stays pinned
until its normal end-of-run close. Its raw reading and process cwd are retained privately; published phases
carry hashes and nonce control/target paths only, including invalid results. Clipboard and consent retain their later positions. This is one Mac position;
the other prompt/metadata positions and native qualification retain their own prerequisites.
The measured CLI version and launch version must match the reviewed Linux
`0-unstable-2026-10-10` or Mac `20240203-110809-5046fc22` tuple, with the launch's run id and no mux.
Live ownership checks bracket the private TTY writes and native reads; CWD requires one matching pane
and a safe literal public directory URI. For OSC7, fresh inert, handled and target controls precede exact
restoration of the initial URI. The private capture retains the initial/restored values and feed/text
trace; publishable evidence carries their hashes and equality plus nonce control/target URIs.
An initial owned-read failure retains its diagnostic privately before any stimulus; an artifact reference
is published only after the write succeeds, and retention failure is a named collector error.
The restoration writer bypasses the publishable call log. Terminal.app 2.15's OSC 633 P reader (34935) also
sends its two OSC 7 controls and two OSC 633 P targets through that private writer, because they name run-owned
directories under the runner's capture area. Its public rawReplies and callLog therefore omit those four feeds and are not
a complete replay of the experiment. Private evidence keeps their ordered bytes, each marked written only once the
write returned, and the public reading names each directory `/run-owned/<name>`. Failed restoration throws through the
collector's run-error path and prevents a complete graded run. Initial protocol presence is unreported;
neither process-CWD inference nor URI normalization supplies an answer.
The reading carries the existing path-free owned-pane identity receipt. Native pane-list and get-text
argv/stdout are retained through the capture artifact writer; the public reading carries only their hash refs.
The initial/restored phase and feed records use that same content-addressed writer and artifact observer;
the private evidence basename names a registered immutable blob rather than a collector-local file.
The hosted Darwin editor reader extends the existing generated VSCode/Cursor fixture.
Each phase retains fresh Terminal.name, awaited processId and shellIntegration.cwd or
an explicit native-absence reason, bound to the activation and request nonces.
Those ordinary files establish activation correlation, not process-writer attestation.
Controlled CWD changes can qualify a positive reading; API absence never supplies an Unsupported grade.
Owned-window screenshots and generated private config/read evidence are retained before restoration
and cleanup on both success and failure, without copying the inherited environment or user profile.
The same fixture subscribes to the editor's shell-execution start and end events before its terminal exists
and publishes each event in exactly one reply. OSC 133/633 C, D and 633 E rows use them (34685): the collector
writes A and B, then C (with E), then D into its own terminal as separate stages, and each stage's reply waits
for the awaited event until shortly before the request deadline. Start and end are joined by execution identity;
extra, stale, unpaired or other-execution events make the row invalid rather than graded. The opposite selector
(C, D) or a known E text (E) is the handled control and an unknown OSC number the unknown control, so the generic
three-control grader decides. Command lines reach the public reading only as SHA-256 digests; confidence and the
nonce trust flag are recorded apart from the digest match. Execution facts only show what the editor's API
reported in a window, so a native run must still show that these marks produce events on the measured version.
cmux retains raw read-screen responses through the same private content-addressed capture writer,
including refused responses. Its history reading pairs `read-screen --scrollback` with plain `read-screen`
on the acquired surface. Both responses drop trailing empty lines; the plain response must equal the
history response's tail. Their line counts supply totalLines and screenLines, independently of geometry.
An empty plain response is an accepted, uncorroborated zero-screen reading; empty history remains a named
refusal pending a measured case. A failed plain read or inconsistent pair preserves proved ownership
without publishing a count. Both raw responses remain private. Its public record carries the acquired surface, read facts and transcript
hash reference; the receipt contains no rawScreen field. The persisted record names editor API fields
inapplicable rather than inventing values and rejects any surviving host path separator.
Actual per-App native compatibility and non-author raw/screenshot review remain separate from fixture tests.

The owned X11 icon fixture uses read-only numeric `xprop` observations of both client icon-name properties
and the independent owned title reader for OSC0/OSC1. A present UTF8 label, including empty, wins over
legacy latin-1 STRING; missing or malformed setup stays unresolved before stimulus. Both-label OSC0 and
title-invariant OSC1 targets require their inert and independently handled controls. An unchanged or partial
target supplies no negative without completion proof. Recorded OSC1/OSC2 cleanup and guarded label readback
retain property snapshots, including presence/type differences OSC cannot restore; there are no X property writes.
WezTerm 0-unstable-2026-10-10 Linux OSC 555/710 use exact unknown-OSC warnings behind
a nonce-bearing made-up command and a handled OSC 2 title change/restoration. The launcher
records its logging flag in argv and measures the GUI executable before launch; absent
evidence invalidates these report rows. This logging flag changes every WezTerm row's
launch identity, so the first graded run compares every row's reason with the preceding run.
Ghostty 1.4.0 highlight and pointer resets use implemented OSC 110 as the handled control and OSC 113's
exact reset warning after the target as the logged control and completion marker; OSC 113 itself
uses OSC 116's tektronix-background warning as its independent control. Only the target's
`resetting` warning counts; a `reporting` query warning does not. Without the target warning,
the existing no-setup result stands; a failed control is PROBE INVALID. Kitty retains its unknown-OSC controls.

The six probe-result labels are Supported, Unsupported, Untestable, PROBE TODO, PROBE INVALID and PROBE CONFLICT. Their code values are `supported`, `unsupported`, `untestable`, `probe-todo`, `probe-invalid` and `probe-conflict`. Immutable stored runs retain their original `test-todo` and `test-failure` words; the run reader decodes those as `probe-todo` and `probe-invalid` without rewriting the stored bytes. A missing same-run control is a reason under PROBE TODO, not an additional status.

The OSC22 image arm uses the existing owned Linux capture and input adapters only for xterm411 and
WezTerm0-unstable-2026-10-10. Their pre-batch measured XTVERSION selects the exact tuple in the
collector; Kitty, muxes and unmatched tuples keep the selected-shape query path. Pointer-inclusive
PNG captures retain the source bytes and decoded pixel digest. At fixed text-window coordinates,
two stable baseline images precede every OSC22. With mouse reporting off, a consumed key must hide
the pointer and motion must restore its image. The made-up name stays inert at baseline; crosshair
then changes the image for Supported or leaves it unchanged for Unsupported. Both require the
independent control and two final images equal to the initial image after OSC22;xterm. Failed
restoration or contradictory controls are invalid; missing sensitivity stays open. This adds no
library criterion, cursor-name inference or runtime/publication authority.

A feature result answers one feature on one subject from its current probes. Source never decides it. Supported/Unsupported disagreement between any valid non-source probes is PROBE CONFLICT (`probe-conflict`), naming those probes, regardless of strength. Otherwise the strongest decided probe wins; Untestable alone cannot conflict with a decided answer. With no decided probe, invalid takes precedence over todo, then all-untestable. A conflict counts as open and tier 2 when there is no todo. The [feature-result calculator](../../docs/data/release-scope.ts) replaces the old report-only minimum-method findings.

The App OSC 555 probe retains a baseline in the collector with `CaptureRequest.windowComparison`.
Later captures name that baseline and carry the changed and total pixel counts. The inert command
sets the noise tolerance. The target must change more than half the pixels and restore the baseline
within two seconds for Supported. A change at or below tolerance with qualified controls is
Unsupported when the first frame was captured within 50 ms of the command, the duration of
[foot's flash](https://codegraph.jelmer.uk/foot/1.27.0-1/osc.c#L303). Slower unchanged captures,
partial changes above tolerance and missing restoration leave the probe open.

The App blink callback requests sixteen styled samples at irregular offsets out to 7500 ms, each
one window shot carrying the plain control region as a second crop of the same image
(`CaptureRequest.controlCells`, answered as the frame's control region digest beside its target
digest), and decides on the samples it achieved, never on the interval it requested. An earlier
styled value returning decides Supported first, at any achieved rate, recording the measured
half-period. At least three distinct values with a differing final pair also decide Supported when
focus reads before and after qualify and every plain digest agrees. A negative may speak only
inside the achieved-frames gate — at least 12 styled frames and an actual styled `capturedAt` span of
at least 6000 ms — where at most one change followed by
stillness decides Unsupported only with those focus reads, this row's literal `a` injected and read
back, input age below 15000 ms at the last styled capture, and a changed third-region repaint
after sampling. Inside the gate the achieved capture times must also see a return of every
50%-duty blink with a period from 600 to 3000 ms at every phase, checked exactly over that
continuous interval (`blink-coverage.ts`); otherwise the row stays PROBE TODO as blink phase not
covered, naming one uncovered period. A negative therefore rules out that declared class, not every
blink rate or duty. Coverage replaced the former 545 ms gap ceiling, which neither established it
nor was needed for it (#34549). Below the gate the row stays PROBE TODO as capture too slow to
decide blink, recording the achieved frame count, span and gap min/median/max; missing controls
remain PROBE
TODO naming the condition. The negative reason states the measured span and gaps; the existing
subject-aware finalizer keeps mux flat results PROBE TODO and names the recorded outer terminal.
These controls use existing input and capture fixtures.

The App font-ligature callback compares ten one-cell pixel crops of contiguous operators
with two isolated-character checkpoints at those exact cells. Each checkpoint uses the
shared cleared-frame paint witness and space/glyph return, stable pixels and measured
geometry, with the cursor outside the sample. A changed-character control must change
the same-cell pixels. Two further checkpoints put underscore neighbours against those
same ten operator cells, testing shared-edge ink without the target operator pairs. Every
such crop must match its isolated control; a mismatch remains inconclusive because bleed
can explain a target difference. With those controls passing, a target-cell difference
decides Supported; all ten equal decide Unsupported. Missing sensitivity or moved crops remain unresolved.
The response retains the OSC 50 font reply or explicitly records `font: unreported`;
font availability never gates the verdict and a configured font is never inferred as the actual font.
Text snapshots cannot decide glyph shaping; the library declaration stays Untestable.

Callback observation outcomes are `supported`, `unsupported`, `inconclusive` and `error`, not five result statuses.
The App 47/1047 callbacks share the existing region reader: after primary-marker restoration,
47 re-entry must retain an independently painted alternate marker. Only a passing same-run
47 retention control allows the 1047 callback to attribute an empty alternate buffer to its
1047 exit; it reads that buffer through 47, not another 1047 entry. A measured 47 retention
failure declares the 1047 clearing witness Untestable (no setup). Existing geometry, paint
controls and cleanup apply to each phase; 1049 cursor and scrollback facets stay separate.
The [writer and finalizer](src/helpers.ts) fold explicit tests and diagnostics into the result:
a supported observation can still have a failed or pending required test; an inconclusive observation alone
does not establish Untestable. Without explicit tests, a diagnostic or a conclusive outcome, named
missing-observable coverage defaults to PROBE TODO; rowless inconclusive without that coverage defaults
to PROBE INVALID. Untestable goes through `declaredUntestableResult`; `isDeclaredUntestable` is the only form the finalizer and run reader admit. Its reason names the cause: **passed to the app**, **no way**, **no setup**, or **no observer** (and the more specific **no way to tell** or **app** where applicable). **No observer** means the effect shows outside what the run captures, such as App OSC 9;4 progress in a title bar, tab bar or taskbar when the run captures only the window. The operator's per-kind declarations remain, including OSC720 on libvterm and WezTerm, whose libraries keep history without their own scrolling window. A step never reached because the step it depends on read Unsupported in the same run is Untestable (**no setup**), and its reason names that entry step and its result (operator, Nov 10 2026); the entry keeps its own result, and another run or source never counts. The run's tail pass `applyUnreachedSteps` writes it from the `UNREACHED_STEPS` pairs, through `declaredUntestableResult`. Any other untestable test folds to PROBE TODO.

An unavailable owned macOS input route leaves the App probe at PROBE TODO. The run reader also
reopens the two historical declarations for missing real-surface injection or a permitted pointer
route, preserving their reason and the original run bytes.
Flag drawing stays at PROBE TODO in App and mux runs until a rendered comparison
distinguishes one flag from two regional indicator glyphs. The run reader applies
the same distinction to the historical missing-screenshot declaration.
Ambiguous width stays at PROBE TODO in App and mux runs that omit the locale.
The reader reopens the matching historical Windows App declaration. A named
locale outside the probe's width policy keeps its existing grade.

The collector also selects the specifically reviewed OSC133/633, OSC176/440/3008 and OSC666 App/mux declarations from
`app-semantic-state.ts`, matching kind, id, exact version and OS. The native batch uses that
feature-to-reason map only after an unresolved callback; observations, command reports and invalid
results keep precedence. Unknown versions select nothing. Ghostty's command-end and full-cycle
no-setup reasons additionally require this run's absent session-bus address and an absent default
socket, retained as `collector.sessionBus`; unreadable socket paths remain unresolved.
The OSC666 declarations cover only Ghostty 1.4.0, GNU Screen 5.0.2 and xterm 412 on Linux,
with their exact parser citations and missing public property readback. They declare the
unresolved observation unavailable; they supply no command report or measured negative.
The same exact versions additionally declare OSC176/440 observation gaps, and Screen/xterm
declare OSC3008 gaps. Kitty 0.49.2 on Linux additionally declares OSC3008's context gap:
its recognized command reaches an empty callback, with no stored context or public readback.
Generic OSC consumption tracing supplies no deciding observation. Ghostty's recognized OSC3008
parser and named optional debug diagnostic remain outside this declaration group.
The same selector declares the reviewed OSC7 observation gaps for xterm 412 and Screen 5.0.2,
and Screen 5.0.2's DECSCLM gap, on Linux only. Their parser citations qualify an unavailable
observation; they establish no measured negative and do not apply to other versions.

The native DECSACE capture declares missing setup only when seed, rectangle and stream cell-region
pixel digests all agree and an SGR7 repaint of those same cells visibly changes that digest in the
same run. Equal or text-cell controls remain insufficient evidence. Changed-but-equal extent frames
and one unchanged extent retain their existing inconclusive results. The existing collector names
the App, or both mux and recorded outer terminal as possible DECCARA stop points; it changes no
grade. This shares the private no-setup result builder with colour fallbacks and adds no log reader.

For library results, a feature is the library's job unless the app-job table in [extensions.ts](src/extensions.ts) assigns it to the app. A real state reading or typed notification store can establish Supported. A generic handoff of an app-job command is Untestable (passed to the app), even when its payload is intact. Libvterm and vt100-rust qualify their report in this cell's run: a made-up OSC and the target are reported, while a handled title command applies without a report. Xterm.js and vterm.js generic taps require their declared engine identity; a different engine identity remains Open. Missing report controls also remain Open. Library-job negatives keep `unhandledSequenceVerdict`; these are Unsupported when the library reports the target with its same-run controls.
Highlight reset cannot be decided without an initial colour reading. When the DA1 control completes but
OSC 17 or 19 supplies no initial colour, the library callback checks the existing unhandled report first.
For the approved reset/colour-stack no-setup route, a silent setup query with its own qualified DA1
control and no target report returns the existing declared Untestable result with the no-setup cause.
A missing control or ambiguous target report stays Open; verified seeded-colour effects keep their
existing result. This route adds no post-collection classification or dependency on another cell.
The same decision helper serves the App OSC 113/114/117/119 reset fallbacks, with an App-specific
cause. After a sentinel-qualified silent initial query, App OSC 104/110 and the foreground colour
stack can instead qualify unchanged colour setup through the existing pixel-region oracle, with a
made-up OSC control and a distinct independent SGR reference. OSC 112 uses a visible steady cursor,
CPR, shown/hidden/restored pixels and the made-up control, and both post-reset reads must be cropped
from the same rectangle as the frames they are compared with; a moved crop is probe-invalid. Only
unchanged setup declares Untestable (no setup); a changed setter does not itself establish a positive
reset or stack result. A pixel-region read whose target frame carries the expected frame's own background and
per-pixel ink coverage, within 2 of 255, while its ink COLOUR differs is graded Unsupported as a
named colour mismatch (osc104), and the reason spells out after, expected and seed colours plus
whether the target paints the seed's own colour (nothing changed) or a third colour. Each compared
pixel frame records `background`, `inkColour`, `inkCount` and `contrast` from the crop its
`regionDigest` hashed. RGB and coverage stay out of the serialized run. During replay, the first
read of either array restores both from the frame's retained PNG and crop. The branch refuses at a
coverage difference of 3 or more, on a background change, on a moved crop, and on ink below
contrast 40 of 255 or under 16 ink pixels. App OSC 9;4 uses stable whole-window clear/set-50/clear captures, plain
paint/restore and a made-up OSC command; qualified no-change declares Untestable (no observer), because
the progress shows outside the window the run captures. If set-50 changes the App window and clear
restores it, the same capture additionally compares stable normal-state37/73/37 pairs, clearing
exactly to baseline after each. Both values must differ from baseline and each other, and replay37
must equal the first37. The ordinary OSC9 text payload `terminfo-progress-control-37` must leave the
window unchanged: its alphabetic prefix is not a ConEmu numeric subcommand and its number tests the
notification confound. Passing these controls decides a repeatable, value-dependent window change
removed by clear, with the actual target image cited. It claims no numerical fill accuracy, other
progress states or effects outside the capture. Failed stability, replay, sensitivity or restoration
stays unresolved, never Unsupported through this positive branch. The same no-change on a tmux or Screen arm
keeps Untestable (no setup). OSC 555 uses the same whole-window controls and
nine finite samples; missed flash declares Untestable (no way to tell), never Unsupported. Missing
or broken controls keep these rows open. Real colour replies and qualified exact-command reports
retain precedence. For the original ten tmux/Screen positions, finalization names both the actual mux
and its outer terminal as possible stopping points; it adds no attribution or native-run authority.
App palette-stack captures also declare Untestable (no setup) when all three fixtures paint equal
expected and ignored-reference cells behind changed paint witnesses: OSC 4 supplies no palette change
to push or pop. A missing paint witness stays Open; differing references retain the normal stack
decision. This branch belongs only to the palette capture, not the shared visual oracle or SGR stack.
App `reset.method` also uses the declared Untestable route: it has no `reset()` method or equivalent
state readback, so the backend-only criterion has no App measurement path. This arm writes no terminal
bytes; RIS remains a separate feature and the library reset callback keeps its measured criterion.
Alacritty's audited OSC 110/111/112 route compares its initial silent default with a verified
seeded colour reply: unknown OSC 7110 must preserve that seed, then the reset must restore
the initial silence. Those same-run query replies establish Supported without inventing a default RGB value.
Other missing initial readings record a named PROBE TODO; broken or untrustworthy
measurement remains PROBE INVALID. Silence alone does not establish Unsupported.
The [legacy presentation keys](../../docs/data/release-scope.ts) are a different shape:
The `FeatureResultDisplayState` value `inconclusive` denotes Untestable (reached only by the declared route above), `error` denotes PROBE INVALID and `untested` denotes
PROBE TODO; `supported` and `unsupported` retain their corresponding labels. Do not substitute callback outcomes for these keys.

No result is answered from source code (operator 2026-11-03). Source is read only to troubleshoot a probe; it never sets a cell. A probe result comes only from what the probe saw in that run. Unsupported needs an observed negative plus a passing same-path control in the same run; no reply counts as Unsupported only when a control reply came back on the same path in that run. With no passing control the cell is PROBE TODO with reason `observation not decided: no same-path control in this run` (below, "the no-control reason"); this includes a zero-byte reply on a loaded artifact. PROBE INVALID means the probe or harness broke or got data it cannot trust. Untestable has the explicit route above; otherwise a probe whose setup has no observable for every subject of a kind reads PROBE TODO, and source never sets it per engine. A probe never implements the feature itself.

Kitty graphics display can also read stored placement when a library exposes
`getCellImageCount`. After its own image allocation, the probe witnesses an
empty placement cell, an unknown image's placement leaving it empty,
then the allocated image attached to that cell. This decides a silent placement
as Supported through buffer state; it does not claim rendered pixels. Missing
or inconsistent controls remain PROBE TODO. Existing placement acknowledgements
retain their query-reply criterion.

App Kitty placeholder captures qualify their ordinary image placement against an independently
SGR-painted opaque reference in the same crop. The reference must differ from blank and the
ordinary placement must match it exactly; leaked protocol text is not an image control.
Failed qualification remains PROBE INVALID. Before capture, this row qualifies its own image
transmit and canonical graphics-query windows: only silence after both DA1 controls declares
Untestable (no setup), retaining both replies. A query reply with a silent transmit stays open.
The library placeholder arm remains Untestable (no rendered placeholder images).
The animation arm shares those prerequisite and SGR-reference paths. Its one-frame image must
match that reference and remain stable. A moving playback pair needs a differing hand-selected
pair for Supported. An equal delayed retry reads Unsupported only when the initial playback
image matches the qualified one-frame image and the terminal refuses this image's second-frame
transfer, root-frame timing or playback-start command. A later stop or hand-selection refusal
does not qualify; hand selection need not work for that negative. Equal placeholder pixels likewise need
the tested virtual placement's refusal, with the ordinary-image and layout controls passing.
Without the exact refusal, either row remains PROBE INVALID and names the observed replies.
Missing or failed controls remain undecided. Animation frame
transfers and controls use `q=1`: successful acknowledgements stay quiet, while returned terminal errors
remain in the command readbacks and the result's reason. Virtual placement uses `q=0` on every chunk
and retains its success or error readback. Base-image and ordinary-placement errors cannot establish
the feature's refusal. Positive pixels retain their screenshot assertion; a qualified negative's
deciding assertion is the exact command's `query_reply`, with all pixel controls and frame references
retained in the raw response JSON. Typed observation frames are attached only to screenshot-decided
results. Every animation frame transfer declares its pixel width and height; continuation chunks
retain their existing chunk-control fields.

Every former source-review or source-negative site now returns PROBE TODO with a named cause: the no-control reason where no control ran, otherwise the missing prerequisite or observable it names. The run reader reads a stored cell carrying a source-answer `reviewRef` or the `source-negative-review` / `reply-path-audit-review` branch as PROBE TODO with reason `source answer no longer counts (operator 2026-11-03)`, except a stored app/mux screenshot review, which reads `stored visual review not re-admitted: needs a same-run pixel check`; stored files stay unchanged.

SGR attribute negatives require a rendered target and a same-run bold cell control. Underline style negatives require both exact `single` readback and a non-single style other than the target reading back as itself: curly for the double target, double for the other targets. Missing nullable attributes and on/off readers normalized to `single` stay open. Bright/indexed colour negatives require an ordinary-red control on the same colour reader and targets unchanged from the neutral baseline; different nondefault colours remain inconclusive. Existing positive effects witness their own reader. When an attribute field is unreported, a DECRQSS alternative qualifies only after this probe reads a status-1 SGR `m` bold control; a facility or DECSTBM reply does not qualify it. The exact issued input strings and control/target evidence are retained together. These library controls do not change app-arm criteria.

Hidden and overline also use the existing controlled rejection report after an undecided cell reading.
Their five reviewed public-field absences use the existing engine-version/attribute table and declare
Untestable (no way) only when that field is null. A positive cell reading takes precedence; an
unreviewed identity stays Open. Ghostty web's overline reason names its public cell interface, not
the native engine's capability.

Headless DEC-mode queries use the existing sentinel reader when the collector has qualified reply delivery.
Their retained captures include the target query and its separate DA1 control. DA1 responsiveness proves
transport only: without the criterion's own DECRPM reply, these mode results retain their named PROBE TODO.
Application-cursor and reverse-video opt into a public-state criterion when DECRPM is absent:
reset false, set true, reset false, an unknown mode leaves the state unchanged, and the other
flag stays unchanged throughout. Cursor-key encoding and reverse-video presentation remain unmeasured.
Library reverse-video presentation stays unmeasured. The application arm keeps the DECRPM set
check, and when mode 5 answers Ps 0 or nothing it reads the effect in pixels: a seeded 8-space blank
line, then DECSCNM set, compared against an SGR 7 blank reference and the unchanged line
(`reverse-video-pixels`, #38524, @cto 66598f9f). A text-cell collector records PROBE INVALID, since text cells cannot
show the effect. Those target reads are taken with the screen inverted, so the definition declares
`termScreenMode: "reverse"` and its region-readback spec marks the under-edit steps with
`editScreenMode: "reverse"`. Each such read reaches the collector as `CaptureRequest.screenMode`.
Calibration on that blank canvas then observes normal, reverse, normal: with DECSCNM set it
witnesses the reverse background and the same sentinel paint (`reverseSentinel`), all measured and
none synthesized, and it refuses the whole calibration if the normal paint does not return. A
`screenMode` read projects, locates and layout-guards with those witnessed reverse classes; with no
witness, including after an in-row renewal, which re-measures only the normal paint, it fails as
`CaptureScreenModeUnwitnessed` with the reason named. Adapters never see the field, and frames and
the run JSON are unchanged (#34932).
The seventeen DEC1 mode/mouse definitions also consult the existing unhandled report after an
undecided prior arm. DECAWM off must read false and add no entry, then one exact own command
must add one or more new entries all carrying that command's code. Explicit multi-code targets
still require their exact ordered list. Its cleanup reset follows the verdict. No source identity
selects either criterion.

Alacritty's pixel-mouse and urxvt-mouse arms instead qualify the engine's DECRQM reader: mode1006 must
change from Ps2 after reset to Ps1 after set, while unknown9999 and target1016 or1015 before/after
set answer Ps0. That controlled target negative reads Unsupported; a missing or inconsistent
control stays PROBE TODO. Both mouse encoding modes reset on exit. The existing audited
Alacritty declaration route also covers DECSACE's CSI extent, OSC9;4 progress without a
progress reader, and OSC133 prompt click-events state; shared Termless encoder bytes do
not establish a library implementation.

External release and publication remain held until the actual full Phase 1.4 merge and their existing authorization.

Terminal tiers describe progress: 0 missing, 1 incomplete, 2 broken and 3 done. These are distinct from the former Release 1 query/reply group and from color depth. This terminology defines no thresholds and changes no status computation.

The existing [completeness helper](../../docs/data/release-scope.ts) uses the supplied scored catalogue positions:
empty means tier 0; any PROBE TODO means tier 1, even alongside failures; otherwise a PROBE INVALID means
tier 2; otherwise tier 3. The helper itself does not verify full catalogue membership.
The numerical support share is Supported divided by all scored catalogue positions, not results done divided by total.
The [nine exact environment IDs](src/environment-groups.ts) remain visible but excluded from scoring,
the denominator and completeness tiers. The [admin report's](../admin/report.tsx) literal `N/M` means
manual-by-design, NOT MEASURED for their PROBE TODO rows; it is not a numerical fraction or a sixth stored status.
An [OS row's inherited or reference source](../../docs/os/%5Bid%5D.paths.ts) can supply its displayed counts;
those are the source's results, not an independent measurement of that app and OS.

[Catalog coverage](../../docs/data/probe-status.ts) is separate again: automated, partial, manual,
undeclared or unprobed. A catalog manual/partial override takes precedence; otherwise the existing
definition, callback-arm and assertion-declaration checks determine coverage. These labels neither decide
a result nor establish that both positive and negative controls exist. Overrides and result statuses stay unchanged.

Collection retains measured records. External release and publication remain held until the actual full Phase 1.4 merge and their existing authorization.

`release1-collection --collect --development --output <private-directory>` retains private collection and its actual attempts.
The pass records private attempts, custody and coverage.
Failed hosted collection retains its original delegated draft as failure custody when canonical `run.json` is absent.
Only a source-, suite-, run- and selection-bound collector attempt with a recorded start establishes execution;
a job-start marker alone does not. A nonzero collector exit reports `failed`, with its exit code and log path.
This custody never supplies support conclusions or bypasses canonical validation.
The private eight-app cohort uses serial one-context calls and the existing hosted collector's recorded active-run skip.
Its typed cohort dispatch input gives each macOS workflow run a run-unique concurrency group; legacy cancellation is unchanged.
A foreign dispatch racing the preflight can overlap on its independent hosted runner, but cannot cancel the cohort or be canceled by it.
Artifacts remain bound to their own run ID. Job intervals retained after either watch outcome are execution time, not billed minutes or CPU/RSS;
missing timing stays explicitly unavailable, and timing-query failure never suppresses artifact custody.
The read-only admin `report --scoreboard <inputs...>` accepts explicit raw captures or pass files/directories, preserves pass identities,
and uses the canonical selected-results reader and local `origin/live` revision to distinguish selection from proven publication.

Device query criteria name the state actually reported. XTREPORTCOLORS (`CSI # R`)
reports the palette-stack current entry and stored palette count as two
nonnegative decimal fields, retaining the existing optional DEC-private `?`
reply prefix. XTWINOPS 14 (`CSI 14 t`) reports text-area pixels; the outer-window
query is `CSI 14;2 t`. These criteria establish query replies, without measuring
palette push/pop effects or graphics capabilities.

The Kitty library OSC 22 pointer criterion uses its existing `?__current__` reply:
read the incoming shape, qualify a distinct shape control, set `pointer`, read it
back, and restore the incoming shape. Missing replies or an unqualified control
retain PROBE TODO. The App arm uses this selected-shape criterion on a disposable
target. An initial silent query causes no shape writes. Results report the
selected shape; the visible pointer is not read. Other libraries retain their
existing path.

xterm.js 6.0.0's existing engine-and-lock-qualified `osc-tap` route declares OSC22
Untestable (no way to tell): there is no OSC22 handler, and the parser tap observes
handled and unknown commands alike. A tap does not establish pointer support.
Deciding observations retain precedence; other engine identities remain unchanged.

Kitty 0.49.2's own parser rejection can decide the scoped OSC 176/440/555/666/710
cells after their individual payload adds one or more matching reports and a handled
OSC 2 title control adds none. Delivered OSC 9 remains separate and adds no rejection.
DECSSCLS uses the reported modifier-plus-final code ` p`, without rebuilding a parameter,
and a same-run bold control. The existing D2 registry consumer supplies these six routes;
shell and colour-reset rows reuse their existing report consumer. Silence decides nothing.

The XTWINOPS 22/23 library callbacks run separate pop and push fixtures. The pop
fixture saves title A, sets B and restores A; the push fixture sets A then B,
saves, sets C and restores B. They retain the incoming title plus each fixture's
original, changed and restored readings, and restore the incoming title on exit.
Both IDs grade the joint round trip: both fixtures restoring their own pushed
titles reads Supported; qualified OSC 2 controls followed by non-restoration reads
Unsupported with `push/pop round trip does not restore`. This does not identify
which primitive is missing. Failed title controls retain the named PROBE TODO cause.
OSC 0 remains a conjunction: a controlled title failure disproves it, while title
success alone cannot prove an unobserved icon clause. Both clauses must be observed
for Supported; a complete exact-payload reply remains positive evidence. Where the icon half
is an audited declared absence, the combined feature reads Untestable with that cause.

The existing Ghostty web declaration cohort uses engine0.4.0 plus its measured WASM digest
and clean source tree, independently of adapter version. It also covers OSC133a–d and the
semantic lifecycle, OSC0's icon half, OSC1, OSC22 and the OSC52 round trip as public-interface
absences. OSC52 write is the app's job: the package parses it but drops the clipboard request.
Existing public readers, measured results and genuine rejection reports keep precedence.
Its eight colour-reset refusals use the shared scalar report verdict: one or more new entries
must all carry the target code after the unchanged handled-title control. Silence decides nothing.

The XTPUSHSGR/XTPOPSGR library callbacks retain both real post-pop fixtures.
When the reader cannot calibrate italic, a passing bold on/off control and both
fixtures remaining plain establish only the joint push/pop negative; its reason
retains the unobservable italic clause. Other limited readings remain PROBE TODO.
Supported still requires the complete bold-and-italic control and restoration.

The left/right-margin library arm measures wrapping rather than ICH or mode metadata.
With DECAWM explicitly on, a placement control witnesses row2,column3 and an
unbounded ABCDE write witnesses row1,column7. Under margins3–6 the same write
must wrap E to2;3; only E at1;7 with2;3 blank gives the calibrated negative.
Other outcomes stay PROBE TODO. Cleanup resets margins and DECLRMM and restores
the incoming reported DECAWM state, or the explicitly established on state.

## Per-probe source and runtime comparisons

A cell's `sourceComparison` is `current`, `changed` or `unknown`; its original `suiteRelation` continues to say which whole suite the run measured.
An unchanged probe can therefore remain source-current when another family's source changes.
The current implementation conservatively hashes each declaring module's closure: changing another probe in that same module still invalidates it.

Source-current requires the captured v3 `collector.probeDigests` execution digest, the same digest in the cited schema-4 manifest, and matching current execution and catalogue-criterion digests.
Missing historical execution facts stay unknown; catalogue equality or an old own-definition digest cannot supply them.
The single `probeDigests()` owner derives source closures from Bun's native graph, and compiled collectors embed its output.
Historical v1/v2 records stay unchanged, and closures from different algorithms are not compared as equal.

`runtimeComparison` is independent: `match`, `differs` or `unknown`.
The collector records its executing Bun name, version, revision, platform and architecture before callbacks.
Only an explicit measured target with all five fields can establish a match; a version-only receipt can establish a difference but not a full match.
Public reads select no runtime target. Runtime uncertainty or mismatch changes no support verdict, source-current badge or release count.

**Library input accounting:** the headless graph reaches optional resvg/canvas native resources that this source declaration does not account for completely.
Its Library execution entry is therefore explicitly unknown.
An engine's existing runtime identity does not attest to every dynamically loaded collector dependency.
Cross-suite method retention remains unavailable without both matching static declarations and complete measured runtime and external-resource coverage; unknown never matches unknown.
The existing same-suite method join is unchanged. When source and Bun facts match, a cross-suite replacement names `external resources not recorded` in the projection diagnostic.
Historical missing source or runtime facts retain their explicit comparison reasons without emitting that additional diagnostic for every replaced cell.

## From definition to recorded result

Linux and Darwin pixel collectors share the complete-raster calibration in
[`capture-calibration.ts`](../terminfo.dev/src/capture-calibration.ts). Before the first probe callback,
one calibration witnesses the grid origin and every cell pitch, then confirms identical surface and cursor restoration.
The batch carries that measured origin and geometry into each cell crop until a row writes RIS (`ESC c`).
RIS can move a terminal's paint origin without changing its grid. After that row finishes, the next callback
uses a fresh preparation; the resetting row's own captures and refusal stay unchanged.
Each renewal retains a separate `collector.captureCalibration.renewal.N` trace beside the initial and finish traces.
Preparation discards the prior attempt's origin and refusal; a refused renewal cannot reuse stale geometry.
An unmeasurable witness or changed geometry is recorded as a named refusal, never replaced by frame-colour centring.
The post-hoc layout check that runs after an undecided pixel read reads the witness cell in a frame of its own
before painting calibration's sentinel there, and paints nothing when the cell holds ink (34243): a refused check
costs a reason clause, never the probe's own glyph. The same crop is read once more after the clearing write, and a
cell that did not come back byte-identical is named rather than assumed.
Ordinary region captures explicitly return the cursor to the fixture's parked cell after collector sentinel paint.
The layout check measures CPR before its first capture and supplies that position on every capture and direct paint.
Neither path needs ESC 7/ESC 8; saved-rendition rows keep their phase-specific restoration.
Every confirmation compares consecutive complete frames under one fixed deadline.
Calibration tries basic background colors, then reverse-video spaces if basic paint is not observed;
the chosen form and attempt outcomes are retained, and stripe colors come from the captured pixels.
For solid, column and row geometry, each witnessed paint forms an occupied-member colour class anchored at the observed mode within Chebyshev radius `R <= 1` in decoded 8-bit RGB space (with minimum pair separation `G >= 16` codes on the background/witness pair and on both column and row stripe-class pairs, and rows inheriting the column anchors while admitting their own observed dither phases), recorded in the calibration `basis` prose so consumers do not read it as exact single-colour evidence; baseline confirmation, outside-grid comparisons and relational restoration against the original confirmed baseline remain exact (`34480`).
The collector-local `textOrigin` lifecycle carries the witnessed unmasked background and solid sentinel occupied-member sets into `readThroughSentinel` (refreshed on renewal and never exported into `probe-defs` or the run schema), where one selection-only background projection per pre-paint frame serves blank-cell selection and landing-pose verification (refusing by name if an unobserved colour dominates the frame's modal background) and `locateChangedColour` admits only changed pixels in the calibrated sentinel member set, while raw crop bytes/digests and generic `locateColour` stay exact (`34480`).
Both forms missing leaves a named no-capture outcome; complete geometry and restoration checks still apply.
Every session, launched by the collector or not, runs the shared capture lifecycle: SGR reset and
DECTCEM off before the first paint, DECTCEM restored set on the way out, because a hidden cursor is
what keeps consecutive frames equal. Calibration asks for no cursor mode first, so a terminal that
never answers DECRQM `?25$p` still calibrates — Terminal.app does not, and asking cost it every
pixel cell. A cursor the operator had hidden comes back visible, exactly as after every other pixel
arm. The retained raster basis names the shared setup; identical restoration concerns surface pixels,
not a cursor-mode readback claim.
Native capture-command failures during installation retain their primary command evidence and
secondary restoration failure in the named per-row no-adapter outcome, including native command deadline kills.
Terminal-query timeouts and apparatus errors without a native capture-command cause retain their existing failure behavior.

**The sentinel pair that anchors a moved window** is two cells repainted in the sentinel colour and
chosen from the frame taken immediately before that paint by `sentinelCellsInFrame` in
[`region-readback.ts`](src/region-readback.ts). A cell is eligible only when its whole cell AND both
of its neighbours on the same row are the frame's background colour — blank alone would let the
restore erase the blank half of a wide glyph — and it lies outside every digested region and the
probe's own output footprint. The record names the tier that chose them, first match wins:
`region-free` (both cells on blank cells outside every digested region, differing in row AND column,
so one stray patch or a full-line repaint cannot satisfy the pair) and `same-row` (no such diagonal
pair exists, so the second cell sits on the first cell's own row, never adjacent, at least
`SAME_ROW_MIN_COLUMN_GAP` columns away, and the pair measures the column pitch alone). There is no
third `no-clear-row` tier, and that is consolidation rather than unreachability (@dev/10's peer read):
a cell two columns clear of every region's edge is OUTSIDE every region, so it is an ordinary
`region-free` candidate under the frame rule. The old tier named the constraint that made such a cell
choosable (a clear column, no free row), not a third geometry; where such a cell carries ink the frame
rule now refuses it instead of painting over it. `readThroughSentinel` accepts a one-row pair on the column pitch
and on the two boxes sharing a row, and its basis says so: `(one-axis pair: both cells on one row,
so it measures the column pitch only)`. A pair that proves no row height never authorizes a
vertical move — `gridMoveExemption` grants nothing from such a seed and `cropPositionRefusal` names
the reason — and every later frame must match the seed's witness cell coordinates, so it cannot swap
to a one-row pair behind a two-axis seed.

**A definition is executable, not a saved result.** `ProbeDefinition` identifies a feature and supplies either or both callback arms:

- `lib(ctx)` is synchronous and reads a `LibProbeSource` backed by a headless engine.
  Its `getCell` attributes derive from the canonical `Cell` in `@termless/core/io`.
  The probe type leaves out continuation and keeps hyperlink and underline colour optional.
  Underline also accepts the existing probe-only readings true and null.
  An absent hyperlink is unreported metadata; null is a reported unlinked cell.
- `term(ctx)` is asynchronous and uses a `TermProbeSource` for real-terminal I/O and any available owned capture, clipboard or input facilities.
- A null arm has no implementation for that route. Ownership, geometry, text-readback and assertion-type declarations constrain the arms that do exist.

A mutation definition also declares how far its effect reaches. `termFootprint` is `window`,
`app-instance` or `machine`, carried from the footprint table in
[`term-footprints.ts`](./src/term-footprints.ts), which keeps the cells in one reviewable place. A cell
absent from that table carries no footprint, and admission refuses it as undeclared rather than
assuming the narrow case. A process-owner basis carries its own scope: a `window`-scoped grant admits
only cells whose footprint is `window`, and an `app-instance` or `machine` cell is refused by name
with its footprint and its cell id. Where a cell's effect is not obviously window-confined,
`TERM_FOOTPRINT_NOTES` records why, in the same file as the table. A separate declaration of shared
transient effects is not implemented yet: the first slice that issues a window-scoped basis is where
each effect and its restore are named, so no such field is documented here as shipped. Issuance is
process-only today: no window-scoped basis is granted at runtime, so a `window` footprint states what
a cell would need, not a permission it has. Granting one at runtime stays blocked on the restore-abort
proof and the per-cell cross-window spillover read.

The restore-abort proof is built in `packages/terminfo.dev/src/probes/attribute-ledger.ts` and is
inert until a window-scoped basis exists. On that scope the collector reads the SGR pen state through
DECRQSS `$ q m` and the pointer shape through OSC 22's current-shape query before the cell's first
write, takes every other pre-state from the cell's own readback reply, and reads every touched
attribute back after the callback. A touched attribute with no query, or whose query drew no reply,
refuses as "restore unprovable"; a divergence or an unclassifiable write refuses by name; either one
throws `MutationRestoreRefused` outside the per-probe catch, so the run stops with the diff kept in
`rawReplies["<cell>.ledger"]` and nothing after it is graded. The queries are the bytes probe-defs
already sends (`DECRQSS_SGR_QUERY`, `OSC22_CURRENT_QUERY`), not a second parser.

The SGR colour capture owner supplies an explicit pending review test when its observation is
inconclusive, including equal references and a witness timeout. It retains the observation's reason,
frames and response; the result writer publishes PROBE TODO without changing its global status ladder.
Existing decided witness negatives and broken-measurement errors keep their prior handling.

OSC22's Library query arm and App arm share query text, reply parsing and controlled
evaluation. The App reads the incoming selected shape before any mutation, checks
a distinct control and `pointer`, then restores and reads the incoming shape in
`finally`; an initial `0` uses the empty assignment to restore the default.
Qualified replies decide selected shape, with reason text stating that the visible
pointer was not read. A target that remains at the control is Unsupported; an
unexpected target, missing control or failed restore stays open. No initial reply
means no shape write and no negative, including on terminals that set OSC22 without
offering the query. This uses existing owned-job query APIs, not a pointer-image observer.

The reflow callback retains optional `getReflowState()` instance evidence as
`response.reflowSetting`, independently of `declaredReflow`. An absent reader means
not reported: the response omits the setting, without inferring false or using the
capability declaration. The setting does not decide the measured resize phases.

Library `getMode` returns `boolean | null`: null names an unavailable adapter readback,
not a reset state or a terminal-support result. Callbacks retain it explicitly.
App focus tracking uses the optional owned focus roundtrip fixture under both DECSET1004
and DECRST1004. A full bounded read retains enable-time input; its reader starts before enabling.
Each enabled attempt reads ordered focus-out/in separately before injecting and reading a plain key.
At most three attempts run, retaining every phase's exact bytes and the attempt's own focus witness;
reports from different attempts, enable-time input or the key phase cannot complete one another.
The reset roundtrip retains its entire bounded window, including reports arriving after the key.
The existing fixture returns its verified owned/helper/owned X window IDs, retained in the assertion.
Its optional work callback runs after helper focus is verified and before restoration. The callback can
read the current focus immediately around a target write and hold focus through its observation deadline.
The same fixture restores the owned window in `finally`, including when that work fails.
At most one enable-time focus report is retained separately; it does not satisfy the roundtrip.
One witnessed complete enabled attempt and only a plain key throughout reset is Supported.
Missing, partial or wrong reports after verified X focus are PROBE INVALID for every App:
the X witness does not establish that the terminal processed its callbacks. Malformed enable-time input,
a missing key or focus report while reset is also PROBE INVALID. DECRPM is retained as detail;
the library callback is unchanged.
App UTF8 mouse uses the optional owned-window resize and positioned-click fixture.
CSI18t polling runs every100ms under one absolute2s deadline for resize and restoration.
SGR press/release controls run first at an ordinary position, then beyond column95,
without an immediate key sentinel. Both raw controls are retained before the encoding arms.
The sensitive SGR position and plain key control the same-position raw-byte
comparison with1006 reset: UTF8/legacy is Supported, legacy/legacy is Unsupported,
and every other pair or failed control is PROBE INVALID. Tracking reset must leave
only the key; failed size restoration is invalid. The row requires a disposable
terminal. DECRPM is detail and the library callback is unchanged.
Library `cell.hidden: null` means conceal is not reported; missing cell observables retain their named PROBE TODO cause without deciding terminal support.

OSC52 write/roundtrip callbacks retain qualified read-sentinel silence as a named PROBE TODO
when no clipboard-state witness is wired; a read negative cannot measure the write.
With an owned disposable clipboard witness on a verified Linux multiplexer (`tmux` or `screen`),
where inner OSC52 drops cannot trigger an outer desktop prompt, an `OSC 52 ; c ; ?` query answered
by its same-stream DA1 sentinel with zero OSC52 bytes and a roundtrip whose independent selection
remains at the owned baseline through the post-CPR deadline decide Unsupported; for `tmux`, the
collector reads `show-options -s -v set-clipboard`, records that value in the observation, snapshots
and restores tmux paste buffers (`list-buffers` / `delete-buffer`), and grades Unsupported only at
the default `set-clipboard=external`. Desktop apps without a mux retain their prompt-ambiguous
inconclusive read and roundtrip behavior. For `extensions.clipboard-paste` alone on the verified
disposable Linux Screen mux session, when `queryMode(2004)` returns `null` (absent DECRQM), the
callback sets and restores `CSI ? 2004 l` blind in `finally` and records that blind setup in the
observation, without regrading `modes.bracketed-paste`; default xterm 411 stays outside the
`Ctrl+Shift+V` / `CLIPBOARD` paste gate and declares its unbuilt `Shift+Insert` / `PRIMARY` route
Untestable.
Reset and colour-stack effects use the approved no-setup declaration above only when their own
setup query is silent, its control answers and no target report exists. Kitty transfer/display and
other silent effect readings stay PROBE TODO even if DA1 answers. Effect absence needs an answered same-probe state
control and an observed comparison. Existing own-state readers and answered unchanged-state
comparisons continue to decide results; query features retain their own reply criteria.
OSC5522 detection checks the current library DECRQM sibling-query family after qualified target
silence. Qualified silence from every control names an unmet detection prerequisite as PROBE TODO,
retaining each raw window. Any control reply leaves target silence as PROBE INVALID; complete,
on-time target Ps0 remains Unsupported. Unqualified, malformed and late target replies keep
their existing criteria. Historical captures and selected results are unchanged.

Region-readback fixtures address the active screen with CUP. Their library reads translate each
screen row into the retained buffer using one coherent `totalLines - screenLines` origin per frame,
independent of the scrolled viewport. Invalid or insufficient extents retain named inconclusive
evidence; they never establish an engine negative.

Library `getSemanticMarks` and `getSixelImages` are optional copied-state readers.
The collector forwards each only when its extension is declared and the method is callable;
absence is not an empty array. The same `getSemanticMarks` reader serves `semantic-marks`
(prompt/command/output starts at their screen positions when inserted) and
`semantic-command-end` (command-end entries with the exact raw status string and no coordinates).
Engines exposing both kinds declare both keys. Start and end probes use their respective
declarations; a command-end-only reader never decides positional start support.
OSC133D requires two newly appended entries carrying distinct injected raw statuses,
stable earlier history and the existing cell/cursor consumption controls.
The full OSC133 lifecycle uses the same reader when both start and end capabilities
are declared: fresh prompt/output/end records, unchanged earlier history and an inert
unknown letter must agree in the same run. A backend name alone selects no lifecycle.
The reader does not expose bounded zones. Sixel records contain raw payloads and
DCS start positions; storage does not establish raster rendering or cell geometry.

The optional `semantic-cells` extension exposes `getCellSemanticType(row, col)` as
`prompt`, `input` or `output` from the stored cell. OSC133 A/B/C/P share one
consumer: write text after each handled letter and unknown Z, check the target's
type transition, inert Z and retained earlier cells. A target no-op is Unsupported
only when another handled letter moves the type; failed controls remain Open.
Coordinates follow `getCell`; invalid coordinates throw. This reader supplies no
mark history or command end and cannot decide OSC133 D or the full lifecycle.

The optional `mouse-shape` reader exposes the library's current logical pointer
shape, separately from text-caret style. OSC22 reads two accepted shape controls,
the pointer target and an inert unknown name, then restores the initial shape.
This path records `buffer_state`; existing Kitty query and library report paths
retain their own criteria. A declared capability with no callable method is a
binding failure, not a feature result.

An OSC52 read with a newly witnessed typed paste selector and no reply is an app
handoff, including a timeout with zero raw bytes. A timeout alone, an already set
selector, another selector or unmatched reply bytes retain the prior result.

The native Ghostty image pair declares Untestable only for the reviewed source/lock
and an actual disabled `kittyGraphics` reading. The pinned ghostty-vt library forces
oniguruma off and therefore compiles Kitty graphics out; an enabled build or an
existing decided reply retains its original probe path.

The library alternate-scroll, reverse-video, synchronized-output,
colour-scheme-reporting and DECSCLM cells use the existing DECRPM helper's opt-in
`requireReadback` criterion. Supported requires Ps1 after set, Ps2 after reset and
agreeing `getMode` readings. Reverse-video additionally admits the no-reply public-state
criterion above. Ps0/2/4 after set is an engine negative. A null or
mismatched adapter reading retains a criterion PROBE TODO named
`adapter binding <backend.name> <mode>`; the name is display-only and never selects
a status or route. Existing other DECRPM criteria retain their prior readings.
Application-keypad instead measures `ESC =` / `ESC >` (DECKPAM/DECKPNM) with
`applicationKeypad` true then false, without DECRQM. Null readings stay named
adapter-binding PROBE TODO; other non-null pairs stay criterion PROBE TODO naming both states.
Keypad encoding remains unmeasured. The application `modes.alt-scroll-1007` arm measures
wheel-to-cursor-key translation from either CSI A or SS3 A and records the observed form;
the library arm leaves that translation unmeasured.
Private4 additionally requires non-null ANSI `insertMode` readings before and after
set and checks that they do not change; an observed
flip is engine conflation, independently of its reply (the existing private4 issue32002).
Presentation remains unmeasured for reverse-video/synchronized-output, the actual
scheme-change report remains unmeasured for2031, and smooth-scroll presentation
remains unmeasured in the library arm. DECSSCLS feeds `CSI 9 SP p` plus a marker and
retains screen text and cursor state. Consumption without visible effect is PROBE TODO; leaked sequence text is a measured
negative, and a changed grid or misplaced marker stays inconclusive. Consumption does
not prove handling or scroll-speed presentation. Application criteria are unchanged.

Both source interfaces carry `readonly kind: ProbeSourceKind` directly. Current runs retain exactly `source: { kind: "live" }` or `{ kind: "trace", trace: { path, sha256 }, captureRunId, captureSuiteId, captureSourceRevision }`. The trace path is relative to the artifact store and contains no parent segment; its SHA256 and capture identities are required. Initialization and the canonical reader validate this union; the collection writer currently implements live sources. Call-log format/version remain inside the referenced artifact. The current run reader accepts schema 4. This source declaration grants no capture or publication.

`termAssertionType` and `libAssertionType` declare a retained deciding-observation class. An explicit null means the callback runs without a typed deciding observable; undefined is temporarily undeclared (#28801). Neither means the callback arm itself is absent, and neither becomes a null observation or assertion type.

The library declaration also accepts an inline `{ when, then, otherwise }` descriptor. Each branch is a nonempty set of distinct existing assertion classes. The headless collector evaluates the pure `when` predicate exactly once before the callback, using identity and getter presence without I/O, then requires the returned observation class to belong to that selected set. A thrown or non-boolean predicate is a collector error. The descriptor is never serialized: retained observations, assertions and results still carry one scalar class. Scalar, null and undefined declarations keep their existing meanings; application declarations remain scalar.

`ALL_PROBES` collects the category definitions. A current `ProbeSuiteManifest` explicitly carries schema version 4 and separates complete `catalogIds` membership from the callback schedules in `probes.term`, `probes.lib` and `probes.mux`. Historical declarations normalize their schedules on read while retaining their original absent schema marker.

The [shared execution helpers](src/helpers.ts) initialize every catalog member as `probe-todo` with no attempt, then record only the work actually performed.

Library SGR 39/49/59 resets without a distinct colored setup retain their actual cell state on a
named `headless-observable-review` PROBE TODO row. That missing prerequisite cannot establish a
reset negative. Compound attribute resets with unshown setup attributes are PROBE TODO; a partial reset
does not decide the whole claim.

TERM_FEATURES means a terminal program's export into its child environment. Its library arm performs
no I/O and declares Untestable: a library context spawns no application child to receive the environment export.
It creates no observation or assertion. The existing App CLI and Linux launchers remove the parent's TERM_FEATURES and set a run-scoped clean-launch marker. The collector is the terminal's child; the same PID starts with automatic dotenv loading disabled. One reader observes only TERM_FEATURES presence/value, the marker and run control, PID and the verified TTY binding. Matching marker and run control on an owned Linux or Darwin binding permit Supported for an exported value or Unsupported for absence. Missing controls and unqualified GUI or reused routes remain named PROBE TODO; non-printable or oversized values are PROBE INVALID. The retained callback response is the observation's raw evidence. No separate bootstrap record, NUL parser or launch-JSON producer exists. Mac hosted/GUI qualification still requires its own granted run; process-fixture success does not establish a real-terminal result. Library rows remain unchanged, and the reader is absent on mux and Windows bindings.

Raw replies and observed payloads do not embed
runtime identities; the record's allowlisted identity is their sole carrier. WASM engine identity
uses the loaded binary digest, while wrapper repository/tree metadata remains provenance.

Headless collection checks loaded native artifacts against their receipts before probes and collects observed
buffers and replies. A silence-dependent cell with no same-path control is PROBE TODO with the
no-control reason and its raw response. Hourly measurement calls the existing `collectHeadlessRuns`
entry point and reads its `collection.json` through the canonical run parser, without importing review selection.
App/hosted collection keeps its existing driver.

Several OSC callbacks in [extensions.ts](src/extensions.ts) feed their exact commands
and a rendered-X consumption control, retaining fed/cell state. The control proves parser
consumption, not a target effect; target state remains unexposed, so the cell is PROBE TODO
with the no-control reason.

The two highlight resets (OSC 17/117 and 19/119) query the initial colour first.
A real colour reply follows the measured reset criterion. An empty initial reply is
PROBE TODO with the no-control reason. The measured reply route remains
query-reply evidence; these two lib arms stay temporarily undeclared under #28801
because a single assertion-type declaration cannot state both routes.

OSC99 capability detection has both library and term query arms. They share the nonce/title
criterion and never display a notification. Unqualified library capture silence stays inconclusive;
only the existing qualified sentinel path can establish a negative reply result. Viewport hold on output measures the
library viewport through the existing scroll control and absolute position/extents. Each independent
ordinary/synchronized phase resets the main buffer, observes its numbered seed, requires history,
exact retention and a bottom baseline, then calibrates the first inward sign (-1 before +1) without
changing extents. Exactly one retained new marker row witnesses hold at the same anchor, snap to the
new bottom, or bottom-relative motion: the absolute viewport offset advances by exactly one from its
anchor, keeping its distance from bottom. Marker readability is checked only after a verified return
to bottom. Both phases must qualify: both bottom-relative outcomes are negative with the reason
"viewport kept its distance from bottom instead of its anchor"; one bottom-relative outcome mixed
with any other outcome is inconclusive. Otherwise either qualified snap is negative and both holds
are positive. Failed controls and every other drift withhold a support conclusion. Missing history or scroll
control/state names coverage; operational and cleanup errors propagate. Retained buffer-state evidence has baseline, anchor,
control, ordinary and synchronized keys. The exact DECSET 2026 bytes exercise output inside that
block without claiming painting support. The app arm uses existing owned wheel input and whole-window
pixel capture in one fresh Linux Ghostty job. Its optional input-fixture wheel bound carries pinned
configuration/application provenance; until that bound is justified from the pinned application, the job
omits it and the callback returns named PROBE TODO before I/O. The configuration sets only wheel movement,
never output-scroll policy. Separate ordinary/synchronized phases require key delivery, unique anchors,
a same-run DA1 inertness check at the anchor and parse witness before two equal output frames,
constructed-tail bottom equality after all downward inputs, and a second verified restore after the
comparison scroll. Once an upward notch is attempted, cleanup also attempts a return to bottom on every
exit. Both qualified holds are positive;
a qualified snap or bottom-relative motion is negative. Any unqualified phase withholds the result;
capture/harness errors fail. Complete pixel digests
use the existing ED3 frame comparator without masks or container-ref equality. Other application contexts
retain the catalog manual recipe. No production capture or result is supplied by this implementation.

The optional library capability `productViewport: { available: false, reason }` explicitly declares
that the library subject has no product viewport; an absent declaration means undeclared. The
collector omits the probe source's scroll control for that declaration. Before any phase action or
OSC720 history I/O, the viewport-hold and OSC720 callbacks retain the declaration and exact reason plus
`runtimeIdentity` (null when missing). Their shared declared-absence branch reads Untestable only for
libvterm 0.3.3 and WezTerm 0.1.0-fork.5, retaining the declared reason and library version.
Missing or other identities retain `headless-observable-review` with named scroll-control coverage;
neither route claims a measured scroll result.
A declaration of absence paired with a present scroll control is an inconclusive apparatus
contradiction, with no review row. An undeclared missing scroll control keeps ordinary named coverage.
Scripted callback tests cover these branches and the exact two-phase arithmetic independently of
engine versions; historical captures and results are unchanged.

For libvterm 0.3.3, ED3 and the two history-count library callbacks perform no history reads or
writes: the adapter reports screen extent, while retained history belongs to an embedding application.
Other identities keep their existing criteria.

**Callback and stored shapes are different.** Follow these names in [types.ts](src/types.ts):

- `ProbeCallbackResult` has three arms: a measured `observation`; `notTested` coverage naming a missing semantic observable; or execution-only, nonempty PROBE TODO/PROBE INVALID `tests`, each with a mandatory reason. Execution-only callbacks have no observation, assertions or coverage. Callbacks can select a criterion branch.
- `Observation` records an outcome and required `assertionType`. `ProbeAssertion` records the independently positive/negative predicate, required `assertionType`, expected state and retained observed evidence.
- `ProbeResult` stores the feature's execution status, attempt, required tests, selected criterion branch and evidence references. Its optional primary `assertionType` names only a retained observation; absence is not a sixth type. Legacy `pass` never decides it.
- `RunDraft` is a private schema-4 envelope: explicit source, run/suite identity, `intendedSubject`, measured `subject` when available, raw replies, assertions, artifact references and probe results. Subject kinds are `term`, `lib` and `mux`.
- `CapturedRunDraft` and `CurrentRun` require measured subject, identity, time and origin; `Run` aliases the current shape. Historical stored bytes are immutable. A historical `sealedAt` field is ignored for current parsing and selection.

The legacy callback `pass` still exists for the [diagnostic Vitest runner](../probes/run-unified.probe.ts), including the execution-only arm. Current collectors record observations/tests through `recordExecutedProbe`; even `pass: true` with an explicit PROBE INVALID test stays failure. Cleanup #30929 removes `pass` from every arm.

A callback can mark explicit failure tests that need actual request evidence. An execution-only callback uses
`replyFailure`; a measured callback can retain a partial observation while marking its required-reply failure.
The callback-only `replyFailureTestIds` never enters a stored result or draft. After the callback returns,
the TTY or headless producer uses `withReplyFailureEvidence` to attach structured `replyFailure` fields (`producer`
and per-attempt `sent`, `received`, `timeoutMs`, `matchState`) to only those marked failure tests, without composing a
sentence into `reason`. Readers find the attempts in the stored test's `replyFailure` field and word them through the
evidence-message module; the test reason, observation note and top-level summary stay unchanged. Callback conclusions, test IDs,
criterion branches, observations and assertions remain callback-owned. Missing request records remain
named failures; they do not prove that a producer is absent. Proved missing required capabilities or
identity-bound declarations retain named PROBE TODO results without markers. Malformed replies, sentinel negatives
and artifact-review branches keep their separate criteria and remain unmarked.

A region seed whose characters arrive without their painted background or inverse attribute fails the
claim's precondition. Live and replay retain the same `criterion` PROBE INVALID and `PreconditionFailed`
cause with expected cells and observed values; this is no negative assertion about the feature itself. Replay preserves that callback-provided cause alongside its native checks.

The OSC 1 library criterion requires separate icon readback and a verified OSC 2 window-title control; an icon update must preserve that title. Missing icon readback remains coverage, while a failed title control is an execution failure. Both labels are restored after the attempt. Library OSC 117/119 resets reuse the color-reset helper's initial-query, distinct verified seed and reset-query sequence. Missing initial highlight readback or an unverified seed cannot establish reset support or absence; the original highlight color is restored after the attempt.

The OSC 7 and notification library criteria use optional `getCwd` and
`getNotifications` readers from the backend's `osc-metadata` extension. OSC 7
requires both target values to equal the expected URLs after WHATWG URL
serialization; the raw values are retained. They are equal under the WHATWG URL
Standard, which the Rust url crate also implements. The same-reader control uses
that comparison; restoring the original value remains exact, including null for
an unset slot. Notifications retain the original payloads
and require two distinct OSC 9 messages to append in order without changing
that prefix. The collector gives each probe its own disposable backend, so
notification messages cannot leak into another probe. These are `buffer_state`
observations of parser metadata, not a filesystem operation, OS notification
or OSC 9;4 progress measurement. App desktop readback uses the separate `notification` class. Missing readers keep the existing
`headless-observable-review` tool gap; getter errors propagate. Notifications
instead use the operator's declared Untestable route when neither notification
nor toast reader exists and the measured source matches the audited VT100.js
0.10.1/0.11.0/0.12.0/0.13.0, VT220.js 0.10.1/0.11.0/0.12.0/0.13.0 or Alacritty 0.26.0 profile. The shared identity qualifier
in `extensions.ts` checks exact clean source trees or native provenance and
adapter blobs. Changed or unknown profiles remain PROBE TODO. This declares
public-interface absence, not DEC hardware or desktop-notification support.
OSC 7 uses that same identity qualifier when its Cwd reader is absent, with its
own working-directory interface-absence reason. The shared 0.14.0 release retains
these audited absences at clean VT100 tree `e94b7948e9ad7871d57addfb23f0e9cc57dc6928`
and VT220 tree `f11c935e06882887a41a9cc8e7bbb0fc6aa7b209`; their source APIs are unchanged.
A supplied Cwd reader always
runs the existing measured criterion; a missing reader on any other identity
remains PROBE TODO.

An engine's own unhandled-sequence report (`getUnhandledSequences`) decides a state or reply cell
Unsupported only with same-run controls: a handled sequence adds no entry while its own reader
shows it applied, then the target adds its exact code or an explicitly named ordered list of codes.
List length, kind, code and order must all match; no prefix, sorting or deduplication qualifies. Every length is
compared exactly, so a bounded history that rolled decides nothing rather than a wrong grade. The
primary control is OSC 2 with the title reader; an engine that handles no OSC — VT100.js and
VT220.js — reports OSC 2 as an ignored entry and never sets the title, and that same run lets SGR 1
with a bold cell qualify instead. Only the named shell, colour-reset and eight SGR cells (blink,
faint, italic, strikethrough and the four underline styles) may move; delivery cells, a decided
outcome, a missing member and any other code keep their own path, except for the exact vt100-rust
cohort below and the following DEC colour/setup slice.

The three underline-colour setters also consult this runtime report when their cell colour is
unexposed. Their selected bytes remain colon-form SGR 58, including the empty RGB colourspace field.
The measured Rust callback reports that RGB field as 0; the report target names that exact code,
while the indexed target requires both selected `58:5:2m` and `58:5:6m` reports in order. The existing
handled SGR 1/bold control and exact report-list matcher decide Unsupported; absent, different or
extra reports leave TODO. Reasons say “measured: library reported the code unhandled”; no source
grade or silence-positive is admitted, and a previously decided cell result keeps precedence.

Libvterm R1 uses that same report verdict for DECSSCLS and Kitty image transmit/display,
with a handled OSC 2/title control. Its public CSI fallback retains native normalized parameters
and the final byte; its APC fallback retains only the initial payload byte (`G`), without image
payloads. Handled DECSCUSR changes cursor shape and adds no report; made-up APC is also unhandled
because libvterm handles no APC. At libvterm 0.3.3, palette push/pop and DECSACE instead use the
existing no-way declaration: `on_csi` drops `#` and `*` before the public fallback and has no other
hook. That absence is keyed on the engine version, independently of the adapter's Wasm build.
The rebuilt artifact adds its own source-audit cohort; earlier audit entries stay unchanged.

On VT100.js and VT220.js, standard, bright and default foreground/background colours and OSC 2 use
their own one-entry report with the handled SGR 1/bold control. OSC 2 never uses an OSC fallback whose
control would itself be the target. Indexed colours use the probe's own `38;5;173` / `48;5;173` payload
with SGR 0 cleanup; direct RGB and the truecolor extension use `38;2;17;97;201` / `48;2;17;97;201`.
The engines report each unhandled operand in order; handled operands do not create entries.
OSC 633 P's number-only rejection also decides Unsupported: its payload was not delivered.
On VT100.js and VT220.js, the OSC52 clipboard roundtrip and write arms also consult this existing OSC
report verdict after an undecided body. An exact own OSC52 write rejection and the
same-run handled control establish Unsupported; the read arm and other libraries retain
their existing criteria. A decided clipboard reader always takes precedence.

For EL with background attributes, XTWINOPS 22/23, alternate-screen exit and italic selective reset,
rejection of the setup itself with the passing SGR 1 control makes the dependent claim Untestable
in that run. Target rejection, a version literal, a failed control or missing report cannot establish
that prerequisite absence. Existing decided results retain precedence.
Without the qualified setup report, those five dependent claims remain PROBE TODO.
DECSACE alone is declared Untestable at DEC engine 0.13.1, 0.13.2 and 0.14.0, whose public Screen API has no extent state/effect reader; other
versions retain the existing criterion. VT220 bold selective reset remains outside this slice.

Operator D2 and the November 5 11:16 ruling add 34 cells; the M-1 scope adds ten state cells,
for 44 only at the audited vt100 crate 0.16.2 native provenance and adapter profile.
One `ALL_PROBES` decorator uses the same verdict helper;
OSC 2/title controls OSC targets and SGR 1/bold controls CSI targets. Exact normalized codes were
measured from that addon. A changed identity, failed control, missing member, unmatched code or
already decided result retains its previous path. The additional IDs are:

- `cursor.position-report`; `device.decrpm`, `device.dsr-996-color-scheme`, `device.primary-da`,
  `device.secondary-da`, `device.status-report`, `device.tertiary-da`, `device.xtreportcolors`,
  `device.xtversion`, `device.xtwinops-14`, `device.xtwinops-16`, `device.xtwinops-18`,
  `device.xtwinops-20`, `device.xtwinops-21`; `editing.decrqcra`; `modes.decsscls`.
- `extensions.sixel-da1`, `extensions.sixel-geometry-report`, `extensions.osc10-fg-color`,
  `extensions.osc11-bg-color`, `extensions.osc12-cursor-color`, `extensions.osc1337-capabilities`,
  `extensions.osc1337-cellsize`, `extensions.osc17-highlight-bg`, `extensions.osc19-highlight-fg`,
  `extensions.osc21-kitty-color`, `extensions.osc4-palette`, `extensions.osc5-special-color`,
  `extensions.osc701-locale`, `extensions.osc702-version`, `extensions.osc776-cell-size`,
  `extensions.osc7770-font-size`, `extensions.osc7777-font-window-size`, `extensions.osc99-kitty-notify`.
- `modes.alt-scroll-1007`, `modes.color-scheme-reporting`, `modes.decsclm`, `modes.reverse-video`,
  `modes.synchronized-output`, `modes.xtpushcolors`, `modes.xtpopcolors`, `modes.xtrestore`,
  `modes.xtsave`, `modes.focus-tracking`.

For the M-1 cells, the deciding observation is the library reporting the mode or stack write
as unhandled with the SGR 1/bold control. Failed palette and wrap calibration remains evidence;
the report verdict does not claim those effect readers calibrated successfully.

Alacritty D2 uses the same registry consumer and existing audited native 0.26.0
profile to declare 23 exact-version public-interface absences: OSC 777, the twelve
OSC 133/633 and semantic-prompt rows, resets 113/114/117/119, and OSC
176/3008/440/555/666/710. Each reason names the library/parser version and missing
public effect. The underlying VTE 0.15.0 dispatcher has no matching handler and
Alacritty's public events provide no rejection report. A supplied real reader,
an already decided result or an unknown profile retains its original path.
Blink, OSC 22 pointer, OSC 1 icon and DECSSCLS remain outside this declaration cut.

The `vterm` D2 slice shares the same private helper (`declaredD2InterfaceAbsence`)
with the named `"vterm-d2"` cohort (`vterm.js 0.14.0`, clean source tree
`89dac5839077e57249405ab6673b996918c03f04`; `vterm.js 0.13.1`, clean source trees
`3d58d29a8265aafd928e0736dde6723e2bac2007` and `656da900d83e7c41af13b7ca679f8e1e31481537`, and `vterm.js 0.13.2`, clean source trees
`8eae12c15ce34e7e3b6c86a005990f1bb0f53af5`, `3cca402276f5d6b3e4ee9030f7b5e6d5be75667e`,
`fbee854e249c4046bd8800ff3c8ead25381a8977` and `d0d81c90794d45e51d4f5c9e70d5556b02ed5067`) to declare nine exact-version
public-interface absences: `modes.decsscls`, `extensions.osc9-progress`,
`extensions.osc22-pointer`, `extensions.osc133-d`, `extensions.osc633-d`,
`extensions.osc633-e`, `extensions.semantic-prompts`,
`extensions.osc-633-vscode`, and `input.kitty-click-events`. Because `vterm`
exposes `getSemanticMarks` for start zones (`extensions.osc133-a`, `b`, and `c`
stay Supported; the ordinary-feature tree `d0d81c90794d45e51d4f5c9e70d5556b02ed5067`
also supports `extensions.osc133-p` and the Cwd property in `extensions.osc633-p`), reader precedence
checks the `semantic-command-end` capability alongside `getUnhandledSequences`
and decided outcomes; the six host-effect OSCs stay held.

Ghostty native D2 shares that helper for six semantic interface absences: OSC 1,
resets 113/114/117/119, and DECSSCLS. Its cohort requires backend `ghostty-native`,
a native Ghostty 1.3.1 runtime, source `332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28`
and lock `3ec775507556db01d08055836b26183f629a9cbb0b5802a1566661e95988d74a`;
addon hashes and adapter blobs do not select this source-level declaration.
Recognition-only parsed commands do not observe those semantic effects. A real
icon reader, unhandled report or decided result retains its existing path.
OSC 22 has public engine pointer-shape state and stays outside these declarations.

WezTerm D2 uses the same private registry helper with a separate `wezterm-d2`
cohort: native tattoy-wezterm-term 0.1.0-fork.5, audited binary, source, lock and
four adapter blobs. It declares ten public-interface absences: pointer resets
OSC 113/114, OSC 22 pointer shape, DECSSCLS presentation speed, and the six host
effects OSC 176/3008/440/555/666/710. Resets 113/114 have recognized empty handler
arms, no pointer colours in the public palette and no query reply; their
`PaletteChanged` event carries no value. OSC 22 and DECSSCLS have no handler;
their opt-in log-facade trace is off in this embedding. The six host-effect
reasons state that the public library has no host delivery route. Public reports
and already decided results win; unknown identities retain their original path.
The default OSC-absence cohort and every other library retain their existing paths.

The six vt100-rust interface-absence declarations cover DECRQSS, XTGETTCAP, XTGETXRES,
and the Kitty graphics query, transmit and display cells. They require native vt100 0.16.2
and its audited adapter sources. Native Alacritty similarly requires alacritty_terminal 0.26.0
and an existing audited adapter source set. Build binary, source-commit and whole-lock hashes
do not select either engine cohort. Measured report and colour results still require their own
same-run controls; a failed control stays Open. OSC52 read retains its public host-request path;
no reply is invented. Other libraries and every terminal arm retain their existing paths.

## Evidence, capture and assertion

OSC 7501, OSC 7577 and OSC 88 share the report-silence evaluator. Libraries read text and cursor.
App and multiplexer runs retain the cursor-position check, then compare each report against the
same-run screen reference through the qualified pixel or text-cell reader. A printed control
restores the cursor and still has to change the comparison region. Cursor movement can make the
required cursor condition fail. When the cursor stays in place and the screen is unavailable,
the result stays PROBE TODO. OSC 7577 also retains its DA1-fenced no-reply condition.

The library reflow callback uses the optional `LibProbeSource.resize` control; every production
source forwards it directly to the existing required backend operation, regardless of the declared
reflow capability. A hand-built source without the member keeps the named no-I/O PROBE TODO. Initialized
`cols` retains its original meaning; it is not post-resize geometry. Fresh ASCII wrap controls qualify
the actual width effects through cells, because adapter dimensions can merely mirror a request.
The main-screen fixture seeds an 18-character line and distinct CRLF lines before each resize,
verifies the cursor is parked below them, and measures growth12→20 and shrink20→12 independently.
The line starts soft-wrapped for growth and unwrapped for shrink. Ordered feeds, requested sizes
and actual cell/cursor/scrollback reads remain in the existing response JSON. Exact reflowed layouts
supply positive main-phase buffer-state assertions. Preserved physical rows on growth and the same
rows clipped to 12 columns on shrink supply negative assertions. Failed controls, unexpected cells or
boundaries, and conflicting positive/negative phases retain required PROBE INVALID tests. Finally restores
the initial dimensions and resets the source, attempting both operations and preserving all causes.

The same callback measures retained-history growth and shrink in independently reset buffers.
The soft line and explicit CRLF rows are followed by twice the screen height in uniquely numbered
hard witnesses, without a final newline. Coherent counts bound every absolute-buffer read by the
fed rows plus screen height; invalid extents retain their counts without allocating from them.
Before resize, all target rows must remain in history and the complete seeded layout must match.
No retained history and an evicted or incompletely retained target have distinct named PROBE TODO reasons
without assertions, after the surviving rows match the expected fed tail. No retained history on a source whose
capabilities declare `hostHistory` absent (vt100.js and vt220.js from 0.17.0 keep none, #34453) is the engine's own
limit: Unsupported, reason `engine keeps no host history`, without an assertion (#41708). The declaration never
overrides measurement: a declaring source that retains rows grades by its rows. A corrupt short buffer
is invalid evidence, not unavailable coverage. After resize, complete reflow supplies a positive assertion; exact physical-row
preservation/clipping supplies a negative only with every hard witness and blank tail conserved.
Neither complete model is a named invalid phase, including ambiguous loss or eviction. The destructive
width control follows target readback on the same resized state, reading the active screen at H+s;
history matching has no viewport-position predicate.

Alternate-screen growth and shrink reuse the seeded 1049 roundtrip used by the mode probes.
The sparse target and its post-resize width control stay in the same alternate buffer; target cells
are read before the destructive control. A reflow assertion requires complete target cells, hard
boundaries and blank tails, actual buffer identity, and primary restoration in that same roundtrip.
Unknown identity and a measured entry that leaves the primary active have distinct named PROBE TODO results:
`alternate buffer identity unavailable` and `alternate buffer not entered`. Neither is a reflow
negative. Corrupt setup, inconsistent identity, failed controls/restoration and unmatched layouts
retain invalid phase evidence. A failed marker or readback before the measurement slot stays invalid,
even when buffer identity is false or unavailable. Before the slot, only a clean failed-entry observation
can yield an identity or no-entry PROBE TODO.
Slot errors retain their cause while measured/final leaves run;
outer cleanup independently attempts alternate exit, initial-width restoration and reset.

Saved-cursor placement across a resize remains ungraded: it cannot veto alternate reflow evidence.
The resizing roundtrip retains both cursor readings in its raw phase JSON and still requires
identity, primary-span restoration, no leak and clear checks. It performs no reference replay.
Ordinary no-resize 1049 keeps its saved-cursor equality check.

The library criterion requires main-screen growth/shrink and retained-history growth/shrink.
Each required row cites only its own phase's assertions; the existing mixed-main criterion cites
only main assertions. The shared finalizer gives required failures precedence over PROBE TODO results, then
measured negatives, then support. Main reflow with retained physical history is Unsupported;
missing qualified history remains PROBE TODO, and corrupt tails or unmatched layouts remain failures.
The reason names the required phases and their results.

Alternate-screen phases retain their statuses, positive/negative assertions and raw response but
do not decide the probe result: full-screen apps redraw on resize, and intentional physical-row preservation
there does not negate main-screen or history reflow. The reason reports alternate results as excluded from the support decision.
Invalid alternate evidence stays visible without vetoing the required phases; cleanup failures still error.

Supported reasons on the library arm state: "ASCII reflow measured on main screen and retained history; wide characters,
cursor on a wrapped line and terminal-app resize unmeasured". On the terminal-app arm, controlled window resize
(`resizeWindow`) and cell-aligned capture readback measure main-screen ASCII shrink and grow only (`tmux` and GNU
`screen` remain PROBE TODO on this arm), matching each resized frame against same-run probe-painted `reflowed`
(either in place on screen or by pushing the top line into scrollback on narrow), `clipped` and `preserved` layouts
and restoring window geometry in `finally`; its reasons state "retained history unmeasured" alongside wide characters,
alternate screen and cursor on a wrapped line unmeasured. Private apparatus results grant no exact-run decision,
corpus placement; the native absolute-row consumer hold remains with independent batch review.

The libvterm adapter retains native history, enables `vterm_screen_enable_reflow` and records that
setting. Libvterm is checked against the same main-screen and retained-history criterion; the recorded
setting alone never establishes support. A default-config source observation is not engine
capability absence and cannot replace the observed criterion.

The Linux Kitty/Ghostty launcher pins one exact font file for the entire run, with no fallback face,
through a private fontconfig directory. Its receipt retains that file's SHA256, launch arguments and HarfBuzz glyph
sequences for `!= -> => <= ==` with liga/calt on and off. A glyph-ID difference proves source-face
capability independently of the renderer; position differences alone do not. The collector retains
the validated `fixture.font` bytes as `collector.fontSource` for every non-mux Linux run selecting the
font review, including plain receipts from other launchers. The retained receipt and spaced-control and
target frames are kept with the result, but no same-run check derives a support conclusion from them. Missing or inconclusive proof leaves PROBE TODO naming
`#32062 font control` and its proof state; it does not establish Untestable on a pixel arm.
This does not change earlier captures or xterm's rendering pin.

Callbacks currently perform I/O and judge it in the same implementation. There is no general persisted callback transcript or independently replayable assertion API supplied by this package.

The seven `AssertionType` values classify an actually retained deciding observation: `query_reply`, `buffer_state`, `screenshot`, `input_bytes`, `clipboard`, `process_environment` and `notification`. Pixel versus text-cells capture payloads and positive versus negative assertion polarity remain separate facts. An OSC 52 write decided by independent clipboard readback is `clipboard`; paste decided by `readInput` is `input_bytes`, including its existing control/report envelope and performed action. Process environment is an App end-to-end method and remains unmapped for Library subjects.

The XTEST key criterion requires the ctrl+a modified-key encoding after its plain-a delivery
control; a bare control byte or another modified key does not meet it. Pixel mouse reporting
uses the existing terminal-reported cell geometry to predict the pixel box of the control
click's cell and retains that geometry with the target report. Missing cell geometry stays
named PROBE TODO. The two scroll-region recipes seed and preserve a nonblank marker immediately
above the requested top row. The insert/replace query criterion requires set then reset
(Ps 1 then 2); permanent-state replies retain their numeric readings and fail that toggle claim.

The twelve real-surface input term criteria retain genuine input measurements. Only an absent
`input` or `readInput` facility selects the named PROBE TODO `real-surface input injection (XTEST/CGEvent)`.
The seven host-input library rows (`input.xtest-key`, `input.xtest-click`, `input.xtest-wheel`,
`input.button-event-mouse`, `input.pixel-mouse`, `input.urxvt-mouse`, `input.x10-mouse`)
retain `os-input-review`, with reason
"Lib arm: the engine consumes bytes and has no input surface; host input encoding is measured in the terminal arm."
These remain review PROBE TODO rows; earlier captures stay unchanged.

`LibProbeSource.encodeKey` is exposed only for the same backend instance's declared `key-encoding`
extension. It returns the library encoder's bytes in that instance's current modes; the legacy
host-backed `encodeKey` method alone does not qualify. A declared extension without its function
is a binding error, and native encoding failures propagate without substituting host bytes.
The two native modifyOtherKeys callbacks sample plain a, Ctrl+a, Ctrl+i, bare i and ArrowUp
with the mode reset, requested, then reset again. They retain event fields, exact bytes and a
separate recovery CPR. Same-path controls must pass in every phase. The target is extended
Ctrl+i for level 2 and extended bare i for level 3; both CSI-u and CSI-27 forms are compared
by logical codepoint and modifier. No logical mode transition in the fixed key list, target silence or failed reset/control evidence
remains a named PROBE TODO, except a qualified unchanged-byte negative: cursor-key mode
must change ArrowUp from CSI A to SS3 A and back, both before MOK and after reset.
With those controls, the ordinary delivery controls and recovery CPR passing, an unchanged
sample whose off form differs from the required level encoding establishes Unsupported.
Level 2 first checks Ctrl+a against codepoint 97/modifier 5, then Ctrl+i; level 3 checks
plain i against codepoint 105/modifier 1. The record names that absence key and retains
both cursor controls. An already-target off form is never negative evidence.
Native exceptions propagate after the reset command in `finally`.
The reviewed Ghostty-web 0.4.0 MOK2/MOK3 cells are declared Untestable: its public encoder
cannot receive parsed MOK state, and no level-3 selector exists. Ghostty-native 1.3.1 MOK3
is also declared Untestable because its public options carry only the state-2 boolean.
These criterion-specific declarations do not declare either library's XTEST key interface absent.

`extensions.clipboard-paste` uses the same backend instance’s declared `paste-encoding`
extension. Its native encoder returns actual input bytes without consuming pending replies or emitting
paste bytes through response callbacks. The probe reads incoming mode 2004 through the existing
mode getter or, when that getter is unavailable, a native DECRPM query. Query replies and DA1 controls
are retained; missing or failed same-feed DA1 and unavailable readback stay PROBE TODO without
changing modes. DECRPM Ps1/Ps3 read on and Ps2/Ps4 read off; actual native controls decide permanent
modes too. Ps3 with an always-framed encoder fails the off controls and stays TODO; Ps4 with qualified
raw output is Unsupported. Restoration must re-query the same Ps. It samples the incoming
paste behavior, checks two fresh nonces with mode 2004 reset and two with it set, then restores and
verifies both the incoming mode and behavior. Exact raw payloads with mode reset qualify the control. Both framed payloads
with mode set establish Supported; both raw payloads establish Unsupported. A frame that arrives split across
reads is graded only once its closing `ESC[201~` is seen, and an opening `ESC[200~` with no close before the
deadline stays inconclusive, never Unsupported (#44175 A1). Silent, malformed or
inconsistent bytes stay inconclusive. Captures retain the bytes and ordered calls. An absent encoder
stays named PROBE TODO, except the three approved public API absences: `alacritty_terminal` 0.26.0
`Term`, `vt100` 0.16.2 `Screen`/`Parser`, and `@xterm/headless` 6.0.0 `Terminal` expose mode state but
no native paste encoder, so those libraries record Untestable. Their reasons name the specific public surface. A provided encoder is always measured first. The app arm keeps its existing OS-input recipe.

Four term mode criteria opt into `decrpmModeProbe`'s set check: reverse video 5, synchronized output 2026,
DECSCLM 4 and color-scheme reporting 2031. Snapshot Ps 1/3 is Supported without mutation; Ps 0/4 is
Unsupported without mutation. Snapshot Ps 2 sends DECSET, queries again and restores DECRST:
Ps 1/3 is Supported. For synchronized output 2026, a retained Ps 2 is PROBE INVALID:
the reset reply cannot establish an enabled update, and rendered effect remains unmeasured.
For the other three modes, a retained Ps 2 is Unsupported with "recognized but DECSET refused (mode kept reset)".
No reply is PROBE TODO "no DECRPM reply"; an attempted set still restores the reset snapshot.
Audited subjects whose synchronized-output DECRPM reply is withheld while held (WezTerm Linux builds and
WezTerm macOS `20240203-110809-5046fc22`, snapshot Ps 2) or absent altogether (GNU Screen Linux `5.0.2`/`5.0.3`,
snapshot null) opt into the same-run rendered-hold paint pair via `syncOutputRenderedHold` on the collector's
`TermProbeSource`: a baseline clear check, a no-set control paint and clear, a held paint after `DECSET 2026`
read only by colour (`locate`, nothing in-band while held), a `DECRST 2026` release matching the control footprint,
and a verified restore. An observed hold and release grades Supported (`screenshot`); when DECRPM got no reply
(`snapshot === null`) and the paint pair showed no hold after a clean control and restore, the row returns an
explained `declaredUntestableResult` naming both the unanswered DECRPM 2026 query and the unheld paint pair
(never Unsupported on silence alone); every other failure stays PROBE TODO.
These callbacks require the existing disposable-terminal authority. Their limitation is
"presentation (tearing, scroll cadence, inverted frame) unmeasured; protocol measured".
Every other mode keeps the default recognition-only path.

DECSSCLS is CSI Ps SP p, not a DEC mode: its term criterion still requires timed screenshots.
Its reference, jump control and timed target stay on the screen whose origin the collector calibrated;
the fixture does not enter another buffer after calibration. The shared capture lifecycle clears the
disposable fixture, resets the speed and restores the cursor and prior DECSCLM mode on exit.
Its library arm stays `headless-observable-review` with null assertion type and reason
"presentation speed: headless engines paint no frames and expose no scroll-speed state".
The missing presentation-speed observable remains PROBE TODO.

Reset-family capture recipes can supply an optional `RegionReadback.setupReference`: an independently
authored full setup, painted behind the existing witness. The seed must match it before any support conclusion.
Companion rows also compare a neutral ignored frame against the expected preserved attribute; missing
setup or an inseparable reference stays inconclusive. Recipes without the member keep four frames.
A qualified baseline followed by a complete but unqualified SGR setup report may use this existing
independent capture path for the six eligible reset rows. The response retains both query phases and
the capture response, and the note names the deciding instrument. Malformed setup, failed baseline
and the multi-attribute reference refusals keep their existing query fallback behavior.
`reset.sgr` and `sgr.reset` share one saved-rendition recipe through the existing region capture lifecycle,
before the query route can write SGR 0. Its `savedRendition` recipe paints YY without a setter,
saves once with DECSC, and checks all seven nonempty bold/italic/inverse subsets and their DECRC
restores against that immutable crop. Every subset must differ; every restore must match. After
the repeated full setup, made-up SGR 99 must leave the crop unchanged. SGR 0 returning the initial
crop is Supported; a retained subset is Unsupported on a bare terminal. A changed made-up control
or unmatched target is PROBE INVALID. Failed qualification names its step and tries DECRQSS;
silence retains `noIndependentReference` and never runs a reset-derived reference. Cleanup restores
the saved rendition, so a failed reference never sends SGR 0 before the query fallback. The library
arms retain their existing behavior. A mux subset result stays PROBE TODO
naming its outer terminal through `finalizeVisualResult`; positive captures and query fallbacks retain their results.
The SGR 22 recipe uses the same lifecycle for all seven nonempty bold/faint/italic subsets,
marking italic-only with `expected: true`. That expected crop must differ from the original and
every other subset before the target is sent. The target must equal it for Supported; the original
or another subset is Unsupported on a bare terminal and TODO on a mux. A third crop is Invalid.
The recipe paints bare YY without RIS or setters in the reference. Failed separation restores the
saved rendition and tries the existing DECRQSS fallback. More than one expected subset throws with
the row named; no flag retains the initial-N verdict unchanged.
After its one N save, each read carries fixture-owned `CaptureRequest.restoreAfterPaint` bytes.
The existing pixel observer uses those bytes after every paint and clear, including retries and
failure cleanup, instead of touching the fixture's DECSC slot. Known phases restore N and apply
only their setter sequence; the final target restores N without replaying the reset or repainting
YY. The already-painted target remains decisive. Each request freezes its phase's bytes before
awaiting capture. An absent field keeps the observer's existing save/restore behavior; an empty
field is a declaration error before painting. Text reads do not gain observer writes.
Each phase also restores its future pen after painting YY and before its first freshness mark,
so even a corrupt made-up control or partial target cannot change witness styling across reads.
Only the two newly declared SGR
reset entries add reference-before-query routing; other SGR rows keep their current routes.
Without a deciding independent capture, an omitted setup attribute retains named PROBE TODO coverage
and both raw query phases, just as an omitted final attribute does; it is not a broken measurement.
With an owned colour, reset-family or blink oracle, valid final SGR state replies and named
missing-observable results use its same-run pixel controls; the unchanged DECRQSS reply stays in
the note. Plain style rows without an owned oracle retain their DECRQSS decision and named cause.
Malformed replies and failed baseline/setup controls keep their failures; independent setup
capture keeps its existing eligibility. A valid state reply and different pixel result measure
different properties, not a conflict.
State-only `extensions.truecolor` has no registered visual oracle and keeps its DECRQSS criterion
even when the context also supplies capture.

**Headless evidence** comes through [headless-batch.ts](../probes/headless-batch.ts). It retains callback `response` values as raw replies, not every probe-source call or every engine-state read.

The OSC 10, 11, 12 and 4 index-0 initial-colour queries preserve their ordinary reply and sentinel paths.
Without a qualified sentinel path, an empty initial reply runs a disposable set/query/reset/query control,
retaining every write and reply, including setter/reset acknowledgements. Only an exact seeded-colour
reply, empty acknowledgements and an empty reset query select `color-readback-review`: the initial value
is embedder-owned and still missing. A seeded reply never proves initial/default-colour support.
Other control outcomes retain criterion PROBE INVALID. The retained run identifies its suite and raw evidence; this callback grants neither automatic Untestable nor support.

For the OSC 104 library reset with an unanswered initial OSC 4 index-0 query, indexed cells provide
an independent reset witness. The callback retains a default D before setting, seeded S before and
after reset, and fresh F painted after reset, alongside the existing query controls and extra writes.
Exact glyphs and valid RGB must establish a default distinct from the verified aa/bb/cc seed.
Fresh F matching D proves reset; F remaining seeded is a controlled negative when S also remains seeded.
S records cell storage (resolved at read or at paint), so S remaining seeded with F restored still proves reset.
S restored with F seeded, a third fresh colour or missing post-reset readings are PROBE TODO with that cause named.
An answered post-reset query still reporting the seed contradicts a fresh cell restored to default and is also PROBE TODO.
Missing S-after stays PROBE TODO even when F matches D; no storage reading is invented.
Sentinel negatives keep their original DA1 response, with optional indexed-cell controls retained in the assertion note.
Cell-decided results retain the original sentinel outcome and timing alongside their controls.
Missing default or seed controls retain the existing query and sentinel rules, never a reset negative.
The shared disposable reset still owns cleanup; operational errors propagate, preserving both causes
when cleanup also fails. Complete initial query paths and other reset features are unchanged.

OSC 110, 111 and 112 can instead read current engine defaults when the source
exposes the advertised `default-colors` getter. Each callback retains all three
slots and exact writes: baseline, distinct verified RGB seed, then reset. Target
restoration to the measured baseline, including null for unset, is a
`buffer_state` positive; a verified seed remaining after reset is negative.
Unverified seeds, getter failures, non-target slot changes or a third reset
color retain `color-readback-review` with the cause. Without the getter these
three callbacks keep their existing query path. When the `default-colors` getter
is exposed and the initial OSC 13 or 14 pointer-color query answers nothing, OSC
113 and 114 retain the query, empty reply and measured `fg`/`bg`/`cursor`
default-color state as PROBE TODO with the no-control reason, without inventing pointer slots
or executing reset writes. Other color features are unchanged.

Cell `dim`, `italic`, `strikethrough` and `blink` readbacks are required `boolean | null`: null means the producer does not report that attribute, never a terminal-support claim. On a rendered X cell, their SGR probes retain the null or false state as PROBE TODO with the no-control reason; an unreported value never becomes a measured negative. Positive booleans retain their supported observation path. A missing X retains an inconclusive result without a deciding assertion. A rowless, unnamed inconclusive result keeps the writer default PROBE INVALID (callback defect); only an explicit named test or review row classifies its cause. It is not reclassified as missing-observable coverage. Stored captures remain unchanged.

The OSC 8 library criterion requires exact per-cell URI metadata, including unlinked controls.
An absent `hyperlinks` observer with valid fixture text retains named coverage (PROBE TODO) and raw cell/link state,
identifying the loaded adapter path and Termless revision when measured runtime identity is available.
Declared getters returning null report unlinked cells, so URI mismatches remain measured negatives; invalid declared getters still throw.

The declaration-only library checks (Kitty animation and Unicode placeholders, Sixel,
semantic prompts, OSC 633 and iTerm2 images), OSC 7 and notifications without their metadata readers, an absent OSC 8 URI observer,
and checks lacking timing, host-event or rendering facilities retain their existing coverage and raw
state on `headless-observable-review`. Without an explicit declared Untestable
route, each is PROBE TODO naming its missing observable; the source-qualified
notification exceptions above use that existing declaration route.
Measured mode state is separate from unmeasured presentation, including scroll cadence, inverted frames
and tearing. App callbacks and real-observable
paths keep their criteria. Existing captures acquire no new branch or review.

The collector forwards the run's measured `HeadlessRuntimeIdentity` through `LibProbeSource.runtimeIdentity`.
It identifies the loaded adapter source, engine integrity and any loaded binary; feature-capability versions
cannot substitute for it.

For the four headless geometry queries (XTWINOPS 14/16, OSC 1337 ReportCellSize and OSC 776),
a complete zero-dimension reply has no same-path control in the run, so it is PROBE TODO with the
no-control reason: zero is an unknown, not a measured size. The callback retains query, raw reply and
measured runtime identity. Malformed replies and positive dimensions retain their query criteria.

The headless collector qualifies reply delivery with a fresh CPR path control once per engine and run.
The first probe pass keeps its query and separate DA1 control. Only a possible silence-based negative
repeats on two fresh instances with CUP/CPR brackets: first without a grace wait, then with the configured
grace window. A no-wait assertion states that no grace wait occurred; configured windows are not elapsed-time evidence.
Matching replies decide themselves. Missing or wrong controls and late bytes retain named PROBE TODO;
disagreement between fresh passes is PROBE INVALID, with all raw control, query and repeat evidence retained.

A recipe probe takes the host route when its measured runtime is native, and takes the control
otherwise. A callback-owned TODO keeps its reason and tests
and does not repeat; control findings remain in raw metadata. The existing identity owner still measures
each initialized callback instance; a changed or unavailable identity prevents its callback.
Per-feature decisions retain that instance's identity. The existing Alacritty, Kitty and WezTerm cohort
retains host recipes and query/cause records; a private collector list preserves this validation scope.
Ghostty Native and vt100-rust keep the native route without these records. The reader requires every
decision's recipe binding when any is present.
Historical native declarations still trigger the same strict validation, without rewriting stored runs.
`collector.replyPath` retains measured identity and decisions; no adapter delivery declaration or comparer
authorizes a silence-based negative. Adapter source and native artifact receipt checks remain independent.
Termless public types remain until their separate removal. Live collection keeps DA1.

Source-backed collection requires an owned hh checkout with vendored Termless source. A dist-only
install without the imported source binding refuses collection loudly; silence stays inconclusive.
A delivery declaration never declares feature support. Historical runs receive no new proof.

Conclusive library observations need nonempty raw evidence and matching positive/negative assertions. A direct buffer-state assertion must match the retained response; invalid claims become collector errors.

The `semantic-prompt-source-review` library branch for OSC 133/633 marks does not invent mark observations
or assertions. [Its callback](src/extensions.ts) distinguishes declared metadata with no reader from the
former source-review fallback, which is PROBE TODO with the no-control reason.

**Native evidence** comes through [probes/unified.ts](../terminfo.dev/src/probes/unified.ts). It retains writes, queries, ordered events and available capture/clipboard records separately from callback responses.

Most native raw-reply entries are serialized traces. Identity-query entries retain queried bytes and a separate `.trace`; a callback response, when supplied for a measurement, uses `.callbackResponse`.

**Stored large raw replies (#39385).** A collected run always carries every rawReplies value as an inline string. A run placed in the corpus may instead carry the reference form `{"artifact":"<sha256>"}` for any value whose JSON literal is longer than `RAW_REPLY_ARTIFACT_MIN_BYTES` (256 KiB, [raw-reply-artifacts.ts](../admin/raw-reply-artifacts.ts)). That literal's exact bytes live in `content/raw-replies/<sha256>.txt (beside the runs, so a default work environment, which leaves the screenshot store content/artifacts out, can still read the run; #39414)`. Every corpus read goes through `readStoredRunText` ([corpus-placement.ts](../admin/corpus-placement.ts)), which puts each literal back byte for byte, so the run's sha256 is unchanged. A missing or changed artifact is refused by name, and `parseRun` refuses an unresolved reference as invalid rawReplies. Runs placed before this keep their inline strings.

Native execution can also change the recorded result: for example, a measured resize retains the callback observation but adds a failed geometry test. A callback conclusion is not the final run status. This migration classifies existing observations; probe writes retain their existing representation, order and bytes.

**Frames supply evidence; they do not decide support.** `ObservationFrame` distinguishes pixel frames from `text-cells` frames; pixel and cell rectangles/digests are not interchangeable.

Declared visual criteria use [region readback](src/region-readback.ts) to compare stable,
cell-aligned pixel crops against independently painted references behind a paint witness.
For each declared frame, the sentinel must complete a same-crop space→glyph→space→glyph
roundtrip with exact repeatable digests; an intermediate clear alone cannot qualify paint.
This relies on faithful current captures and ordered terminal paint, not arbitrary adapter replay
or compositor completion. Missing roundtrip returns retain `no freshness witness` review. Both initial stability captures remain in the result frames because response-backed assertions cite their cell and whole-image digests. A missing pixel geometry emits a required failure row naming the missing report, retaining attempted query evidence without a support conclusion.
Expected-change and expected-no-change claims have separate controls; an unchanged frame
without freshness evidence remains review PROBE TODO. Each decided signal retains its own
assertion. Missing discriminators and unmeasured feature facets remain named review rows;
cursor-shape cell and blink-phase sampling belongs to #31812. Historical frames acquire no
new comparison or support conclusion.

`TermProbeSource.capture` supplies owned pixel capture; `cells` is a separate terminal-text route for declared cell readback. [Region readback](src/region-readback.ts) and callbacks evaluate the resulting evidence.

Owned Darwin apps share the existing window pixel capture, retention and calibration path.
Their ownership adapter supplies the measured PID and any proved window ID; the common reader
does not interpret app-specific launch receipts. Newly routed PID-only apps require exactly one
visible normal-layer owned window, while Terminal.app and iTerm2 retain their existing selection
policy. Missing retention names an apparatus refusal on affected rows and never selects text as
a screenshot substitute. Existing text qualification retains its separate frames and write-error
causes. Routing alone grades no feature and does not authorize a native run.

The optional `TermProbeSource.readTitle` reads this run's owned public title surface.
Native Cursor and VS Code use the exact Terminal held by the generated fixture,
through the same activation-bound native exchange as semantic observations.
The disposable fixture selects the sequence-responsive tab label and supplies no fixed launch name.
Its fresh `Terminal.name`, including an empty string, feeds the existing title reader;
this wiring alone qualifies no native feature result.
The existing Linux ownership adapter supplies the recorded App window's `xdotool getwindowname`,
or the attached mux's own title query; mux rows never substitute the outer window.
An empty string is an observed title; configured read errors keep their cause.
The collector retains each raw reading, including failures. OSC 2 and App XTWINOPS 22/23
use this same reader, qualify distinct title values and verify incoming-title restoration.
Failed App controls are PROBE INVALID; an absent reader leaves the terminal untouched.
Screen's unqualified `screen -Q title` or failed title controls retain a named missing-reader
cause, without reading the outer window. OSC 0 uses title state only for its title clause;
title success still needs independent icon evidence for the conjunction.
WezTerm's owned Linux window exposes its effective title when X11 has no separate icon
property. OSC 1 must show its payload and clearing it must restore the underlying
title. Before OSC 0, a distinct OSC 2 control must keep the icon visible, and clearing
the icon must reveal the new title. The reader re-establishes the icon before OSC 0.
Another distinct title change then checks whether OSC 0 left an icon obscuring it.
Every App's OSC 7 arm uses that same reader after empty OSC 2, reads two
`file://localhost` paths exactly, checks an inert made-up OSC, then clears OSC 7 and
restores the prior title. The reader installs wherever the owned run supplies one, and the
arm's own OSC 2 controls qualify it; no subject name chooses it. The reading is one-sided
(#33375): both paths on the title is Supported, and a title that carries neither leaves the
row PROBE TODO with a sentence naming this run's title, because the title is the only surface
that route reads. Ghostty alone keeps a deciding negative; another App reads Unsupported for
an absent title only through its own ask with a same-run control. A failed OSC 2 control keeps
its PROBE INVALID meaning where the title decides (Ghostty) and names the control with an open
row everywhere else.

The app exit/1047/insert-mode rows declare character readback and use that same region oracle.
Exit and 1047 paint primary then alternate markers; leaving the alternate is compared with a plainly
painted primary reference. Text reads use the existing character change criterion; pixel reads retain
their declared freshness checks. An unqualified entry leaves a failed exit-only 1049 roundtrip as named
PROBE TODO, never an exit negative. Whole-mode 47/1047 rows instead retain a measured failed primary-marker
roundtrip as Unsupported, whichever half failed; unmeasured secondary facets cannot rescue that failure.
A restored primary marker still leaves 47 next-entry persistence, exact 1047 clear-on-exit and 1049 saved
cursor/scrollback unmeasured. Same-1047 re-entry does not prove clearing. IRM keeps its query-first
positives and recognized negatives; only an undecided query reaches the existing insertion fixture.

**Timed and composited positives need pixels; negatives also need an exact refusal.** The kitty animation and
unicode-placeholder rows read `capture` and compare region digests as raw bytes; a successful `_G` reply
or a first painted frame alone does not establish support. Animation's positive observation is two target frames of one rectangle with no
write between them, taken only behind four controls of the same run: a client-driven frame selection that
must differ, a one-frame image that must hold still, a cursor-only capture that must leave the rectangle
alone, and a redraw that must change the screen outside it. Placeholders compare the placeholder rectangle
with the image composited over it against the same characters on the same foreground colour with the image
deleted, with an ordinary `a=p` placement of the same pixels — measured against a captured blank — as the
live control. The virtual `a=T,U=1` transfer requests and retains its reply; an equal pixel comparison
without that command's refusal is PROBE INVALID. Animation's equal retry likewise needs a refusal of
its tested animation command, after the static-image controls pass. The placeholder row
adds two in-run pixel controls in place of the cell readback it used to require: a layout guard — the same
short ASCII written immediately right of the grid and captured with the row below it, byte-identical in both
states, so a terminal that reflows when the image arrives is inconclusive by name rather than judged on a
moved rectangle — and a same-image veto, which makes the with-image rectangle supported only when it is
pixel-identical to the ordinary placement of the same opaque image over the same cells. Where a run does
expose a cells adapter, unequal readbacks still veto to inconclusive before the table, and a text-only run
refuses by name before it.

The run retains screenshot/text references and assertion references. A captured frame does not by itself establish support; only a same-run pixel check decides it, and a capture without one stays PROBE TODO, never Unsupported.

## How execution becomes status

Sentinel-negative notes retain the measured DA1 or CPR arrival and completed grace window.
The headless collector keeps the existing typed query outcome in its private query facts;
fresh-CPR selection uses those facts together with an Unsupported query-reply result,
independently of the human explanation. Conclusive observations carry no unknown-cause reason.

Observation outcomes are `supported`, `unsupported`, `inconclusive` and `error`. Recorded probe statuses are `supported`, `unsupported`, `untestable`, `probe-todo`, `probe-invalid` and `probe-conflict`.

The Kitty 0.49.2 Linux App prompt reader uses the launch's private Unix socket and
collector window ID. `kitten @ ls` must identify that collector and supply prompt,
exit-status and title fields; `get-text --extent=last_cmd_output` reads its output
range. OSC 2 title fences order each native read. Unknown `133;Z` must preserve
semantic state, an independent title control must change its own state, and the
target observes prompt start, output range, exit status or the A/C/D lifecycle.
The shared App grader keeps unavailable reads and failed controls distinct from
capability negatives. Cleanup restores the observed title and exit status and
clears the disposable grid; prior command-output history remains replaced by the fixture.
This reader adds no declaration for another version and leaves OSC 133 B/P and
other exact-version declarations unchanged. Native before/after qualification and
the remaining-row comparison are separate from hermetic reader tests.

A marked fenced silence defaults to Unsupported. The optional `switchable` silence rule maps it to PROBE INVALID;
the catalog refuses declarations until a collector route carries them. A silence rule cannot declare Untestable.

[recordExecutedProbe](src/helpers.ts) uses explicit callback tests when valid. Diagnostics and errors retain precedence. Otherwise its default criterion preserves supported/unsupported observations and maps the other cases:

- Missing capture reported as `FrameUnavailable` becomes `probe-todo`.
- Diagnostics and error observations become `probe-invalid`.
- Coverage becomes `probe-todo`. Refusal and consumption without a deciding observation explicitly supply PROBE TODO tests; unanswered queries and errors explicitly supply PROBE INVALID tests. No reply, clipboard value or frame is invented to satisfy a type.
- A measured inconclusive observation stays typed and defaults to `probe-invalid` unless an existing explicit criterion test selects a different status.

SGR colour captures, including indexed underline and its reset's independent-reference capture,
share one mux callback owner. An inconclusive capture through a mux reads PROBE TODO and names
the missing outer-terminal control; the same frames cannot attribute the result to that hop.
Non-mux decisions, measured positives and broken-measurement errors retain their existing results.

After an unresolved RGB underline App result, the existing same-run capture can qualify an independent negative.
On eight spaces it compares blank A, plain underline B, two SGR58 RGB samples C, and foreground-route underline controls D.
The colours are RGB(255,0,128) and RGB(0,255,128), sent with colon groups and the empty RGB colourspace slot.
Exact digest equality is used on both routes: B must differ from A; both D samples must differ from B and each other; both C samples must equal B.
Only that complete observation decides Unsupported: colour ignored, decoration kept.
Mixed samples remain PROBE TODO and name which colour moved; blind, matched or neither-reference controls add no new Supported result.
Existing positives and the no-attribute negative keep precedence; mux negatives still require their outer control.
The indexed comparison, result and capture implementation is shared, with its evidence bytes unchanged.

`finalizeProbeResult` folds the required tests in order: failure, pending or empty tests, unsupported, then supported. A test marked untestable folds to PROBE TODO unless the result is the declared form (`isDeclaredUntestable`), which reads Untestable. Collection finalization records Windows console-host prerequisites before that fold. The canonical run reader decodes the stored result without folding its tests again, except that a stored source-answer cell reads as PROBE TODO (see above); content validation uses that same reader.

That order matters: a failed test wins over a pending one. Timeout or lack of an observable is not automatically evidence that a terminal lacks the feature; the probe's criterion must establish that. An execution-only PROBE TODO can follow real I/O and does not promise an empty trace; pre-I/O refusal fixtures separately prove their zero-byte behavior.

For new app and mux results, every member of the existing `sgrProbes`
registry (including colors and resets) requires a screenshot for that feature in the same run. The shared
`finalizeVisualResult` applies this requirement in the native batch writer before checkpointing.
Only the result's own screenshot reference matched to a non-text-cells frame in that probe's captures counts;
a batch-wide reference or an assertion labelled screenshot does not. A missing frame retains a pending `visual` test with
reason `visual effect not observed in this run` when a Supported or Unsupported result lacks that evidence.
Existing pending and failure results retain their causes; a screenshot never establishes support by presence alone.
The cursor-shape pixel branch uses that same own-frame requirement after a focus key is injected and
read, CPR locates the cursor's cell and a stable block pair qualifies its capture. A made-up style
changing the block invalidates the probe; hidden pixels equal to block stay pending as a blind or
wrong-cell capture. A bar equal to block reads Unsupported (drew no bar), equal to underline reads
Unsupported (drawn as underline), and otherwise reads Supported. Default shape and visibility restore
on exit. The shared finalizer leaves screenshot-backed mux negatives pending, naming the outer
terminal, for the selected cursor review or same-run SGR attribute test; positives remain measured.
Cursor DECRQSS replies and library criteria do not enter this pixel branch. Blinking is not inferred.
Selected same-run pixel branches share one mux-negative rewrite at this finalise site. The small
branch table names the decisive test and, for non-SGR rows, its feature; query-only cursor results
remain outside it. The rewrite preserves positive capture tests and screenshot evidence, keeps
the concrete observation reason with its row, and adds the outer-terminal ambiguity or missing
identity reason. Mux positives, libraries and unselected branches retain their original results.
The collector supplies the existing full draft subject when available, not new callback metadata.
Reverse video is the one row where a mux negative can decide without the outer command trace:
when tmux's own DECRPM 0 (its DA1 parameters beside the 0 in the same reply, recorded by the
probe as its `decrpm-zero-witness` test) accompanies the same run's no-change pixel read, the
finalizer keeps Unsupported with that reason; an outer terminal's DA, no DA beside the 0, or no
pixel read leaves the negative pending exactly as before (#33036).
Library SGR results retain their existing cell-state criterion results, including through headless checkpointing
and library replay. They describe the effect on observed cells; they do not establish a rendered pixel effect.
Ghostty web 0.4.0's canvas draws double, curly, dotted and dashed underline styles as a single line.
The Termless backend registry still owns the optional `rendering` product declaration: `render-capable` or
`parser-only`, with cited sources beside its values. This finalizer no longer reads those declarations.
Kitty remains undeclared because its internal Screen bridge has no separate public library contract establishing
this boundary. The current synchronous library route captures no pixels.
No new capture API is supplied here. Historical run bytes and reader interpretation stay unchanged.

The twelve non-blink SGR attribute App callbacks additionally use the same-run attribute kind in
[region-readback.ts](src/region-readback.ts) when pixel capture exists, including after a valid DECRQSS
reply. It reads the measured sample through the existing region reader and stability pair, with
witnessed plain, target, made-up SGR99 and handled controls. A changed made-up sample is Test broken;
an unchanged handled control leaves PROBE TODO. Those two controls are the only shared rules: each
row now grades itself with its OWN pixel predicate in
[sgr-attribute-pixels.ts](src/sgr-attribute-pixels.ts), passed as its `sgrProbe` capture argument
(#39295, @cto 151d2fce). The predicate measures a signature from the same-run frame's own in-memory
`rendering.rgb` — modal background, the ink colour furthest from it, per-row ink counts, full-width
line rows, the lowest partly inked row's run lengths and the first glyph's per-row centroid — and
grades only what its own shape evidence supports. Bold needs thicker ink with no line added, faint
needs lower contrast, italic a slanted first glyph at unchanged ink. Underline styles read the line
rows below the glyphs: one is single, two are double, three or more partial rows are a wave, and one
partial row is dotted or dashed by its run lengths — a pattern the reader cannot separate stays
PROBE TODO with that measurement named. These three style readers also consult their same-run
single-underline control when the target has no underline ink, retaining background and ink changes
in the reason; their exact negative criteria live in the callbacks and catalogue rows. Strikethrough and overline need exactly one full-width line
through or above the glyphs; a line below them is Unsupported as `drawn as underline`. Inverse needs
the swapped background and ink. Hidden needs a target with no ink while the plain sample carries
some, and a blank control that is itself blank. A target equal to plain reads Unsupported as
`drew nothing for this SGR`; equality with the row's own single-underline, italic-underline or
inverse control names that collapsed effect as Unsupported. A frame that carries no in-process
pixels leaves the row PROBE TODO by name: the predicate never guesses from a digest.
Where a decided same-run attribute capture and a decided SGR report name opposite outcomes, the row
grades PROBE CONFLICT, keeps both assertions and chooses neither (#39295 c); a report that names
nothing is coverage, not a contradiction.
Negative mux rows additionally need the outer command read in the existing
[App reader](../terminfo.dev/src/app-semantic-state.ts). It retains this callback's appended
Kitty command reports through four paint-witness roundtrips and joins them to the recorded
plain, target, made-up and handled writes. A completed, controlled read selects
`sgr-attribute-outer-command`; the native visual finalizer still requires this probe's own frame.
The witness carries a nonce derived from that callback's retained stability captures. Buffered
output from an earlier callback cannot satisfy it, and trace replay derives the same nonce.
A target not forwarded is Unsupported. A forwarded target without a distinct rendered effect
uses the existing Untestable declaration route and names the outer terminal. Missing, unreadable
or unfinished command evidence stays PROBE TODO with its cause; missing outer identity stays named.
Positive effects stand. Blink, resets, colours, text-cell routes and library callbacks retain their
existing readers. Pixel presence alone still decides nothing, and no probe-source or run field is added.

The headless OSC 52 read callback seeds an isolated nonce and accepts measured silence only through
an available, collector-qualified sentinel query member. Its retained raw response and measured sentinel
facts distinguish that negative from an unanswered capture. Malformed or unmatched replies remain
inconclusive; an exact canonical nonce reply is positive. The write and combined clipboard callbacks
keep their existing roundtrip requirement: a read negative never decides either write claim.
On an owned X11 display with a read-granting clipboard profile, the app read and
the read half of the roundtrip use the existing input fixture's focus round
trip before sending the query. A complete reply with the independently seeded
nonce proves the read. Fenced silence without a verified return to the owned
window is PROBE TODO. Placement refuses a direct Linux Alacritty run when the
standalone read and the roundtrip's read phase give opposite verdicts.

Feature-specific criteria keep those distinctions local.
The canonical Kitty graphics direct-RGB query classifies a correlated printable reply as supported for
`OK` and unsupported for an error, retaining the exact message and protocol recognition in its assertion.
Missing, malformed and uncorrelated replies stay inconclusive. Placement, transmission and visible
rendering keep their separate criteria; a query refusal never establishes their support or absence.

OSC 5522 tests protocol detection only: a complete matching DECRPM 5522 Ps 0 or 4 is negative, and Ps 1/2/3 is positive.
Absent, malformed, unmatched, partial or unordered-late evidence is never a negative. A complete reply within the
measured sentinel grace window uses the shared DECRPM criterion with its ordering note: Ps 1/2/3 is positive,
Ps 4 is negative and Ps 0 is inconclusive. Later bytes outside the capture still fail at the collector.
The generic mode-behavior grader is unchanged.

Headless DECCOLM decides width from five re-seeded 133-X cell/cursor sweeps, including closed-?40 controls
before and after the enabled 80→132→80 transition (mirrored from an initial132). CSI18t only corroborates
the sweeps; disagreement is a named failure and silence does not erase measured width. Both gates must hold.
The deciding assertion retains the exact raw response; its width summary and any contradicting DECRPM Ps0/4
reading remain in the observation note. Supported carries a separate positive gate assertion; Unsupported
retains the gate condition in its compound negative and both readings in raw state, without a positive assertion.
The original mode width is restored in finally on readback/capture errors. No resize or new observable is manufactured.
Headless DECSCLM names smooth-scroll presentation as unmeasured in its mode-state criterion; headless2031 names its missing host palette actuator
and persistent event listener. Mode recognition or enabled metadata cannot decide those effects.

These run statuses are separate from the catalog's [probe-coverage labels](../../docs/data/probe-status.ts), such as `automated`, `partial` and `manual`, which describe the available test definitions.

## Collector routes and persistence

[Selected collection](../../docs/collect-selected-probes.md) describes explicit context/probe inputs and retained attempt outcomes.
The existing registry exports `resolveProbeIds`; collectors share its typed resolution rather than duplicate ID lookup.
Selection changes the callback schedule, while initialized drafts retain the full catalogue and the original suite hash.
The existing `collector.selection` and `collector.collectionAttempt` records retain intent, actual start and outcome.
`collector.selection` is accompanied by `collector.selectionSource` (`cohort` or `explicit`) and, for an explicit
list, `collector.cohortMissingIds` — the cohort ids the list omitted, by name (#45070). A stored run without a
source reads `unknown`, never an inferred cohort.
`recordCollectorSelection` also labels untouched PROBE TODO rows outside that schedule as not selected; selected rows retain
their not-started reason. Repeated selection updates preserve attempted results and restore still-unstarted selected rows.
The canonical draft decoder distinguishes captured runs from explicitly empty initialized drafts; empty drafts contain no measured subject identity or emitted result.
It accepts the original initialized empty draft, the selection writer's annotations and a valid `collector.probeDigests`
record, without normalizing stored forms. Any other changed row remains invalid; historical captures are not rewritten.

The ordered `PROBE_FAMILIES` registration owns each probe's declaring module and preserves callback and wrapper order.
`packages/admin/versions.ts` derives v3 `collector.probeDigests` from Bun's resolved module graph: the existing
definition-only `own` digest, a versioned declaring-module `closure`, and kind-specific static `execution` facts.
Native terminal and multiplexer collectors record these before callbacks; the compiled CLI embeds the same source
facts. Unknown external inputs refuse by name. Library derivation still refuses unaccounted optional native inputs;
this slice does not change the library collector. v1/v2 history has unknown execution identity, and closures from
different algorithms are not compared. These facts do not yet change whole-suite freshness or prove runtime equality.

Text observers share the recipe/context table in [text-qualification.ts](src/text-qualification.ts).
New suites declare version 2 and their recipe list; each run records one recipe and its witnesses.
Version 1 qualifies only the macOS snapshot. Existing declarations remain readable and unchanged;
unknown versions or recipes remain retained but never qualify. The Windows Terminal 1.21 recipe
uses the existing shared cell mapping and adds a per-run ownership witness: raw host U+0001 must
differ from the terminal observer's row. UIA reads use the measured 50 ms settle gap and four pairs,
and refuse unmarked line rendition. Windows WezTerm's app-specific candidate uses its sibling
`wezterm.exe cli --no-auto-start get-text`, with the socket and explicit pane read from the verified
collector child's environment after its live owner/geometry check. Piped stdio and a hidden window
keep that CLI off the measured console. It uses the same five shapes, host-ownership witness and
mode/blank-grid restoration; failures remain named unavailable with exit/stderr/bytes retained.
Plain text carries no attributes: DECCARA, DECRARA and EL-with-attributes stay held. No native
qualification follows from source tests. Alacritty retains its unqualified console-host read.
The execution writer freezes the qualification test before seal. The canonical parser validates
version-2 observer context against the same table; site projection preserves recorded results.
Source verification supplies no native main-run, collection, grading or publication authority.

The verified owned Terminal.app collector uses the existing Darwin pixel adapter with its measured
app PID and asserted window ID. An owned Mac captures only that window, without a screen-region
fallback. The shared pixel calibration and style readers decide pixel evidence; text remains separate.
Its text qualification runs these same five witnesses after feature callbacks
and the final stdin drain, using the existing preparation source and trace. Its ending normalizes
the screen for disposal without claiming restoration of prior modes. The worker retains status
instead of printing after qualification, and its stderr goes to the private launch directory.
The launcher retains the immutable HTTP response, stops the daemon, atomically rechecks and closes
the exact single-tab/TTY window, and requires that same script to report zero remaining matches
before the existing final writer runs. Failed absence proof retains a failure and prevents saving.
Other routes retain their existing before-probe preparation and measured restoration.

The iTerm2 API observer uses its app-specific recipe and the same five mapping witnesses.
It reads physical rows through the pinned official protocol, with exact owned-TTY binding before
and after the buffer read. Interior uninitialized cells remain refused; only named trailing blank
padding is allowed. Raw server frames and checkpoint bindings use the existing artifact observer.
The CLI bundle retains the official protocol bytes and its existing build receipt records their
hash plus the locked protobuf and WebSocket dependency identities. Older declared macOS recipes
remain assessed as recorded; the historical parser and retained results are unchanged.

The five admin routes share definitions, but do not all execute or persist through the same path:

- **Headless:** [admin/src/termless.ts](../admin/src/termless.ts) calls [collect-headless.ts](../probes/collect-headless.ts), which runs isolated engine workers using `headless-batch.ts` and retains private runs.
- **App:** [admin/src/app.ts](../admin/src/app.ts) launches an owned terminal/daemon, requests collection and enriches its retained response with launch and identity evidence.
- **Server:** [admin/src/server.ts](../admin/src/server.ts) starts or contacts daemons. [serve.ts](../terminfo.dev/src/serve.ts) owns `collectProbeRun`, using the native unified batch.
- **Inline:** [admin/src/here.ts](../admin/src/here.ts) calls that same `collectProbeRun`, finalizes the draft and prints it or its summary. Printing a result does not place it in the corpus.
- **Mux:** [admin/src/mux.ts](../admin/src/mux.ts) runs a daemon through the multiplexer, collects its response and supplies the intended mux configuration to the shared writer.

Controlled mux collection consumes the single `OwnedTerminal.muxAttachmentProof` in
[owned-terminal.ts](../terminfo.dev/src/owned-terminal.ts); the clipboard adapter is Linux-only.
The Darwin process-owner route extends the existing ancestry reader with C-locale/UTC birth seconds,
UID, controlling TTY and kernel executable observations, then parses the complete attachment through
the existing proof parser. Ownership is asserted against the proved attached client while the collector
binds its own pane PTY. The outer process collector retains `collector.preflightIdentity` before mux
attachment; the inner collector joins that retained identity and hashes the exact `collector.outerLaunch`
bytes. Darwin Screen retains its full measured version line; the parser's one admitted version supplies
both normalized subject joins. These source paths do not establish native qualification or authorize a
capture, corpus placement or publication.

The owned Linux tmux launcher extends its existing collector-registration poll with one
metadata query per poll to the recorded socket and run session. Before calibration,
both the window name and pane command must be `bun`; the existing poll bound and sleep
stay unchanged. This readiness observation does not qualify pixels: complete-frame
calibration and restoration still decide whether the native capture can proceed.

Multiplexer expectation declarations describe routing, not terminal support:

- **`pass-through`**: the bytes reach the outer terminal and its reply returns to the pane.
- **`mux-answered`**: the outcome the probe reads is decided inside tmux, either because tmux answers from its own state or because tmux's input parser consumes the query and emits nothing; in both the host terminal is never consulted.
- **`unresolved`**: the route is not established at the pin.

The [daemon client](../terminfo.dev/src/daemon-client.ts) retains HTTP responses. The [capture writer](../terminfo.dev/src/capture-writer.ts) finalizes enriched runs and writes immutable result snapshots.

The writer checks intended id/version against known measured values without replacing them, but sets `subject.kind` from the intended term/mux subject and retains `intendedSubject` separately. Both current source and suite version are explicit inputs; a historical declaration cannot silently become a live writer's manifest.

The capture writer retains measured identity and recorded result statuses. Private diagnostic collection preserves its response and normalized snapshot outside the source repository.

A missing instrument remains PROBE TODO with its reason; it does not establish a support conclusion. The cited suite manifest retains catalogue entry hashes in `catalogEntrySha256`.

Every library backend declares the `adapter-sources` extension from its one adapter registry.
Reply-delivery declarations, when present, share that registry's same source array; identity alone grants no reply capability.
The collector verifies declared blobs against tracked imported source bytes once per runtime, then compares per-instance declarations.
Missing identity or stale declarations are named collector errors. Historical captures may omit this field.
Source engines bind repository and tree OID with `cleanTree: true`; dirty source stays PROBE TODO with a named reason.

[collected-run.ts](../admin/src/collected-run.ts) retains the private response and normalized run first. Explicit app and mux `--output` stops there. Default app, mux and server collection also calls [corpus-placement.ts](../admin/corpus-placement.ts), which checks the run, trusted suite and cited artifacts before placing them under `content/`. Release collection remains private. Collection does not authorize external release or publication; those remain held until the actual full Phase 1.4 merge and their existing authorization.

## How a collected run becomes a measured cell

The remeasure instrument reads `collection.json` from the headless collector, parses each named run against its suite, and copies each recorded `featureId` and status into `cells.json` or `cells.partial.json`. Failed engines are reported as refusals; an empty capture contributes no cells. The instrument records the suite for each engine and keeps incomplete output separate. These private measurements do not publish the site.

New headless collections retain the producer's existing schema 4 suite declaration once, before workers start, at `suites/<probeHash>.json` inside their private output directory. Their `collection.json` names it through `suiteManifest`. The working-run reader supplies this confined file explicitly to the canonical raw-capture reader, so the original run and probe evidence remains readable after the executable suite changes. A declared manifest that is missing, malformed or misfiled fails loudly; it never falls back to another declaration. Legacy collections without the field retain their existing committed/current-suite trust and unreadable banner.

Only the working-run reader supplies this private manifest input. It reads raw, unreviewed evidence; selected results, public results, release scope and admission never consume it. No accepted result, corpus placement or publication authority follows from retaining the declaration. Old captures without a retained declaration are not reconstructed or rewritten.

`measureRenderedWidth` returns a number or a named readback cause: `no-reply` with its step,
`control-mismatch` with its step and observed cursor, or `wrapped` with its observed cursor.
All width callbacks distinguish these before applying their numeric feature criterion: missing
readback is named PROBE TODO; wrong controls and wrapping are named PROBE INVALID. A wrong numeric
ASCII control is also a fixture failure. Unknown transport kinds throw with the probe and kind
named. `/query` retains the same result in its `width` field. JSON preserves the cause fields.

The mode-family source wrapper in [helpers.ts](src/helpers.ts) never infers mode absence from rejected
DECRQM. Qualified set/reset or stack commands run between rendered-X controls; consumed commands and
leaked text retain different reasons, line and cursor state. Missing X, moved lines and unqualified source
remain named PROBE TODO; actual DECRPM replies retain their result. Held instrumentation and mixed query-reply /
buffer-state declaration limits remain callback-specific, not claims about every engine.

The library mouse source wrappers in [input.ts](src/input.ts) likewise retain command/control state,
not measured mouse-event bytes. In [extensions.ts](src/extensions.ts), a silent highlight query plus
rendered X is not a measured reset negative. A qualified source route for a missing OSC1 icon observer
retains the actual stimulus and before/after title state; title behavior alone is not icon support.
Other missing observers keep their existing coverage result.

The Vterm input source wrapper retains raw state as PROBE TODO, without a deciding
input observation or assertion: the callback performs no input event and supplies no measured input negative.
Terminal criteria are unchanged.

App OSC9 and OSC777 delivery uses the owned private-bus notification observer. The observer validates its
launch receipt and an independent dbus-send control, then reads records after the target-write cursor.
A recorded Notify carrying the run nonce establishes Supported. Unparsed or fatal records keep the row Open.
Unsupported requires all five recorded facts: terminal environment bound to that bus, the recorded control,
qualified default notification configuration, no nonce Notify by the numeric deadline (1000ms in the
collector), and focus read immediately before and after the write showing the non-terminal window.
The existing focus fixture holds that state through the deadline and restores in finally. A terminal-focused
negative trial is PROBE INVALID; unavailable focus evidence stays Open. Multiplexer negatives additionally
require the outer-terminal record. Collector bus presence and the clipboard default profile do not prove
those notification facts: the current adapter retains both as unknown until independently qualified.
Headless parser notification stores keep their existing buffer_state criteria; historical runs are untouched.
