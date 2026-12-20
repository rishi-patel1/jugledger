import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'jug-ledger-offline-shell',
      apply: 'build',
      generateBundle(_options, bundle) {
        const assets = Object.keys(bundle).filter((name) => name.startsWith('assets/')).sort()
        const template = readFileSync(new URL('./src/offline-worker.js', import.meta.url), 'utf8')
        const version = createHash('sha256').update(template).update(assets.join('\n')).digest('hex').slice(0, 12)
        this.emitFile({
          type: 'asset',
          fileName: 'offline-worker.js',
          source: template.replace('__BUILD_ID__', version).replace('__PRECACHE_ASSETS__', JSON.stringify(assets.map((name) => `/${name}`))),
        })
      },
    },
  ],
})
