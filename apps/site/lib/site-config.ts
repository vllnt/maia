export const siteOrigin = "https://maia-os.vllnt.com";

export const sourceRepositoryUrl = "https://github.com/vllnt/maia-os";

export const siteName = "Maia OS";

export const siteTagline = "Your AI, your apps, your network.";

export const siteDescription =
  "Open-source personal AI operating system. One node is one brain. The JSON CLI is the current public client of the versioned protocol through @maiaos/sdk. Desktop, mobile, and web clients remain planned or blocked source candidates. This site is presentation only.";

export const supportedNodeVersion = "24.19.0";

export const supportedPnpmVersion = "11.20.0";

export const canonicalSourceLinks = {
  agents: `${sourceRepositoryUrl}/blob/main/AGENTS.md`,
  agentsSkillsRooms: `${sourceRepositoryUrl}/blob/main/services/README.md#agents-skills-rooms`,
  appsReadme: `${sourceRepositoryUrl}/blob/main/apps/README.md`,
  architecture: `${sourceRepositoryUrl}/blob/main/services/README.md#architecture`,
  cliGuide: `${sourceRepositoryUrl}/blob/main/apps/README.md#cli-for-agents`,
  cliReadme: `${sourceRepositoryUrl}/blob/main/apps/cli/README.md`,
  cliRoadmap: `${sourceRepositoryUrl}/blob/main/apps/README.md#cli-roadmap`,
  componentCatalog: `${sourceRepositoryUrl}/blob/main/AGENTS.md#component-catalog`,
  development: `${sourceRepositoryUrl}/blob/main/packages/README.md#development`,
  llms: `${sourceRepositoryUrl}/blob/main/llms.txt`,
  nodeReadme: `${sourceRepositoryUrl}/blob/main/services/node/README.md`,
  nodeRoadmap: `${sourceRepositoryUrl}/blob/main/services/README.md#node-roadmap`,
  orchestration: `${sourceRepositoryUrl}/blob/main/services/README.md#orchestration`,
  protocolReadme: `${sourceRepositoryUrl}/blob/main/packages/protocol/README.md`,
  readme: `${sourceRepositoryUrl}/blob/main/README.md`,
  repository: sourceRepositoryUrl,
  roadmap: `${sourceRepositoryUrl}/blob/main/ROADMAP.md`,
  sdkReadme: `${sourceRepositoryUrl}/blob/main/packages/sdk/README.md`,
} as const;
