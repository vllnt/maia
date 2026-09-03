import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Cli from "../../../content/docs/cli.mdx";

export const metadata: Metadata = createDocumentationMetadata("cli");

const CliPage = () => (
  <DocumentationArticle slug="cli">
    <Cli />
  </DocumentationArticle>
);

export default CliPage;
