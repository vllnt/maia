import { H1, H2, H3, Link, P } from "@vllnt/ui";
import type { MDXComponents } from "mdx/types";

import { SiteNotice } from "@/components/documentation";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    ...components,
    a: ({ children, href, ...properties }) => (
      <Link href={href} {...properties}>
        {children}
      </Link>
    ),
    h1: H1,
    h2: H2,
    h3: H3,
    p: P,
    SiteNotice,
  };
}
