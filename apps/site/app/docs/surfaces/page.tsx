import type { Metadata } from "next";

import { DocumentationArticle } from "@/components/documentation-article";

import Surfaces from "../../../content/docs/surfaces.mdx";

export const metadata: Metadata = {
  description:
    "Maia product surfaces: Build, Teammates, Rooms, Routines, Skill Studio, Activity, Advanced → Runtime Extensions, approvals, and resources. All planned as product behavior.",
  title: "Product Surfaces",
};

const SurfacesPage = () => (
  <DocumentationArticle slug="surfaces">
    <Surfaces />
  </DocumentationArticle>
);

export default SurfacesPage;
