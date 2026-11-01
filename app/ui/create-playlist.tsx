import type { Handle } from 'remix/component'

import { SPOTIFY_DESTINATION_ID } from '../lib/transfer/spotify.ts'
import { routes } from '../routes.ts'
import { PendingForm } from './public/pending-form.tsx'

/** One click: creates a private playlist in the user's Spotify account and opens its progress page. */
export function CreatePlaylistButton(handle: Handle<{ source: string; label: string; buttonClass?: string; class?: string }>) {
  return () => (
    <PendingForm
      action={routes.transfer.start.href()}
      class={handle.props.class}
      buttonClass={handle.props.buttonClass}
      label={handle.props.label}
      pendingLabel="Creating…"
    >
      <input type="hidden" name="source" value={handle.props.source} />
      <input type="hidden" name="destination" value={SPOTIFY_DESTINATION_ID} />
    </PendingForm>
  )
}
