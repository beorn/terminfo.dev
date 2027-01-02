/**
 * @failure A Supported row reached only by turning on an off-by-default setting reads as plain Supported, or the
 *   qualifier lands on a row the setting does not affect.
 * @level l1
 * @consumer ResultEvidenceCell short label and rowFacts popover note (#44175, @cto f8672cfd, bad6bc50)
 * @reach pure wording helper and the rowFacts describer over a selected context
 * @testonly none
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { parseNonDefaultSetting } from "@terminfo/run-parser"
import {
  conditionCardNote,
  filledSupportNote,
  animationEffectsNote,
  hiddenScrollbarNote,
  ligatureFontNote,
  nonDefaultSettingQualifier,
  rowSettingQualifier,
  secondProfileNote,
  secondProfileSentence,
  testedWithSentence,
} from "../docs/data/non-default-setting.ts"
import { rowFacts } from "../docs/.vitepress/theme/row-facts.ts"

const setting = {
  setting: "enable_kitty_keyboard",
  value: "true",
  default: "off" as const,
  features: ["extensions.kitty-keyboard", "input.csi-u"],
  launchEvidence: "return { enable_kitty_keyboard = true }\n",
}

/** Runs the launcher's own lines over a Kitty config folder that holds these files, and parses what it hands over. */
function themeSetting(files: readonly string[]) {
  const root = join(import.meta.dirname, "..")
  const launcher = readFileSync(join(root, "scripts/linux-container-run.sh"), "utf8")
  const lines = /^ *theme_files=[\s\S]*?export TERMINFO_NON_DEFAULT_SETTING$/m.exec(launcher)![0]
  const declared = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
  const home = mkdtempSync(join(tmpdir(), "kitty-theme-files-"))
  try {
    mkdirSync(join(home, ".config/kitty"), { recursive: true })
    for (const file of files) writeFileSync(join(home, ".config/kitty", file), "")
    const handedOver = execFileSync("bash", ["-euc", `${lines}\nprintenv TERMINFO_NON_DEFAULT_SETTING`], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TERMINFO_THEME_FILES_DECLARATION: JSON.stringify(declared["kitty-theme-files"]),
      },
    })
    return parseNonDefaultSetting(JSON.parse(handedOver), "the run")
  } finally {
    rmSync(home, { recursive: true })
  }
}

// @failure Kitty's mode 2031 reads as plain Supported, or a run claims two theme files its Kitty didn't have (#34529).
it("Kitty's mode 2031 run names the two theme files that lay in its config folder", () => {
  const both = ["dark-theme.auto.conf", "kitty.conf", "light-theme.auto.conf"]
  const kittySetting = themeSetting(both)
  const qualifier = nonDefaultSettingQualifier(kittySetting, "modes.color-scheme-reporting")
  expect(qualifier).toBe("only with a dark and a light theme file saved")
  expect(conditionCardNote(qualifier, kittySetting, "modes.color-scheme-reporting")).toBe(
    "Only with a dark and a light theme file saved.",
  )
  expect(nonDefaultSettingQualifier(kittySetting, "sgr.bold")).toBeUndefined()
  expect(() => themeSetting(["dark-theme.auto.conf"])).toThrow("does not apply")
})

/** Runs the launcher's Ghostty theme block over a selected_ids JSON array and returns argv + parsed nonDefaultSetting. */
function ghosttyThemeLaunch(selectedIds: string, targetId = "ghostty", muxKind = "") {
  const root = join(import.meta.dirname, "..")
  const launcher = readFileSync(join(root, "scripts/linux-container-run.sh"), "utf8")
  const block = /^ *if \[\[ "\$target_id" == ghostty && -z "\$\{TERMINFO_MUX_KIND:-\}" \]\][\s\S]*?^ *fi$/m.exec(
    launcher,
  )![0]
  const declared = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
  const out = execFileSync(
    "bash",
    [
      "-euc",
      [
        `target_id=${JSON.stringify(targetId)}`,
        `TERMINFO_MUX_KIND=${JSON.stringify(muxKind)}`,
        `selected_ids=${JSON.stringify(selectedIds)}`,
        `target_launch_args=(--window-decoration=none)`,
        `target_render_pin=freetype-monochrome`,
        block,
        `jq -cn --arg pin "$target_render_pin" --arg setting "\${TERMINFO_NON_DEFAULT_SETTING:-}" --args '{args:$ARGS.positional, pin:$pin, setting:(if $setting == "" then null else ($setting | fromjson) end)}' -- "\${target_launch_args[@]}"`,
      ].join("\n"),
    ],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        TERMINFO_GHOSTTY_THEME_DECLARATION: JSON.stringify(declared["ghostty-theme"]),
      },
    },
  )
  return JSON.parse(out) as {
    args: string[]
    pin: string
    setting: ReturnType<typeof parseNonDefaultSetting> | null
  }
}

// @failure Ghostty's mode 2031 runs without its two-theme pair, applies the theme to another row, or omits the card note (#34529 Piece 123 pt 1).
it("Ghostty's mode 2031 sets theme=light:Adwaita,dark:Adwaita Dark ONLY in a single-row Ghostty run and states why on the card", () => {
  const single = ghosttyThemeLaunch('["modes.color-scheme-reporting"]')
  expect(single.args).toContain("--theme=light:Adwaita,dark:Adwaita Dark")
  expect(single.pin).toBe("freetype-monochrome,theme-light-dark")
  const parsed = parseNonDefaultSetting(single.setting, "the run")
  const qualifier = nonDefaultSettingQualifier(parsed, "modes.color-scheme-reporting")
  expect(qualifier).toBe("only with theme = light:Adwaita,dark:Adwaita Dark")
  expect(conditionCardNote(qualifier, parsed, "modes.color-scheme-reporting")).toBe(
    "Only with theme = light:Adwaita,dark:Adwaita Dark. Without two themes, Ghostty reports “light” after every switch.",
  )
  // Per-row qualifiers without a nonDefaultSetting (e.g. CSI ? 2027 h) still pass through unchanged.
  expect(conditionCardNote("after CSI ? 2027 h", undefined, "unicode.grapheme-clusters")).toBe("After CSI ? 2027 h.")
  expect(nonDefaultSettingQualifier(parsed, "sgr.bold")).toBeUndefined()
  expect(conditionCardNote(undefined, parsed, "modes.color-scheme-reporting")).toBeUndefined()

  // Any run holding another row, or running inside a mux, must NOT set --theme or export TERMINFO_NON_DEFAULT_SETTING.
  const multi = ghosttyThemeLaunch('["modes.color-scheme-reporting","sgr.bold"]')
  expect(multi.args).toEqual(["--window-decoration=none"])
  expect(multi.setting).toBeNull()
  const muxed = ghosttyThemeLaunch('["modes.color-scheme-reporting"]', "ghostty", "tmux")
  expect(muxed.args).toEqual(["--window-decoration=none"])
  expect(muxed.setting).toBeNull()
})

describe("non-default setting wording", () => {
  it("qualifies a listed feature with the setting and its value", () => {
    expect(nonDefaultSettingQualifier(setting, "input.csi-u")).toBe("only with enable_kitty_keyboard = true")
  })

  it("says asks first for a prompt default", () => {
    expect(nonDefaultSettingQualifier({ ...setting, default: "asks-first" }, "input.csi-u")).toBe(
      "asks first (enable_kitty_keyboard)",
    )
  })

  it("leaves an unlisted feature, a run without the field and a non-Supported row plain", () => {
    expect(nonDefaultSettingQualifier(setting, "sgr.bold")).toBeUndefined()
    expect(nonDefaultSettingQualifier(undefined, "input.csi-u")).toBeUndefined()
  })

  it("carries a per-row qualifier the probe wrote on a supported result (#45557)", () => {
    // The stored reason is exactly today's wording, spelled out here on purpose: if the probe's wording changes,
    // this test fails until the shared helper also knows the old text, so a stored run cannot lose its qualifier.
    const row = { status: "supported", reason: "off by default (CSI ? 2027 h)" }
    expect(rowSettingQualifier(row)).toBe("after CSI ? 2027 h")
    // An older record with no reason reads plain Supported, and any other reason is not a setting qualifier.
    expect(rowSettingQualifier({ status: "supported" })).toBeUndefined()
    expect(rowSettingQualifier({ status: "supported", reason: "measured on both rows" })).toBeUndefined()
    expect(rowSettingQualifier({ status: "unsupported", reason: "off by default (CSI ? 2027 h)" })).toBeUndefined()
    expect(rowSettingQualifier(undefined)).toBeUndefined()
  })
})

describe("rowFacts Supported note", () => {
  const data = {
    meta: {},
    releaseBars: {},
    features: [],
    platformLabels: {},
    notes: { wezterm: { "sgr.bold": "a stored reason" } },
    featureDescriptions: { "input.csi-u": { name: "CSI u" }, "sgr.bold": { name: "Bold" } },
    selectedByBackend: {
      wezterm: {
        selected: {
          featureResults: {
            "input.csi-u": { origin: { runId: "run-1", resultId: "input.csi-u" } },
            "sgr.bold": { origin: { runId: "run-1", resultId: "sgr.bold" } },
          },
          sources: { "run-1": { nonDefaultSetting: setting } },
        },
      },
    },
  } as never
  const describe_ = rowFacts(data).describe("wezterm")

  it("keeps the setting note on a qualified Supported row", () => {
    expect(describe_("input.csi-u", "supported").note).toBe("only with enable_kitty_keyboard = true")
  })

  it("keeps every other Supported row quiet, as before", () => {
    expect(describe_("sgr.bold", "supported").note).toBeUndefined()
  })
})

// #44175 row 8 (@cpo/term fff8c662): one rule for every second profile, in the profile's own declared words.
describe("second profile wording", () => {
  const noted = {
    name: "altscreen-truecolor-on",
    qualifier: "with altscreen on and truecolor on",
    runId: "run-2",
    filled: false,
    noted: "supported",
  }

  it("says what the profile answered beside a default result that differs from it", () => {
    expect(secondProfileNote("unsupported", noted)).toBe("passed with altscreen on and truecolor on")
    const screen = { ...noted, declaredDefault: "by default: altscreen off and truecolor off (screen defaults, 5.0.3)" }
    expect(secondProfileNote("unsupported", screen)).toBe("off by default, passed with altscreen on and truecolor on")
    expect(secondProfileNote("untestable", screen)).toBe("passed with altscreen on and truecolor on")
    const asks = {
      ...noted,
      qualifier: "with clipboard read allowed",
      declaredDefault: "by default: asks first (kitty)",
    }
    expect(secondProfileNote("unsupported", asks)).toBe(
      "reading asks first by default, passed with clipboard read allowed",
    )
    // A default that could not be tested keeps its own word in the first half; the second half is the same.
    expect(secondProfileNote("untestable", noted)).toBe("passed with altscreen on and truecolor on")
    expect(secondProfileNote("unsupported", { ...noted, qualifier: "with truecolor on" })).toBe(
      "passed with truecolor on",
    )
  })

  // @failure Screen's mode 1047 stood plain red beside rows that name altscreen (page review of Dec 26, #45888).
  it("says that a No turns untestable with the setting on", () => {
    expect(secondProfileNote("unsupported", { ...noted, qualifier: "with altscreen on", noted: "untestable" })).toBe(
      "untestable with altscreen on",
    )
  })

  // @failure "Supported with clipboard read allowed" stood over a failed run at default settings (page review of Dec 28).
  it("tells the reader of a card which of the two runs is open", () => {
    expect(secondProfileSentence("off by default, passed with altscreen on")).toBe(
      "Off by default. This is the run at default settings. Another run of ours passed with altscreen on.",
    )
    expect(secondProfileSentence("passed with altscreen on")).toBe(
      "This is the run at default settings. Another run of ours passed with altscreen on.",
    )
    expect(secondProfileSentence("untestable with altscreen on")).toBe(
      "This is the run at default settings. The test was untestable with altscreen on.",
    )
    expect(secondProfileSentence(undefined)).toBeUndefined()
  })

  it("stays quiet when the profile agrees, did not say yes, was not in force, or is itself the main result", () => {
    expect(secondProfileNote("supported", noted)).toBeUndefined()
    expect(secondProfileNote("unsupported", { ...noted, noted: "unsupported" })).toBeUndefined()
    expect(secondProfileNote("untestable", { ...noted, noted: "untestable" })).toBeUndefined()
    expect(
      secondProfileNote("unsupported", { ...noted, noted: undefined, open: "not proved in force" }),
    ).toBeUndefined()
    expect(secondProfileNote("supported", { ...noted, filled: true, noted: undefined })).toBeUndefined()
    expect(secondProfileNote("unsupported", undefined)).toBeUndefined()
  })

  // #44175 (@cpo/term 50acb845, 284a39c0): a result the profile's run filled keeps a plain pill; its card names the
  // setting, and only where the profile states what the program does without it.
  const filled = {
    name: "read-allowed",
    qualifier: 'with clipboard read allowed (terminal.osc52 = "CopyPaste")',
    runId: "run-2",
    declaredDefault: "by default: read off (alacritty terminal.osc52 = OnlyCopy, 0.17.0)",
    filled: true,
  }

  it("says which setting a filled result that is not Supported was tested with", () => {
    const sentence = 'Tested with clipboard read allowed (terminal.osc52 = "CopyPaste").'
    expect(testedWithSentence("unsupported", filled)).toBe(sentence)
    expect(testedWithSentence("untestable", filled)).toBe(sentence)
    // The bold line is for a result the profile did not fill, so the two never meet.
    expect(secondProfileNote("unsupported", filled)).toBeUndefined()
  })

  // @failure Kitty's clipboard read stood as plain Supported although our run had allowed it; as delivered Kitty asks
  // the person first (page review of Dec 26, #45888).
  it("says on a Supported result what the program does as delivered, on the row and on the card", () => {
    const kitty = {
      ...filled,
      qualifier: "with clipboard read allowed",
      declaredDefault: "by default: asks first (kitty clipboard_control default, 0.49.2)",
    }
    expect(filledSupportNote("supported", kitty)).toBe("reading asks first by default")
    expect(testedWithSentence("supported", kitty)).toBe(
      "Tested with clipboard read allowed. Reading asks first by default.",
    )
    // Green says "only with"; "off by default" alone stands on red rows nobody tested with the setting on.
    expect(filledSupportNote("supported", filled)).toBe(`only ${filled.qualifier}`)
    // Red even with the setting on, noted beside a default result, or no stated default: no such words.
    expect(filledSupportNote("unsupported", kitty)).toBeUndefined()
    expect(filledSupportNote("supported", { ...kitty, filled: false })).toBeUndefined()
    expect(filledSupportNote("supported", { ...kitty, declaredDefault: undefined })).toBeUndefined()
  })

  it("says nothing for a noted result, a profile with no stated default, or no result", () => {
    // A noted result was measured in the default launch, also where its profile states a default (Screen's colour).
    const notedWithDefault = {
      ...noted,
      declaredDefault: "by default: truecolor off (screen truecolor default off, 5.0.2)",
    }
    expect(testedWithSentence("unsupported", notedWithDefault)).toBeUndefined()
    expect(testedWithSentence("unsupported", { ...notedWithDefault, noted: "unsupported" })).toBeUndefined()
    // WezTerm has no setting for clipboard reading: the profile states no default, and its launch changed nothing.
    expect(testedWithSentence("unsupported", { ...filled, declaredDefault: undefined })).toBeUndefined()
    expect(testedWithSentence(undefined, filled)).toBeUndefined()
    expect(testedWithSentence("unsupported", undefined)).toBeUndefined()
  })

  it("says when a run about the lines above the screen had the scrollbar hidden (#34529)", () => {
    const note = "Measured with the scrollbar hidden."
    const ghostty = "ghostty --window-padding-balance=false --scrollbar=never -e bun index.js test --serve"
    for (const id of [
      "scrollback.accumulate",
      "scrollback.total-lines",
      "scrollback.alt-screen",
      "scrollback.viewport-hold-output",
      "erase.screen.scrollback",
      "extensions.osc720-scroll-up",
    ]) {
      expect(hiddenScrollbarNote(ghostty, id), id).toBe(note)
      expect(hiddenScrollbarNote("kitty -o scrollbar=never bun index.js", id), id).toBe(note)
      expect(hiddenScrollbarNote("ghostty --scrollbar=system -e bun", id), id).toBeUndefined()
      expect(hiddenScrollbarNote(null, id), id).toBeUndefined()
    }
    // The same run's other rows have nothing to do with the bar.
    expect(hiddenScrollbarNote(ghostty, "sgr.bold")).toBeUndefined()
    expect(hiddenScrollbarNote(ghostty, "erase.screen.all")).toBeUndefined()
  })

  it("names Kitty's two theme files in words (#34529)", () => {
    const id = "modes.color-scheme-reporting"
    const value = "dark-theme.auto.conf and light-theme.auto.conf"
    const files = { setting: "theme files", value, default: "off" as const, features: [id] }
    expect(nonDefaultSettingQualifier(files, id)).toBe("only with a dark and a light theme file saved")
    expect(nonDefaultSettingQualifier(files, "sgr.bold")).toBeUndefined()
  })

  it("says that the classic Windows console was measured with the animation effects on (#34529)", () => {
    const conhost = { kind: "term", id: "conhost", version: "10.0.26100.34029" }
    expect(animationEffectsNote(conhost, "sgr.blink", "supported")).toBe(
      "Measured with Windows’ animation effects on. With them off, the text doesn’t blink.",
    )
    expect(animationEffectsNote(conhost, "sgr.blink", "unsupported")).toBeUndefined()
    expect(animationEffectsNote(conhost, "sgr.bold", "supported")).toBeUndefined()
    expect(animationEffectsNote({ ...conhost, id: "windows-terminal" }, "sgr.blink", "supported")).toBeUndefined()
    // Another version says it only after its own runs were read.
    expect(animationEffectsNote({ ...conhost, version: "10.0.99999.1" }, "sgr.blink", "supported")).toBeUndefined()
  })

  it("names only known ligature fonts on the font-ligatures card, never arbitrary Mono/Code text (#34529)", () => {
    const note = "Measured with JetBrains Mono, a font with ligatures."
    expect(ligatureFontNote("JetBrains Mono", "extensions.font-ligatures")).toBe(note)
    expect(ligatureFontNote(`JetBrains Mono (${"a".repeat(64)})`, "extensions.font-ligatures")).toBe(note)
    expect(ligatureFontNote("ghostty --font-family='JetBrains Mono' -e bun", "extensions.font-ligatures")).toBe(note)
    expect(ligatureFontNote("Visual Studio Code", "extensions.font-ligatures")).toBeUndefined()
    expect(ligatureFontNote("DejaVu Sans Mono", "extensions.font-ligatures")).toBeUndefined()
    expect(ligatureFontNote("JetBrains Mono", "sgr.bold")).toBeUndefined()
    expect(ligatureFontNote(null, "extensions.font-ligatures")).toBeUndefined()
  })

  it("the card prints the sentence under the name line, in the bold line's place and never beside it", () => {
    const card = readFileSync(join(import.meta.dirname, "..", "docs/.vitepress/theme/ResultEvidenceCell.vue"), "utf8")
    expect(card).toMatch(
      /<p v-if="profileNote" class="rc-profile">\{\{ secondProfileSentence\(profileNote\) \}\}<\/p>\s*<p v-else-if="testedWith" class="rc-tested">\{\{ testedWith \}\}<\/p>/,
    )
    // The ligature font sentence stands beside profileNote / testedWith / offByDefault, never inside testedWith's ?? chain (#34529).
    expect(card).toMatch(
      /<p v-else-if="testedWith" class="rc-tested">\{\{ testedWith \}\}<\/p>\s*<p v-if="ligatureFont" class="rc-tested">\{\{ ligatureFont \}\}<\/p>/,
    )
    expect(card).not.toMatch(/hiddenScrollbarNote\([^)]+\)\s*\?\?\s*ligatureFontNote/)
    expect(card).toContain("testedWithSentence(effectiveStatus.value, currentResult.value?.supplement)")
    expect(card).toMatch(/conditionNote\.value \?\?\s*hiddenScrollbarNote\(sourceRun\.value\?\.subject\.config,/)
    expect(card).toContain("animationEffectsNote(sourceRun.value?.subject, props.featureId, effectiveStatus.value)")
    // The one function behind every green row's condition asks for a filled result's setting too (#45888).
    expect(card).toContain("supportNote({")
    expect(readFileSync(join(import.meta.dirname, "..", "docs/data/row-note.ts"), "utf8")).toContain(
      "filledSupportNote(",
    )
  })
})
