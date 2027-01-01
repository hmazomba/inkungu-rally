import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';

const barlowCondensed = localFont({
  src: [
    { path: './fonts/barlow-condensed-600.woff2', weight: '600', style: 'normal' },
    { path: './fonts/barlow-condensed-700.woff2', weight: '700', style: 'normal' },
    { path: './fonts/barlow-condensed-800.woff2', weight: '800', style: 'normal' },
    { path: './fonts/barlow-condensed-600-italic.woff2', weight: '600', style: 'italic' },
    { path: './fonts/barlow-condensed-700-italic.woff2', weight: '700', style: 'italic' },
    { path: './fonts/barlow-condensed-800-italic.woff2', weight: '800', style: 'italic' },
  ],
  variable: '--font-display',
  display: 'swap',
});

const plusJakarta = localFont({
  src: './fonts/plus-jakarta-sans-var.woff2',
  weight: '400 700',
  style: 'normal',
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = localFont({
  src: './fonts/jetbrains-mono-var.woff2',
  weight: '500 700',
  style: 'normal',
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Alice to Hogsback — Inkungu Rally',
  description:
    'Playable 3D vertical slice of the Alice-to-Hogsback stylized rally stage combining elevated sightline flow, red-clay switchbacks, Sawmill Gymkhana, and misty Amathole forest.',
  openGraph: {
    title: 'Alice to Hogsback — Inkungu Rally',
    description:
      'Playable 3D vertical slice of the Alice-to-Hogsback stylized rally stage combining elevated sightline flow, red-clay switchbacks, Sawmill Gymkhana, and misty Amathole forest.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Alice to Hogsback — Inkungu Rally',
    description:
      'Playable 3D vertical slice of the Alice-to-Hogsback stylized rally stage.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${barlowCondensed.variable} ${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="bg-[#181412] text-[#F5EFEA] antialiased overflow-hidden select-none" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
