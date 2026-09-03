export const statusVocabulary = [
  "deprecated",
  "implemented",
  "planned",
  "source-implemented candidate",
  "unsupported",
] as const;

export type StatusLabel = (typeof statusVocabulary)[number];

export type CatalogCommand = {
  readonly name: string;
  readonly status: StatusLabel;
  readonly summary: string;
};

export type DocumentationSlug =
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

export const callableFoundationCommands: readonly CatalogCommand[] = [
  {
    name: "maia help",
    status: "source-implemented candidate",
    summary:
      "Installed command discovery. Source-callable current evidence. Prefer the classified `maia help --json` index, then `maia help <family> --json`.",
  },
  {
    name: "maia status",
    status: "source-implemented candidate",
    summary:
      "Authenticated local-node status. Source-callable current evidence. Does not start or stop the node.",
  },
  {
    name: "maia version",
    status: "source-implemented candidate",
    summary:
      "CLI version identity for the built executable. Source-callable current evidence.",
  },
  {
    name: "maia project add",
    status: "source-implemented candidate",
    summary:
      "Register one canonical Git repository as a project. Source-callable current evidence.",
  },
  {
    name: "maia project list",
    status: "source-implemented candidate",
    summary: "List durable project records. Source-callable current evidence.",
  },
  {
    name: "maia project show",
    status: "source-implemented candidate",
    summary:
      "Show one project by identifier. Source-callable current evidence.",
  },
  {
    name: "maia workspace list",
    status: "source-implemented candidate",
    summary: "List workspaces for a project. Source-callable current evidence.",
  },
  {
    name: "maia workspace show",
    status: "source-implemented candidate",
    summary:
      "Show one workspace by identifier. Source-callable current evidence.",
  },
  {
    name: "maia workspace repo add",
    status: "source-implemented candidate",
    summary:
      "Attach another canonical repository with an expected revision. Source-callable current evidence.",
  },
  {
    name: "maia receipt list",
    status: "source-implemented candidate",
    summary:
      "Bounded no-payload receipt index. Filters limit, after, actor, method, since, and until. Source-callable current evidence. Not release-qualified. Classified help marks it implemented; that is not the AGENTS Implemented label.",
  },
  {
    name: "maia receipt show",
    status: "source-implemented candidate",
    summary:
      "Recover a durable command receipt by command identifier. Source-callable current evidence.",
  },
  {
    name: "maia runtime probe codex",
    status: "source-implemented candidate",
    summary:
      "Bounded Codex App Server compatibility probe. Source-callable current evidence. Does not start a model turn.",
  },
  {
    name: "maia session create",
    status: "source-implemented candidate",
    summary:
      "Create an idle workspace-bound session record. Source-callable current evidence.",
  },
  {
    name: "maia session list",
    status: "source-implemented candidate",
    summary:
      "List durable sessions for a project. Source-callable current evidence.",
  },
  {
    name: "maia session show",
    status: "source-implemented candidate",
    summary:
      "Show one session by identifier. Source-callable current evidence.",
  },
  {
    name: "maia session events",
    status: "source-implemented candidate",
    summary:
      "Read a bounded historical session event page. Source-callable current evidence.",
  },
];

export const blockedCandidateCommands: readonly CatalogCommand[] = [
  {
    name: "maia session start",
    status: "source-implemented candidate",
    summary: "Blocked Codex activation. Not enabled product behavior.",
  },
  {
    name: "maia turn send / show",
    status: "source-implemented candidate",
    summary: "Ordinary CLI routing rejects the Turn family. Not enabled.",
  },
  {
    name: "maia terminal *",
    status: "source-implemented candidate",
    summary:
      "macOS live-terminal subset exists in source. Observer attach, renew, restart, delete, and reconcile remain unavailable.",
  },
  {
    name: "maia run *",
    status: "source-implemented candidate",
    summary:
      "Bounded local-v1 orchestration candidate. Blocked and not enabled.",
  },
  {
    name: "maia runtime list",
    status: "source-implemented candidate",
    summary:
      "Blocked closed installed-harness inventory. Not enabled. Does not launch, select, or authorize a harness.",
  },
  {
    name: "maia context show",
    status: "source-implemented candidate",
    summary:
      "Authenticated Client invocation-context projection. Blocked and not enabled. No Session/Run/Dispatch inference or attachment minting.",
  },
];

export const plannedFamilies: readonly CatalogCommand[] = [
  {
    name: "Agents, Sessions, Skills, Routines, Swarm",
    status: "planned",
    summary: "Accepted architecture. No public surface is implemented.",
  },
  {
    name: "Live observability and external adapters",
    status: "planned",
    summary: "Node projections and narrow adapters. Not separate backends.",
  },
  {
    name: "Desktop and mobile ADE parity",
    status: "planned",
    summary: "Desktop terminal renderer remains a blocked source candidate.",
  },
  {
    name: "Approvals, resources, Skill bundle sync",
    status: "planned",
    summary: "Not present in the installed command registry.",
  },
];

export const productSurfaces = [
  {
    name: "CLI and minimal TUI",
    status: "planned" as const,
    summary: "The first client and a thin Session debugging renderer.",
  },
  {
    name: "Agents and Agent Sessions",
    status: "planned" as const,
    summary:
      "One native kernel, durable Sessions, messages, and peer relations.",
  },
  {
    name: "Routines",
    status: "planned" as const,
    summary: "Skill bindings with at most one optional trigger.",
  },
  {
    name: "Skills",
    status: "planned" as const,
    summary: "Digest-pinned, progressively loaded procedures and resources.",
  },
  {
    name: "Live observability",
    status: "planned" as const,
    summary: "Durable causal evidence and one live snapshot/event projection.",
  },
  {
    name: "Adapters",
    status: "planned" as const,
    summary: "Providers, Cursor Cloud, voice, MCP, web, memory, and A2A.",
  },
  {
    name: "Capacity and execution",
    status: "planned" as const,
    summary: "Swarm admission, budgets, placement, and fenced workers.",
  },
] as const;

export const adjacentConcerns = [
  {
    name: "Approvals",
    status: "planned" as const,
    summary:
      "Privileged authorization before a capability or effect may proceed. Not a Room message or DecisionGate.",
  },
  {
    name: "Resources",
    status: "planned" as const,
    summary:
      "Product-surface resource admission and cooperative Skill policy. The macOS process manager remains a blocked source-implemented candidate with no enabled consumer.",
  },
] as const;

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
