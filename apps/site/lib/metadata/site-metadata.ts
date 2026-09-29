import type { Metadata } from "next";

import { siteName, siteOrigin, siteTagline } from "../site-config/index.ts";

export type PageMetadataInput = {
  readonly description: string;
  readonly path: "/" | `/${string}`;
  readonly title: string;
};

export const socialImage = {
  alt: `${siteName} — ${siteTagline}`,
  height: 630,
  url: `${siteOrigin}/opengraph-image`,
  width: 1200,
} as const;

export const createPageMetadata = ({
  description,
  path,
  title,
}: PageMetadataInput): Metadata => {
  const canonicalUrl = path === "/" ? siteOrigin : `${siteOrigin}${path}`;
  const socialTitle =
    path === "/" ? `${siteName} — ${siteTagline}` : `${title} — ${siteName}`;

  return {
    alternates: { canonical: canonicalUrl },
    description,
    openGraph: {
      description,
      images: [{ ...socialImage }],
      locale: "en_US",
      siteName,
      title: socialTitle,
      type: "website",
      url: canonicalUrl,
    },
    robots: { follow: true, index: true },
    title: path === "/" ? { absolute: socialTitle } : title,
    twitter: {
      card: "summary_large_image",
      description,
      images: [socialImage.url],
      title: socialTitle,
    },
  };
};
