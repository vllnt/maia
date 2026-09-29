import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation";
import { createDocumentationMetadata } from "@/lib/metadata";

import GettingStarted from "../../../content/docs/getting-started.mdx";

export const metadata: Metadata =
  createDocumentationMetadata("getting-started");

const GettingStartedPage = () => (
  <DocumentationArticle slug="getting-started">
    <GettingStarted />
  </DocumentationArticle>
);

export default GettingStartedPage;
