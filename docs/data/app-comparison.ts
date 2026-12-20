import type { ProbeResult, ProbeSubject } from "@terminfo/probe-defs"
import { MIN_SUMMARY_RESULTS } from "./result-summary"

type Measurement = {
  subject: ProbeSubject
  suiteId: string
  definitionHash: string | undefined
  assertionType: ProbeResult["assertionType"]
  criterionBranch: ProbeResult["criterionBranch"]
}

/** Compare the original app measurements that decided the two published grades. */
export function appComparisonOmission(left: Measurement | undefined, right: Measurement | undefined): string | null {
  if (!left || !right) return "A result lacks a direct measurement"
  const a = left.subject
  const b = right.subject
  if (!a.os || !b.os || !a.osVersion || !b.osVersion || a.os !== b.os || a.osVersion !== b.osVersion) {
    return "Operating system or version differs or is unrecorded"
  }
  if (a.outerTerminal !== b.outerTerminal) return "Outer terminal differs"
  if (a.mux !== b.mux) return "Multiplexer differs"
  if (a.permissions !== b.permissions) return "Permissions differ"
  if (left.suiteId !== right.suiteId && (!left.definitionHash || left.definitionHash !== right.definitionHash)) {
    return "Probe definition differs or is unrecorded"
  }
  if (!left.assertionType || left.assertionType !== right.assertionType) {
    return "Assertion method differs or is unrecorded"
  }
  if (left.criterionBranch !== right.criterionBranch) return "Criterion branch differs"
  return null
}

/** Prefer Linux among systems with enough comparable measurements. */
export function defaultAppComparison<T extends { termAOs: string; termBOs: string; jointConclusive: string }>(
  pairs: readonly T[],
): T | undefined {
  const order = ["linux", "macos", "windows"]
  const ranking = (os: string) => (order.includes(os) ? order.indexOf(os) : order.length)
  const shared = pairs.filter(
    ({ termAOs, termBOs, jointConclusive }) =>
      termAOs !== "Not recorded" && termAOs === termBOs && Number(jointConclusive) >= MIN_SUMMARY_RESULTS,
  )
  return shared.toSorted((a, b) => ranking(a.termAOs) - ranking(b.termAOs) || a.termAOs.localeCompare(b.termAOs))[0]
}
