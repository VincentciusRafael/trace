import { Link, NavLink, Outlet } from 'react-router-dom'
import { isSupabaseConfigured } from '@/services/supabase/client'
import { useTheme } from './theme'
import styles from './AppShell.module.css'

function BrandMark() {
  return (
    <svg
      className={styles.brandMark}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M3 17 8.5 7l4.5 7L19 4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="19" cy="4" r="1.8" fill="currentColor" />
    </svg>
  )
}

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function AppShell() {
  const { theme, toggleTheme } = useTheme()
  const nextTheme = theme === 'dark' ? 'light' : 'dark'

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link to="/" className={styles.brand} aria-label="Trace home">
            <BrandMark />
            <span className={styles.brandName}>Trace</span>
          </Link>

          <nav className={styles.nav} aria-label="Primary">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                [styles.navLink, isActive ? styles.navLinkActive : ''].filter(Boolean).join(' ')
              }
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M4 5h16v14H4zM4 10h16M10 10v9" />
              </svg>
              Datasets
            </NavLink>
          </nav>

          <span
            className={styles.env}
            data-configured={isSupabaseConfigured}
            title={
              isSupabaseConfigured
                ? 'Supabase environment variables are present'
                : 'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local'
            }
          >
            <span className={styles.envDot} aria-hidden="true" />
            {isSupabaseConfigured ? 'Supabase configured' : 'Supabase setup required'}
          </span>

          <button
            type="button"
            className={styles.themeToggle}
            onClick={toggleTheme}
            aria-label={`Switch to ${nextTheme} theme`}
            title={`Switch to ${nextTheme} theme`}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      <main className={styles.main}>
        <Outlet />
      </main>

      <footer className={styles.footer}>
        <span>Trace</span>
        <span>Detect bad data before it becomes a bad decision.</span>
      </footer>
    </div>
  )
}
