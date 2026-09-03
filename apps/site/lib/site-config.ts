export const siteOrigin = "https://maia-os.vllnt.com";

export const sourceRepositoryUrl = "https://github.com/maiaos/maiaos";

export const siteName = "Maia OS";

export const siteTagline = "Your AI, your apps, your network.";

export const siteDescription =
  "Maia OS is an open-source, local-first control plane for durable AI work. Explore the pre-release architecture, source, and public documentation.";

export const siteKeywords = [
  "AI agents",
  "developer tools",
  "local-first AI",
  "open-source AI",
  "personal AI",
] as const;

export type SiteReleasePhase = "general-availability" | "pre-release";

export type SiteRelease = {
  readonly availability: string;
  readonly label: string;
  readonly phase: SiteReleasePhase;
  readonly primaryAction: {
    readonly href: string;
    readonly label: string;
  };
  readonly secondaryAction: {
    readonly href: string;
    readonly label: string;
  };
};

export const siteRelease: SiteRelease = {
  availability:
    "Maia OS is in active development. The public source and architecture are ready to inspect, but no production release is available yet.",
  label: "Coming soon",
  phase: "pre-release",
  primaryAction: {
    href: "/docs",
    label: "Read the docs",
  },
  secondaryAction: {
    href: sourceRepositoryUrl,
    label: "View the source",
  },
};

export const supportedNodeVersion = "24.19.0";

export const supportedPnpmVersion = "11.20.0";

export const canonicalSourceLinks = {
  agentArchitecture: `${sourceRepositoryUrl}/blob/main/docs/maia-agent/architecture.md`,
  agents: `${sourceRepositoryUrl}/blob/main/AGENTS.md`,
  appsReadme: `${sourceRepositoryUrl}/blob/main/apps/README.md`,
  architecture: `${sourceRepositoryUrl}/blob/main/services/README.md#architecture`,
  cliGuide: `${sourceRepositoryUrl}/blob/main/apps/cli/README.md`,
  cliReadme: `${sourceRepositoryUrl}/blob/main/apps/cli/README.md`,
  cliRoadmap: `${sourceRepositoryUrl}/blob/main/ROADMAP.md#2-cli-and-sdk`,
  componentCatalog: `${sourceRepositoryUrl}/blob/main/AGENTS.md#component-map`,
  development: `${sourceRepositoryUrl}/blob/main/packages/README.md#development`,
  llms: `${sourceRepositoryUrl}/blob/main/llms.txt`,
  nodeReadme: `${sourceRepositoryUrl}/blob/main/services/node/README.md`,
  nodeRoadmap: `${sourceRepositoryUrl}/blob/main/services/README.md#node-roadmap`,
  operations: `${sourceRepositoryUrl}/blob/main/docs/operations.md`,
  protocolReadme: `${sourceRepositoryUrl}/blob/main/packages/protocol/README.md`,
  readme: `${sourceRepositoryUrl}/blob/main/README.md`,
  repository: sourceRepositoryUrl,
  roadmap: `${sourceRepositoryUrl}/blob/main/ROADMAP.md`,
  sdkReadme: `${sourceRepositoryUrl}/blob/main/packages/sdk/README.md`,
  swarmArchitecture: `${sourceRepositoryUrl}/blob/main/docs/maia-swarm/architecture.md`,
} as const;
