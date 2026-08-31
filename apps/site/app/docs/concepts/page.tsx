import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Concepts from "../../../content/docs/concepts.mdx";

export const metadata: Metadata = {
  description:
    "Maia OS concepts: one node, one brain; Build and peer surfaces; the foundation chain; status vocabulary.",
  title: "Concepts",
};

const ConceptsPage = () => (
  <DocumentationArticle slug="concepts">
    <Concepts />
  </DocumentationArticle>
);

export default ConceptsPage;
