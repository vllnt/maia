import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Cli from "../../../content/docs/cli.mdx";

export const metadata: Metadata = {
  description:
    "Source-implemented Maia CLI: callable current evidence versus blocked candidates and planned families. Not a second command grammar.",
  title: "CLI",
};

const CliPage = () => (
  <DocumentationArticle slug="cli">
    <Cli />
  </DocumentationArticle>
);

export default CliPage;
