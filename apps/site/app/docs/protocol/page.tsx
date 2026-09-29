import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation";
import { createDocumentationMetadata } from "@/lib/metadata";

import Protocol from "../../../content/docs/protocol.mdx";

export const metadata: Metadata = createDocumentationMetadata("protocol");

const ProtocolPage = () => (
  <DocumentationArticle slug="protocol">
    <Protocol />
  </DocumentationArticle>
);

export default ProtocolPage;
