/**
 * @failure A Termless dependency changes its adapter blobs and the headless collector loses reviewed OSC evidence.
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
  { name: "alacritty", create: createAlacrittyBackend, engineVersion: "0.26.0", rule: "osc-absence" },
  { name: "vt100-rust", create: createVt100RustBackend, engineVersion: "0.16.2", rule: "vt100-rust-d2" },
] as const)("keeps the pinned $name adapter in its reviewed OSC cohort", ({ name, create, engineVersion, rule }) => {
  const backend = create()
  try {
    const runtimeIdentity = {
      kind: "native",
      engineVersion,
      loadedBinary: { sha256: "0".repeat(64) },
      provenance: { sha256: "0".repeat(64) },
      adapterSources: backend.getAdapterSources(),
    } as LibProbeSource["runtimeIdentity"]
    expect(unauditedAdapterSourceDiagnostic(name, runtimeIdentity)).toBeUndefined()
    expect(hasAuditedOscInterfaceAbsence({ backendName: name, runtimeIdentity } as LibProbeSource, rule)).toBe(true)
  } finally {
    backend.destroy()
  }
})
