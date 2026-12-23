import type { Metadata, Viewport } from "next";
import { Inter, Newsreader } from "next/font/google";

import { env } from "@/lib/env";
import { orgLogo } from "@/lib/org-logo";
import { THEME_SCRIPT } from "@/lib/theme";

import "./globals.css";

const newsreader = Newsreader({
  subsets: ["latin"],
  variable: "--font-newsreader",
  display: "swap",
  axes: ["opsz"],
});

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export async function generateMetadata(): Promise<Metadata> {
  // The org's logo is the favicon when one is set; otherwise the file-based default icons (app/icon.*) apply.
  const logo = await orgLogo().catch(() => null);
  const site = env.siteName();
  return {
    // Makes the icon and share-image URLs (app/*-image.png, icon, apple-icon) absolute for link previews.
    metadataBase: process.env.AUTH_URL ? new URL(process.env.AUTH_URL) : undefined,
    title: { default: site, template: `${site} - %s` },
    description: "Your team's private AI workspace.",
    openGraph: { type: "website", siteName: site },
    twitter: { card: "summary_large_image" },
    ...(logo ? { icons: { icon: `/api/org-logo?v=${logo.length}-${logo.slice(-16)}` } } : {}),
  };
}

export const viewport: Viewport = {
  // Where the browser supports it (Chrome on Android), the on-screen keyboard shrinks the layout, not just what is visible.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f4ee" },
    { media: "(prefers-color-scheme: dark)", color: "#161513" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The head script may set data-theme before React hydrates; that difference is expected.
    <html lang="en" className={`${newsreader.variable} ${inter.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-paper text-ink">{children}</body>
    </html>
  );
}
