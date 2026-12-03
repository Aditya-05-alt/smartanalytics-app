'use client';

import type { ReactNode } from 'react';
import { useContext } from 'react';
import { useRouter } from 'next/navigation';
import { FreezeNavContext } from './FreezeContext';

/** Soft-nav inside the report freeze panel — no full Smart Analytics reload. */
export default function LeadCountLink({
  href,
  children,
  title = 'Open details',
}: {
  href: string | null;
  children: ReactNode;
  title?: string;
}) {
  const router = useRouter();
  const freeze = useContext(FreezeNavContext);
  if (!href) return <>{children}</>;

  return (
    <a
      className="wr-lead-link"
      href={href}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        if (freeze) {
          // Soft-nav inside the report panel — do not clear cache / flash full-screen loader.
          freeze.navigate(href);
        } else {
          router.push(href);
        }
      }}
    >
      {children}
    </a>
  );
}
