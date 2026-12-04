"use client"

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from "lucide-react"
import { Fragment, useMemo, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

// A sortable table whose rows open into child rows (station → dispenser → arm …).
// The server page prepares every cell as text plus a sort value, and the totals for
// each group row, so no functions cross from server to client.

export type GroupedColumn = {
  key: string
  label: string
  align?: "left" | "right"
}

export type GroupedCell = {
  text: string
  sort: number | string
  // Small muted text after the value, for example "of station".
  caption?: string
  // Optional progress bar (0 to 100) drawn beside the text.
  percent?: number
  color?: string
  // Optional stacked bar, for example a vehicle mix. Values are relative.
  segments?: { label: string; value: number; color: string }[]
}

export type GroupedRow = {
  id: string
  cells: Record<string, GroupedCell>
  children?: GroupedRow[]
}

type SortState = { key: string; direction: "asc" | "desc" } | null

type GroupedTableProps = {
  columns: GroupedColumn[]
  rows: GroupedRow[]
  // Names of each level, top first, shown in the expand controls ("stations", "dispensers").
  levelNames?: string[]
  emptyMessage?: string
  // Levels shorter than this start open (0 = everything closed).
  defaultOpenDepth?: number
  // Progress-bar colour for each level, top first. null hides the bar on that
  // level (the value is still shown). Leave out to use each cell's own colour.
  levelBarColors?: (string | null)[]
  // Heading for the bar-colour legend, for example "Rated capacity used".
  barLegendTitle?: string
  // Extra legends shown above the table, for example a vehicle mix.
  legends?: TableLegend[]
}

export type TableLegend = {
  title: string
  items: { label: string; color: string }[]
  // "bar" draws a short bar swatch, "dot" a square (default).
  swatch?: "bar" | "dot"
}

const LEVEL_ROW_CLASS = [
  "bg-foreground/[0.04] font-semibold hover:bg-foreground/[0.07]",
  "bg-foreground/[0.02] font-medium",
  "",
  "text-muted-foreground",
]

function compare(a: number | string, b: number | string) {
  if (typeof a === "number" && typeof b === "number") return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true })
}

function collectIds(rows: GroupedRow[], maxDepth: number, depth = 0, ids = new Set<string>()) {
  if (depth >= maxDepth) return ids
  for (const row of rows) {
    if (row.children?.length) {
      ids.add(row.id)
      collectIds(row.children, maxDepth, depth + 1, ids)
    }
  }
  return ids
}

function Legend({ legend }: { legend: TableLegend }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="font-medium text-muted-foreground">{legend.title}:</span>
      {legend.items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5 text-foreground/80">
          <i
            className={legend.swatch === "bar" ? "h-1.5 w-5 rounded-full" : "size-2.5 rounded-sm"}
            style={{ backgroundColor: item.color }}
          />
          {item.label}
        </span>
      ))}
    </div>
  )
}

// barColor: a colour overrides the cell's own, null hides the bar.
function CellContent({ cell, barColor }: { cell: GroupedCell; barColor?: string | null }) {
  if (cell.segments) {
    const total = cell.segments.reduce((sum, segment) => sum + segment.value, 0)
    return (
      <div
        className="ml-auto flex h-2 w-28 overflow-hidden rounded-full bg-foreground/10"
        title={cell.segments
          .map((segment) => `${segment.label} ${total > 0 ? ((segment.value / total) * 100).toFixed(0) : 0}%`)
          .join(" · ")}
      >
        {cell.segments.map((segment) =>
          segment.value > 0 ? (
            <span
              key={segment.label}
              className="h-full"
              style={{ width: `${(segment.value / total) * 100}%`, backgroundColor: segment.color }}
            />
          ) : null
        )}
      </div>
    )
  }

  const value = (
    <>
      {cell.text}
      {cell.caption && <span className="ml-1 text-xs font-normal text-muted-foreground">{cell.caption}</span>}
    </>
  )

  if (cell.percent === undefined) return value

  return (
    <div className="flex items-center justify-end gap-2">
      {barColor === null ? (
        // Keeps the numbers lined up with the rows that do have a bar.
        <span className="w-24" aria-hidden="true" />
      ) : (
        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-foreground/10">
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.min(Math.max(cell.percent, 0), 100)}%`,
              backgroundColor: barColor ?? cell.color,
            }}
          />
        </div>
      )}
      <span className="w-16 text-right tabular-nums">{value}</span>
    </div>
  )
}

export function GroupedTable({
  columns,
  rows,
  levelNames,
  emptyMessage = "No data in this period.",
  defaultOpenDepth = 0,
  levelBarColors,
  barLegendTitle = "Bar colour",
  legends = [],
}: GroupedTableProps) {
  const [sort, setSort] = useState<SortState>(null)
  const [open, setOpen] = useState<Set<string>>(() => collectIds(rows, defaultOpenDepth))

  // Sorting applies inside every level, so children stay under their parent.
  const sortedRows = useMemo(() => {
    if (!sort) return rows
    const factor = sort.direction === "asc" ? 1 : -1
    const sortLevel = (level: GroupedRow[]): GroupedRow[] =>
      [...level]
        .sort((a, b) => {
          const left = a.cells[sort.key]
          const right = b.cells[sort.key]
          if (!left || !right) return 0
          return factor * compare(left.sort, right.sort)
        })
        .map((row) => (row.children ? { ...row, children: sortLevel(row.children) } : row))
    return sortLevel(rows)
  }, [rows, sort])

  const maxDepth = useMemo(() => {
    const depthOf = (level: GroupedRow[]): number =>
      level.reduce((max, row) => Math.max(max, row.children?.length ? 1 + depthOf(row.children) : 0), 0)
    return depthOf(rows)
  }, [rows])

  function toggleSort(key: string) {
    setSort((current) => {
      if (current?.key !== key) return { key, direction: "asc" }
      if (current.direction === "asc") return { key, direction: "desc" }
      return null
    })
  }

  function toggleRow(id: string) {
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function renderRows(level: GroupedRow[], depth: number): ReactNode {
    const barColor = levelBarColors
      ? levelBarColors[Math.min(depth, levelBarColors.length - 1)]
      : undefined
    return level.map((row) => {
      const hasChildren = Boolean(row.children?.length)
      const isOpen = open.has(row.id)
      return (
        <Fragment key={row.id}>
          <TableRow
            className={`${LEVEL_ROW_CLASS[Math.min(depth, LEVEL_ROW_CLASS.length - 1)]} ${hasChildren ? "cursor-pointer" : ""}`}
            onClick={hasChildren ? () => toggleRow(row.id) : undefined}
          >
            {columns.map((column, index) => {
              const cell = row.cells[column.key]
              const isRight = column.align !== "left"
              if (index === 0) {
                return (
                  <TableCell key={column.key}>
                    <div className="flex items-center gap-1.5" style={{ paddingLeft: `${depth * 1.5}rem` }}>
                      {hasChildren ? (
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={`${isOpen ? "Collapse" : "Expand"} ${cell?.text ?? "row"}`}
                          onClick={(event) => {
                            event.stopPropagation()
                            toggleRow(row.id)
                          }}
                          className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                        >
                          <ChevronRight className={`size-4 transition-transform duration-200 ${isOpen ? "rotate-90" : ""}`} />
                        </button>
                      ) : (
                        <span className="size-5 shrink-0" />
                      )}
                      <span className="truncate">{cell ? <CellContent cell={cell} /> : null}</span>
                      {hasChildren && (
                        <span className="ml-1 rounded-full bg-foreground/10 px-1.5 text-[11px] font-normal text-muted-foreground tabular-nums">
                          {row.children!.length}
                        </span>
                      )}
                    </div>
                  </TableCell>
                )
              }
              return (
                <TableCell key={column.key} className={isRight ? "text-right tabular-nums" : undefined}>
                  {cell ? <CellContent cell={cell} barColor={barColor} /> : <span className="text-muted-foreground">—</span>}
                </TableCell>
              )
            })}
          </TableRow>
          {hasChildren && isOpen && renderRows(row.children!, depth + 1)}
        </Fragment>
      )
    })
  }

  // Legend for the bar colours, built from the level names so it always matches.
  const barLegend: TableLegend | null = levelBarColors
    ? {
        title: barLegendTitle,
        swatch: "bar",
        items: levelBarColors.flatMap((color, depth) =>
          color && levelNames?.[depth] ? [{ label: levelNames[depth], color }] : []
        ),
      }
    : null
  const allLegends = [...(barLegend && barLegend.items.length > 0 ? [barLegend] : []), ...legends]

  return (
    <>
      {allLegends.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border/70 bg-background/40 px-3 py-2">
          {allLegends.map((legend) => (
            <Legend key={legend.title} legend={legend} />
          ))}
        </div>
      )}
      {maxDepth > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Expand to</span>
          {Array.from({ length: maxDepth }, (_, depth) => (
            <Button
              key={depth}
              variant="outline"
              size="sm"
              onClick={() => setOpen(collectIds(rows, depth + 1))}
            >
              {levelNames?.[depth + 1] ?? `Level ${depth + 2}`}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setOpen(new Set())}>
            Collapse all
          </Button>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column) => {
              const active = sort?.key === column.key
              const Icon = !active || !sort ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown
              const isRight = column.align !== "left"
              return (
                <TableHead
                  key={column.key}
                  className={isRight ? "text-right" : undefined}
                  aria-sort={active && sort ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(column.key)}
                    className={`inline-flex items-center gap-1 rounded transition-colors hover:text-foreground ${
                      isRight ? "flex-row-reverse" : ""
                    } ${active ? "text-foreground" : ""}`}
                  >
                    {column.label}
                    <Icon className={`size-3.5 ${active ? "" : "opacity-40"}`} />
                  </button>
                </TableHead>
              )
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sortedRows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length} className="text-muted-foreground">
                {emptyMessage}
              </TableCell>
            </TableRow>
          ) : (
            renderRows(sortedRows, 0)
          )}
        </TableBody>
      </Table>
    </>
  )
}
