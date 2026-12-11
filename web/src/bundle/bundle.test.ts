// @vitest-environment node
// Guards what ships in the production bundle. Runs a real Vite build in memory,
// so it is slower than the unit tests (a few seconds). It needs the compiled
// physics module: run `npm run build:wasm` first.
import { describe, it, expect, beforeAll } from 'vitest'
import { build, type Rollup } from 'vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'path'
import { requireWasm } from '../../e2e/global-setup'

type Chunk = Rollup.OutputChunk
type Asset = Rollup.OutputAsset

let chunks: Chunk[] = []
let assets: Asset[] = []

beforeAll(async () => {
  requireWasm()
  const out = await build({
    root: resolve(__dirname, '../..'),
    logLevel: 'silent',
    build: { write: false },
  }) as Rollup.RollupOutput | Rollup.RollupOutput[]
  const files = (Array.isArray(out) ? out : [out]).flatMap(o => o.output)
  chunks = files.filter((f): f is Chunk => f.type === 'chunk')
  assets = files.filter((f): f is Asset => f.type === 'asset')
}, 120_000)

const modulesOf = (c: Chunk) => Object.keys(c.modules)

// Strings that three.js, three-render-objects and 3d-force-graph keep in their
// built code, where a rename of a module path could not hide them.
const LIBRARY_MARKERS = [
  'THREE.WebGLRenderer',
  'THREE.Matrix4',
  'isWebGLRenderer',
  'OrbitControls',
  'three-render-objects',
  'nodeThreeObject',
  'linkDirectionalParticles',
]
const LIBRARY_PACKAGES = /node_modules\/(three|3d-force-graph|three-forcegraph|three-render-objects|three-spritetext)\//

// Rule: the build contains no three.js code.
describe('Library-Is-Gone: the build holds no three.js or 3d-force-graph code', () => {
  it('produced chunks to inspect', () => {
    expect(chunks.length).toBeGreaterThan(1)
  })

  it('bundles no module from those packages', () => {
    expect(chunks.flatMap(modulesOf).filter(m => LIBRARY_PACKAGES.test(m))).toEqual([])
  })

  it.each(LIBRARY_MARKERS)('has no built chunk containing %s', marker => {
    expect(chunks.filter(c => c.code.includes(marker)).map(c => c.fileName)).toEqual([])
  })
})

describe('production bundle', () => {
  it('loads the graph as its own chunk, so the search bar renders first', () => {
    const entry = chunks.filter(c => c.isEntry)
    expect(entry.length).toBe(1)
    const graph = chunks.find(c => c.name === 'mf-force-graph')
    expect(graph, 'a chunk named mf-force-graph').toBeDefined()
    expect(graph!.isEntry).toBe(false)
    expect(modulesOf(entry[0]).filter(m => m.endsWith('/src/components/mf-force-graph.ts'))).toEqual([])
    expect(modulesOf(graph!).some(m => m.endsWith('/src/components/mf-force-graph.ts'))).toBe(true)
    expect(entry[0].dynamicImports).toEqual(expect.arrayContaining([graph!.fileName]))
  })

  it('ships the physics module as a file beside the chunks', () => {
    const wasm = assets.filter(a => /\.wasm$/.test(a.fileName))
    expect(wasm.map(a => a.fileName)).toEqual([expect.stringMatching(/^assets\/physics-.*\.wasm$/)])
    expect(wasm[0].source.length).toBeGreaterThan(0)
  })

  // Vite counts kB as 1000 bytes; its default warning limit is 500.
  it('keeps every chunk under 500 kB', () => {
    for (const c of chunks) {
      expect(Buffer.byteLength(c.code) / 1000, c.fileName).toBeLessThanOrEqual(500)
    }
  })
})

// Rule: package.json lists as a runtime dependency only what the app ships; the
// speed-test page and the tests run from devDependencies.
describe('Dependencies-Match-The-Bundle', () => {
  const { dependencies } = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as { dependencies: Record<string, string> }

  // lit is a bundle of packages; its own folder holds only re-exports.
  const shippedAs = (name: string) => name === 'lit' ? ['lit-html', 'lit-element', '@lit/reactive-element'] : [name]

  it.each(Object.keys(dependencies))('ships %s in a chunk', name => {
    const modules = chunks.flatMap(modulesOf)
    const shipped = shippedAs(name).some(pkg => modules.some(m => m.includes(`/node_modules/${pkg}/`)))
    expect(shipped, `${name} is in dependencies but no chunk holds it`).toBe(true)
  })
})
