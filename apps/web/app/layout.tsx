import "@vllnt/ui/styles.css";

import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./theme.css";
import { AppShell, Providers } from "../src/shell";

export const metadata: Metadata = {
  description: "The Maia web app: a client of a Maia Node.",
  title: "Maia",
};

/** The one layout: the theme and the Node connection stand above every page. */
const RootLayout = ({ children }: { readonly children: ReactNode }) => (
  <html lang="en" suppressHydrationWarning>
    <body className="bg-background text-foreground antialiased">
      <Providers>
        <AppShell>{children}</AppShell>
      </Providers>
    </body>
  </html>
);

export default RootLayout;
