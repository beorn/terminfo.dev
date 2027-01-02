/**
 * @failure A red result whose program ships the switch off says nothing, says it for another version or system, says it
 *   twice over a run that already shows the setting on, promises that switching the setting on works, or names a setting
 *   whose row no longer matches anything the site has (#45920 item 5, @cpo/term's build sheet; @cto 2026-12-25).
 * @level l1
 * @consumer ResultEvidenceCell's card on a terminal page, from docs/data/off-by-default.json
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  OFF_BY_DEFAULT,
  offByDefaultFor,
  offByDefaultOf,
  offByDefaultProblems,
  profileNoteOf,
} from "../docs/data/off-by-default.ts"
import { ALTSCREEN_TRUECOLOR_ON } from "../docs/data/context-supplements.ts"
import { resultNote } from "../docs/data/row-note.ts"
import { describeMatrixCell } from "../docs/.vitepress/theme/matrix-cells.ts"
import { capitalizeFirst } from "../docs/.vitepress/theme/card-explain.ts"

const root = join(import.meta.dirname, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")
const platforms = new Set(Object.keys(JSON.parse(read("content/platforms.json")) as Record<string, unknown>))

const NOT_TESTED = "We haven’t tested it with that setting."

describe("a red result names the setting its program ships off (#45920 item 5)", () => {
  it("answers at the measured version and system, and nowhere else", () => {
    expect(
      offByDefaultFor({
        page: "app-wezterm",
        feature: "editing.decrqcra",
        version: "0-unstable-2026-12-10",
        os: "linux",
      }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "WezTerm’s documentation",
      setting: "enable_checksum_rectangular_area = true",
      url: expect.stringContaining("wezterm"),
      readOn: "2026-12-23",
      tried: NOT_TESTED,
    })
    expect(
      offByDefaultFor({
        page: "app-wezterm",
        feature: "editing.decrqcra",
        version: "20240203-110809-5046fc22",
        os: "macos",
      }),
      "the Mac build is older and answers Supported, so it owes no sentence",
    ).toBeUndefined()
    expect(
      offByDefaultFor({
        page: "app-wezterm",
        feature: "editing.decrqcra",
        version: "0-unstable-2026-12-10",
        os: "windows",
      }),
      "another system at the same version is not the measured one",
    ).toBeUndefined()
    expect(
      offByDefaultFor({
        page: "app-wezterm",
        feature: "editing.decrqcra",
        version: "dev snapshot 2026-12-10",
        os: "linux",
      }),
      "the page prints the run's own name for the same build, and it must be read as that build",
    ).toMatchObject({ whoNamesIt: expect.stringMatching(/^WezTerm’s /) })
  })

  // @failure a number that only starts the same took another build's note (@dev/4, #45888).
  it("does not take 3.7.1 for 3.7.10, nor 3.8 for 3.8a, and still knows a build by its suffix", () => {
    const iterm = { page: "iterm2", feature: "extensions.osc52-write", os: "macos" } as const
    expect(offByDefaultFor({ ...iterm, version: "3.7.10" })).toBeDefined()
    expect(offByDefaultFor({ ...iterm, version: "3.7.10 (stable)" })).toBeDefined()
    for (const version of ["3.7.1", "3.7", "3.7.101"])
      expect(offByDefaultFor({ ...iterm, version }), version).toBeUndefined()
    expect(
      offByDefaultFor({ page: "tmux", feature: "extensions.osc52-write", version: "3.8", os: "linux" }),
    ).toBeUndefined()
  })

  it("keeps quiet where a special run already shows the result with the setting on", () => {
    const ask = { page: "tmux", feature: "extensions.osc52-write", version: "3.8a", os: "linux" } as const
    expect(offByDefaultFor(ask)).toMatchObject({ whoNamesIt: expect.stringMatching(/^tmux’s /) })
    expect(offByDefaultFor({ ...ask, alreadyShownWithSetting: true })).toBeUndefined()
  })

  it("says on the clipboard row what its read and write rows say from their run with the setting on (#45888)", () => {
    // xterm 414: the row above the two said a flat "Unsupported · Copy does not work".
    const group = "extensions.osc52-clipboard"
    const noted = {
      status: "unsupported",
      supplement: {
        filled: false,
        noted: "supported",
        qualifier:
          "with clipboard access allowed (GetSelection and SetSelection taken out of XTerm*disallowedWindowOps)",
        declaredDefault: "by default: read off and write off (xterm)",
      },
    }
    const refused = { status: "unsupported" }
    const note = (write: object, read: object, status = "unsupported") =>
      profileNoteOf(group, status, refused, {
        featureResults: { "extensions.osc52-write": write, "extensions.osc52-read": read },
      })
    const passed =
      "passed with clipboard access allowed (GetSelection and SetSelection taken out of XTerm*disallowedWindowOps)"
    const words = `off by default, ${passed}`
    expect(note(noted, noted)).toBe(words)
    expect(note({ status: "supported" }, noted), "Alacritty: writing works as shipped").toBe(
      `reading is off by default, ${passed}`,
    )
    expect(note(noted, refused), "one half stays refused with the setting on").toBeUndefined()
    expect(note(noted, {}), "one half has no result").toBeUndefined()
    expect(note(noted, noted, "supported")).toBeUndefined()
    expect(profileNoteOf("extensions.sixel", "unsupported", refused, undefined)).toBeUndefined()
  })

  it("leaves the system out where a run with the setting on already shows the result", () => {
    for (const [page, feature, os] of [
      ["app-alacritty", "extensions.osc52-clipboard", "linux"],
      ["app-alacritty", "extensions.osc52-read", "linux"],
      ["xterm", "extensions.osc52-write", "linux"],
    ] as const) {
      expect(
        OFF_BY_DEFAULT.some(
          (one) => one.page === page && one.feature === feature && one.versions.some((v) => v.os === os),
        ),
        `${page} ${feature} on ${os}: the run that switched it on speaks, so the row is not the list's there`,
      ).toBe(false)
    }
  })

  // #45920 E10 (@cpo/term, 2026-12-25): Alacritty's read card on the Mac is red and the documentation names the setting;
  // the Linux card's own run switched the setting on and says so, so that card owes no second sentence.
  it("names Alacritty's osc52 setting on the Mac card, not on the Linux one whose own run switched it on", () => {
    expect(
      offByDefaultFor({ page: "app-alacritty", feature: "extensions.osc52-read", version: "0.17.0", os: "macos" }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "Alacritty’s documentation",
      setting: 'terminal.osc52 = "CopyPaste"',
      url: "https://alacritty.org/config-alacritty.html",
      readOn: "2026-12-25",
      tried: NOT_TESTED,
    })
    expect(
      offByDefaultFor({ page: "app-alacritty", feature: "extensions.osc52-clipboard", version: "0.17.0", os: "macos" }),
      "the group card is red for the same read, and D10 lets it read its member's entry",
    ).toMatchObject({ whoNamesIt: expect.stringMatching(/^Alacritty’s /), note: "reading is off by default" })
    expect(
      offByDefaultFor({ page: "app-alacritty", feature: "extensions.osc52-read", version: "0.17.0", os: "linux" }),
      "the Linux card's run switched it on, so the card says nothing there",
    ).toBeUndefined()
    expect(
      offByDefaultFor({ page: "app-alacritty", feature: "extensions.osc52-write", version: "0.17.0", os: "macos" }),
      "the write card's own result is Supported, so it never asks",
    ).toBeUndefined()
  })

  // #45920 A3 (@cpo/term): the iTerm2 OSC 52 write card names the setting only with a source. The quote is iTerm2's
  // own General preferences page, read on 2026-12-25 for the measured version, and the setting's own name is the one
  // that page prints; our run stays the evidence that the default does not let a program write.
  it("names iTerm2's clipboard setting on a red OSC 52 write, from its documentation", () => {
    expect(
      offByDefaultFor({ page: "iterm2", feature: "extensions.osc52-write", version: "3.7.10", os: "macos" }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "iTerm2’s documentation",
      setting: 'Settings > General > Selection > "Applications in terminal may access clipboard" = on',
      url: "https://iterm2.com/documentation-preferences-general.html",
      readOn: "2026-12-25",
      tried: NOT_TESTED,
    })
    const entry = OFF_BY_DEFAULT.find((one) => one.page === "iterm2" && one.feature === "extensions.osc52-write")!
    expect(entry.quote).toContain("clipboard access will be granted via escape code")
    expect(entry.quote).toContain("set the contents of the system pasteboard")
  })

  // D10 (@cpo/term, repairs-1225-2 part D, 25 Dec): the group card on iTerm2's page asks the same question the write card
  // does — does the program let a running app reach the clipboard at all — so it names the same setting. A group that has
  // an entry of its own (tmux's) keeps its own words.
  it("names the same setting on iTerm2's OSC 52 group card, and keeps tmux's own", () => {
    expect(
      offByDefaultFor({ page: "iterm2", feature: "extensions.osc52-clipboard", version: "3.7.10", os: "macos" }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "iTerm2’s documentation",
      setting: 'Settings > General > Selection > "Applications in terminal may access clipboard" = on',
      url: "https://iterm2.com/documentation-preferences-general.html",
      readOn: "2026-12-25",
      tried: NOT_TESTED,
    })
    expect(
      offByDefaultFor({ page: "tmux", feature: "extensions.osc52-clipboard", version: "3.8a", os: "linux" }),
    ).toMatchObject({
      whoNamesIt: expect.stringMatching(/^tmux’s /),
      setting: "set -s set-clipboard on, and set -s get-clipboard request for reading",
    })
  })

  it("says nothing for a feature its program's documentation does not name", () => {
    expect(
      offByDefaultFor({ page: "kitty", feature: "editing.decrqcra", version: "0.51.1", os: "linux" }),
    ).toBeUndefined()
    expect(
      offByDefaultFor({ page: "app-wezterm", feature: "editing.decrqcra", version: undefined, os: "linux" }),
    ).toBeUndefined()
  })

  it("carries the sentence the documentation prints, and the day it was read, for every entry", () => {
    expect(OFF_BY_DEFAULT.length).toBe(89)
    expect(new Set(OFF_BY_DEFAULT.map((one) => one.page)).size).toBe(17)
    expect(
      offByDefaultFor({
        page: "warp",
        feature: "extensions.osc52-read",
        version: "v0.2026.12.09.08.19.stable_01",
        os: "macos",
      }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "Warp’s documentation",
      setting: 'osc52_clipboard_access = "read_write" (settings.toml, [terminal] section)',
      url: "https://docs.warp.dev/terminal/settings/all-settings/",
      readOn: "2027-01-02",
      tried: NOT_TESTED,
    })
    expect(
      offByDefaultFor({
        page: "screen",
        feature: "modes.reverse-video",
        version: "5.0.3",
        os: "linux",
      }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "GNU Screen’s documentation",
      setting: "termcapinfo * 'VR=\\E[?5h:VN=\\E[?5l'",
      url: "https://git.savannah.gnu.org/cgit/screen.git/tree/src/etc/screenrc?h=v.5.0.3",
      readOn: "2027-01-02",
      tried: NOT_TESTED,
    })
    expect(
      offByDefaultFor({
        page: "screen",
        feature: "modes.deccolm",
        version: "5.0.3",
        os: "linux",
      }),
    ).toEqual({
      note: "off by default",
      whoNamesIt: "GNU Screen’s documentation",
      setting: "termcapinfo * Z0=\\E[?3h:Z1=\\E[?3l",
      url: "https://git.savannah.gnu.org/cgit/screen.git/tree/src/doc/screen.1?h=v.5.0.3",
      readOn: "2027-01-02",
      tried: `The terminal around Screen has to switch to 132 columns too. ${NOT_TESTED}`,
    })
    expect(
      offByDefaultFor({
        page: "cursor",
        feature: "extensions.kitty-graphics.transmit",
        version: "3.35.4",
        os: "macos",
      }),
    ).toMatchObject({
      note: "off by default",
      setting: "terminal.integrated.enableImages = true",
    })
    expect(
      offByDefaultFor({
        page: "iterm2",
        feature: "sgr.blink",
        version: "3.7.10",
        os: "macos",
      }),
    ).toMatchObject({
      note: "off by default",
      whoNamesIt: "iTerm2’s source code",
      setting: 'Settings > Profiles > Text > "Allow blinking text" = on',
    })
    for (const entry of OFF_BY_DEFAULT) {
      expect(entry.quote.trim().length, `${entry.page} ${entry.feature}`).toBeGreaterThan(0)
      expect(entry.url, `${entry.page} ${entry.feature}`).toMatch(/^https:\/\//u)
      expect(entry.versions.length, `${entry.page} ${entry.feature}`).toBeGreaterThan(0)
      expect(entry.readOn, `${entry.page} ${entry.feature}: a claim with no age cannot be weighed`).toMatch(
        /^\d{4}-\d{2}-\d{2}$/u,
      )
      for (const one of entry.versions) {
        expect(
          platforms.has(one.os),
          `${entry.page} ${entry.feature}: ${JSON.stringify(one.os)} is not a system the site has`,
        ).toBe(true)
        expect(
          one.version,
          `${entry.page} ${entry.feature}: ${JSON.stringify(one.version)} is not one version`,
        ).not.toMatch(/[(),]/u)
      }
    }
  })

  // #48916: xterm.js's page address (xterm-js) isn't its name in the data (xtermjs), and the page asked with its address.
  it("a library's page asks by the name the data uses", () => {
    const run = { subject: { version: "6.0.0", os: "linux" } }
    const red = { status: "unsupported", origin: { runId: "r" } }
    expect(offByDefaultOf("device.xtwinops-18", { page: "xtermjs", sources: { r: run } }, red)).toMatchObject({
      setting: "windowOptions: { getWinSizeChars: true }",
    })
  })

  it("answers for every version and system it names", () => {
    for (const entry of OFF_BY_DEFAULT) {
      for (const one of entry.versions) {
        expect(
          offByDefaultFor({ page: entry.page, feature: entry.feature, version: one.version, os: one.os }),
          `${entry.page} ${entry.feature}: its own ${one.version} (${one.os}) answers nothing`,
        ).toMatchObject({ setting: entry.setting, readOn: entry.readOn })
      }
    }
  })

  it("the build stops at a row that doesn't fit the site's data", () => {
    const entry = OFF_BY_DEFAULT.find((one) => one.page === "alacritty" || one.page === "xterm")!
    const { version, os } = entry.versions[0]!
    const site = (
      change: { page?: string; said?: string; label?: string; feature?: string; os?: string; named?: boolean } = {},
    ) => {
      const page = change.page ?? entry.page
      return {
        features: [{ id: change.feature ?? entry.feature }],
        backends: [{ name: page }],
        meta: { [page]: { label: change.label ?? entry.program } },
        selectedByBackend: {
          [page]: {
            selected: {
              page: change.said ?? page,
              sources: {
                run: {
                  subject: { version, os: change.os ?? os! },
                  ...(change.named ? { nonDefaultSetting: { features: [entry.feature] } } : {}),
                },
              },
              featureResults: { [entry.feature]: { origin: { runId: "run" } } },
            },
          },
        },
      }
    }
    expect(offByDefaultProblems(site(), [entry])).toEqual([])
    expect(offByDefaultProblems(site({ page: "gone" }), [entry])).toEqual([`${entry.page}: the site has no such page`])
    expect(offByDefaultProblems(site({ label: "Other" }), [entry])[0]).toContain('the site calls it "Other"')
    // Without its page a terminal's red results name no setting anywhere, and nobody would notice.
    expect(offByDefaultProblems(site({ said: "other" }), [entry])[0]).toContain("its results say they belong to")
    expect(offByDefaultProblems(site({ feature: "gone" }), [entry])).toEqual([
      `${entry.feature}: the site has no such feature`,
    ])
    expect(offByDefaultProblems(site({ named: true }), [entry])[0]).toContain("belongs out of the list")
    // Another system's run with the setting on says nothing about this card (#45920 E10).
    expect(offByDefaultProblems(site({ named: true, os: "other" }), [entry])).toEqual([])
    // The build asks it while it holds the site's data, and stops on any answer.
    const build = read("scripts/generate-analysis.ts")
    expect(build).toMatch(/offByDefaultProblems\(client\)\s+if \(offByDefault\.length > 0\)\s+throw/u)
  })

  // #45888 (@cto 48e073eb): tmux reaches CSI u only with extended-keys on and its format set to csi-u, both off by
  // default; a red csi-u card names both settings.
  it("names tmux's two CSI u settings at the measured version", () => {
    expect(offByDefaultFor({ page: "tmux", feature: "input.csi-u", version: "3.8a", os: "linux" })).toMatchObject({
      whoNamesIt: expect.stringMatching(/^tmux’s /),
      setting: "set -s extended-keys on, and set -s extended-keys-format csi-u",
      readOn: "2026-12-27",
    })
  })

  // The site build checks the names against its data, four minutes in: "gnu-screen", Screen's address, stopped it there.
  it("names each page as the site's data does, never by its address (#34529)", () => {
    const read = (name: string) =>
      JSON.parse(readFileSync(join(import.meta.dirname, "../content", name), "utf8")) as object
    const named = new Set([...Object.keys(read("terminals.json")), ...Object.keys(read("frameworks.json")), "vs-code"])
    const pages = new Set(OFF_BY_DEFAULT.map((one) => one.page))
    expect([...pages].filter((page) => !named.has(page.replace(/^app-/, "")))).toEqual([])
  })

  it("leaves GNU Screen's rows to our own run with its two settings on", () => {
    expect(ALTSCREEN_TRUECOLOR_ON.config).toHaveProperty("screen")
    const answered = new Set<string>(ALTSCREEN_TRUECOLOR_ON.featureIds)
    expect(OFF_BY_DEFAULT.filter((one) => one.page === "screen" && answered.has(one.feature))).toEqual([])
  })
})

describe("what our own run with the setting on showed (#48916)", () => {
  const tried = (page: string, feature: string, version: string) =>
    offByDefaultFor({ page, feature, version, os: "linux" })?.tried

  it("names the run in which a library's feature worked with the setting on", () => {
    expect(tried("xtermjs", "device.xtwinops-22", "6.0.0")).toBe(
      "With that setting it worked in our run of December 25, 2026.",
    )
    expect(tried("alacritty", "extensions.osc52-clipboard", "0.26.0")).toContain("December 25, 2026")
  })

  it("doesn't call an app's setting untested where our run with it on showed the effect (#34529)", () => {
    const worked = "With that setting it worked in our run of December 31, 2026."
    const onMac = (page: string, feature: string, version: string) =>
      offByDefaultFor({ page, feature, version, os: "macos" })?.tried
    for (const [page, version] of [
      ["vs-code", "1.151.0"],
      ["cursor", "3.35.4"],
      ["iterm2", "3.7.10"],
      ["warp", "v0.2026.12.09.08.19.stable_01"],
    ] as const) {
      expect(onMac(page, "extensions.font-ligatures", version), page).toBe(worked)
    }
    expect(onMac("vs-code", "sgr.blink", "1.151.0")).toBe(worked)
    expect(onMac("cursor", "sgr.blink", "3.35.4")).toBe(worked)
  })

  it("claims neither a result nor an untested setting where that run gave none", () => {
    expect(tried("alacritty", "extensions.kitty-keyboard", "0.26.0")).toBe("We have no result with that setting.")
  })

  it("still says an app's setting wasn't tested", () => {
    expect(tried("tmux", "input.csi-u", "3.8a")).toBe(NOT_TESTED)
  })

  it("names the add-on xterm.js needs before its emoji setting does anything", () => {
    const entry = offByDefaultFor({ page: "xtermjs", feature: "text.wide.emoji", version: "6.0.0", os: "linux" })
    expect(entry?.setting).toContain("@xterm/addon-unicode11")
  })
})

describe("the card draws the sentence (#45920 item 5)", () => {
  const card = read("docs/.vitepress/theme/ResultEvidenceCell.vue")
  const page = read("docs/terminals/[id].md")

  it("says the three parts in Design's words, with the documentation as the link", () => {
    expect(card).toContain("{{ capitalizeFirst(offByDefault.note) }}. {{ offByDefault.whoNamesIt }} names the setting:")
    expect(["macOS uses it", "tmux passes it on", "iTerm2 asks", "off by default"].map(capitalizeFirst)).toEqual([
      "macOS uses it",
      "tmux passes it on",
      "iTerm2 asks",
      "Off by default",
    ])
    // The link opens Microsoft's source, so the card doesn't call it Grok Build's (@dev/37, Dec 28).
    expect(
      offByDefaultFor({ page: "cursor", feature: "extensions.sixel", version: "3.35.4", os: "macos" })?.whoNamesIt,
    ).toBe("The source code of VS Code 1.150.0, which Grok Build (formerly Cursor) is built on,")
    expect(card).toContain(':href="offByDefault.url"')
    // vterm.js's Kitty graphics switch only announces images; the card says what the app must do before the setting.
    expect(
      offByDefaultFor({ page: "vterm", feature: "extensions.kitty-graphics", version: "0.17.1", os: "linux" }),
    ).toMatchObject({
      tried:
        "Your app must draw the images or pass them on; the setting only tells programs that it does. We have no result with that setting.",
    })
    expect(card).toMatch(/\{\{\s*offByDefault\.setting\s*\}\}/)
    expect(card).toContain("{{ offByDefault.tried }}")
  })

  it("carries the day the quote was read, on the link that opens it", () => {
    expect(card).toContain("Read on ${offByDefault.readOn}")
  })

  // @failure each page handed the setting over; the tables, the bars and the app comparisons forgot to, so 30 cards said a
  // plain Unsupported for what xterm, iTerm2 and VS Code have behind a setting (page reviews of Dec 28, #45888).
  it("looks the setting up itself, so no page can forget to hand it over", () => {
    expect(card).toContain("offByDefaultOf(props.featureId, contextOf(props.version), props.cell)")
    for (const file of [
      "docs/[category]/[id].md",
      "docs/compare/[id].md",
      "docs/terminals/[id].md",
      "docs/.vitepress/theme/ResultEvidenceCell.vue",
    ])
      expect(read(file), file).not.toContain("off-by-default=")
  })

  it("a comparison's lists of differences say it too", () => {
    expect(read("docs/compare/[id].md").split("noteOf(").length, "asked by both kinds of list").toBe(4)
    expect(read("docs/.vitepress/theme/AppComparison.vue")).toContain("note: sideNotes(row)")
  })

  // Screen's stored runs: truecolor worked with the setting on, the scrollback row stayed red (49785651, Dec 24).
  it("says what our own run with the setting on showed, on every surface that has only words", () => {
    const at = (noted: string, qualifier: string) => {
      const result = {
        status: "unsupported",
        origin: { runId: "r", resultId: "x" },
        supplement: { filled: false, noted, qualifier, declaredDefault: "by default: altscreen off and truecolor off" },
      }
      const version = {
        page: "screen",
        sources: { r: { subject: { version: "5.0.3", os: "linux" } } },
        featureResults: {},
      }
      return { version, result }
    }
    const say = (id: string, { version, result }: ReturnType<typeof at>) => [
      resultNote(id, version, result),
      describeMatrixCell({ featureId: id, featureName: "F", subjectName: "Screen", version, cell: result } as never)
        .title,
    ]
    const color = "off by default, passed with truecolor on"
    expect(say("extensions.truecolor", at("supported", "with truecolor on"))).toEqual([color, `Unsupported, ${color}`])
    expect(say("scrollback.alt-screen", at("unsupported", "with altscreen on"))[0]).toBeUndefined()
    // Green: WezTerm's Kitty keyboard ran with the setting on; a table's bare ✓ said a plain "Supported".
    const flags = "extensions.kitty-keyboard"
    const nonDefaultSetting = {
      setting: "enable_kitty_keyboard",
      value: "true",
      default: "off" as const,
      features: [flags],
    }
    const wezterm = (status: string) =>
      say(flags, {
        version: {
          page: "app-wezterm",
          sources: { r: { subject: { version: "1", os: "linux", kind: "term" }, nonDefaultSetting } },
          featureResults: {},
        },
        result: { status, origin: { runId: "r", resultId: flags } },
      } as never)
    const on = "with enable_kitty_keyboard = true"
    expect(wezterm("supported")).toEqual([`only ${on}`, `Supported, only ${on}`])
    expect(wezterm("unsupported")).toEqual([`even ${on}`, `Unsupported, even ${on}`])
    for (const file of [
      "docs/.vitepress/theme/matrix-cells.ts",
      "docs/.vitepress/theme/row-facts.ts",
      "docs/.vitepress/theme/AppComparison.vue",
      "docs/compare/[id].md",
      "docs/terminals/[id].md",
      "scripts/generate-analysis.ts",
    ]) {
      expect(read(file), file).toContain("resultNote(")
      expect(read(file), file).not.toMatch(/offByDefaultOf\(|supportNote\(|profileNoteOf\(/)
    }
  })

  it("a table's bare mark says it in its name and on hover", () => {
    const version = {
      page: "xterm",
      sources: { r: { subject: { version: "414", os: "linux" } } },
      featureResults: { "editing.decrqcra": { origin: { runId: "r", resultId: "editing.decrqcra" } } },
    }
    const cell = { status: "unsupported", origin: { runId: "r", resultId: "editing.decrqcra" } }
    const told = (page: string) =>
      describeMatrixCell({
        featureId: "editing.decrqcra",
        featureName: "DECRQCRA",
        subjectName: "xterm",
        version: { ...version, page },
        cell,
      } as never)
    expect(told("xterm")).toMatchObject({
      title: "Unsupported, off by default",
      accessibleName: "DECRQCRA in xterm 414: Unsupported, off by default. Opens how this was tested",
    })
    expect(told("kitty").accessibleName).toBe("DECRQCRA in xterm 414: Unsupported. Opens how this was tested")
  })

  // @failure iTerm2's clipboard write stood as plain Unsupported on the row; only the opened card said it is off by
  // default (page review of Dec 26, #45888).
  describe("the row of a red result says it too, on every page", () => {
    const write = "extensions.osc52-write"
    const run = { subject: { version: "3.7.10", os: "macos" } }
    const red = { status: "unsupported", origin: { runId: "r", resultId: write } }

    it("names the setting for the build and system the result came from", () => {
      expect(offByDefaultOf(write, { page: "iterm2", sources: { r: run } }, red)?.whoNamesIt).toMatch(/^iTerm2’s /)
      const linux = { subject: { version: "0-unstable-2026-12-10", os: "linux" } }
      const checksum = { status: "unsupported", origin: { runId: "r", resultId: "editing.decrqcra" } }
      expect(offByDefaultOf("editing.decrqcra", { page: "app-wezterm", sources: { r: linux } }, checksum)).toBeDefined()
      expect(
        offByDefaultOf(write, { page: "iterm2", sources: { r: { subject: { version: "3.7.9", os: "macos" } } } }, red),
      ).toBeUndefined()
    })

    it("stays quiet on a supported result, and on one that is red with the setting already on", () => {
      expect(
        offByDefaultOf(write, { page: "iterm2", sources: { r: run } }, { ...red, status: "supported" }),
      ).toBeUndefined()
      expect(offByDefaultOf(write, { page: "iterm2", sources: { r: run } }, { ...red, supplement: {} })).toBeUndefined()
      const on = {
        ...run,
        nonDefaultSetting: { setting: "x", value: "true", default: "off" as const, features: [write] },
      }
      expect(offByDefaultOf(write, { page: "iterm2", sources: { r: on } } as never, red)).toBeUndefined()
      // A setting switched on for another feature says nothing about this one.
      const other = { ...run, nonDefaultSetting: { ...on.nonDefaultSetting, features: ["sgr.bold"] } }
      expect(offByDefaultOf(write, { page: "iterm2", sources: { r: other } } as never, red)).toBeDefined()
    })

    it("stands under the row's name on a terminal's page", () => {
      expect(page).toContain("resultNote(featureId, subject, publicResultFor(subject, featureId))")
    })
  })
})
