import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Freeze both the byte count and the content hash at build time.
const bytes = path => readFileSync(new URL('./public/' + path, import.meta.url))
const manifest = JSON.parse(bytes('data/exercises_manifest.json'))
const paths = [
  'data/twin_mobile.json', 'data/exercises_manifest.json',
  ...manifest.exercises.map(({file}) => 'data/' + file),
  ...['male', 'female'].flatMap(gender =>
    ['bones', 'muscles'].map(layer => 'models/' + gender + '_' + layer + '.glb'))
]
const assets = Object.fromEntries(paths.map(path => {
  const file = bytes(path)
  return [path, {bytes: file.length, digest: createHash('sha256').update(file).digest('base64')}]
}))

export default {
  base: './',
  server: {host: 'localhost', port: 5180, strictPort: true},
  preview: {host: 'localhost', port: 4180, strictPort: true},
  define: {__TWIN_FILES__: JSON.stringify(assets)},
  build: {target: 'es2022', sourcemap: false}
}
