import { DashboardPanel } from "@/components/dashboard-panel"
import { ChangeBadge } from "@/components/overview/change-badge"
import { KpiStrip, type Metric } from "@/components/overview/kpi-strip"
import { GroupedTable, type GroupedRow } from "@/components/grouped-table"
import { SortableTable, type SortableRow } from "@/components/sortable-table"
import { HeroPanel } from "@/components/vehicles/hero-panel"
import { PageHeader } from "@/components/vehicles/page-header"
import { RateTrendChart } from "@/components/vehicles/rate-trend-chart"
import { CHART_COLORS, LEVEL_BAR_COLORS } from "@/lib/chart-colors"
import { getDashboardFilters } from "@/lib/dashboard-filters"
import {
  getCapacityKgPerHour,
  getRatedCapacityKgPerDay,
} from "@/lib/dispenser-capacity"
import { formatDate, formatInteger, formatPercent } from "@/lib/format"
import {
  getComparisonRange,
  pointChange,
  relativeChange,
  sumOf,
} from "@/lib/overview"
import { getDispenserSummary } from "@/lib/queries/dispensers"
import {
  getDispenserArmVehicleBreakdown,
  type DispenserArmVehicleRow,
} from "@/lib/queries/dispenser-arms"
import { getDailyVehicles, getFillDateBounds } from "@/lib/queries/vehicles"
import { requireSession } from "@/lib/session"
import { ALL_STATIONS, getStationName } from "@/lib/stations"

type CapacityPageProps = {
  searchParams: Promise<{ station?: string; range?: string }>
}

type DayKg = { vehicles: number; kg: number }

function utilizationPercent(soldKg: number, ratedKg: number) {
  return ratedKg > 0 ? (soldKg / ratedKg) * 100 : null
}

function roundToOneDecimal(value: number | null) {
  return value === null ? null : Number(value.toFixed(1))
}

// Average daily kg over days that had fills, so closed days do not drag it down.
function averageActiveKg(days: DayKg[]) {
  const active = days.filter((day) => day.vehicles > 0)
  return active.length > 0 ? sumOf(active, (day) => day.kg) / active.length : 0
}

const VEHICLE_CLASS_ORDER = ["Auto / small", "Car", "Bus / heavy"] as const
const VEHICLE_CLASS_COLORS: Record<string, string> = {
  "Auto / small": CHART_COLORS.primary,
  Car: CHART_COLORS.good,
  "Bus / heavy": CHART_COLORS.warning,
}
const HOURS_PER_DAY = 24

type ArmTotals = { fills: number; kg: number; byClass: Record<string, number> }

function totalsOf(rows: DispenserArmVehicleRow[]): ArmTotals {
  const byClass: Record<string, number> = {}
  let fills = 0
  let kg = 0
  for (const row of rows) {
    fills += row.fills
    kg += row.kg
    byClass[row.vehicleClass] = (byClass[row.vehicleClass] ?? 0) + row.fills
  }
  return { fills, kg, byClass }
}

function groupBy<T>(items: T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

// Station → dispenser → arm → vehicle category. Each group row holds the totals of
// its children. Rated capacity used divides gas sold by (active days × rating), so
// days without any fill never pull the figure down.
function buildArmTree(rows: DispenserArmVehicleRow[]): GroupedRow[] {
  const allFills = rows.reduce((total, row) => total + row.fills, 0)

  const cells = (
    name: string,
    totals: ArmTotals,
    ratedKg: number,
    parentFills: number,
    shareCaption: string,
    showMix: boolean
  ): GroupedRow["cells"] => {
    const utilization = utilizationPercent(totals.kg, ratedKg)
    const share = parentFills > 0 ? (totals.fills / parentFills) * 100 : 0
    return {
      name: { text: name, sort: name },
      fills: { text: formatInteger(totals.fills), sort: totals.fills },
      kg: { text: formatInteger(totals.kg), sort: totals.kg },
      ...(showMix && {
        mix: {
          text: "",
          sort: totals.fills > 0 ? (totals.byClass["Car"] ?? 0) / totals.fills : 0,
          segments: VEHICLE_CLASS_ORDER.map((vehicleClass) => ({
            label: vehicleClass,
            value: totals.byClass[vehicleClass] ?? 0,
            color: VEHICLE_CLASS_COLORS[vehicleClass],
          })),
        },
      }),
      utilization: {
        text: utilization === null ? "--" : formatPercent(utilization),
        sort: utilization ?? -1,
        percent: utilization ?? 0,
        color: CHART_COLORS.primary,
      },
      share: { text: formatPercent(share), sort: share, caption: shareCaption },
    }
  }

  return [...groupBy(rows, (row) => row.station)].map(([station, stationRows]) => {
    const ratedPerDay = getCapacityKgPerHour(station) * HOURS_PER_DAY
    const stationTotals = totalsOf(stationRows)
    const dispensers = groupBy(stationRows, (row) => row.serialNumber)

    return {
      id: `s:${station}`,
      cells: cells(
        getStationName(station),
        stationTotals,
        stationRows[0].stationDays * dispensers.size * ratedPerDay,
        allFills,
        "of total",
        true
      ),
      children: [...dispensers].map(([serial, dispenserRows]) => {
        const dispenserTotals = totalsOf(dispenserRows)
        const arms = groupBy(dispenserRows, (row) => row.side)
        return {
          id: `d:${station}|${serial}`,
          cells: cells(serial, dispenserTotals, dispenserRows[0].dispenserDays * ratedPerDay, stationTotals.fills, "of station", true),
          children: [...arms].map(([side, armRows]) => {
            const armTotals = totalsOf(armRows)
            const armRated = armRows[0].armDays * ratedPerDay
            return {
              id: `a:${station}|${serial}|${side}`,
              cells: cells(`Arm ${side}`, armTotals, armRated, dispenserTotals.fills, "of dispenser", true),
              children: [...armRows]
                .sort((a, b) => VEHICLE_CLASS_ORDER.indexOf(a.vehicleClass) - VEHICLE_CLASS_ORDER.indexOf(b.vehicleClass))
                .map((row) => ({
                  id: `c:${station}|${serial}|${side}|${row.vehicleClass}`,
                  cells: cells(row.vehicleClass, totalsOf([row]), armRated, armTotals.fills, "of arm", false),
                })),
            }
          }),
        }
      }),
    }
  })
}

export default async function CapacityPage({ searchParams }: CapacityPageProps) {
  await requireSession()

  const filters = await getDashboardFilters(await searchParams)
  if (!filters) {
    return (
      <DashboardPanel title="No fill data found">
        <p className="text-sm text-muted-foreground">
          Run db/002_dispenser_fills.sql in pgAdmin, then run npm run db:refresh.
        </p>
      </DashboardPanel>
    )
  }

  const { station, range } = filters
  const stationLabel =
    station === ALL_STATIONS ? "All stations" : getStationName(station)

  const bounds = await getFillDateBounds()
  const previousRange = bounds ? getComparisonRange(range, bounds.earliest) : null
  const hasComparison = previousRange !== null

  const [summary, armBreakdown, dailyVehicles, previousDailyVehicles] = await Promise.all([
    getDispenserSummary({ station, range }),
    getDispenserArmVehicleBreakdown({ station, range }),
    getDailyVehicles({ station, range }),
    previousRange
      ? getDailyVehicles({ station, range: previousRange })
      : Promise.resolve(null),
  ])

  const stationRows = summary.map((row) => {
    const ratedKgPerDay = getRatedCapacityKgPerDay(row.station, row.dispensers)
    const averageDailyKg = row.activeDays > 0 ? row.kg / row.activeDays : 0
    return {
      ...row,
      capacityKgPerHour: getCapacityKgPerHour(row.station),
      ratedKgPerDay,
      averageDailyKg,
      utilization: utilizationPercent(averageDailyKg, ratedKgPerDay),
    }
  })

  const totalDispensers = sumOf(stationRows, (row) => row.dispensers)
  const totalRatedKgPerDay = sumOf(stationRows, (row) => row.ratedKgPerDay)

  const averageDailyKg = averageActiveKg(dailyVehicles)
  const previousAverageDailyKg = previousDailyVehicles
    ? averageActiveKg(previousDailyVehicles)
    : null
  const utilization = utilizationPercent(averageDailyKg, totalRatedKgPerDay)
  const previousUtilization =
    previousAverageDailyKg === null
      ? null
      : utilizationPercent(previousAverageDailyKg, totalRatedKgPerDay)

  const dayUtilization = (day: DayKg) =>
    day.vehicles > 0 ? utilizationPercent(day.kg, totalRatedKgPerDay) : null

  const chartData = dailyVehicles.map((day, index) => {
    const previousDay = previousDailyVehicles?.[index]
    return {
      day: day.day,
      value: roundToOneDecimal(dayUtilization(day)),
      previousValue: previousDay ? roundToOneDecimal(dayUtilization(previousDay)) : null,
    }
  })
  const chartMax = Math.max(
    100,
    Math.ceil(
      Math.max(0, ...chartData.flatMap((point) => [point.value ?? 0, point.previousValue ?? 0]))
    )
  )

  const activeDayRates = dailyVehicles
    .filter((day) => day.vehicles > 0)
    .map((day) => ({ day: day.day, rate: dayUtilization(day) }))
    .filter((item): item is { day: string; rate: number } => item.rate !== null)
  const peakDay = activeDayRates.reduce<(typeof activeDayRates)[number] | null>(
    (top, item) => (top === null || item.rate > top.rate ? item : top),
    null
  )
  const lowestDay = activeDayRates.reduce<(typeof activeDayRates)[number] | null>(
    (bottom, item) => (bottom === null || item.rate < bottom.rate ? item : bottom),
    null
  )

  const tableRows: SortableRow[] = stationRows.map((row) => ({
    id: row.station,
    cells: {
      station: { text: getStationName(row.station), sort: getStationName(row.station) },
      utilization: {
        text: row.utilization === null ? "--" : formatPercent(row.utilization),
        sort: row.utilization ?? -1,
        percent: row.utilization ?? 0,
        color: CHART_COLORS.primary,
      },
      dispensers: { text: formatInteger(row.dispensers), sort: row.dispensers },
      capacityPerHour: {
        text: formatInteger(row.capacityKgPerHour),
        sort: row.capacityKgPerHour,
      },
      ratedPerDay: { text: formatInteger(row.ratedKgPerDay), sort: row.ratedKgPerDay },
      averageSales: {
        text: formatInteger(row.averageDailyKg),
        sort: row.averageDailyKg,
      },
    },
  }))

  const armTableRows = buildArmTree(armBreakdown)

  const metrics: Metric[] = [
    {
      label: "Dispensers",
      value: formatInteger(totalDispensers),
      note: "With at least one fill in this period",
    },
    {
      label: "Rated capacity per day",
      value: formatInteger(totalRatedKgPerDay),
      unit: "kg",
    },
    {
      label: "Average daily sales",
      value: formatInteger(averageDailyKg),
      unit: "kg",
      change: hasComparison && (
        <ChangeBadge
          change={relativeChange(averageDailyKg, previousAverageDailyKg)}
          unit="%"
        />
      ),
    },
    {
      label: "Peak day",
      value: peakDay ? formatPercent(peakDay.rate) : "--",
      note: peakDay ? formatDate(peakDay.day) : undefined,
    },
    {
      label: "Lowest active day",
      value: lowestDay ? formatPercent(lowestDay.rate) : "--",
      note: lowestDay ? formatDate(lowestDay.day) : "Days with fills only",
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Dispenser utilization"
        stationLabel={stationLabel}
        range={range}
        note="Rated capacity = dispensers × kg per hour × 24 hours. Utilization is the average daily gas sold divided by that capacity. Only days with fills are averaged."
      />

      <HeroPanel
        label="Utilization"
        value={utilization === null ? "--" : formatPercent(utilization)}
        change={
          hasComparison && (
            <ChangeBadge change={pointChange(utilization, previousUtilization)} unit="pp" />
          )
        }
        chips={[
          `${formatInteger(averageDailyKg)} kg sold per day`,
          `${formatInteger(totalRatedKgPerDay)} kg rated per day`,
          `${formatInteger(totalDispensers)} dispensers`,
        ]}
        footer={`${stationLabel} · ${formatDate(range.from)} to ${formatDate(range.to)}`}
        chartTitle="Utilization per day"
        chartDescription={
          hasComparison
            ? "This period against the period before it"
            : "No earlier period to compare with"
        }
      >
        <RateTrendChart
          data={chartData}
          label="Utilization"
          hasComparison={hasComparison}
          maxPercent={chartMax}
        />
      </HeroPanel>

      <KpiStrip metrics={metrics} />

      <DashboardPanel
        title={station === ALL_STATIONS ? "By station" : "Station detail"}
        description="Bar shows average daily sales as a share of rated capacity. Click a column heading to sort."
      >
        <SortableTable
          columns={[
            { key: "station", label: "Station", align: "left" },
            { key: "utilization", label: "Utilization" },
            { key: "dispensers", label: "Dispensers" },
            { key: "capacityPerHour", label: "Rated kg/hr each" },
            { key: "ratedPerDay", label: "Rated kg/day" },
            { key: "averageSales", label: "Avg daily sales (kg)" },
          ]}
          rows={tableRows}
        />
      </DashboardPanel>

      <DashboardPanel
        title="Dispenser utilization by arm and vehicle category"
        description="Open a station to see its dispensers, a dispenser to see its arms, and an arm to see vehicle categories. Every row shows the totals of the rows inside it. Rated capacity used = average gas sold per active day ÷ rated capacity per day (days with no fills are left out); arms and categories add up to their dispenser. Share of fills is the row's share of the level above. Vehicle type is estimated from fill size: auto up to 4 kg, car over 4 to 12 kg, heavy over 12 kg."
      >
        {armTableRows.length > 0 ? (
          <GroupedTable
            columns={[
              { key: "name", label: "Station / dispenser / arm", align: "left" },
              { key: "fills", label: "Fills" },
              { key: "kg", label: "Gas (kg)" },
              { key: "mix", label: "Vehicle mix" },
              { key: "utilization", label: "Rated capacity used" },
              { key: "share", label: "Share of fills" },
            ]}
            rows={armTableRows}
            levelNames={["Stations", "Dispensers", "Arms", "Vehicle categories"]}
            levelBarColors={[CHART_COLORS.primary, ...LEVEL_BAR_COLORS]}
            barLegendTitle="Rated capacity used"
            legends={[
              {
                title: "Vehicle mix (share of fills)",
                items: VEHICLE_CLASS_ORDER.map((vehicleClass) => ({
                  label: vehicleClass,
                  color: VEHICLE_CLASS_COLORS[vehicleClass],
                })),
              },
            ]}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            No arm-level dispenser readings were found for this station and date range.
          </p>
        )}
      </DashboardPanel>
    </div>
  )
}