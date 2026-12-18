/**
 * @failure modes.altscreen-47 reads Unsupported when only alternate-buffer retention differs, because
 *   alternate-buffer contents are implementation-defined.
 * @level l1
 * @consumer modes.altscreen-47 app arm
 * @testonly none
 */
import { expect, test } from "vitest"
import { altScreenDecidingPart, altScreenRetentionNote } from "./modes.ts"
import type { ProbeCallbackResult } from "./types.ts"

const part = (pass: boolean): ProbeCallbackResult => ({ pass })

test("mode 47 decides on the entry-and-restoration round trip, not alternate retention", () => {
  const entry = part(true)
  const retention = part(false)
  expect(altScreenDecidingPart(47, entry, retention)).toBe(entry)
})

test("mode 1047 still lets the retention witness decide", () => {
  const entry = part(true)
  const retention = part(false)
  expect(altScreenDecidingPart(1047, entry, retention)).toBe(retention)
})

test("an unmeasured retention note keeps the witness reason and never says not retained", () => {
  const note = altScreenRetentionNote("inconclusive", "the crop differed")
  expect(note).toContain("the crop differed")
  expect(note).not.toContain("not retained")
  expect(note).toContain("does not decide this row")
})
