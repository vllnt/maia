import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Protocol from "../../../content/docs/protocol.mdx";

export const metadata: Metadata = createDocumentationMetadata("protocol");

const ProtocolPage = () => (
  <DocumentationArticle slug="protocol">
    <Protocol />
  </DocumentationArticle>
);

export default ProtocolPage;
