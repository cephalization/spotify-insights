import type { Handle } from 'remix/component'

import type { User } from '../../lib/users.ts'
import { routes } from '../../routes.ts'
import { AppShell } from '../../ui/layout.tsx'
import { AppleMusicConnect } from '../../ui/public/apple-music-connect.tsx'

export function AppleConnectPage(handle: Handle<{ user: User; developerToken: string }>) {
  return () => (
    <AppShell user={handle.props.user} section="transfer" title="Connect Apple Music">
      <div class="card max-w-xl space-y-4 p-6">
        <p class="text-sm text-ink-400">
          Apple opens a sign-in window. Once you allow access, this app gets a Music User Token that can search the catalog and
          create playlists in your library. The token is encrypted at rest and lasts about six months; after that you'll need
          to reconnect. You need an active Apple Music subscription.
        </p>
        <AppleMusicConnect
          developerToken={handle.props.developerToken}
          tokenAction={routes.transfer.connectToken.href({ service: 'apple' })}
          appName="Spotify Insights"
        />
        <p class="text-xs text-ink-500">
          <a href={routes.transfer.index.href()} class="underline">
            Back to Transfer
          </a>
        </p>
      </div>
    </AppShell>
  )
}
