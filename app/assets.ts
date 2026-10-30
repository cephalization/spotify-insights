import { createAssetServer } from 'remix/assets'

import { isProduction } from './env.ts'

// Remix compiles browser modules on demand from colocated `public/` directories; no bundler step.
export const assets = createAssetServer({
  basePath: '/assets',
  rootDir: process.cwd(),
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  allowPackages: ['remix'],
  denyFiles: ['app/**/*.test.*'],
  sourceMaps: isProduction ? undefined : 'external',
  minify: isProduction,
  fingerprint: isProduction,
  watch: false,
})

export const scriptEntry = await assets.getScriptEntry('app/actions/public/entry.ts')
