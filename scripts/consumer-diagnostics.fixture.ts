/** Release selection intentionally reports changed probes, held decisions and reviewed exclusions. */
export function isExpectedSelectionDiagnostic(line: string): boolean {
  return (
    /^placed \S+ \S+ (?:harness \S+|unmeasured \((?:no-input-route|capture-bound)\)) because the probe changed$/.test(
      line,
    ) ||
    /^kept \S+ \S+ \S+ refused \S+ from \S+ streak \d+( needs its own issue)?$/.test(line) ||
    /^declared untestable by review: \S+ \(row \S+\)$/.test(line) ||
    /^superseded \S+ \S+: \S+ under suite [0-9a-f]{12} no longer publishes; the criterion changed and run [0-9a-f]{8} did not decide it$/.test(
      line,
    )
  )
}
