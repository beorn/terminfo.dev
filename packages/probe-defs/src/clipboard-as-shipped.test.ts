// @failure A library that ships with clipboard reads off keeps an open row, or its silence counts without a control (#48916).
// @level l1
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource } from "./types.ts"

// Answers as alacritty_terminal 0.26.0 gave them in the run of 2026-12-27 (Termless 3dcc6dce, asShipped).
function alacritty(change: { stores?: boolean; da1?: string; control?: string } = {}): LibProbeSource {
  const writes: { selector: string; text: string; payload: string }[] = []
  return {
    backendName: "alacritty",
    runtimeIdentity: { kind: "native" },
    randomUUID: () => "2d0ab400-f163-484a-9d22-3da22d9fe414",
    feed(sequence: string) {
      const payload = /^\x1b\]52;c;([^\x07]+)\x07$/.exec(sequence)?.[1]
      if (payload !== undefined && change.stores !== false) {
        writes.push({ selector: "c", text: atob(payload), payload })
      }
    },
    feedCapture: (sequence: string) => (sequence === "\x1b[c" ? (change.da1 ?? "\x1b[?6c") : ""),
    getClipboardState: () => ({ control: [change.control ?? "osc52=OnlyCopy"], writes }),
  } as unknown as LibProbeSource
}

const read = (id: string, ctx: LibProbeSource) => ALL_PROBES.find((probe) => probe.id === id)!.lib!(ctx)

test.each(["extensions.osc52-read", "extensions.osc52-clipboard"])("%s: a read that ships off is a no", (id) => {
  const result = read(id, alacritty())
  expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  expect(result.observation?.note).toContain("osc52=OnlyCopy")
  expect(result.assertions).toMatchObject([{ kind: "negative" }])
  expect(JSON.parse(result.response!)).toMatchObject({ stored: true, da1: "\x1b[?6c" })
})

test.each([
  ["the text wasn't stored", { stores: false }],
  ["DA1 stayed silent too", { da1: "" }],
  ["the engine reports no such setting", { control: "osc52=Disabled" }],
])("without its control the row stays open: %s", (_name, change) => {
  const result = read("extensions.osc52-read", alacritty(change))
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.notTested).toBeDefined()
})
