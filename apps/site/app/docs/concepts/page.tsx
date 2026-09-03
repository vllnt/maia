import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Concepts from "../../../content/docs/concepts.mdx";

export const metadata: Metadata = createDocumentationMetadata("concepts");

const ConceptsPage = () => (
  <DocumentationArticle slug="concepts">
    <Concepts />
  </DocumentationArticle>
);

export default ConceptsPage;
