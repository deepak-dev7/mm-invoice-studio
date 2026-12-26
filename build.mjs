import {build} from 'esbuild'
import {mkdir,copyFile} from 'node:fs/promises'
await mkdir('dist',{recursive:true})
await Promise.all([
  build({entryPoints:['src/main.ts','src/preload.ts','src/core.ts','src/db.ts','src/ledger-model.ts','src/ledger-export.ts'],outdir:'dist',bundle:true,platform:'node',external:['electron','exceljs']}),
  build({entryPoints:['src/ui.tsx'],outdir:'dist',bundle:true,platform:'browser',minify:true}),
  copyFile('src/index.html','dist/index.html')
])
