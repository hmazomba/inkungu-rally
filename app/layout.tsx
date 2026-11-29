import type { Metadata } from 'next';
import { Barlow_Condensed, Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const barlowCondensed = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  style: ['normal', 'italic'],
  variable: '--font-display',
});

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['500', '700'],
  variable: '--font-mono',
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
