import localFont from 'next/font/local';
import './globals.css';
import { ThemeProvider, NO_FLASH_SCRIPT } from '@/components/ui/ThemeProvider';

// Bundled locally so Roboto loads even when Google Fonts is unreachable at build time.
const roboto = localFont({
  src: './fonts/Roboto-latin.woff2',
  weight: '100 900',
  style: 'normal',
  display: 'swap',
  variable: '--font-roboto',
});

export const metadata = {
  title: 'SmartAnalytics — Sign in',
  description: 'Dealer analytics dashboard for RV, Auto, Powersports & Marine.',
  icons: { icon: '/favicon.svg' },
};

export const viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F4F6FB' },
    { media: '(prefers-color-scheme: dark)',  color: '#14171C' },
  ],
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html
      lang="en"
      data-theme="light"
      className={roboto.variable}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: NO_FLASH_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider>
          <div className="ambient-bg" aria-hidden="true" />
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
