import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SiteFooter } from '@/components/SiteFooter';
import { SiteHeader } from '@/components/SiteHeader';
import { resolveSiteMetadataConfig } from '@/lib/siteConfig';
import './globals.css';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  const site = resolveSiteMetadataConfig();
  return {
    metadataBase:
      site.allowIndexing && site.publicSiteUrl ? new URL(site.publicSiteUrl) : undefined,
    title: {
      default: 'Sigmath Notebook — Local-First Mathematical Research Notebook',
      template: '%s — Sigmath Notebook',
    },
    description:
      'Local-first mathematical research workspace for Windows x64 combining Markdown + LaTeX, interactive Cartesian 2D plots, local Python 3 computation, and core Lean 4 proof checking.',
    icons: {
      icon: [
        { url: '/brand/favicon.ico' },
        { url: '/brand/sigmath-icon-32.png', sizes: '32x32', type: 'image/png' },
        { url: '/brand/sigmath-icon-48.png', sizes: '48x48', type: 'image/png' },
      ],
      apple: [{ url: '/brand/sigmath-icon-180.png', sizes: '180x180', type: 'image/png' }],
    },
    robots: site.allowIndexing
      ? { index: true, follow: true }
      : { index: false, follow: false },
  };
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        <SiteHeader />
        <main id="main-content" className="site-main">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
