import { ThemeProvider } from "@vllnt/ui";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  description: "Sign in to a Maia Node with the sign-in link it printed.",
  title: "Sign in · Maia",
};

/**
 * The sign-in screen has no shell around it: this route group sits beside
 * `app/preview`, so the frame of `app/preview/layout.tsx` does not wrap it.
 */
const SignInLayout = ({ children }: { readonly children: ReactNode }) => (
  <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
    {children}
  </ThemeProvider>
);

export default SignInLayout;
