import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { SiteSkipLink } from "@/components/site-skip-link";
import { referrerPolicy } from "@/lib/security-headers";
import {
  siteDescription,
  siteName,
  siteOrigin,
  siteTagline,
} from "@/lib/site-config";

import "./globals.css";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  description: siteDescription,
  formatDetection: { address: false, email: false, telephone: false },
  metadataBase: new URL(siteOrigin),
  openGraph: {
    description: siteDescription,
    locale: "en_US",
    siteName,
    title: siteName,
    type: "website",
    url: siteOrigin,
  },
  referrer: referrerPolicy,
  robots: { follow: true, index: true },
  title: {
    default: `${siteName} — ${siteTagline}`,
    template: `%s — ${siteName}`,
  },
};

export const viewport: Viewport = {
  initialScale: 1,
  themeColor: [
    { color: "#fafafa", media: "(prefers-color-scheme: light)" },
    { color: "#171717", media: "(prefers-color-scheme: dark)" },
  ],
  width: "device-width",
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  description: siteDescription,
  name: siteName,
  url: siteOrigin,
};

const RootLayout = ({ children }: { readonly children: ReactNode }) => (
  <html lang="en">
    <body className="min-h-screen bg-background text-foreground antialiased">
      <SiteSkipLink />
      <SiteHeader />
      <main className="mx-auto max-w-5xl px-4 py-10" id="main" tabIndex={-1}>
        {children}
      </main>
      <SiteFooter />
      <script
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        type="application/ld+json"
      />
    </body>
  </html>
);

export default RootLayout;
