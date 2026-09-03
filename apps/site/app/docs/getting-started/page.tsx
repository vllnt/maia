import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import GettingStarted from "../../../content/docs/getting-started.mdx";

export const metadata: Metadata =
  createDocumentationMetadata("getting-started");

const GettingStartedPage = () => (
  <DocumentationArticle slug="getting-started">
    <GettingStarted />
  </DocumentationArticle>
);

export default GettingStartedPage;
