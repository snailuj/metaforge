// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireWasm } from '../../e2e/global-setup'

// Rule: the e2e run stops at once, saying what to run, when the physics module is
// not built; the specs would otherwise only time out waiting for a graph.
describe('Playwright global setup', () => {
  it('fails at once, naming the build command, when the physics module is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mf-wasm-'))
    try {
      expect(() => requireWasm(join(dir, 'physics.wasm'))).toThrow(/run npm run build:wasm first/)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('passes when the module is there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mf-wasm-'))
    try {
      writeFileSync(join(dir, 'physics.wasm'), new Uint8Array([0, 0x61, 0x73, 0x6d]))
      expect(() => requireWasm(join(dir, 'physics.wasm'))).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('looks where build:wasm puts the module, and playwright runs it', async () => {
    const mod = await import('../../e2e/global-setup')
    expect(mod.WASM_PATH).toMatch(/src\/perf\/wasm\/physics\.wasm$/)
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(join(__dirname, '../../playwright.config.ts'), 'utf8')).toMatch(/globalSetup:\s*'\.\/e2e\/global-setup\.ts'/)
  })
})
