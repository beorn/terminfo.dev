import { describe, expect, it } from "vitest"
import { buildCardModel, muxForwardingNamesItsFailure, shortTerminalName } from "../docs/.vitepress/theme/card-explain.ts"
import { proveRedCard } from "../docs/.vitepress/theme/card-proof.ts"
import { extractAppLogLine } from "../docs/data/run-trace.ts"
import { meansOf } from "../docs/data/supported-means.ts"

describe("Piece 119 point 1: program own-log cards say handles / doesn't handle for any program", () => {
  it("extracts Alacritty's unhandled osc_dispatch log line with seconds timestamp", () => {
    const observed = JSON.stringify({
      reader: "report",
      target: { code: "555" },
      detail: {
        phases: [
          {
            name: "target",
            sentinel: "7655",
            appended:
              "[23.194451106s] [DEBUG] [vte] [unhandled osc_dispatch]: [['5''5''5']] at line 1341\n" +
              "[23.194497865s] [DEBUG] [vte] [unhandled osc_dispatch]: [['7''6''5''5'],['f''4']] at line 1341\n",
          },
        ],
      },
    })
    const line = extractAppLogLine([{ observed }], "extensions.osc555-flash")
    expect(line).toBe("[DEBUG] [vte] [unhandled osc_dispatch]: [['5''5''5']] at line 1341")
  })

  it("words Alacritty own-log cards as Alacritty handles / doesn't handle OSC 555, not 'We saw no flash'", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc555-flash",
      featureName: "Screen flash (OSC 555)",
      shortSubjectName: "Alacritty",
      subjectKind: "term",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 555 BEL",
      expectedSentence: "",
      traceEvidence: [
        "Read the app's own log of commands it does not handle.",
        "It listed OSC 555, and it also listed a made-up command we sent to compare.",
      ],
      logLine: "[DEBUG] [vte] [unhandled osc_dispatch]: [['5''5''5']] at line 1341",
      exchange: {
        events: [{ kind: "write", sequence: "\x1b]555\x07" }],
        assertions: [{ kind: "negative", expected: "App reported this exact command as unhandled" }],
        evidence: [
          "Read the app's own log of commands it does not handle.",
          "It listed OSC 555, and it also listed a made-up command we sent to compare.",
        ],
      },
    } as never)
    expect(model.expected?.words).toBe("Alacritty handles OSC 555")
    expect(model.received?.words).toBe("Alacritty doesn’t handle OSC 555")
  })

  it("works for any future program without a verbatim logLine regex and never says WezTerm on OSC 3008", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc3008-context",
      featureName: "OSC 3008 context",
      shortSubjectName: "Foot",
      subjectKind: "term",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 3008 ; ... BEL",
      expectedSentence: "",
      traceEvidence: [
        "Read the app's own log of commands it does not handle.",
        "It listed OSC 3008, and it also listed a made-up command we sent to compare.",
      ],
      exchange: {
        events: [{ kind: "write", sequence: "\x1b]3008;start=1\x07" }],
        assertions: [{ kind: "negative", expected: "App reported this exact command as unhandled" }],
        evidence: [
          "Read the app's own log of commands it does not handle.",
          "It listed OSC 3008, and it also listed a made-up command we sent to compare.",
        ],
      },
    } as never)
    expect(model.expected?.words).toBe("Foot handles OSC 3008")
    expect(model.received?.words).toBe("Foot doesn’t handle OSC 3008")
  })

  it("does not say 'and read app state' on an OSC 7 step decided only from the program's log", () => {
    const model = buildCardModel({
      status: "unsupported",
      featureId: "extensions.osc7-cwd",
      featureName: "Current directory (OSC 7)",
      shortSubjectName: "Alacritty",
      subjectKind: "term",
      assertionType: "buffer_state",
      declaredSequence: "ESC ] 7 ; file://host/path BEL",
      expectedSentence: "",
      traceEvidence: [
        "Read the app's own log of commands it does not handle.",
        "It listed OSC 7, and it also listed a made-up command we sent to compare.",
      ],
      exchange: {
        events: [
          { kind: "write", sequence: "\x1b]7654;2fb1ef99\x07" },
          { kind: "write", sequence: "\x1b]7;file://localhost/terminfo-cwd\x07\x1b]7655;2fb1ef99-2\x07" },
        ],
        assertions: [{ kind: "negative", expected: "App reported this exact command as unhandled" }],
        evidence: [
          "Read the app's own log of commands it does not handle.",
          "It listed OSC 7, and it also listed a made-up command we sent to compare.",
        ],
      },
    } as never)
    expect(model.steps[0]?.words).toBe("Send working folder (OSC 7)")
    expect(model.expected?.words).toBe("Alacritty handles OSC 7")
    expect(model.received?.words).toBe("Alacritty doesn’t handle OSC 7")
  })

  it("names shell mark letters (OSC 133;B, OSC 633;P) and progress (OSC 9;4), keeps family pages whole, and capitalizes Alacritty/WezTerm", () => {
    expect(shortTerminalName("Alacritty (Linux)", "term")).toBe("Alacritty")
    expect(shortTerminalName("WezTerm (Linux)", "term")).toBe("WezTerm")

    const osc633pObserved = JSON.stringify({
      reader: "report",
      target: { code: "633" },
      detail: {
        phases: [
          {
            name: "target",
            sentinel: "7655",
            appended:
              "[31.718690829s] [DEBUG] [vte] [unhandled osc_dispatch]: [['6''3''3'],['P'],['C''w''d''=''/''t''m''p'],] at line 1341\n",
          },
        ],
      },
    })
    const osc633pLog = extractAppLogLine([{ observed: osc633pObserved }], "extensions.osc633-p")
    expect(osc633pLog).toBe("[DEBUG] [vte] [unhandled osc_dispatch]: [['6''3''3'],['P'],['C''w''d''=''/''t''m''p'],] at line 1341")

    const osc7Observed = JSON.stringify({
      reader: "report",
      target: { code: "7" },
      detail: {
        phases: [
          {
            name: "target",
            sentinel: "7655",
            appended:
              "[10.354894261s] [DEBUG] [vte] [unhandled osc_dispatch]: [['7'],['f''i''l''e'':''/''/''l''o''c''a''l''h''o''s''t''/''t''e''r''m''i''n''f''o''-''c''w''d'],] at line 1341\n",
          },
        ],
      },
    })
    expect(extractAppLogLine([{ observed: osc7Observed }], "extensions.osc7-cwd")).toBe(
      "[DEBUG] [vte] [unhandled osc_dispatch]: [['7'],['f''i''l''e'':''/''/''l''o''c''a''l''h''o''s''t''/''t''e''r''m''i''n''f''o''-''c''w''d'],] at line 1341",
    )

    const leakHostObserved = (payload: string) =>
      JSON.stringify({
        reader: "report",
        target: { code: "7" },
        detail: {
          phases: [
            {
              name: "target",
              sentinel: "7655",
              appended: `[10.354894261s] [DEBUG] [vte] [unhandled osc_dispatch]: [['7'],[${payload}],] at line 1341\n`,
            },
          ],
        },
      })
    expect(
      extractAppLogLine(
        [{ observed: leakHostObserved("'f''i''l''e'':''/''/''s''o''m''e''-''h''o''s''t''/''t''m''p''/''x'") }],
        "extensions.osc7-cwd",
      ),
    ).toBeUndefined()
    expect(
      extractAppLogLine([{ observed: leakHostObserved("'file://some-host/tmp/x'") }], "extensions.osc7-cwd"),
    ).toBeUndefined()

    const makeOwnLogCard = (featureId: string, sequence: string, listed: string, logLine?: string) =>
      buildCardModel({
        status: "unsupported",
        featureId,
        featureName: featureId,
        shortSubjectName: shortTerminalName("Alacritty (Linux)", "term"),
        subjectKind: "term",
        assertionType: "buffer_state",
        declaredSequence: sequence,
        expectedSentence: "",
        traceEvidence: [
          "Read the app's own log of commands it does not handle.",
          `It listed ${listed}, and it also listed a made-up command we sent to compare.`,
        ],
        ...(logLine ? { logLine } : {}),
        exchange: {
          events: [{ kind: "write", sequence }],
          assertions: [{ kind: "negative", expected: "App reported this exact command as unhandled" }],
          evidence: [
            "Read the app's own log of commands it does not handle.",
            `It listed ${listed}, and it also listed a made-up command we sent to compare.`,
          ],
        },
      } as never)

    const mark133b = makeOwnLogCard(
      "extensions.osc133-b",
      "\x1b]133;B\x07",
      "OSC 133",
      "[DEBUG] [vte] [unhandled osc_dispatch]: [['1''3''3'],['B'],] at line 1341",
    )
    expect(mark133b.expected?.words).toBe("Alacritty handles OSC 133;B")
    expect(mark133b.received?.words).toBe("Alacritty doesn’t handle OSC 133;B")

    const mark633p = makeOwnLogCard("extensions.osc633-p", "\x1b]633;P;Cwd=/tmp\x07", "OSC 633", osc633pLog)
    expect(mark633p.expected?.words).toBe("Alacritty handles OSC 633;P")
    expect(mark633p.received?.words).toBe("Alacritty doesn’t handle OSC 633;P")
    expect(mark633p.received?.codeNote).toBe("From Alacritty’s own log")

    const progress = makeOwnLogCard(
      "extensions.osc9-progress",
      "\x1b]9;4;1;50\x07",
      "OSC 9",
      "[DEBUG] [vte] [unhandled osc_dispatch]: [['9'],['4'],['1'],['5''0'],] at line 1341",
    )
    expect(progress.expected?.words).toBe("Alacritty handles OSC 9;4")
    expect(progress.received?.words).toBe("Alacritty doesn’t handle OSC 9;4")

    const family133 = makeOwnLogCard(
      "extensions.semantic-prompts",
      "\x1b]133;A\x07",
      "OSC 133",
      "[DEBUG] [vte] [unhandled osc_dispatch]: [['1''3''3'],['A'],] at line 1341",
    )
    expect(family133.expected?.words).toBe("Alacritty handles OSC 133")
    expect(family133.received?.words).toBe("Alacritty doesn’t handle OSC 133")

    const family633 = makeOwnLogCard(
      "extensions.osc-633-vscode",
      "\x1b]633;A\x07",
      "OSC 633",
      "[DEBUG] [vte] [unhandled osc_dispatch]: [['6''3''3'],['A'],] at line 1341",
    )
    expect(family633.expected?.words).toBe("Alacritty handles OSC 633")
    expect(family633.received?.words).toBe("Alacritty doesn’t handle OSC 633")
  })
})

describe("Piece 119 point 2: picture-decided cards never claim 'answers'", () => {
  it("Warp kitty-graphics.transmit screenshot card says the image is on the screen", () => {
    const model = buildCardModel({
      status: "supported",
      featureId: "extensions.kitty-graphics.transmit",
      featureName: "Kitty graphics: transmit",
      shortSubjectName: "Warp",
      subjectKind: "term",
      assertionType: "screenshot",
      declaredSequence: "ESC _ G a=t,f=24,s=1,v=1,t=d,I=N ; payload ESC \\",
      expectedSentence: "",
      traceEvidence: [
        "Compared rows 3–4, columns 3–4 of the screen with the expected result.",
        "Those cells showed the expected result.",
      ],
      exchange: {
        events: [{ kind: "write", sequence: "\x1b_Ga=p,i=1,c=2,r=2,C=1\x1b\\" }],
        assertions: [{ kind: "positive", expected: "The client-id (i=) image transmitted and placed over the block is pixel-identical" }],
        evidence: [
          "Compared rows 3–4, columns 3–4 of the screen with the expected result.",
          "Those cells showed the expected result.",
        ],
      },
      hasPicture: true,
    } as never)
    expect(model.expected?.words).toBe("The image is on the screen")
    expect(model.received?.words).toBe("The image is on the screen")
    expect(model.verdict?.text).not.toMatch(/\b(?:answers|reports)\b/i)
    expect(meansOf("extensions.kitty-graphics.transmit", "app")).toContain("The image is on the screen")
  })

  it("Windows Console Host OSC 12 screenshot card says the cursor changes color", () => {
    const model = buildCardModel({
      status: "supported",
      featureId: "extensions.osc12-cursor-color",
      featureName: "Cursor color query (OSC 12)",
      shortSubjectName: "Windows Console Host",
      subjectKind: "term",
      assertionType: "screenshot",
      declaredSequence: "ESC ] 12 ; ? BEL",
      expectedSentence: "",
      traceEvidence: ["Checked the screen after the test.", "It showed the expected result."],
      exchange: {
        events: [{ kind: "write", sequence: "\x1b]12;rgb:12/34/56\x07" }],
        assertions: [{ kind: "positive", expected: "The cursor is drawn in another color after OSC 12" }],
        evidence: ["Checked the screen after the test.", "It showed the expected result."],
      },
      hasPicture: true,
    } as never)
    expect(model.expected?.words).toBe("The cursor changes color")
    expect(model.received?.words).toBe("The cursor changes color")
    expect(model.verdict?.text).not.toMatch(/\b(?:answers|reports)\b/i)
    expect(meansOf("extensions.osc12-cursor-color", "app")).toContain("The cursor changes color")
  })
})

describe("Piece 119 point 3: cross on Terminal.app DA3 and no wrong TN example on Zellij XTGETTCAP", () => {
  it("puts the cross on ESC [ = c (not ESC [ 5 n) when Terminal.app DA3 answers with DA1", () => {
    const events = [
      { kind: "query" as const, sequence: "\x1b[=c\x1b[c", reason: "sentinel", match: null },
      { kind: "query" as const, sequence: "\x1b[5n", reason: "reply" },
      { kind: "query" as const, sequence: "\x1b[=c\x1b[5n", reason: "reply" },
      { kind: "query" as const, sequence: "\x1b[5n", reason: "reply" },
    ]
    const raw = buildCardModel({
      status: "unsupported",
      featureId: "device.tertiary-da",
      featureName: "Tertiary Device Attributes (DA3)",
      shortSubjectName: "Terminal.app",
      subjectKind: "term",
      assertionType: "query_reply",
      declaredSequence: "ESC [ = c",
      expectedSentence: "",
      traceEvidence: [
        "Asked for the terminal's unit ID (ESC [ = c) ahead of a status check (ESC [ 5 n).",
        "It answered with its general ID (ESC [ ?1;2 c) instead of a unit ID.",
      ],
      exchange: {
        events,
        assertions: [{ kind: "negative", expected: "complete DECRPTUI DCS !| followed by four hexadecimal pairs and ST" }],
        evidence: [
          "Asked for the terminal's unit ID (ESC [ = c) ahead of a status check (ESC [ 5 n).",
          "It answered with its general ID (ESC [ ?1;2 c) instead of a unit ID.",
        ],
      },
    } as never)
    const proved = proveRedCard(raw, "device.tertiary-da", {
      events,
      assertionType: "query_reply",
      subject: "terminal-app",
      status: "unsupported",
    }).model
    const marked = proved.steps.filter((s) => s.result === "fail")
    expect(marked).toHaveLength(1)
    expect(marked[0]!.code).toBe("ESC [ = c")
    expect(marked[0]!.num).toBe(4)
  })

  it("drops Kitty's TN (544e) example on Zellij XTGETTCAP when Expected asks for Ms (clipboard)", () => {
    const model = buildCardModel({
      status: "supported",
      featureId: "device.xtgettcap",
      featureName: "Query Terminfo (XTGETTCAP)",
      shortSubjectName: "Zellij",
      subjectKind: "mux",
      assertionType: "query_reply",
      declaredSequence: "ESC P + q hex-name ESC \\",
      expectedSentence: "",
      exchange: {
        events: [
          { kind: "query", sequence: "\x1bP+q544e\x1b\\\x1b[c", reason: "sentinel", match: null },
          { kind: "query", sequence: "\x1bP+q436f\x1b\\\x1b[c", reason: "sentinel", match: null },
          { kind: "query", sequence: "\x1bP+q4d73\x1b\\\x1b[c", reason: "reply" },
        ],
        assertions: [{ kind: "positive", expected: "XTGETTCAP returns status 1 for Ms (clipboard)" }],
        withheldReply: true,
      },
    } as never)
    expect(model.expected?.words).toBe("The multiplexer answers with the value for Ms (clipboard)")
    expect(model.expected?.code ?? "").not.toContain("544e")
  })
})

describe("Piece 119 point 4: multiplexer cards whose Actual speaks of passing on expect passing on", () => {
  it("sets Expected to 'The multiplexer passes the command on' for Screen OSC 8, OSC 5522, OSC 633, xtpushcolors", () => {
    const base = {
      measured: true,
      steps: [{ num: 1, code: "ESC ]8;;https://example.com BEL", words: "Start link", result: "fail" as const }],
      expected: { words: "The link is recorded under the text", code: "ESC [ ?5522;1 $ y", codeNote: "For example" },
      received: { words: "The link isn’t recorded under the text" },
      verdict: { tone: "no" as const, text: "The link isn’t recorded under the text." },
      readouts: [],
      closing: "The link isn’t recorded under the text.",
      truncated: false,
    }
    const proof = [
      "Checked the outer terminal's log.",
      "OSC 8 did not reach it, but the text and the title sent after it did.",
    ]
    for (const fid of [
      "extensions.osc8",
      "extensions.osc5522-clipboard",
      "extensions.osc-633-vscode",
      "modes.xtpushcolors",
      "modes.xtpopcolors",
      "extensions.osc7-cwd",
    ]) {
      const next = muxForwardingNamesItsFailure(base, fid, proof, "mux")
      expect(next.expected?.words).toBe("The multiplexer passes the command on")
      expect(next.received?.words).toBe("The multiplexer doesn’t pass the command on")
    }
  })
})

describe("Piece 119 point 5: library Kitty keyboard Supported means and cards say what key arrives", () => {
  const cases: ReadonlyArray<readonly [string, string, Record<string, unknown>]> = [
    ["extensions.kitty-keyboard", "Escape arrives as its own code, not as a single byte", { flags: 1, key: "escape", report: "\x1b[27u" }],
    ["extensions.kitty-keyboard.disambiguate", "Escape arrives as its own code, not as a single byte", { flags: 1, key: "escape", report: "\x1b[27u" }],
    ["extensions.kitty-keyboard.report-events", "The key press and its release both arrive", { flags: 3, key: "a", press: "\x1b[97;1:1u", release: "\x1b[97;1:3u" }],
    ["extensions.kitty-keyboard.report-alternate", "The key arrives together with its shifted form", { flags: 5, key: "ctrl+shift+d", report: "\x1b[100:68;6u" }],
    ["extensions.kitty-keyboard.report-all-keys", "The letter “a” arrives as its own code", { flags: 9, key: "a", report: "\x1b[97u" }],
    ["extensions.kitty-keyboard.report-text", "The letter “a” arrives together with its text", { flags: 25, key: "a", report: "\x1b[97;;97u" }],
  ]

  it("uses key-encoding sentences in supported-means.json and green library cards for all 6 Kitty keyboard features", () => {
    for (const [featureId, expectedSentence, parserState] of cases) {
      expect(meansOf(featureId, "lib")).toEqual([expectedSentence])
      const model = buildCardModel({
        status: "supported",
        featureId,
        featureName: featureId,
        shortSubjectName: "Kitty",
        subjectKind: "lib",
        assertionType: "input_bytes",
        declaredSequence: "ESC [ > 1 u",
        expectedSentence: "",
        parserState,
        exchange: { writes: ["\x1b[>1u"], assertions: [{ kind: "positive", expected: "key encoded" }] },
      } as never)
      expect(model.expected?.words).toBe(expectedSentence)
      expect(model.received?.words).toBe(expectedSentence)
    }
  })
})
