import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Sdk from "../../../content/docs/sdk.mdx";

export const metadata: Metadata = {
  description:
    "@maiaos/sdk local-node facade: source-implemented operations versus blocked terminal, turn, and orchestration candidates.",
  title: "SDK",
};

const SdkPage = () => (
  <DocumentationArticle slug="sdk">
    <Sdk />
  </DocumentationArticle>
);

export default SdkPage;
