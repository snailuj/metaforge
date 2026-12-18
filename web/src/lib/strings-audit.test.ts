// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { FluentResource } from '@fluent/bundle'
import { FOREST_ERROR_KINDS } from '@/api/client'

// The single source: the API serves this for GET /strings/v1/ui.ftl (HandleStrings),
// and the Vite dev server proxies /strings to the API rather than serving a copy.
const SERVED = new URL('../../../strings/v1/ui.en-GB.ftl', import.meta.url)
const SRC = new URL('../', import.meta.url)

// Template-literal ids can't be read from source, so each prefix declares its values.
// register/connotation: CHECK constraints in data-pipeline/scripts/enrich_pipeline.py,
// minus 'neutral', which mf-results-panel never renders.
const DYNAMIC_IDS: Record<string, string[]> = {
  'rarity-': ['common', 'unusual', 'rare'],
  'register-': ['formal', 'informal', 'slang'],
  'connotation-': ['positive', 'negative'],
  // 'busy' is excluded: mf-forest-panel asks for its two ids by literal.
  'forest-error-': FOREST_ERROR_KINDS.filter((k) => k !== 'busy'),
}

function messageIds(file: URL): string[] {
  return new FluentResource(readFileSync(file, 'utf-8')).body.map((entry) => entry.id)
}

/** Every getString id referenced by non-test source, with template prefixes expanded. */
function idsUsedByUi(): string[] {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf-8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  const ids: string[] = []
  for (const file of files) {
    const source = readFileSync(new URL(file, SRC), 'utf-8')
    for (const [, arg] of source.matchAll(/(?<!function )\bgetString\(\s*([^,)]*)/g)) {
      const literal = arg.match(/^(['"`])([^'"`$]+)\1$/)
      const prefix = arg.match(/^`([^`$]*)\$\{/)
      if (literal) ids.push(literal[2])
      else if (prefix && DYNAMIC_IDS[prefix[1]]) ids.push(...DYNAMIC_IDS[prefix[1]].map((v) => prefix[1] + v))
      else ids.push(`<unauditable in ${file}: getString(${arg})>`)
    }
  }
  return ids
}

describe('UI strings audit', () => {
  it('served file defines every id the UI uses', () => {
    const served = new Set(messageIds(SERVED))
    const used = idsUsedByUi()
    expect(used.length).toBeGreaterThan(0)
    expect(used.filter((id) => !served.has(id))).toEqual([])
  })
})

// Components render before initStrings resolves, and Lit only re-renders a
// component whose own properties change, so each one that shows strings must
// subscribe to the load or it keeps showing raw ids (the home-page progress panel did).
describe('strings load re-render', () => {
  it('every Lit component that calls getString registers a StringsController', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf-8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    const components = files.filter((f) => {
      const source = readFileSync(new URL(f, SRC), 'utf-8')
      return /extends LitElement/.test(source) && /\bgetString\(/.test(source)
    })
    expect(components.length).toBeGreaterThan(0) // baseline: the scan found components
    const missing = components.filter((f) => !/new StringsController\(this\)/.test(readFileSync(new URL(f, SRC), 'utf-8')))
    expect(missing).toEqual([])
  })
})
