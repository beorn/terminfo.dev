/**
 * @failure The collector loses reviewed OSC evidence or applies it to a Termless adapter that still needs an audit.
 * @level l2
 * @consumer The library collector's adapter diagnostic and the OSC interface-absence rule.
 */
import { createAlacrittyBackend } from "@termless/alacritty"
import { createVt100RustBackend } from "@termless/vt100-rust"
import { expect, test } from "vitest"
import { hasAuditedOscInterfaceAbsence } from "../probe-defs/src/extensions.ts"
import { unauditedAdapterSourceDiagnostic } from "../probe-defs/src/helpers.ts"
import type { LibProbeSource } from "../probe-defs/src/types.ts"

// The pinned npm packages ship Linux x64 native bindings.
test.runIf(process.platform === "linux" && process.arch === "x64").each([
  { name: "alacritty", create: createAlacrittyBackend, engineVersion: "0.26.0", rule: "osc-absence", audited: true },
  {
    name: "vt100-rust",
    create: createVt100RustBackend,
    engineVersion: "0.18.1",
    rule: "vt100-rust-d2",
    audited: false,
  },
] as const)(
  "uses reviewed OSC evidence only for an audited $name adapter",
  ({ name, create, engineVersion, rule, audited }) => {
    const backend = create()
    try {
      const runtimeIdentity = {
        kind: "native",
        engineVersion,
        loadedBinary: { sha256: "0".repeat(64) },
        provenance: { sha256: "0".repeat(64) },
        adapterSources: backend.getAdapterSources(),
      } as LibProbeSource["runtimeIdentity"]
      const diagnostic = unauditedAdapterSourceDiagnostic(name, runtimeIdentity)
      if (audited) expect(diagnostic).toBeUndefined()
      else expect(diagnostic).toMatch(/^\[unaudited-adapter-sources\] vt100-rust:/)
      expect(hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity } as LibProbeSource, rule)).toBe(
        audited,
      )
    } finally {
      backend.destroy()
    }
  },
)
