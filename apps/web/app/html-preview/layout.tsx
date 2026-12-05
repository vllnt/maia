import { ThemeProvider } from "@vllnt/ui";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  description: "A page an agent wrote, running in a sandboxed frame.",
  title: "HTML preview · Maia",
};

/** The preview tab has no shell and no Node connection around it: it holds one sandboxed frame. */
const HtmlPreviewLayout = ({ children }: { readonly children: ReactNode }) => (
  <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
    {children}
  </ThemeProvider>
);

export default HtmlPreviewLayout;
