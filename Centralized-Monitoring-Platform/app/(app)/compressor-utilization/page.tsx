import { DashboardPanel } from "@/components/dashboard-panel"
import { ChangeBadge } from "@/components/overview/change-badge"
import { KpiStrip, type Metric } from "@/components/overview/kpi-strip"
import { GroupedTable, type GroupedRow } from "@/components/grouped-table"
import { SortableTable } from "@/components/sortable-table"
import { HeroPanel } from "@/components/vehicles/hero-panel"
import { PageHeader } from "@/components/vehicles/page-header"
import { RateTrendChart } from "@/components/vehicles/rate-trend-chart"
import { CHART_COLORS, LEVEL_BAR_COLORS } from "@/lib/chart-colors"
import { getDashboardFilters } from "@/lib/dashboard-filters"
import type { DateRange } from "@/lib/date-range"
import { formatDate, formatDecimal, formatInteger, formatPercent } from "@/lib/format"
import { getRatedCompressorFlow } from "@/lib/compressor-flow-capacity"
import { getComparisonRange, pointChange, relativeChange } from "@/lib/overview"
import {
  getCompressorDailyRuns,
  getCompressorAverageFlows,
  parseCompressorUnit,
  type CompressorDayRow,
} from "@/lib/queries/compressors"
import { getFillDateBounds } from "@/lib/queries/vehicles"
import { requireSession } from "@/lib/session"
import { ALL_STATIONS, getStationName, STATIONS } from "@/lib/stations"

type CompressorPageProps = {
  searchParams: Promise<{ station?: string; range?: string }>
}

const HOURS_PER_DAY = 24

function listDays(range: DateRange) {
  const days: string[] = []
  const end = Date.parse(`${range.to}T00:00:00Z`)
  for (let time = Date.parse(`${range.from}T00:00:00Z`); time <= end; time += 86_400_000) {
    days.push(new Date(time).toISOString().slice(0, 10))
  }
  return days
}

function sum(rows: CompressorDayRow[]) {
  return rows.reduce((total, row) => total + row.runHours, 0)
}

// Days where the counter did not move are left out of every average, so a
// compressor that was off (or not logging) does not drag the figures down.
function runningDays(rows: CompressorDayRow[]) {
  return rows.filter((row) => row.runHours > 0)
}

// Hours run divided by 24 hours for every day a compressor actually ran.
function utilizationOf(rows: CompressorDayRow[]) {
  const running = runningDays(rows)
  return running.length > 0 ? (sum(running) / (running.length * HOURS_PER_DAY)) * 100 : null
}

// Utilization per calendar day; null when no compressor reported that day.
function dailySeries(rows: CompressorDayRow[], range: DateRange) {
  const byDay = new Map<string, CompressorDayRow[]>()
  for (const row of rows) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row])
  return listDays(range).map((day) => {
    const value = utilizationOf(byDay.get(day) ?? [])
    return { day, value: value === null ? null : Number(value.toFixed(1)) }
  })
}

export default async function CompressorUtilizationPage({ searchParams }: CompressorPageProps) {
  await requireSession()

  const filters = await getDashboardFilters(await searchParams)
  if (!filters) {
    return (
      <DashboardPanel title="No fill data found">
        <p className="text-sm text-muted-foreground">
          Run the SQL files in the db folder in pgAdmin, then run npm run db:refresh.
        </p>
      </DashboardPanel>
    )
  }

  const { station, range } = filters
  const isAllStations = station === ALL_STATIONS

  const bounds = await getFillDateBounds()
  const previousRange = bounds ? getComparisonRange(range, bounds.earliest) : null
  const hasComparison = previousRange !== null

  // Both periods are read for every station, then narrowed to the selected one.
  const [allRows, allPreviousRows, allFlowRows] = await Promise.all([
    getCompressorDailyRuns(range),
    previousRange ? getCompressorDailyRuns(previousRange) : Promise.resolve(null),
    getCompressorAverageFlows(range, station),
  ])

  const stationsWithData = STATIONS.filter((candidate) =>
    allRows.some((row) => row.station === candidate.code)
  )
  const stationsWithoutData = STATIONS.filter(
    (candidate) => !stationsWithData.includes(candidate)
  ).map((candidate) => candidate.name)

  if (!isAllStations && !stationsWithData.some((candidate) => candidate.code === station)) {
    return (
      <DashboardPanel title={`No compressor data for ${getStationName(station)}`}>
        <p className="text-sm text-muted-foreground">
          This station has no compressor running-hour readings in this period, so
          compressor utilization cannot be worked out.
          {stationsWithData.length > 0 &&
            ` Choose All stations or one of: ${stationsWithData.map((item) => item.name).join(", ")}.`}
        </p>
      </DashboardPanel>
    )
  }

  const rows = isAllStations ? allRows : allRows.filter((row) => row.station === station)
  const previousRows = allPreviousRows
    ? isAllStations
      ? allPreviousRows
      : allPreviousRows.filter((row) => row.station === station)
    : null
  const flowRows = allFlowRows

  const stationLabel = isAllStations ? "All stations" : getStationName(station)
  const utilization = utilizationOf(rows)
  const previousUtilization = previousRows ? utilizationOf(previousRows) : null
  const runHours = sum(rows)
  const previousRunHours = previousRows ? sum(previousRows) : 0
  const compressorCount = new Set(rows.map((row) => `${row.station}|${row.unit}`)).size
  const runningRowCount = runningDays(rows).length
  const averageHoursPerDay = runningRowCount > 0 ? runHours / runningRowCount : 0

  const series = dailySeries(rows, range)
  const previousSeries = previousRows && previousRange ? dailySeries(previousRows, previousRange) : null
  const reportedDays = series.filter(
    (point): point is { day: string; value: number } => point.value !== null
  )
  const peakDay = reportedDays.reduce<(typeof reportedDays)[number] | null>(
    (top, point) => (top === null || point.value > top.value ? point : top),
    null
  )
  const lowestDay = reportedDays.reduce<(typeof reportedDays)[number] | null>(
    (bottom, point) => (bottom === null || point.value < bottom.value ? point : bottom),
    null
  )

  // Per compressor. Only days with running hours count towards days and averages.
  const unitMap = new Map<string, { station: string; unit: string; hours: number; days: number }>()
  for (const row of rows) {
    const key = `${row.station}|${row.unit}`
    const current = unitMap.get(key) ?? { station: row.station, unit: row.unit, hours: 0, days: 0 }
    current.hours += row.runHours
    if (row.runHours > 0) current.days += 1
    unitMap.set(key, current)
  }
  const units = [...unitMap.values()].map((item) => ({
    ...item,
    label: parseCompressorUnit(item.unit).label,
    utilization: item.days > 0 ? (item.hours / (item.days * HOURS_PER_DAY)) * 100 : null,
  }))
  const mostUsed = units.reduce<(typeof units)[number] | null>(
    (top, item) =>
      item.utilization !== null && (top === null || item.utilization > (top.utilization ?? -1))
        ? item
        : top,
    null
  )

  const utilizationCell = (value: number | null) => ({
    text: value === null ? "--" : formatPercent(value),
    sort: value ?? -1,
    percent: value ?? 0,
    color: CHART_COLORS.primary,
  })

  // Station rows hold the totals of their compressors; open one to see each compressor.
  const groupedRows: GroupedRow[] = stationsWithData
    .filter((candidate) => isAllStations || candidate.code === station)
    .map((candidate) => {
      const stationUnits = units
        .filter((item) => item.station === candidate.code)
        .sort((a, b) => (b.utilization ?? -1) - (a.utilization ?? -1))
      const hours = stationUnits.reduce((total, item) => total + item.hours, 0)
      // Compressor-days with running hours, the base for the station averages.
      const compressorDays = stationUnits.reduce((total, item) => total + item.days, 0)
      const calendarDays = new Set(
        rows.filter((row) => row.station === candidate.code && row.runHours > 0).map((row) => row.day)
      ).size
      const value = compressorDays > 0 ? (hours / (compressorDays * HOURS_PER_DAY)) * 100 : null
      const average = compressorDays > 0 ? hours / compressorDays : null
      return {
        id: candidate.code,
        cells: {
          name: { text: candidate.name, sort: candidate.name },
          compressors: { text: formatInteger(stationUnits.length), sort: stationUnits.length },
          hours: { text: `${formatDecimal(hours)} h`, sort: hours },
          days: { text: formatInteger(calendarDays), sort: calendarDays },
          average: {
            text: average === null ? "--" : `${formatDecimal(average)} h`,
            sort: average ?? -1,
            caption: "per compressor",
          },
          utilization: utilizationCell(value),
        },
        children: stationUnits.map((item) => {
          const unitAverage = item.days > 0 ? item.hours / item.days : null
          return {
            id: `${item.station}|${item.unit}`,
            cells: {
              name: { text: item.label, sort: item.label },
              hours: { text: `${formatDecimal(item.hours)} h`, sort: item.hours },
              days: { text: formatInteger(item.days), sort: item.days },
              average: {
                text: unitAverage === null ? "--" : `${formatDecimal(unitAverage)} h`,
                sort: unitAverage ?? -1,
              },
              utilization: utilizationCell(item.utilization),
            },
          }
        }),
      }
    })

  const metrics: Metric[] = [
    {
      label: "Compressors reporting",
      value: formatInteger(compressorCount),
      note: "With running-hour readings in this period",
    },
    {
      label: "Running hours",
      value: formatDecimal(runHours),
      unit: "h",
      note: "All compressors added together",
      change: hasComparison && previousRows && (
        <ChangeBadge change={relativeChange(runHours, previousRunHours)} unit="%" />
      ),
    },
    {
      label: "Average run per day",
      value: formatDecimal(averageHoursPerDay),
      unit: "h",
      note: "Per compressor, per running day",
    },
    {
      label: "Peak day",
      value: peakDay ? formatPercent(peakDay.value) : "--",
      note: peakDay ? formatDate(peakDay.day) : undefined,
    },
    {
      label: "Lowest day",
      value: lowestDay ? formatPercent(lowestDay.value) : "--",
      note: lowestDay ? formatDate(lowestDay.day) : undefined,
    },
    {
      label: "Most used compressor",
      value: mostUsed?.utilization != null ? formatPercent(mostUsed.utilization) : "--",
      note: mostUsed
        ? `${getStationName(mostUsed.station)} · ${mostUsed.label}`
        : undefined,
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Compressor utilization"
        stationLabel={stationLabel}
        range={range}
        note={`Estimated from the running-hour counter on each compressor. This shows how much of the time the compressors ran, not how hard they worked, because rated compressor capacity is not in the database.${
          isAllStations && stationsWithoutData.length > 0
            ? ` No compressor running-hour data is available for: ${stationsWithoutData.join(", ")}.`
            : ""
        }`}
      />

      <HeroPanel
        label="Compressor utilization"
        value={utilization === null ? "--" : formatPercent(utilization)}
        change={
          hasComparison && (
            <ChangeBadge change={pointChange(utilization, previousUtilization)} unit="pp" />
          )
        }
        chips={[
          `${formatDecimal(runHours)} h running`,
          `${formatInteger(compressorCount)} compressors`,
          `${formatDecimal(averageHoursPerDay)} h average per day`,
        ]}
        footer={`${stationLabel} · ${formatDate(range.from)} to ${formatDate(range.to)}`}
        chartTitle="Compressor utilization per day"
        chartDescription={
          hasComparison
            ? "This period against the period before it"
            : "No earlier period to compare with"
        }
      >
        <RateTrendChart
          data={series.map((point, index) => ({
            day: point.day,
            value: point.value,
            previousValue: previousSeries?.[index]?.value ?? null,
          }))}
          label="Utilization"
          hasComparison={hasComparison}
        />
      </HeroPanel>

      <KpiStrip metrics={metrics} />

      <DashboardPanel
        title="By station and compressor"
        description="Open a station to see its compressors; station rows show the totals of their compressors. Utilization is running hours as a share of 24 hours per running day. Days on which a compressor did not run are left out of days, averages and utilization. Click a column heading to sort."
      >
        <GroupedTable
          columns={[
            { key: "name", label: "Station / compressor", align: "left" },
            { key: "compressors", label: "Compressors" },
            { key: "hours", label: "Running hours" },
            { key: "days", label: "Days running" },
            { key: "average", label: "Avg per day" },
            { key: "utilization", label: "Utilization" },
          ]}
          rows={groupedRows}
          levelNames={["Stations", "Compressors"]}
          levelBarColors={[CHART_COLORS.primary, LEVEL_BAR_COLORS[0]]}
          barLegendTitle="Utilization"
          defaultOpenDepth={isAllStations ? 0 : 1}
          emptyMessage="No compressor readings in this period."
        />
      </DashboardPanel>

      <DashboardPanel
        title="Compressor flow-capacity utilization"
        description="Time-weighted flow readings are averaged per compressor while it is running (zero-flow readings are left out). Utilization is actual flow ÷ rated flow × 100."
      >
        {flowRows.length > 0 ? (
          <SortableTable
            columns={[
              { key: "station", label: "Station", align: "left" },
              { key: "compressor", label: "Compressor", align: "left" },
              { key: "actual", label: "Avg actual flow · assumed SCMH" },
              { key: "coverage", label: "Flow coverage" },
              { key: "rated", label: "Rated flow" },
              { key: "utilization", label: "Capacity utilization" },
            ]}
            rows={flowRows.map((row) => {
              const label = parseCompressorUnit(row.unit).label
              const ratedFlow = getRatedCompressorFlow(row.unit)
              const capacityUtilization = ratedFlow
                ? (row.averageFlow / ratedFlow.capacity) * 100
                : null
              return {
                id: `${row.station}|${row.unit}`,
                cells: {
                  station: { text: getStationName(row.station), sort: getStationName(row.station) },
                  compressor: { text: label, sort: label },
                  actual: { text: formatDecimal(row.averageFlow), sort: row.averageFlow },
                  coverage: { text: `${formatDecimal(row.coveredHours)} h`, sort: row.coveredHours },
                  rated: {
                    text: ratedFlow ? `~${formatInteger(ratedFlow.capacity)} SCMH` : "--",
                    sort: ratedFlow?.capacity ?? 0,
                  },
                  utilization: {
                    text: capacityUtilization === null ? "--" : formatPercent(capacityUtilization),
                    sort: capacityUtilization ?? 0,
                  },
                },
              }
            })}
            pageSize={10}
            emptyMessage="No valid compressor flow readings in this period."
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            No valid compressor flow readings were found for {stationLabel} in this period.
          </p>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          Actual flow uses ICL discharge flow, Tulip discharge flow (falling back to suction flow),
          KPCL compressor suction flow, and summed Bukt FIT current-flow readings. A stale gap over
          15 minutes is excluded. Flow values are assumed to be SCMH. Rated flow is estimated from
          600M/1200 equipment tags; ICL is provisionally estimated at 450 SCMH. Verify these values
          against each installed compressor’s nameplate before using the percentages for reporting.
        </p>
      </DashboardPanel>
    </div>
  )
}
