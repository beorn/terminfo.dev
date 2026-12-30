/**
 * @failure A sentence picked by library name alone names the version it was written for, and the card of the next
 *   version repeats it (#34529: Kitty 0.51.1 was called 0.49.2 on four cards, vt100 0.18.1 was called 0.16.2 on two).
 * @level l1
 * @consumer Every library card whose result carries a written reason.
 * @testonly none
 */
import { expect, test } from "vitest"
import { ADAPTER_SOURCE_AUDITS } from "./helpers.ts"
import { ALL_PROBES } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { LibProbeSource } from "./types.ts"

const sources = (audit: Readonly<Record<string, string>>) =>
  Object.entries(audit).map(([path, blobOid]) => ({ path, blobOid }))

/** A version nobody has read yet, so only the sentences that go by the library's name can answer. */
const NEXT = "99.0.0"
const next = (kind: "js" | "native") => ({ kind, engineVersion: NEXT, adapterSources: [] })

const LIBRARIES: readonly (readonly [name: string, version: string, identity: object])[] = [
  ...["xterm", "ghostty", "libvterm", "vt100", "vt220", "vterm"].map((name) => [name, NEXT, next("js")] as const),
  ...["alacritty", "ghostty-native", "kitty", "vt100-rust", "wezterm"].map(
    (name) => [name, NEXT, next("native")] as const,
  ),
  // Its sentences for OSC 3008 and prompt clicks wait for a version somebody has read; this is the newest one.
  [
    "kitty",
    "0.51.1",
    {
      kind: "native",
      engineVersion: "0.51.1",
      provenance: { sourceCommit: "1dadc7931b7ccfa1b05d2fbe044e1c094e766862" },
      loadedBinary: { sha256: "8fc6912dda2982021a4ab0281b4404dbd51534e546b0bab00cb4c0d2f3b1501a" },
      adapterSources: sources(ADAPTER_SOURCE_AUDITS.kitty0152),
    },
  ],
]

test.each(LIBRARIES)("%s %s: no result names another version", (backendName, version, identity) => {
  const wrong: string[] = []
  let read = 0
  for (const { id, lib } of ALL_PROBES) {
    if (!lib) continue
    const source = { ...inertLibProbeSource(), backendName, runtimeIdentity: identity } as unknown as LibProbeSource
    let result: ReturnType<typeof lib>
    try {
      result = lib(source)
    } catch {
      continue // It needs more of a library than this one has, and wrote no sentence.
    }
    const texts = [
      result.note,
      result.notTested?.noObservable,
      result.observation?.note,
      ...(result.tests ?? []).map((entry) => entry.reason),
    ].filter((text) => text !== undefined)
    if (texts.length > 0) read++
    for (const text of new Set(texts)) {
      for (const [named] of text.matchAll(/\d+\.\d+\.\d+/gu)) if (named !== version) wrong.push(`${id}: ${text}`)
    }
  }
  expect(wrong).toEqual([])
  expect(read).toBeGreaterThan(200)
})
