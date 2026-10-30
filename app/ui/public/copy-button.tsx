import { clientEntry, on, type Handle } from 'remix/component'

export const CopyButton = clientEntry(import.meta.url, function CopyButton(handle: Handle<{ text: string }>) {
  let copied = false

  return () => (
    <button
      type="button"
      class="rounded-md border border-white/10 px-2 py-1 text-xs text-ink-200 transition hover:bg-white/10"
      mix={on('click', async (_event, signal) => {
        await navigator.clipboard.writeText(handle.props.text)
        if (signal.aborted) return
        copied = true
        await handle.update()
        setTimeout(() => {
          copied = false
          handle.update()
        }, 1500)
      })}
    >
      {copied ? 'Copied ✓' : 'Copy'}
    </button>
  )
})
