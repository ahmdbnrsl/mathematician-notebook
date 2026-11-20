import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Mathematical Research Notebook — Cloud API',
  description: 'Independent optional cloud API foundation for Mathematical Research Notebook.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: '24px', lineHeight: 1.5 }}>
        {children}
      </body>
    </html>
  );
}
