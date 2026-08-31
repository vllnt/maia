import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Node from "../../../content/docs/node.mdx";

export const metadata: Metadata = {
  description:
    "Maia node: source-implemented local foundation versus blocked session, turn, terminal, and orchestration candidates. Not implemented as a release-gated surface.",
  title: "Node",
};

const NodePage = () => (
  <DocumentationArticle slug="node">
    <Node />
  </DocumentationArticle>
);

export default NodePage;
