import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTheme } from './theme'

function ThemeHarness() {
  const { theme, toggleTheme } = useTheme()
  return (
    <button type="button" onClick={toggleTheme}>
      Theme: {theme}
    </button>
  )
}

describe('useTheme', () => {
  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset.theme
    // No stored preference and no system light preference: dark is the default.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
  })

  afterEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset.theme
    vi.unstubAllGlobals()
  })

  it('defaults to dark and toggles to light, persisting the choice', async () => {
    const user = userEvent.setup()
    render(<ThemeHarness />)

    expect(screen.getByRole('button')).toHaveTextContent('Theme: dark')
    expect(document.documentElement.dataset.theme).toBe('dark')

    await user.click(screen.getByRole('button'))

    expect(screen.getByRole('button')).toHaveTextContent('Theme: light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(window.localStorage.getItem('trace-theme')).toBe('light')
  })

  it('restores a previously stored theme', () => {
    window.localStorage.setItem('trace-theme', 'light')
    render(<ThemeHarness />)

    expect(screen.getByRole('button')).toHaveTextContent('Theme: light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
