/**
 * @failure The collector loses reviewed OSC evidence or applies it to a Termless adapter that still needs an audit.
 * @level l2
 * @consumer The library collector's adapter diagnostic and the OSC interface-absence rule.
 */
import { createAlacrittyBackend } from "@termless/alacritty"
import { createGhosttyNativeBackend } from "@termless/ghostty-native"
import { createVt100RustBackend } from "@termless/vt100-rust"
import { expect, test } from "vitest"
import { hasAuditedOscInterfaceAbsence } from "../probe-defs/src/extensions.ts"
import { unauditedAdapterSourceDiagnostic } from "../probe-defs/src/helpers.ts"
import type { LibProbeSource } from "../probe-defs/src/types.ts"

// The pinned npm packages ship Linux x64 native bindings.
test.runIf(process.platform === "linux" && process.arch === "x64").each([
  {
    name: "alacritty",
    create: createAlacrittyBackend,
    engineVersion: "0.26.0",
    rule: "osc-absence",
    provenance: { sha256: "3a6dbf2b24a552af65596a351104a2b0b5ab39d71bc8eb0586817cf38dbef995" },
  },
  {
    name: "vt100-rust",
    create: createVt100RustBackend,
    engineVersion: "0.18.1",
    rule: "vt100-rust-d2",
    provenance: {
      sha256: "b17c063866c4bb91ad7be9e97843dcfa2e8db5d822b7cf1b1508a5c9e89fca8f",
      sourceCommit: "15500532f4148421548b66c24500624799d01a07",
      lockSha256: "456265508405c99fa14696707aca4e48b7dc2162c86300058a969b967c61713d",
    },
  },
  {
    name: "ghostty-native",
    create: createGhosttyNativeBackend,
    engineVersion: "1.1.0",
    rule: "ghostty-native-d2",
    provenance: {
      sha256: "8260843aaf3be400b0c5d9ed6b6b5ec96322b2dcd4b123db38a01d4ba965c017",
      sourceCommit: "58deb5fb92503433c9da25047f9e7932b0ef1a2c",
      lockSha256: "76d929387472fd90df87c87b452c5fba49b09e8248acb0c4afb4c75e5849d204",
    },
  },
] as const)(
  "uses reviewed OSC evidence only for an audited $name adapter",
  ({ name, create, engineVersion, rule, provenance }) => {
    const backend = create()
    try {
      const runtimeIdentity = {
        kind: "native",
        engineVersion,
        loadedBinary: { sha256: provenance.sha256 },
        provenance,
        adapterSources: backend.getAdapterSources(),
      } as LibProbeSource["runtimeIdentity"]
      expect(unauditedAdapterSourceDiagnostic(name, runtimeIdentity)).toBeUndefined()
      expect(hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity } as LibProbeSource, rule)).toBe(true)
      if (name === "ghostty-native") {
        // Termless 0.15.4 (000ac885) frees the text of a read; engine, lock and the text itself are the same.
        // Termless 332e1b9e adds the start as shipped.
        for (const sha256 of [
          "a73336ab6b1180ba6052f2a50c8c9455f729e0d7c3af37a9b1b1251f667162d9",
          "3950a57f66c12a82283111b9ed780c5b61d62e49ce7c1e44b0018e30ed85466e",
          "84733298acf68f765352d55cc7a47cefbd2605bac520b21943c936ae45cea82f",
        ]) {
          const rebuilt = { ...runtimeIdentity, loadedBinary: { sha256 } } as LibProbeSource["runtimeIdentity"]
          expect(
            hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity: rebuilt } as LibProbeSource, rule),
          ).toBe(true)
        }
      }
      const otherBinary = { ...runtimeIdentity, loadedBinary: { sha256: "f".repeat(64) } }
      const otherSources = { ...runtimeIdentity, adapterSources: [{ path: "src/backend.ts", blobOid: "0".repeat(40) }] }
      for (const changed of [otherBinary, otherSources] as LibProbeSource["runtimeIdentity"][]) {
        expect(
          hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity: changed } as LibProbeSource, rule),
        ).toBe(false)
      }
      if ("lockSha256" in provenance) {
        const differentLock = { ...runtimeIdentity, provenance: { ...provenance, lockSha256: "0".repeat(64) } }
        expect(
          hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity: differentLock } as LibProbeSource, rule),
        ).toBe(false)
      }
    } finally {
      backend.destroy()
    }
  },
)

// A pinned adapter nobody has read here takes answers away without a word: its rows just say "not tested".
test.each(["vt100", "vt220", "vterm", "xtermjs", "libvterm", "ghostty", "wezterm", "kitty"])(
  "knows the files of the pinned %s adapter",
  async (name) => {
    const [, create] = Object.entries(await import(`@termless/${name}`)).find(([key]) =>
      /^create\w+Backend$/.test(key),
    )!
    const adapterSources = (create as typeof createAlacrittyBackend)().getAdapterSources()
    const runtimeIdentity = { kind: "native", loadedBinary: {}, provenance: {}, adapterSources }
    expect(adapterSources.length).toBeGreaterThan(0)
    expect(
      unauditedAdapterSourceDiagnostic(name, runtimeIdentity as unknown as LibProbeSource["runtimeIdentity"]),
    ).toBeUndefined()
  },
)
