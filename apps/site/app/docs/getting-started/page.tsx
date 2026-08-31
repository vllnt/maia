import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import GettingStarted from "../../../content/docs/getting-started.mdx";

export const metadata: Metadata = {
  description:
    "How to work with Maia OS from this repository today. No product installer and no release claim.",
  title: "Getting started",
};

const GettingStartedPage = () => (
  <DocumentationArticle slug="getting-started">
    <GettingStarted />
  </DocumentationArticle>
);

export default GettingStartedPage;
