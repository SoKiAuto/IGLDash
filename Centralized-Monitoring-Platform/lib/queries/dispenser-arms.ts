import { Prisma } from "@/app/generated/prisma/client"
import type { DateRange } from "@/lib/date-range"
import { prisma } from "@/lib/prisma"
import { ALL_STATIONS, type StationFilter } from "@/lib/stations"

export type DispenserArmVehicleRow = {
  station: string
  serialNumber: string
  side: string
  vehicleClass: "Auto / small" | "Car" | "Bus / heavy"
  fills: number
  kg: number
  fillSharePercent: number
  // Days with at least one fill (zero days are left out of every average).
  armDays: number
  dispenserDays: number
  stationDays: number
}

export async function getDispenserArmVehicleBreakdown(params: {
  station: StationFilter
  range: DateRange
}): Promise<DispenserArmVehicleRow[]> {
  const { station, range } = params
  const stationCondition =
    station === ALL_STATIONS
      ? Prisma.empty
      : Prisma.sql`AND station_name = ${station}`

  return prisma.$queryRaw<DispenserArmVehicleRow[]>(Prisma.sql`
    WITH parsed AS (
      SELECT
        station_name AS station,
        NULLIF(btrim(serial_number), '') AS serial_number,
        COALESCE(NULLIF(btrim(side), ''), 'Unknown') AS side,
        CASE
          WHEN end_date_time ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}'
          THEN substring(end_date_time from 1 for 19)::timestamp
        END AS ended_at,
        CASE
          WHEN btrim(quantity) ~ '^[0-9]+([.][0-9]+)?$'
          THEN btrim(quantity)::numeric
        END AS quantity_kg
      FROM dispenser_readings
      WHERE station_name IS NOT NULL
        AND end_date_time >= ${range.from}::date::text
        AND end_date_time < (${range.to}::date + 1)::text
        ${stationCondition}
    ),
    classified AS (
      SELECT
        station,
        serial_number,
        side,
        CASE
          WHEN quantity_kg <= 4 THEN 'Auto / small'
          WHEN quantity_kg <= 12 THEN 'Car'
          ELSE 'Bus / heavy'
        END AS vehicle_class,
        quantity_kg,
        ended_at::date AS day
      FROM parsed
      WHERE ended_at >= ${range.from}::date
        AND ended_at < ${range.to}::date + 1
        AND serial_number IS NOT NULL
        AND quantity_kg IS NOT NULL
        AND quantity_kg > 0
    ),
    grouped AS (
      SELECT
        station,
        serial_number,
        side,
        vehicle_class,
        COUNT(*)::int AS fills,
        SUM(quantity_kg)::float8 AS kg
      FROM classified
      GROUP BY station, serial_number, side, vehicle_class
    ),
    arm_days AS (
      SELECT station, serial_number, side, COUNT(DISTINCT day)::int AS days
      FROM classified GROUP BY station, serial_number, side
    ),
    dispenser_days AS (
      SELECT station, serial_number, COUNT(DISTINCT day)::int AS days
      FROM classified GROUP BY station, serial_number
    ),
    station_days AS (
      SELECT station, COUNT(DISTINCT day)::int AS days
      FROM classified GROUP BY station
    )
    SELECT
      g.station,
      g.serial_number AS "serialNumber",
      g.side,
      g.vehicle_class AS "vehicleClass",
      g.fills,
      g.kg,
      ROUND(
        g.fills::numeric * 100
        / NULLIF(SUM(g.fills) OVER (PARTITION BY g.station, g.serial_number, g.side), 0),
        1
      )::float8 AS "fillSharePercent",
      a.days AS "armDays",
      d.days AS "dispenserDays",
      s.days AS "stationDays"
    FROM grouped AS g
    JOIN arm_days AS a USING (station, serial_number, side)
    JOIN dispenser_days AS d USING (station, serial_number)
    JOIN station_days AS s USING (station)
    ORDER BY g.station, g.serial_number, g.side, g.vehicle_class
  `)
}
