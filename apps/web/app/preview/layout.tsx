import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  description: "The new Maia shell: the signed-in Node's data.",
  title: "Maia",
};

/**
 * `/preview` is one client route tree (D-378): its one page renders the
 * frame and every screen from the address (`src/screens`), and each screen
 * names the document itself.
 */
const PreviewLayout = ({ children }: { readonly children: ReactNode }) =>
  children;

export default PreviewLayout;
