import { clientEntry, navigate, on, type Handle } from 'remix/component'

// Preset chips are plain links (work without JS). The custom range panel hydrates so picking dates
// navigates immediately, through Remix's client navigation, instead of needing an Apply button.

interface RangePickerProps {
  basePath: string
  presets: { value: string; label: string }[]
  preset: string
  fromDate: string
  toDate: string
  /** Extra params to preserve (e.g. sort). */
  keep: Record<string, string>
}

export const RangePicker = clientEntry(import.meta.url, function RangePicker(handle: Handle<RangePickerProps>) {
  let customOpen = handle.props.preset === 'custom'

  function hrefFor(params: Record<string, string>) {
    let search = new URLSearchParams({ ...handle.props.keep, ...params })
    return `${handle.props.basePath}?${search}`
  }

  return () => {
    let { presets, preset, fromDate, toDate, basePath, keep } = handle.props

    return (
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex flex-wrap gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1">
          {presets
            .filter((option) => option.value !== 'custom')
            .map((option) => (
              <a
                key={option.value}
                href={hrefFor({ range: option.value })}
                class="chip"
                aria-current={option.value === preset ? 'page' : undefined}
              >
                {option.label}
              </a>
            ))}
          <button
            type="button"
            class="chip"
            aria-current={preset === 'custom' ? 'page' : undefined}
            aria-expanded={customOpen}
            mix={on('click', () => {
              customOpen = !customOpen
              handle.update()
            })}
          >
            Custom…
          </button>
        </div>

        {customOpen ? (
          <form
            method="get"
            action={basePath}
            class="flex items-center gap-2 animate-rise"
            mix={on('change', (event) => {
              let form = event.currentTarget
              let data = new FormData(form)
              let from = String(data.get('from') ?? '')
              let to = String(data.get('to') ?? '')
              if (from && to) navigate(hrefFor({ range: 'custom', from, to }))
            })}
          >
            {Object.entries(keep).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <input type="hidden" name="range" value="custom" />
            <label class="sr-only" htmlFor={`${handle.id}-from`}>
              From
            </label>
            <input id={`${handle.id}-from`} class="input" type="date" name="from" defaultValue={fromDate} />
            <span class="text-ink-500">→</span>
            <label class="sr-only" htmlFor={`${handle.id}-to`}>
              To
            </label>
            <input id={`${handle.id}-to`} class="input" type="date" name="to" defaultValue={toDate} />
            <noscript>
              <button class="btn-ghost" type="submit">
                Apply
              </button>
            </noscript>
          </form>
        ) : null}
      </div>
    )
  }
})
