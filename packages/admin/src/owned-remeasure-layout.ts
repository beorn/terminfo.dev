/** Install the hourly collector's disposable sibling checkouts without rewriting their locks. */
import { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { $ } from "bun"

const terminfo = realpathSync(resolve(import.meta.dirname, "../../.."))
const vendor = dirname(terminfo)
const termless = join(vendor, "termless")
const vterm = join(vendor, "vterm")

function linkDependency(path: string, target: string): void {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`terminfo remeasure: expected Bun's dependency link at ${path}`)
  }
  if (!lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`terminfo remeasure: dependency ${path} has no owned package at ${target}`)
  }
  if (realpathSync(path) === target) return
  const replacement = `${path}.owned`
  symlinkSync(relative(dirname(path), target), replacement, "dir")
  renameSync(replacement, path)
}

function xtermLockEntry(root: string): unknown {
  const path = join(root, "bun.lock")
  const lock = Bun.JSONC.parse(readFileSync(path, "utf8")) as { packages?: Record<string, unknown> }
  const entry = lock.packages?.["@xterm/headless"]
  if (!Array.isArray(entry) || typeof entry[3] !== "string") {
    throw new Error(`terminfo remeasure: ${path} does not lock a registry integrity for @xterm/headless`)
  }
  return entry
}

if (basename(vendor) !== "vendor" || process.cwd() !== terminfo) {
  throw new Error(
    `terminfo remeasure: run the layout builder from its disposable vendor/terminfo checkout: ${terminfo}`,
  )
}
for (const root of [terminfo, termless, vterm]) {
  if (!lstatSync(join(root, ".git"), { throwIfNoEntry: false })) {
    throw new Error(`terminfo remeasure: expected an owned checkout at ${root}`)
  }
}

await $`bun install --frozen-lockfile --linker=isolated`.cwd(terminfo)
await $`bun install --frozen-lockfile --linker=isolated`.cwd(termless)

// Xterm is a registry engine. Read its matching locked package through Terminfo's install so the collector
// cannot mistake untracked files under the Termless checkout for owned engine source.
if (JSON.stringify(xtermLockEntry(termless)) !== JSON.stringify(xtermLockEntry(terminfo))) {
  throw new Error("terminfo remeasure: Termless and Terminfo lock different @xterm/headless releases")
}
const publishedXtermAdapter = realpathSync(join(terminfo, "packages/probes/node_modules/@termless/xtermjs"))
const xterm = dirname(realpathSync(Bun.resolveSync("@xterm/headless/package.json", publishedXtermAdapter)))
if (!xterm.startsWith(`${terminfo}/node_modules/`)) {
  throw new Error(`terminfo remeasure: locked @xterm/headless resolved outside Terminfo node_modules: ${xterm}`)
}
linkDependency(join(termless, "packages/xtermjs/node_modules/@xterm/headless"), xterm)

for (const workspace of [
  terminfo,
  ...readdirSync(join(terminfo, "packages")).map((name) => join(terminfo, "packages", name)),
]) {
  const scope = join(workspace, "node_modules/@termless")
  if (!lstatSync(scope, { throwIfNoEntry: false })?.isDirectory()) continue
  for (const name of readdirSync(scope)) {
    linkDependency(join(scope, name), name === "core" ? termless : join(termless, "packages", name))
  }
}
for (const engine of ["vt100", "vt220", "vterm"]) {
  linkDependency(join(termless, "packages", engine, "node_modules", `${engine}.js`), join(vterm, "packages", engine))
}
linkDependency(join(termless, "packages/ghostty/node_modules/ghostty-web"), join(termless, "vendor/ghostty-web"))
