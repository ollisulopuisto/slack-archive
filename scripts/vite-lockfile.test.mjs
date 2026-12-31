import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const npmVersions = Object.entries(JSON.parse(read('package-lock.json')).packages)
  .filter(([path]) => /(?:^|\/)node_modules\/vite$/.test(path))
  .map(([, entry]) => entry.version)

test('npm lockfile contains only patched Vite 8 versions', () => {
  assert.ok(npmVersions.length > 0, 'no Vite entry found in npm lockfile')
  const outOfRange = npmVersions.filter((version) => {
    const parts = /^8\.(\d+)\.(\d+)$/.exec(version)
    return !parts || (Number(parts[1]) < 3) || (Number(parts[1]) === 3 && Number(parts[2]) < 7)
  })
  assert.deepEqual(outOfRange, [])
})
