import { describe, it, expect, afterEach } from 'vitest'
import { MfNavHeader } from './mf-nav-header'

// The bar across the top of the page: the name links to the front page, the
// search sits in the middle and the source link at the end (both slotted in by
// mf-app, which owns them). It only says that the front page was asked for;
// mf-app decides what that does.

async function mount(props: Partial<Pick<MfNavHeader, 'current' | 'name' | 'label'>> = {}): Promise<MfNavHeader> {
  const el = new MfNavHeader()
  Object.assign(el, { name: 'Metaforge', label: 'Metaforge front page', ...props })
  el.innerHTML = '<input class="middle-thing"><a slot="end" class="end-thing" href="https://example.org">x</a>'
  document.body.appendChild(el)
  await el.updateComplete
  return el
}

const homeLink = (el: MfNavHeader) => el.shadowRoot!.querySelector<HTMLAnchorElement>('header a.home')!

afterEach(() => { document.body.innerHTML = '' })

describe('mf-nav-header', () => {
  // Rule: the bar is the page's header landmark, and its first control is a real link to the front page, named in words.
  it('is a header landmark led by a named link to the front page', async () => {
    const el = await mount()
    const header = el.shadowRoot!.querySelector('header')!
    expect(header).not.toBeNull()
    const link = homeLink(el)
    expect(header.querySelector('a, button')).toBe(link)
    expect(link.getAttribute('href')).toBe('#/')
    expect(link.getAttribute('aria-label')).toBe('Metaforge front page')
    expect(link.textContent!.trim()).toBe('Metaforge') // the visible name starts the spoken one
    expect(link.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true')
  })

  // Rule: the link says it is the current page only while the front page shows.
  it('marks the link as the current page only on the front page', async () => {
    const el = await mount({ current: false })
    expect(homeLink(el).hasAttribute('aria-current')).toBe(false)
    el.current = true
    await el.updateComplete
    expect(homeLink(el).getAttribute('aria-current')).toBe('page')
    el.current = false
    await el.updateComplete
    expect(homeLink(el).hasAttribute('aria-current')).toBe(false)
  })

  const press = (el: MfNavHeader, init: MouseEventInit) => {
    const asked: Event[] = []
    el.addEventListener('mf-home', e => asked.push(e))
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...init })
    homeLink(el).dispatchEvent(click)
    return { asked, prevented: click.defaultPrevented }
  }

  // Rule: a plain press (mouse, tap or Enter) asks the app for the front page instead
  // of leaving it to the browser; a press the browser reads as "open elsewhere" is left to it.
  it('asks for the front page on a plain press and leaves other presses to the browser', async () => {
    const el = await mount()
    const plain = press(el, { button: 0 })
    expect(plain.asked).toHaveLength(1)
    expect(plain.asked[0]).toMatchObject({ bubbles: true, composed: true })
    expect(plain.prevented).toBe(true)

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const other = press(el, { button: 0, ...init })
      expect(other.asked, JSON.stringify(init)).toHaveLength(0)
      expect(other.prevented, JSON.stringify(init)).toBe(false)
    }
  })

  // Rule: whatever mf-app slots in lands in the middle (the search) or at the end (the source link).
  it('places slotted content in the middle and at the end', async () => {
    const el = await mount()
    const middle = el.shadowRoot!.querySelector<HTMLSlotElement>('.middle slot:not([name])')!
    const end = el.shadowRoot!.querySelector<HTMLSlotElement>('.end slot[name="end"]')!
    expect(middle.assignedElements().map(e => e.className)).toEqual(['middle-thing'])
    expect(end.assignedElements().map(e => e.className)).toEqual(['end-thing'])
  })

  // Rule: the link can be seen by keyboard, is big enough to tap, moves only for
  // visitors who allow motion, and takes its colours from the tokens.
  it('has a gold focus ring, a 44px target, guarded motion and token colours', () => {
    const css = (MfNavHeader.styles as { cssText: string }).cssText.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }))
    const rule = (sel: string) => rules.filter(r => r.sel === sel).map(r => r.body).join(';')
    expect(rule('.home:focus-visible')).toMatch(/outline:\s*2px solid var\(--colour-accent-gold\)/)
    expect(rule('.home')).toMatch(/min-block-size:\s*2\.75rem/)
    expect(rule('.home')).toMatch(/min-inline-size:\s*2\.75rem/)
    for (const r of rules) expect(r.body, r.sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    const guarded = css.match(/@media \(prefers-reduced-motion: no-preference\)\s*\{([^{}]*\{[^{}]*\})*\s*\}/g)?.join('') ?? ''
    const moving = rules.filter(r => /transition|animation/.test(r.body))
    expect(moving.length).toBeGreaterThan(0)
    for (const r of moving) expect(guarded, r.sel).toContain(r.body.trim())
  })
})
