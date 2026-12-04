"use client"

import { useMemo } from "react"
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, XAxis, YAxis } from "recharts"

import { useChartExport } from "@/components/export/chart-export-provider"
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart"
import { CHART_COLORS } from "@/lib/chart-colors"
import { formatDecimal, formatInteger, formatPercent } from "@/lib/format"
import type { ExportTable } from "@/lib/export/chart-table"

type Band = {
  bandStart: number
  fills: number
  fullFills: number
  averageDeliveryPressure: number
}

type PressureCorrelationProps = {
  pairedFills: number
  correlation: number | null
  averageCascadePressure: number | null
  averageDeliveryPressure: number | null
  averagePressureGap: number | null
  bands: Band[]
  bandWidth: number
  targetBar: number
}

// Bands with very few fills are noise (a stray reading), so they are hidden.
const MIN_BAND_SHARE = 0.002
const MIN_BAND_FILLS = 10
const SCALE_MAX_BAR = 300

function describeStrength(r: number) {
  const size = Math.abs(r)
  const strength =
    size < 0.1 ? "No real link" : size < 0.3 ? "Weak link" : size < 0.5 ? "Moderate link" : size < 0.7 ? "Strong link" : "Very strong link"
  const tone =
    size < 0.1 ? "text-muted-foreground" : size < 0.3 ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300"
  const direction = size < 0.1 ? "" : r > 0 ? "positive" : "negative"
  return { strength, tone, direction }
}

function CorrelationMeter({ r }: { r: number }) {
  // -1 sits at the left edge, 0 in the middle, +1 at the right edge.
  const position = ((Math.max(-1, Math.min(1, r)) + 1) / 2) * 100
  return (
    <div className="mt-4" aria-hidden="true">
      <div className="relative h-2 rounded-full bg-gradient-to-r from-red-500/60 via-foreground/15 to-emerald-500/70">
        <span className="absolute top-1/2 h-4 w-px -translate-y-1/2 bg-foreground/40" style={{ left: "50%" }} />
        <span
          className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-foreground shadow"
          style={{ left: `${position}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-muted-foreground">
        <span>−1 opposite</span>
        <span>0 none</span>
        <span>+1 move together</span>
      </div>
    </div>
  )
}

function PressureScale({
  cascade,
  delivery,
  target,
}: {
  cascade: number
  delivery: number
  target: number
}) {
  const at = (bar: number) => `${Math.max(0, Math.min(100, (bar / SCALE_MAX_BAR) * 100))}%`
  const low = Math.min(cascade, delivery)
  const high = Math.max(cascade, delivery)
  const ticks = [0, 100, 200, 300]

  return (
    <div className="pt-10 pb-1">
      <div className="relative h-3 rounded-full bg-foreground/10">
        {/* The drop from cascade to delivery */}
        <div
          className="absolute inset-y-0 rounded-full bg-gradient-to-r from-amber-400/70 to-sky-500/70"
          style={{ left: at(low), width: `calc(${at(high)} - ${at(low)})` }}
        />
        {/* Full-fill target */}
        <div className="absolute -top-2 -bottom-2 w-0.5 bg-emerald-500" style={{ left: at(target) }} />
        <span
          className="absolute -top-8 -translate-x-1/2 whitespace-nowrap text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
          style={{ left: at(target) }}
        >
          Target {target}
        </span>
        <Marker left={at(delivery)} color="bg-amber-400" />
        <Marker left={at(cascade)} color="bg-sky-500" />
      </div>
      <div className="relative mt-1.5 h-4 text-[11px] text-muted-foreground">
        {ticks.map((tick) => (
          <span key={tick} className="absolute -translate-x-1/2 tabular-nums" style={{ left: at(tick) }}>
            {tick}
          </span>
        ))}
      </div>
    </div>
  )
}

function Marker({ left, color }: { left: string; color: string }) {
  return (
    <span
      className={`absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background ${color}`}
      style={{ left }}
    />
  )
}

const chartConfig = {
  averageDeliveryPressure: { label: "Avg delivery pressure", color: CHART_COLORS.primary },
} satisfies ChartConfig

type ChartPoint = Band & { label: string; rate: number }

function BandTooltip({ active, payload }: { active?: boolean; payload?: { payload: ChartPoint }[] }) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null
  return (
    <div className="grid min-w-44 gap-1 rounded-lg border border-border/60 bg-background px-3 py-2 text-xs shadow-xl">
      <p className="font-medium">Cascade {point.label} bar</p>
      <p className="flex justify-between gap-4"><span className="text-muted-foreground">Avg delivery</span><span className="font-medium tabular-nums">{formatDecimal(point.averageDeliveryPressure)} bar</span></p>
      <p className="flex justify-between gap-4"><span className="text-muted-foreground">Full fills</span><span className="font-medium tabular-nums">{formatPercent(point.rate)}</span></p>
      <p className="flex justify-between gap-4"><span className="text-muted-foreground">Fills</span><span className="font-medium tabular-nums">{formatInteger(point.fills)}</span></p>
    </div>
  )
}

export function PressureCorrelation({
  pairedFills,
  correlation,
  averageCascadePressure,
  averageDeliveryPressure,
  averagePressureGap,
  bands,
  bandWidth,
  targetBar,
}: PressureCorrelationProps) {
  const points = useMemo<ChartPoint[]>(() => {
    const minimum = Math.max(MIN_BAND_FILLS, pairedFills * MIN_BAND_SHARE)
    return bands
      .filter((band) => band.fills >= minimum)
      .map((band) => ({
        ...band,
        label: `${formatInteger(band.bandStart)}–${formatInteger(band.bandStart + bandWidth)}`,
        rate: band.fills > 0 ? (band.fullFills / band.fills) * 100 : 0,
      }))
  }, [bands, bandWidth, pairedFills])

  const shownFills = points.reduce((total, point) => total + point.fills, 0)

  // Lowest cascade band from which every higher band meets the target on average.
  const targetFrom = useMemo(() => {
    let from: number | null = null
    for (let index = points.length - 1; index >= 0; index -= 1) {
      if (points[index].averageDeliveryPressure < targetBar) break
      from = points[index].bandStart
    }
    return from
  }, [points, targetBar])

  const table = useMemo<ExportTable>(() => ({
    columns: [
      { label: "Cascade pressure (bar)", align: "left" },
      { label: "Fills", align: "right" },
      { label: "Avg delivery (bar)", align: "right" },
      { label: "Full-fill rate", align: "right" },
    ],
    rows: points.map((point) => [
      point.label,
      formatInteger(point.fills),
      formatDecimal(point.averageDeliveryPressure),
      formatPercent(point.rate),
    ]),
    notes: [
      `Pearson correlation: ${correlation === null ? "--" : formatDecimal(correlation)}`,
      `${formatInteger(pairedFills)} paired fills`,
    ],
  }), [points, correlation, pairedFills])
  useChartExport(table)

  const verdict = correlation === null ? null : describeStrength(correlation)
  const explained = correlation === null ? null : correlation * correlation * 100

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 lg:grid-cols-5">
        {/* How strongly the two pressures move together */}
        <div className="rounded-lg border border-border/70 bg-background/40 p-4 lg:col-span-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Does cascade pressure drive delivery pressure?</p>
          {verdict && correlation !== null ? (
            <>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className={`text-2xl font-semibold ${verdict.tone}`}>{verdict.strength}</span>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {verdict.direction && `${verdict.direction} · `}r = {formatDecimal(correlation)}
                </span>
              </p>
              <CorrelationMeter r={correlation} />
              <p className="mt-3 text-sm text-muted-foreground">
                Cascade pressure explains about{" "}
                <span className="font-medium text-foreground">{formatPercent(explained ?? 0)}</span>{" "}
                of the change in delivery pressure. The rest comes from other factors such as the dispenser, the vehicle and fill timing.
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Not enough variation to measure a correlation.</p>
          )}
        </div>

        {/* Where the two averages sit against the target */}
        <div className="rounded-lg border border-border/70 bg-background/40 p-4 lg:col-span-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Average pressure, cascade to vehicle</p>
            <p className="text-xs text-muted-foreground">{formatInteger(pairedFills)} paired fills</p>
          </div>
          <dl className="mt-3 grid grid-cols-3 gap-3">
            <div>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><i className="size-2 rounded-full bg-sky-500" />Cascade</dt>
              <dd className="text-xl font-semibold tabular-nums">{averageCascadePressure === null ? "--" : formatDecimal(averageCascadePressure)}<span className="ml-1 text-sm font-normal text-muted-foreground">bar</span></dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Pressure drop</dt>
              <dd className="text-xl font-semibold tabular-nums">{averagePressureGap === null ? "--" : `−${formatDecimal(averagePressureGap)}`}<span className="ml-1 text-sm font-normal text-muted-foreground">bar</span></dd>
            </div>
            <div>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><i className="size-2 rounded-full bg-amber-400" />Delivered</dt>
              <dd className="text-xl font-semibold tabular-nums">{averageDeliveryPressure === null ? "--" : formatDecimal(averageDeliveryPressure)}<span className="ml-1 text-sm font-normal text-muted-foreground">bar</span></dd>
            </div>
          </dl>
          {averageCascadePressure !== null && averageDeliveryPressure !== null && (
            <PressureScale cascade={averageCascadePressure} delivery={averageDeliveryPressure} target={targetBar} />
          )}
        </div>
      </div>

      {/* Delivery pressure for each band of cascade pressure */}
      {points.length > 0 && (
        <div>
          <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-sm font-medium">Delivery pressure at each cascade pressure level</p>
              <p className="text-xs text-muted-foreground">
                Each bar is the average delivery pressure of fills made while the cascade was in that range. Green bars reach the {targetBar} bar target.
              </p>
            </div>
            <div className="flex gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm" style={{ background: CHART_COLORS.good }} />Meets target</span>
              <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm" style={{ background: CHART_COLORS.warning }} />Below target</span>
            </div>
          </div>
          <ChartContainer config={chartConfig} className="aspect-auto h-64 w-full">
            <BarChart data={points} accessibilityLayer margin={{ top: 16, right: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={8} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={44}
                domain={[0, (max: number) => Math.max(targetBar + 20, Math.ceil(max / 20) * 20)]}
                tickFormatter={(value: number) => formatInteger(value)}
              />
              <ChartTooltip cursor={{ fillOpacity: 0.08 }} content={<BandTooltip />} />
              <ReferenceLine
                y={targetBar}
                stroke={CHART_COLORS.good}
                strokeDasharray="4 4"
                label={{ value: `${targetBar} bar target`, position: "insideTopLeft", fill: CHART_COLORS.good, fontSize: 11 }}
              />
              <Bar dataKey="averageDeliveryPressure" radius={[4, 4, 0, 0]}>
                {points.map((point) => (
                  <Cell
                    key={point.bandStart}
                    fill={point.averageDeliveryPressure >= targetBar ? CHART_COLORS.good : CHART_COLORS.warning}
                  />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
          <p className="mt-2 text-sm">
            {targetFrom === null ? (
              <span className="text-muted-foreground">
                At every cascade level, the average fill still ends below the {targetBar} bar target.
              </span>
            ) : targetFrom === points[0].bandStart ? (
              <span className="text-muted-foreground">At every cascade level shown, the average fill reaches the {targetBar} bar target.</span>
            ) : (
              <>
                Fills reach the {targetBar} bar target on average once the cascade is at{" "}
                <span className="font-semibold">{formatInteger(targetFrom)} bar or more</span>.
                <span className="text-muted-foreground"> Below that, keeping the cascade topped up is the lever for more full fills.</span>
              </>
            )}
          </p>
          {shownFills < pairedFills && (
            <p className="mt-1 text-xs text-muted-foreground">
              Cascade ranges with very few fills are hidden ({formatInteger(pairedFills - shownFills)} fills).
            </p>
          )}
        </div>
      )}
    </div>
  )
}
