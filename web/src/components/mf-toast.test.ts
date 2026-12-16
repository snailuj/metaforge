import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MfToast } from './mf-toast'

describe('MfToast', () => {
  let el: MfToast

  beforeEach(async () => {
    vi.useFakeTimers()
    el = new MfToast()
    document.body.appendChild(el)
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.useRealTimers()
  })

  it('is defined as a custom element', () => {
    expect(MfToast).toBeDefined()
  })

  it('renders with aria-live="polite" and role="status"', () => {
    const div = el.shadowRoot!.querySelector('.toast')
    expect(div?.getAttribute('role')).toBe('status')
    expect(div?.getAttribute('aria-live')).toBe('polite')
  })

  // Rule: a failure is announced at once in an alert, never also as a polite
  // status, and the next ordinary message goes back to the polite status.
  it('announces an alert-toned message in the alert region only', async () => {
    const status = () => el.shadowRoot!.querySelector('[role="status"]')!
    const alert = () => el.shadowRoot!.querySelector('[role="alert"]')!
    expect(alert().textContent).toBe('')
    el.show('It failed', 1000, 'alert')
    await el.updateComplete
    expect(alert().textContent).toBe('It failed')
    expect(status().getAttribute('aria-hidden')).toBe('true')
    // Still painted in the one visible toast.
    expect(el.shadowRoot!.querySelector('.toast.visible')?.textContent).toContain('It failed')

    el.show('Done', 1000)
    await el.updateComplete
    expect(alert().textContent).toBe('')
    expect(status().hasAttribute('aria-hidden')).toBe(false)
    expect(status().textContent).toContain('Done')
  })

  // Rule: the toast fades only for visitors who have not asked for less motion.
  it('keeps its fade inside the reduced-motion guard', () => {
    const css = (MfToast.styles as unknown as { cssText: string }).cssText
    const guarded = css.match(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n {4}\}/)?.[0] ?? ''
    expect(css.match(/transition:/g)?.length ?? 0).toBeGreaterThan(0)
    expect(guarded.match(/transition:/g)?.length ?? 0).toBe(css.match(/transition:/g)!.length)
  })

  it('shows message and hides after duration', async () => {
    el.show('Copied!')
    await el.updateComplete

    const div = el.shadowRoot!.querySelector('.toast')
    expect(div?.classList.contains('visible')).toBe(true)
    expect(div?.textContent).toContain('Copied!')

    vi.advanceTimersByTime(1600)
    await el.updateComplete
    expect(div?.classList.contains('visible')).toBe(false)
  })

  it('clears timer on disconnect', () => {
    el.show('Test', 5000)
    document.body.removeChild(el)
    // Should not throw — timer was cleaned up
    vi.advanceTimersByTime(6000)
    // Re-add for afterEach cleanup
    document.body.appendChild(el)
  })

  it('respects custom duration', async () => {
    el.show('Custom duration', 500)
    await el.updateComplete

    const div = el.shadowRoot!.querySelector('.toast')
    expect(div?.classList.contains('visible')).toBe(true)

    vi.advanceTimersByTime(500)
    await el.updateComplete
    expect(div?.classList.contains('visible')).toBe(false)
  })

  it('multiple show() calls reset timer', async () => {
    el.show('First message', 1000)
    await el.updateComplete

    const div = el.shadowRoot!.querySelector('.toast')
    expect(div?.classList.contains('visible')).toBe(true)

    vi.advanceTimersByTime(800)
    expect(div?.classList.contains('visible')).toBe(true)

    el.show('Second message', 1000)
    await el.updateComplete
    expect(div?.textContent).toContain('Second message')

    vi.advanceTimersByTime(500)
    await el.updateComplete
    expect(div?.classList.contains('visible')).toBe(true)

    vi.advanceTimersByTime(600)
    await el.updateComplete
    expect(div?.classList.contains('visible')).toBe(false)
  })
})
