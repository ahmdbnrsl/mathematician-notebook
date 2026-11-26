'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

const NAV_ITEMS = [
  { href: '/docs', label: 'Docs', matchPrefix: '/docs' },
  { href: '/download', label: 'Download', matchPrefix: '/download' },
  { href: '/releases', label: 'Releases', matchPrefix: '/releases' },
  { href: '/account', label: 'Account', matchPrefix: '/account' },
] as const;

const THEME_STORAGE_KEY = 'sigmath-site-theme';
type ThemeMode = 'light' | 'dark';

function detectInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') return attr;
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage read failures in privacy-restricted browsers.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function SiteHeader() {
  const pathname = usePathname() ?? '/';
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const initial = detectInitialTheme();
    setTheme(initial);
    setMounted(true);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMobileOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  function toggleTheme() {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Non-fatal if storage is unavailable.
    }
  }

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="brand-link">
          <img
            className="brand-mark"
            src="/brand/sigmath-mark.webp"
            alt=""
            aria-hidden="true"
            width={30}
            height={24}
            decoding="async"
          />
          <span>Sigmath Notebook</span>
        </Link>

        <nav className="site-nav-desktop" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.matchPrefix}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`site-nav-link ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="site-header-actions">
          <button
            type="button"
            className="site-icon-btn"
            aria-label={mounted ? `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme` : 'Toggle color theme'}
            onClick={toggleTheme}
          >
            <span aria-hidden="true">{mounted && theme === 'dark' ? '☀' : '☾'}</span>
            <span>{mounted ? (theme === 'dark' ? 'Light' : 'Dark') : 'Theme'}</span>
          </button>

          <button
            type="button"
            className="site-icon-btn site-mobile-toggle"
            aria-expanded={mobileOpen}
            aria-controls="site-mobile-menu"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? 'Close' : 'Menu'}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <nav id="site-mobile-menu" className="site-mobile-drawer" aria-label="Mobile navigation">
          {NAV_ITEMS.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.matchPrefix}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`site-nav-link ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => setMobileOpen(false)}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}
