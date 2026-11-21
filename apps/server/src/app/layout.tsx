import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Mathematical Research Notebook — Cloud Account',
  description: 'Optional Google cloud account and notebook ownership service for Mathematical Research Notebook.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="shell-header">
          <div className="shell-header-inner">
            <Link href="/" className="brand-link">
              <svg
                className="brand-mark"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="4" stroke="currentColor" strokeWidth="1.6" />
                <path
                  d="M8.5 7.5H15.5L11.2 12L15.5 16.5H8.5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Mathematical Research Notebook</span>
            </Link>
            <nav className="shell-nav" aria-label="Cloud service navigation">
              <Link href="/account">Account</Link>
              <a href="/api/v1/health">Status</a>
            </nav>
          </div>
        </header>
        <main className="shell-main">{children}</main>
      </body>
    </html>
  );
}
