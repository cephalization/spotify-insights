const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const whole = new Intl.NumberFormat('en-US')

export function formatNumber(value: number) {
  return value >= 10_000 ? compact.format(value) : whole.format(value)
}

/** 93_784_000 → "26h 3m", 240_000 → "4m" */
export function formatDuration(ms: number) {
  let minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  let hours = Math.floor(minutes / 60)
  if (hours < 100) return `${hours}h ${minutes % 60}m`
  return `${whole.format(hours)}h`
}

export function formatMinutes(ms: number) {
  return whole.format(Math.round(ms / 60_000))
}

const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })

/** Calendar year of an instant in a time zone. */
export function yearOf(ms: number, timeZone: string) {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).year
}

export function formatRelative(ms: number, now = Date.now()) {
  let seconds = Math.round((ms - now) / 1000)
  let units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ]
  for (let [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}

export function formatDate(ms: number, timeZone?: string) {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone })
}

const LINKABLE_URI = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]+)$/

/** The item's Spotify page, or a Spotify search when there's no usable URI (e.g. basic-export plays). */
export function spotifyHref(uri: string | null | undefined, query: string) {
  let match = uri?.match(LINKABLE_URI)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : `https://open.spotify.com/search/${encodeURIComponent(query)}`
}
