import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Sigmath Notebook — Cloud Account',
  description: 'Optional Google cloud account and notebook ownership service for Sigmath Notebook.',
  icons: {
    icon: '/brand/sigmath-mark.webp',
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="shell-header">
          <div className="shell-header-inner">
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
