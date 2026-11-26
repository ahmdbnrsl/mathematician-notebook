import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Cloud Account',
  description:
    'Optional Google cloud account sign-in and session management for Sigmath Notebook.',
  robots: { index: false, follow: false },
};

export default function AccountLayout({ children }: { children: ReactNode }) {
  return <div className="account-shell">{children}</div>;
}
