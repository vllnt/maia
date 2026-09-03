import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Sdk from "../../../content/docs/sdk.mdx";

export const metadata: Metadata = createDocumentationMetadata("sdk");

const SdkPage = () => (
  <DocumentationArticle slug="sdk">
    <Sdk />
  </DocumentationArticle>
);

export default SdkPage;
