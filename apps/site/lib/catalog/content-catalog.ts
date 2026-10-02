export const statusVocabulary = [
  "deprecated",
  "implemented",
  "planned",
  "source-implemented candidate",
  "unsupported",
] as const;

export type StatusLabel = (typeof statusVocabulary)[number];

type DocumentationSlug =
  | "cli"
  | "concepts"
  | "getting-started"
  | "node"
  | "protocol"
  | "sdk"
  | "surfaces";

export type DocumentationPage = {
  readonly href: `/docs/${DocumentationSlug}`;
  readonly slug: DocumentationSlug;
  readonly summary: string;
  readonly title: string;
};

export const documentationPages: readonly DocumentationPage[] = [
  {
    href: "/docs/concepts",
    slug: "concepts",
    summary:
      "One node, one brain; canonical Maia resources; the foundation chain; status vocabulary.",
    title: "Concepts",
  },
  {
    href: "/docs/getting-started",
    slug: "getting-started",
    summary:
      "Pre-release setup notes for repository collaborators. No public access, product installer, or release claim.",
    title: "Getting started",
  },
  {
    href: "/docs/node",
    slug: "node",
    summary:
      "Headless one-brain authority. Source-implemented local foundation versus blocked candidates.",
    title: "Node",
  },
  {
    href: "/docs/protocol",
    slug: "protocol",
    summary:
      "Versioned schemas behind @maiaos/protocol. Bootstrap identifier, not a compatibility window.",
    title: "Protocol",
  },
  {
    href: "/docs/sdk",
    slug: "sdk",
    summary:
      "Sole product-client facade. Transport-neutral operations over the versioned protocol.",
    title: "SDK",
  },
  {
    href: "/docs/cli",
    slug: "cli",
    summary:
      "Source-implemented CLI: callable current evidence versus blocked candidates and planned families. Not a second command grammar.",
    title: "CLI",
  },
  {
    href: "/docs/surfaces",
    slug: "surfaces",
    summary:
      "Replaceable clients and canonical domain surfaces, each with an explicit status label.",
    title: "Product Surfaces",
  },
];

export const foundationStages = [
  {
    href: "/docs/node",
    name: "maia-node",
    summary: "Durable local authority.",
  },
  {
    href: "/docs/protocol",
    name: "protocol",
    summary: "Versioned schemas.",
  },
  {
    href: "/docs/sdk",
    name: "@maiaos/sdk",
    summary: "Sole product-client facade.",
  },
  {
    href: "/docs/cli",
    name: "maia CLI",
    summary: "JSON-first built client.",
  },
  {
    href: "/docs/getting-started",
    name: "scenario",
    summary: "Real qualified evidence.",
  },
] as const;

export const findDocumentationPage = (
  slug: DocumentationPage["slug"],
): DocumentationPage => {
  const page = documentationPages.find((entry) => entry.slug === slug);
  if (page === undefined) {
    throw new Error(`Unknown documentation page: ${slug}`);
  }
  return page;
};

export const documentationSibling = (slug: DocumentationPage["slug"]) => {
  const index = documentationPages.findIndex((entry) => entry.slug === slug);
  return {
    next: documentationPages[index + 1],
    previous: index > 0 ? documentationPages[index - 1] : undefined,
  };
};
