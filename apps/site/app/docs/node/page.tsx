import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Node from "../../../content/docs/node.mdx";

export const metadata: Metadata = createDocumentationMetadata("node");

const NodePage = () => (
  <DocumentationArticle slug="node">
    <Node />
  </DocumentationArticle>
);

export default NodePage;
