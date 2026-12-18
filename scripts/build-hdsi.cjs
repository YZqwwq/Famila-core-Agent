const path = require('node:path')
// With core.symlinks=false the source link contains only its target path.
// Always package the real shared implementation, including on Windows.
require('node:fs').copyFileSync(
  path.resolve(__dirname, '../apps/mobile-web/tenant-schema.cjs'),
  path.resolve(__dirname, '../dist/runtime/hdsi/tenant-schema.cjs')
)
require('esbuild').buildSync({
  entryPoints: [path.resolve(__dirname, '../vendor/hdsi/entry.ts')],
  outfile: path.resolve(__dirname, '../dist/hdsi/upstream.cjs'),
  bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  tsconfigRaw: { compilerOptions: { target: 'ES2022', experimentalDecorators: true } }
})
