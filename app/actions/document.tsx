import type { Handle, RemixNode } from 'remix/component'
import { ImportMap } from 'remix/component/server'

import { scriptEntry } from '../assets.ts'
import { isProduction } from '../env.ts'

// /app.css is served with a one-hour cache, so its URL carries a hash of the built file: a deploy
// that changes the styles changes the URL, and nobody gets new markup with yesterday's CSS. The file
// is built before the server starts (`bun run start`); in development it's served no-cache instead.
const stylesheet = isProduction ? `/app.css?v=${Bun.hash(await Bun.file('public/app.css').bytes()).toString(36)}` : '/app.css'

export interface DocumentProps {
  children?: RemixNode
  head?: RemixNode
  title?: string
}

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let { children, head, title } = handle.props
    let { href, importMap, preloads } = scriptEntry

    return (
      <html lang="en" class="dark">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="dark" />
          <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
          <link rel="stylesheet" href={stylesheet} />
          <title>{title ? `${title} · Spotify Insights` : 'Spotify Insights'}</title>
          {head}
          <ImportMap value={importMap} />
          {preloads.map((preloadHref) => (
            <link key={preloadHref} rel="modulepreload" href={preloadHref} />
          ))}
          <script type="module" src={href}></script>
        </head>
        <body class="min-h-dvh">{children}</body>
      </html>
    )
  }
}
