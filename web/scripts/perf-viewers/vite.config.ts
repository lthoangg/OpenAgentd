/**
 * Builds only the viewer benchmark page (`index.html` here) with the app's
 * own Vite config, into `web/dist-perf-viewers`. Never part of the app build.
 *
 *   cd web && bun x vite build --config scripts/perf-viewers/vite.config.ts
 */
import path from 'path'
import base from '../../vite.config'

const web = path.resolve(import.meta.dirname, '../..')

export default {
  ...base,
  build: {
    ...base.build,
    outDir: path.resolve(web, 'dist-perf-viewers'),
    emptyOutDir: true,
    rolldownOptions: {
      ...base.build?.rolldownOptions,
      input: { viewers: path.resolve(import.meta.dirname, 'index.html') },
    },
  },
}
