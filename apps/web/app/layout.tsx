import "@vllnt/ui/styles.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./theme.css";

export const metadata: Metadata = {
  description: "The Maia web app: a client of a Maia Node.",
  title: "Maia",
};

/** The page runs to the screen's edges, so `env(safe-area-inset-*)` keeps the composer clear of a phone's home bar. */
export const viewport: Viewport = {
  initialScale: 1,
  viewportFit: "cover",
  width: "device-width",
};

/**
 * The one root: the styles and the document. The Node's pages bring their
 * connection in `(node)/layout.tsx`, and `/preview` in `preview/layout.tsx`,
 * which shows the signed-in Node's data.
 */
const RootLayout = ({ children }: { readonly children: ReactNode }) => (
  <html lang="en" suppressHydrationWarning>
    <body className="bg-background text-foreground antialiased">
      {children}
    </body>
  </html>
);

export default RootLayout;
