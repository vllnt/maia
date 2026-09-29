import type { Metadata } from "next";

import {
  type DocumentationPage,
  findDocumentationPage,
} from "../catalog/index.ts";

import { createPageMetadata } from "./site-metadata.ts";

export const createDocumentationMetadata = (
  slug: DocumentationPage["slug"],
): Metadata => {
  const page = findDocumentationPage(slug);
  return createPageMetadata({
    description: page.summary,
    path: page.href,
    title: page.title,
  });
};
