import { siteDescription, siteName } from "../site-config/index.ts";

import { documentationPages } from "./content-catalog.ts";

export type PublicPage = {
  readonly description: string;
  readonly href: "/" | `/${string}`;
  readonly title: string;
};

export const homePage: PublicPage = {
  description: siteDescription,
  href: "/",
  title: siteName,
};

export const documentationIndexPage: PublicPage = {
  description:
    "Explore Maia OS concepts, architecture, protocol, SDK, CLI, and planned product surfaces with explicit pre-release status labels.",
  href: "/docs",
  title: "Documentation",
};

export const publicPages: readonly PublicPage[] = [
  homePage,
  documentationIndexPage,
  ...documentationPages.map((page) => ({
    description: page.summary,
    href: page.href,
    title: page.title,
  })),
];
