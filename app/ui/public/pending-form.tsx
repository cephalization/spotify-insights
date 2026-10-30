import { clientEntry, on, type Handle, type RemixNode } from 'remix/component'

// A native form that disables its submit button and swaps the label while the request is in flight.
// Without JS it's still a plain form post; with JS, Remix's navigation intercepts the submission.

interface PendingFormProps {
  action: string
  method?: 'get' | 'post'
  encType?: string
  class?: string
  buttonClass?: string
  label: string
  pendingLabel: string
  children?: RemixNode
}

export const PendingForm = clientEntry(import.meta.url, function PendingForm(handle: Handle<PendingFormProps>) {
  let pending = false

  // Reset if the page is restored from bfcache after a submission.
  handle.queueTask(() => {
    window.addEventListener(
      'pageshow',
      () => {
        pending = false
        handle.update()
      },
      { signal: handle.signal },
    )
  })

  return () => {
    let props = handle.props
    return (
      <form
        action={props.action}
        method={props.method ?? 'post'}
        encType={props.encType}
        class={props.class}
        mix={on('submit', () => {
          pending = true
          handle.update()
        })}
      >
        {props.children}
        <button type="submit" class={props.buttonClass ?? 'btn-primary'} disabled={pending} aria-busy={pending}>
          {pending ? (
            <>
              <span class="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
              {props.pendingLabel}
            </>
          ) : (
            props.label
          )}
        </button>
      </form>
    )
  }
})
