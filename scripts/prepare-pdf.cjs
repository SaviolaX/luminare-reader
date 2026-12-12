const { cpSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const root = join(__dirname, '..')
for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
  const target = join(root, 'src/renderer/public/pdf-assets', name)
  mkdirSync(target, { recursive: true })
  cpSync(join(root, 'node_modules/pdfjs-dist', name), target, { recursive: true })
}
