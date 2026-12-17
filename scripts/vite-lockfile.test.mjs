import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const npmVersions = Object.entries(JSON.parse(read('package-lock.json')).packages)
  .filter(([path]) => /(?:^|\/)node_modules\/vite$/.test(path))
  .map(([, entry]) => entry.version)
const yarnVersions = [...read('yarn.lock').matchAll(/^"?vite@[^\n]*:\r?\n  version "([^"]+)"/gm)]
  .map(([, version]) => version)

for (const [lock, versions] of [['npm', npmVersions], ['Yarn', yarnVersions]]) {
  test(`${lock} lockfile contains only patched Vite 8 versions`, () => {
    assert.ok(versions.length > 0, `no Vite entry found in ${lock} lockfile`)
    const outOfRange = versions.filter((version) => {
      const parts = /^8\.(\d+)\.(\d+)$/.exec(version)
      return !parts || (Number(parts[1]) < 3) || (Number(parts[1]) === 3 && Number(parts[2]) < 7)
    })
    assert.deepEqual(outOfRange, [])
  })
}
