// Date ranges for the dashboard, computed with Temporal (native in Bun 1.4) in the user's time zone
// so "this week" and day buckets line up with when they actually listened.

export const RANGE_PRESETS = {
  '4w': 'Last 4 weeks',
  '6m': 'Last 6 months',
  '1y': 'Last 12 months',
  ytd: 'This year',
  all: 'All time',
  custom: 'Custom',
} as const

export type RangePreset = keyof typeof RANGE_PRESETS
export type Bucket = 'day' | 'week' | 'month'

export interface DateRange {
  preset: RangePreset
  /** Inclusive start, ms epoch. */
  from: number
  /** Exclusive end, ms epoch. */
  to: number
  /** Inclusive calendar dates for display and form inputs. */
  fromDate: string
  toDate: string
  label: string
  bucket: Bucket
}


function parseDate(value: string | null): Temporal.PlainDate | null {
  if (!value) return null
  try {
    return Temporal.PlainDate.from(value)
  } catch {
    return null
  }
}

export function resolveRange(
  params: URLSearchParams,
  bounds: { first: number | null; last: number | null },
  { timeZone = Temporal.Now.timeZoneId(), today }: { timeZone?: string; today?: Temporal.PlainDate } = {},
): DateRange {
  today ??= Temporal.Now.plainDateISO(timeZone)
  let startOfDay = (date: Temporal.PlainDate) => date.toZonedDateTime({ timeZone }).epochMilliseconds
  let toPlainDate = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainDate()

  let preset = (params.get('range') ?? '4w') as RangePreset
  if (!(preset in RANGE_PRESETS)) preset = '4w'

  let end = today
  let start: Temporal.PlainDate
  switch (preset) {
    case '4w':
      start = today.subtract({ days: 27 })
      break
    case '6m':
      start = today.subtract({ months: 6 }).add({ days: 1 })
      break
    case '1y':
      start = today.subtract({ years: 1 }).add({ days: 1 })
      break
    case 'ytd':
      start = today.with({ month: 1, day: 1 })
      break
    case 'all':
      start = bounds.first ? toPlainDate(bounds.first) : today.subtract({ years: 1 })
      end = bounds.last ? toPlainDate(bounds.last) : today
      break
    case 'custom': {
      let from = parseDate(params.get('from'))
      let to = parseDate(params.get('to'))
      end = to ?? today
      start = from ?? end.subtract({ days: 27 })
      if (Temporal.PlainDate.compare(start, end) > 0) [start, end] = [end, start]
      break
    }
  }

  let days = start.until(end).total({ unit: 'days', relativeTo: start }) + 1
  let bucket: Bucket = days <= 62 ? 'day' : days <= 400 ? 'week' : 'month'

  return {
    preset,
    from: startOfDay(start),
    to: startOfDay(end.add({ days: 1 })),
    fromDate: start.toString(),
    toDate: end.toString(),
    label: preset === 'custom' || preset === 'all' ? formatSpan(start, end) : RANGE_PRESETS[preset],
    bucket,
  }
}

function formatSpan(start: Temporal.PlainDate, end: Temporal.PlainDate) {
  let format = (date: Temporal.PlainDate) =>
    date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  return `${format(start)} – ${format(end)}`
}

/** Every bucket key between from and to, so charts show gaps as zero instead of skipping them. */
export function bucketKeys(range: DateRange): string[] {
  let keys: string[] = []
  let cursor = Temporal.PlainDate.from(range.fromDate)
  let end = Temporal.PlainDate.from(range.toDate)

  if (range.bucket === 'week') cursor = cursor.subtract({ days: cursor.dayOfWeek - 1 })
  if (range.bucket === 'month') cursor = cursor.with({ day: 1 })

  while (Temporal.PlainDate.compare(cursor, end) <= 0) {
    keys.push(range.bucket === 'month' ? cursor.toPlainYearMonth().toString() : cursor.toString())
    cursor = cursor.add(range.bucket === 'day' ? { days: 1 } : range.bucket === 'week' ? { weeks: 1 } : { months: 1 })
  }
  return keys
}

export function formatBucket(key: string, bucket: Bucket) {
  if (bucket === 'month') {
    // PlainYearMonth localizes oddly ("2024 May"); format the first of the month instead.
    return Temporal.PlainYearMonth.from(key).toPlainDate({ day: 1 }).toLocaleString('en-US', { month: 'short', year: 'numeric' })
  }
  let date = Temporal.PlainDate.from(key)
  return (bucket === 'week' ? 'Week of ' : '') + date.toLocaleString('en-US', { month: 'short', day: 'numeric' })
}

/** Search params that reproduce a range, for links that preserve the current selection. */
export function rangeParams(range: DateRange): Record<string, string> {
  return range.preset === 'custom'
    ? { range: 'custom', from: range.fromDate, to: range.toDate }
    : { range: range.preset }
}
