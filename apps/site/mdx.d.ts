declare module "*.mdx" {
  import type { MDXProps } from "mdx/types";

  export default function mdxDocument(properties: MDXProps): React.ReactNode;
}
