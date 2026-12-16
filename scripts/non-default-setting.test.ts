/**
 * @failure A Supported row reached only by turning on an off-by-default setting reads as plain Supported, or the
 *   qualifier lands on a row the setting does not affect.
 * @level l1
 * @consumer ResultEvidenceCell short label and rowFacts popover note (#44175, @cto f8672cfd, bad6bc50)
 * @reach pure wording helper and the rowFacts describer over a selected context
 * @testonly none
 */
import { describe, expect, it } from "vitest"
import { nonDefaultSettingQualifier, qualifiedStatusLabel, rowSettingQualifier } from "../docs/data/non-default-setting.ts"
import { rowFacts } from "../docs/.vitepress/theme/row-facts.ts"

const setting = {
  setting: "enable_kitty_keyboard",
  value: "true",
  default: "off" as const,
  features: ["extensions.kitty-keyboard", "input.csi-u"],
  launchEvidence: "return { enable_kitty_keyboard = true }\n",
}

describe("non-default setting wording", () => {
  it("qualifies a listed feature with the setting and its value", () => {
    expect(nonDefaultSettingQualifier(setting, "input.csi-u")).toBe("off by default (enable_kitty_keyboard = true)")
    expect(qualifiedStatusLabel("Supported", "supported", nonDefaultSettingQualifier(setting, "input.csi-u"))).toBe(
      "Supported · off by default (enable_kitty_keyboard = true)",
    )
  })

  it("says asks first for a prompt default", () => {
    expect(nonDefaultSettingQualifier({ ...setting, default: "asks-first" }, "input.csi-u")).toBe(
      "asks first (enable_kitty_keyboard)",
    )
  })

  it("leaves an unlisted feature, a run without the field and a non-Supported row plain", () => {
    expect(nonDefaultSettingQualifier(setting, "sgr.bold")).toBeUndefined()
    expect(nonDefaultSettingQualifier(undefined, "input.csi-u")).toBeUndefined()
    expect(qualifiedStatusLabel("Unsupported", "unsupported", "off by default (x = y)")).toBe("Unsupported")
  })

  it("carries a per-row qualifier the probe wrote on a supported result (#45557)", () => {
    // The stored reason is exactly today's wording, spelled out here on purpose: if the probe's wording changes,
    // this test fails until the shared helper also knows the old text, so a stored run cannot lose its qualifier.
    const row = { status: "supported", reason: "off by default (CSI ? 2027 h)" }
    expect(rowSettingQualifier(row)).toBe("off by default (CSI ? 2027 h)")
    expect(qualifiedStatusLabel("Supported", "supported", rowSettingQualifier(row))).toBe(
      "Supported · off by default (CSI ? 2027 h)",
    )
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
    expect(describe_("input.csi-u", "supported").note).toBe("off by default (enable_kitty_keyboard = true)")
  })

  it("keeps every other Supported row quiet, as before", () => {
    expect(describe_("sgr.bold", "supported").note).toBeUndefined()
  })
})
