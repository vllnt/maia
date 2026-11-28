import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: { absolute: "Project · Maia", template: "%s · Maia" },
};

/**
 * One Project. The centre shows the page (the Project's chat, or a Session
 * full page); the frame's right panel holds the Project's Home and Settings
 * tabs (`?panel=`). The chat says when the Node has no such Project.
 */
const ProjectLayout = ({ children }: { readonly children: ReactNode }) =>
  children;

export default ProjectLayout;
