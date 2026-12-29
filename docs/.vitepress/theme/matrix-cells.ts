/**
 * Pure SSR/client HTML rendering for delegated matrix cells (#38451).
 *
 * Matrix tables on Home (`docs/index.md`), Baseline (`docs/baseline/[id].md`), and
 * Category/Standard (`docs/[id].md`) render plain `<button>` / `<span>` cells via `v-html`
 * and delegate hover/focus/click to one shared `DelegatedMatrix` host per table instead of
 * hydrating thousands of `ResultEvidenceCell` Vue component instances on page load.
 */
import type { FeatureResultStatus } from "../../../packages/probe-defs/src/types.ts"
import type { AppCellStatus } from "../../data/app-cells.ts"
import { offByDefaultOf } from "../../data/off-by-default.ts"
import { blankResultSentence } from "../../data/result-categories.ts"
import type {
  PublicContextSummary,
  PublicFeatureResult,
  PublicProbeResult,
  PublicRunMetadata,
  PublicVersion,
} from "../../data/public-results.ts"
import { publicResultFor } from "../../data/release-scope.ts"
import { featureAnchorId } from "./bar-layout.ts"
import { displayMeasuredDate, displayVersion } from "./display-version.ts"
import { evidenceStatus, NO_RESULT_STATUS, type EvidenceTone } from "./evidence-status.ts"

export type MatrixCellValue =
  | PublicProbeResult
  | (PublicFeatureResult & {
      joined?: { status: AppCellStatus; from: Array<{ context: string; status: FeatureResultStatus }> }
      derived?: { parent: string; parentRunId: string; reason?: string } | { parts: readonly unknown[] }
    })

export interface MatrixCellInput {
  readonly featureId: string
  readonly featureName: string
  readonly subjectName: string
  readonly version?: PublicRunMetadata | PublicContextSummary
  readonly cell?: MatrixCellValue
}

export interface MatrixCellDescriptor {
  readonly blank: boolean
  readonly tone: EvidenceTone
  readonly icon: string
  readonly title?: string
  readonly accessibleName: string
}

export interface MatrixFeatureRow {
  readonly id: string
  readonly name: string
  readonly category: string
  readonly slug: string
  readonly tooltip?: string
}

export interface MatrixBackendColumn {
  readonly name: string
  readonly label: string
  /** The terminal's address segment, marking the column a bar came from (#45920). */
  readonly slug?: string
}

export interface MatrixCategoryGroup {
  readonly id: string
  readonly label: string
  readonly features: readonly MatrixFeatureRow[]
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function resolveSourceRun(
  version: PublicRunMetadata | PublicContextSummary | undefined,
  featureId: string,
): PublicRunMetadata | undefined {
  if (!version) return undefined
  if (!("featureResults" in version)) return version
  const cell = version.featureResults[featureId]
  if (!cell) return undefined
  const source = version.sources[cell.origin.runId]
  if (!source) throw new Error(`Context feature ${featureId} lacks source ${cell.origin.runId}`)
  return source
}

export function describeMatrixCell(input: MatrixCellInput): MatrixCellDescriptor {
  const sourceRun = resolveSourceRun(input.version, input.featureId)
  const cell = input.cell
  // #38772: only a cell read from a refused parent wears "Unsupported, derived"; one graded from parts wears its status.
  const derived = Boolean(cell && "derived" in cell && cell.derived && "parent" in cell.derived)
  const joined = cell && "joined" in cell ? cell.joined : undefined
  const currentStatus = cell && "status" in cell ? cell.status : undefined
  const status = evidenceStatus(input.featureId, joined?.status ?? currentStatus, derived)
  const blank = status === NO_RESULT_STATUS
  const blankWords = blank ? blankResultSentence(input.version, input.featureId) : undefined
  const versionSuffix = sourceRun ? ` ${displayVersion(sourceRun.subject.version)}` : ""
  const actionLabel = cell ? "Opens how this was tested" : "No evidence in current selection"
  // #45070 (@cto d54497f6): a cell carried over a typed host refusal never claims the newer context measured it.
  const refused = cell && "refusedAttempt" in cell ? cell.refusedAttempt : undefined
  const carriedSuffix = refused?.hostGap
    ? `, last measured on${versionSuffix}${sourceRun?.measuredAt ? `, ${displayMeasuredDate(sourceRun.measuredAt)}` : ""}`
    : ""
  // The mark alone says No; with a setting it's a Yes (page review of Dec 28, twelve such cells on two pages).
  const context = input.version && "featureResults" in input.version ? input.version : undefined
  const setting = cell && "status" in cell ? offByDefaultOf(input.featureId, context, cell) : undefined
  const words = setting ? `${status.text}, ${setting.note}` : status.text
  const accessibleName = `${input.featureName} in ${input.subjectName}${versionSuffix}: ${
    blank ? (blankWords ?? `${NO_RESULT_STATUS.title}.`) : `${words}${carriedSuffix}. ${actionLabel}`
  }`

  return {
    blank,
    tone: status.tone,
    icon: status.icon,
    ...(carriedSuffix
      ? { title: `${status.text}${carriedSuffix}` }
      : blankWords
        ? { title: blankWords }
        : setting
          ? { title: words }
          : status.title
            ? { title: status.title }
            : {}),
    accessibleName,
  }
}

export function renderMatrixCellHtml(input: MatrixCellInput & { readonly backendName: string }): string {
  const desc = describeMatrixCell(input)
  if (desc.blank) {
    const title = escapeHtml(desc.title ?? NO_RESULT_STATUS.title ?? "No result yet")
    return `<span class="result-evidence__blank" role="img" title="${title}" aria-label="${escapeHtml(desc.accessibleName)}">${escapeHtml(desc.icon)}</span>`
  }
  return `<button type="button" class="result-evidence__trigger result-evidence__trigger--${desc.tone}" aria-label="${escapeHtml(desc.accessibleName)}" aria-expanded="false" data-mc-f="${escapeHtml(input.featureId)}" data-mc-b="${escapeHtml(input.backendName)}">${escapeHtml(desc.icon)}</button>`
}

interface MatrixRenderOptions {
  readonly backends: readonly MatrixBackendColumn[]
  readonly selectionFor: (backendName: string) => PublicVersion | PublicContextSummary | undefined
  readonly includeAnchors?: boolean
  readonly tooltipAttr?: "title" | "data-tooltip"
  readonly linkClass?: string
  /** The terminal a bar came from: its column is marked, so the page can show where the click started (#45920). */
  readonly fromTerm?: string
}

function renderFeatureRowHtml(feature: MatrixFeatureRow, opts: MatrixRenderOptions): string {
  const rowIdAttr = opts.includeAnchors ? ` id="${escapeHtml(featureAnchorId(feature.id))}"` : ""
  const tipAttrName = opts.tooltipAttr ?? "title"
  const tipAttr = feature.tooltip ? ` ${tipAttrName}="${escapeHtml(feature.tooltip)}"` : ""
  const linkClassAttr = opts.linkClass ? ` class="${escapeHtml(opts.linkClass)}"` : ""
  const href = `/${encodeURI(feature.category)}/${encodeURI(feature.slug)}`

  const cells: string[] = []
  for (const backend of opts.backends) {
    const version = opts.selectionFor(backend.name)
    const cell = publicResultFor(version, feature.id) as MatrixCellValue | undefined
    cells.push(
      `<td${opts.fromTerm !== undefined && backend.slug === opts.fromTerm ? ' class="from-term"' : ""}>${renderMatrixCellHtml(
        {
          featureId: feature.id,
          featureName: feature.name,
          backendName: backend.name,
          subjectName: backend.label,
          version,
          cell,
        },
      )}</td>`,
    )
  }

  return `<tr${rowIdAttr}><td class="feature-name"${tipAttr}><a${linkClassAttr} href="${escapeHtml(href)}">${escapeHtml(feature.name)}</a></td>${cells.join("")}</tr>`
}

export function renderFlatMatrixBodyHtml(
  input: MatrixRenderOptions & { readonly features: readonly MatrixFeatureRow[] },
): string {
  return input.features.map((feature) => renderFeatureRowHtml(feature, input)).join("")
}

export function renderGroupedMatrixBodyHtml(
  input: MatrixRenderOptions & { readonly groups: readonly MatrixCategoryGroup[] },
): string {
  const colSpan = input.backends.length + 1
  const linkClassAttr = input.linkClass ? ` class="${escapeHtml(input.linkClass)}"` : ""
  const parts: string[] = []
  for (const group of input.groups) {
    parts.push(
      `<tr class="category-row"><td colspan="${colSpan}" class="category-header"><a${linkClassAttr} href="/${escapeHtml(encodeURI(group.id))}">${escapeHtml(group.label)}</a></td></tr>`,
    )
    for (const feature of group.features) {
      parts.push(renderFeatureRowHtml(feature, input))
    }
  }
  return parts.join("")
}
