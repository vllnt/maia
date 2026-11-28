import type { ReactNode } from "react";

import { AppShell, Providers } from "../../src/shell";

/** The Node's pages: the connection, the sign-in gate and the shell stand above each. */
const NodeLayout = ({ children }: { readonly children: ReactNode }) => (
  <Providers>
    <AppShell>{children}</AppShell>
  </Providers>
);

export default NodeLayout;
