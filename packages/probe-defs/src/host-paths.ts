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
 * writes (`~/…`, `.`) once it has relativized a person's home or the estate root. Any `..` segment climbs
 * (not just a leading one) and so does NUL; only the absolute and rewritten shapes are admitted.
 */
export function isRetainedPath(value: string): boolean {
  if (value.includes("\0") || value.split("/").includes("..")) return false
  return value.startsWith("/") || value === "~" || value.startsWith("~/") || value === "." || value.startsWith("./")
}

/**
 * Rewrite host paths in every string reachable from `value`, in place, calling `onPath` once per rewrite.
 * Arrays, array elements and plain objects are walked, so an argv or a string list is covered too.
 */
export function relativizeHostPathsInPlace(value: unknown, onPath?: (from: string, to: string) => void): void {
  const rewrite = (entry: string): string =>
    entry.replace(HOST_PATH, (match) => {
      // One call per occurrence, not per changed string: a reason can name two host paths.
      onPath?.(match, match.startsWith("/hh") ? "." : "~")
      return match.startsWith("/hh") ? "." : "~"
    })
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      if (typeof entry === "string") {
        const replaced = rewrite(entry)
        if (replaced !== entry) value[index] = replaced
      } else {
        relativizeHostPathsInPlace(entry, onPath)
      }
    }
    return
  }
  if (value === null || typeof value !== "object") return
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      const replaced = rewrite(entry)
      if (replaced !== entry) {
        ;(value as Record<string, unknown>)[key] = replaced
      }
    } else {
      relativizeHostPathsInPlace(entry, onPath)
    }
  }
}
