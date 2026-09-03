import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";
import { createDocumentationMetadata } from "@/lib/documentation-metadata";

import Surfaces from "../../../content/docs/surfaces.mdx";

export const metadata: Metadata = createDocumentationMetadata("surfaces");

const SurfacesPage = () => (
  <DocumentationArticle slug="surfaces">
    <Surfaces />
  </DocumentationArticle>
);

export default SurfacesPage;
