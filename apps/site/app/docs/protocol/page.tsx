import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Protocol from "../../../content/docs/protocol.mdx";

export const metadata: Metadata = {
  description:
    "Versioned Maia protocol schemas. Bootstrap identifier, source-implemented envelopes, and blocked candidate families.",
  title: "Protocol",
};

const ProtocolPage = () => (
  <DocumentationArticle slug="protocol">
    <Protocol />
  </DocumentationArticle>
);

export default ProtocolPage;
