/** Canonical CLI feature matrix, rendered through the existing Silvery text layout. */

import React from "react"
import { Box, Text, renderString } from "silvery"
import type {
  SelectedProjection,
  SelectedContextSummary,
  SelectedContextCell,
} from "../../docs/data/selected-results.ts"

import { isEnvironmentGroup } from "@terminfo/probe-defs"
import { replyFailureSentence } from "../../docs/data/evidence-messages.ts"
import { currentCoverageSentence, currentSupportedShare } from "../../docs/data/release-scope.ts"
import { undecidedSplit } from "./undecided-split.ts"

type CurrentColumn = { label: string; contextKey: string; view: SelectedContextSummary }
type StateToken = "YES" | "NO" | "UNTEST" | "APP-ONLY" | "FAIL" | "TODO" | "CONFLICT" | "N/M" | "—"

const ENVIRONMENT_GROUP_NOTE = "N/M manual by design (catalogue): no automatable probe exists for this feature"

function stateToken(cell: SelectedContextCell | undefined): StateToken {
  if (!cell) {
    return "—"
  }
  if (cell.appOnly !== undefined) {
    return "APP-ONLY"
  }
  // D132 B (#30917): the nine environment positions are recorded PROBE TODO by the catalogue but are
  // manual by design, unscored, and were never measured. They must never read as TODO.
  const environment = isEnvironmentGroup(cell.result.featureId)
  const status = environment ? cell.result.status : cell.featureResult?.status
  if (status === undefined) {
    throw new Error(`Report feature ${cell.result.featureId} lacks its computed feature result`)
  }
  if (status === "probe-todo" && environment) {
    return "N/M"
  }
  switch (status) {
    case "supported":
      return "YES"
    case "unsupported":
      return "NO"
    case "untestable":
      return "UNTEST"
    case "probe-todo":
      return "TODO"
    case "probe-invalid":
      return "FAIL"
    case "probe-conflict":
      return "CONFLICT"
  }
}

function StateCell({ cell, width }: { cell: SelectedContextCell | undefined; width: number }): React.ReactElement {
  const token = stateToken(cell)
  const color = token === "YES" ? "$success" : token === "NO" ? "$error" : "$muted"
  return (
    <Box width={width} justifyContent="center">
      <Text color={color}>{token}</Text>
    </Box>
  )
}

function CurrentSummary({ column }: { column: CurrentColumn }): React.ReactElement {
  const { view } = column
  const single =
    view.contributingRunIds.length === 1
      ? Object.values(view.cells).find((cell) => cell.origin.runId === view.contributingRunIds[0])?.run
      : undefined
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold>
        {column.label}:{" "}
        {single
          ? `${single.subject.kind}:${single.subject.id} ${single.subject.version} — run ${single.runId}`
          : column.contextKey}
      </Text>
      <Text color="$muted">context {column.contextKey}</Text>
      <Text>Contributing runs: {view.contributingRunIds.join(", ") || "none; no emitted evidence"}</Text>
      {[
        ...new Set(
          Object.values(view.cells).flatMap((cell) => (cell.runtimeComparison ? [cell.runtimeComparison.detail] : [])),
        ),
      ].map((detail) => (
        <Text key={detail} color="$muted">
          {detail}
        </Text>
      ))}
      <Text>
        {currentSupportedShare(view)} · {currentCoverageSentence(view, view.catalogIds)} · {undecidedSplit(view.counts)}
        {(view.counts["app-only"] ?? 0) > 0 ? ` · ${view.counts["app-only"]} app only` : ""} ·{" "}
        {view.complete ? "result coverage complete" : "result coverage incomplete"}
      </Text>
      {view.attempts.map((entry) => (
        <Text key={entry.runId} color="$muted">
          Requested run {entry.runId}: {entry.attempt?.result ?? "outcome not recorded"};{" "}
          {entry.attempt?.startedAt ?? "start not recorded"}; selected {entry.selection.ids.length}; no output{" "}
          {entry.noOutputIds.join(", ") || "none"}; {entry.attempt?.error ?? ""} · {entry.path}
        </Text>
      ))}
    </Box>
  )
}

function FeatureMatrix({
  columns,
  featureIds,
  width,
}: {
  columns: CurrentColumn[]
  featureIds: string[]
  width: number
}): React.ReactElement {
  const featureWidth = Math.max(10, ...featureIds.map((id) => id.length)) + 2
  const columnWidth = 8
  const columnsPerGroup = Math.max(1, Math.floor((width - featureWidth - 2) / columnWidth))
  const groups: CurrentColumn[][] = []
  for (let offset = 0; offset < columns.length; offset += columnsPerGroup) {
    groups.push(columns.slice(offset, offset + columnsPerGroup))
  }
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold color="$primary">
        Feature comparison
      </Text>
      <Text color="$muted">
        YES Supported · NO Unsupported · UNTEST Untestable · TODO PROBE TODO · FAIL PROBE INVALID · CONFLICT PROBE
        CONFLICT · N/M manual by design (catalogue), NOT MEASURED · APP-ONLY App only (library excluded)
      </Text>
      {groups.map((group) => (
        <Box key={group[0]?.label} flexDirection="column" marginBottom={1}>
          <Box>
            <Box width={featureWidth}>
              <Text bold>Feature</Text>
            </Box>
            {group.map((column) => (
              <Box key={column.label} width={columnWidth} justifyContent="center">
                <Text bold>{column.label}</Text>
              </Box>
            ))}
          </Box>
          {featureIds.map((id) => (
            <Box key={id}>
              <Box width={featureWidth}>
                <Text>{id}</Text>
              </Box>
              {group.map((column) => (
                <StateCell key={column.label} cell={column.view.cells[id]} width={columnWidth} />
              ))}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  )
}

export function CensusReport({
  projection,
  featureIds,
  width,
}: {
  projection: SelectedProjection
  featureIds: string[]
  width: number
}): React.ReactElement {
  const columns = Object.entries(projection.contexts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([contextKey, view], index) => ({ label: `C${index + 1}`, contextKey, view }))
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Text bold color="$primary">
        terminfo report — {featureIds.length} catalog features
      </Text>
      <Text bold>Current selected contexts: {columns.length}</Text>
      {columns.length === 0 && <Text color="$muted">No current result evidence or selected attempts.</Text>}
      {columns.map((column) => (
        <CurrentSummary key={column.contextKey} column={column} />
      ))}
      {columns.length > 0 && <FeatureMatrix columns={columns} featureIds={featureIds} width={width} />}
      <Text bold>Observation reasons and notes</Text>
      {columns.flatMap((column) =>
        featureIds.flatMap((id) => {
          const cell = column.view.cells[id]
          const conflict =
            cell?.featureResult?.status === "probe-conflict"
              ? `PROBE CONFLICT: disagreeing probes ${cell.featureResult.conflictingProbes.join(", ")}`
              : undefined
          // D132 B (#30917): the nine environment positions are manual by design and no collection
          // selects them, so the collector's "not selected" reason must not print as uncollected work.
          // Only that TODO reason is replaced (#34587): a stored environment result keeps its own reason.
          const replyFailure = cell?.result.tests.find((test) => test.replyFailure !== undefined)?.replyFailure
          const replyFailureNote =
            replyFailure !== undefined ? replyFailureSentence(id, replyFailure, cell?.origin.runId) : undefined
          const comparison = cell?.sourceComparison
          const sourceNote =
            comparison === undefined
              ? undefined
              : `${comparison.state === "current" ? "Current source" : comparison.state === "changed" ? "Source changed" : "Source comparison unknown"}: ${comparison.reason}`
          const note =
            cell?.appOnly !== undefined
              ? `App only: ${cell.appOnly.reason}`
              : isEnvironmentGroup(id) && cell?.result.status === "probe-todo"
                ? ENVIRONMENT_GROUP_NOTE
                : [conflict, cell?.result.reason, replyFailureNote, sourceNote]
                    .filter((value) => value !== undefined)
                    .join("; ")
          if (!note) {
            return []
          }
          return [
            <Text key={`${column.label}:${id}`}>
              {column.label} {id}: {note}
            </Text>,
          ]
        }),
      )}
      {columns
        .filter((column) => column.view.attempts.length > 0)
        .map((column) => (
          <Box key={`origins:${column.contextKey}`} flexDirection="column">
            <Text bold>Original result evidence · {column.label}</Text>
            {Object.entries(column.view.cells).map(([id, cell]) => (
              <Text key={id}>
                {id}: {cell.origin.runId} / {cell.origin.resultId} · {cell.run.measuredAt} · {cell.run.path}
              </Text>
            ))}
          </Box>
        ))}
      <Text bold>Excluded runs: {projection.exclusions.length}</Text>
      {projection.exclusions.map((excluded) => (
        <Text key={`${excluded.path}:${excluded.runId}`}>
          {excluded.runId}: {excluded.reason} ({excluded.path})
        </Text>
      ))}
    </Box>
  )
}

/** Render the selected comparison to a string via Silvery. */
export async function renderReport(projection: SelectedProjection, featureIds: string[]): Promise<string> {
  const width = process.stdout.columns || 120
  const minimumWidth = Math.max(10, ...featureIds.map((id) => id.length)) + 12
  return renderString(React.createElement(CensusReport, { projection, featureIds, width }), {
    width: Math.max(width, minimumWidth),
  })
}
