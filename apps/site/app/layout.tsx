import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { SiteSkipLink } from "@/components/site-skip-link";
import { referrerPolicy } from "@/lib/security-headers";
import {
  siteDescription,
  siteKeywords,
  siteName,
  siteOrigin,
  siteTagline,
  sourceRepositoryUrl,
} from "@/lib/site-config";
import {
  serializeStructuredData,
  websiteStructuredData,
} from "@/lib/structured-data";

import "./globals.css";

export const metadata: Metadata = {
  applicationName: siteName,
  authors: [{ name: "Maia OS contributors", url: sourceRepositoryUrl }],
  category: "technology",
  creator: "Maia OS contributors",
  description: siteDescription,
  formatDetection: { address: false, email: false, telephone: false },
  keywords: [...siteKeywords],
  metadataBase: new URL(siteOrigin),
  publisher: "Maia OS",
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

const RootLayout = ({ children }: { readonly children: ReactNode }) => (
  <html lang="en">
    <body className="min-h-screen bg-background text-foreground antialiased">
      <SiteSkipLink />
      <SiteHeader />
      <main
        className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8"
        id="main"
        tabIndex={-1}
      >
        {children}
      </main>
      <SiteFooter />
      <script
        dangerouslySetInnerHTML={{
          __html: serializeStructuredData(websiteStructuredData),
        }}
        id="website-structured-data"
        type="application/ld+json"
      />
    </body>
  </html>
);

export default RootLayout;
