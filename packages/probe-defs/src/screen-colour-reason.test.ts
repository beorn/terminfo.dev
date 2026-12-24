/**
 * @failure Screen's missing 24-bit color is put down to its truecolor option in a launch that had the option on, or
 *   the reason names a Screen version or our own launch config the run did not have.
 * @level l1
 * @consumer the reason on sgr.fg.truecolor and sgr.bg.truecolor for a GNU Screen run.
 * @testonly none
 */
import { expect, test } from "vitest"
import { colourSiblingSeparation } from "./sgr-colour-capture.ts"
import type { Observation } from "./types.ts"

const frame = (id: string, step: string, cells: string) => ({
  kind: "pixels",
  label: `${id}: ${step}`,
  regionDigest: `sha256:${cells}`,
  regionRectangle: { x: 0, y: 0, width: 80, height: 16 },
})

/** The row painted its color as the default, while its 256-color sibling showed in the same rectangle. */
function reasonUnder(muxConfig: string): string {
  const row = "sgr.fg.truecolor"
  const sibling = "sgr.fg.256"
  const observed = (featureId: string, frames: object[]) =>
    ({ featureId, assertionType: "screenshot", frames }) as unknown as Observation
  const decision = colourSiblingSeparation({
    featureId: row,
    mux: "screen",
    runId: "run",
    observations: [
      observed(row, [
        frame(row, "pre-edit seed", "plain"),
        frame(row, "post-sequence target", "plain"),
        frame(row, "expected frame", "plain"),
        frame(row, "ignored-attribute frame", "plain"),
      ]),
      observed(sibling, [frame(sibling, "pre-edit seed", "plain"), frame(sibling, "post-sequence target", "orange")]),
    ],
    outer: {
      record: {
        id: "kitty",
        version: "0.49.2",
        os: "linux",
        recordPath: "content/probes-apps/kitty.json",
        recordRunId: "outer",
        statuses: { [row]: "supported" },
      },
      outerApp: { id: "kitty", version: "0.49.2", os: "linux" },
    },
    harnessProfile: "fixture",
    muxConfig,
  })
  if (decision?.kind !== "decided") throw new Error(`not decided: ${JSON.stringify(decision)}`)
  expect(decision.test.status).toBe("unsupported")
  return decision.observation.note ?? ""
}

test("Screen's color reason names its truecolor option, and only where the launch did not turn it on", () => {
  const SENTENCE = "GNU Screen sends 24-bit color only with its truecolor option on; it is off by default."
  expect(reasonUnder("screen: defscrollback 1000").endsWith(`. ${SENTENCE}`)).toBe(true)
  // A run that recorded no config can't say the option was on: the sentence is true either way.
  expect(reasonUnder("no mux config declared").endsWith(`. ${SENTENCE}`)).toBe(true)
  for (const config of [
    "screen: defscrollback 1000; truecolor on",
    "screen: defscrollback 1000; altscreen on; truecolor on",
  ]) {
    expect(reasonUnder(config), config).not.toContain("truecolor option")
    expect(reasonUnder(config), config).toMatch(/kitty\.json\.$/)
  }
})
