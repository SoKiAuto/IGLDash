import type { CompressorDayRow } from "@/lib/queries/compressors"

// Same rule as the Compressor utilization page: hours run, divided by 24 hours
// for every day a compressor ran. Days with zero running hours are left out.
const HOURS_PER_DAY = 24

// Percent from 0 to 100, or null when no compressor reported anything.
export function compressorUtilization(rows: CompressorDayRow[]) {
  const running = rows.filter((row) => row.runHours > 0)
  if (running.length === 0) return null
  const runHours = running.reduce((total, row) => total + row.runHours, 0)
  return (runHours / (running.length * HOURS_PER_DAY)) * 100
}

export function countCompressors(rows: CompressorDayRow[]) {
  return new Set(rows.map((row) => `${row.station}|${row.unit}`)).size
}