/**
 * The collecting host's folder layout, and the rewrite that keeps it out of committed run files.
 *
 * A captured run is committed to `content/`, so a recorded path that names the estate root (`/hh`) or a
 * person's home (any account but the shared `runner`) publishes that host's layout (#30568). The
 * collector rewrites those shapes to a home-relative (`~`) or estate-relative (`.`) form before the
 * record is stored or hashed, and every parser that admits a retained path accepts that form (#44970).
 */

/** One occurrence: the estate root `/hh`, or a non-runner account's home folder. */
export const HOST_PATH = /(?<![\w.~-])\/(?:hh(?=[/"'\s\\]|$)|(?:home|Users)\/(?!runner(?=[/"'\s\\]|$))[^/"'\s\\]+)/gu

/** Rewrite one string's host paths to their home-relative (`~`) or estate-relative (`.`) form. */
export function relativizeHostPath(value: string): string {
  return value.replace(HOST_PATH, (match) => (match.startsWith("/hh") ? "." : "~"))
}

/**
 * A path a retained receipt may carry: absolute, or the home-relative/estate-relative form the collector
 * writes (`~/…`, `.`) once it has relativized a person's home or the estate root. A path that climbs
 * (`../…`) or embeds NUL is still refused; only the two rewritten shapes join the absolute one.
 */
export function isRetainedPath(value: string): boolean {
  return (
    !value.includes("\0") &&
    (value.startsWith("/") || value === "~" || value.startsWith("~/") || value === "." || value.startsWith("./"))
  )
}

/**
 * Rewrite host paths in every string reachable from `value`, in place, calling `onPath` once per rewrite.
 * Arrays and plain objects are walked; every other value is left untouched.
 */
export function relativizeHostPathsInPlace(value: unknown, onPath?: (from: string, to: string) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) relativizeHostPathsInPlace(entry, onPath)
    return
  }
  if (value === null || typeof value !== "object") return
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      // Count one call per occurrence, not per changed string: a reason can name two host paths.
      const replaced = entry.replace(HOST_PATH, (match) => {
        onPath?.(match, match.startsWith("/hh") ? "." : "~")
        return match.startsWith("/hh") ? "." : "~"
      })
      if (replaced !== entry) {
        ;(value as Record<string, unknown>)[key] = replaced
      }
    } else {
      relativizeHostPathsInPlace(entry, onPath)
    }
  }
}
