/**
 * The sections of the Settings page, in display order, and the addresses they
 * live at. A section is one address, so a person can link to it and the back
 * button works; below `lg` the list is its own page and a section a second.
 *
 * The list is data: a new section is one row in `CATALOG` and one view in the
 * section map, and the nav, the routes, the titles and the tests follow. A
 * section that merged into another, or left for a screen of its own, keeps
 * its old address in `MOVED`, which leads to its new home.
 */

export type GroupId = "code" | "node" | "person" | "workspace";

type Row = {
  /** One line under the title: what the section is for. */
  readonly description: string;
  readonly group: GroupId;
  readonly id: string;
  readonly title: string;
};

const CATALOG = [
  {
    description:
      "Who is signed in on this Node, this browser's sign-in, your passkeys and the devices paired with this Node.",
    group: "person",
    id: "account",
    title: "Account",
  },
  {
    description: "Theme and density, saved in this browser.",
    group: "person",
    id: "appearance",
    title: "Appearance",
  },
  {
    description: "Every key, grouped by where it works.",
    group: "person",
    id: "shortcuts",
    title: "Keyboard shortcuts",
  },
  {
    description:
      "What reaches you: this browser's notifications and the Inbox.",
    group: "person",
    id: "notifications",
    title: "Notifications",
  },
  {
    description:
      "The Workspace you work in, its Projects and the Workspaces you belong to.",
    group: "workspace",
    id: "workspace",
    title: "Workspace",
  },
  {
    description:
      "The tokens the Workspace's Sessions used, by Session, CLI, model and tool.",
    group: "workspace",
    id: "usage",
    title: "Usage",
  },
  {
    description:
      "The Skills this Workspace pins, and whether this Node matches them.",
    group: "workspace",
    id: "skills",
    title: "Skills",
  },
  {
    description: "The instructions Agents follow: AGENTS.md and CLAUDE.md.",
    group: "workspace",
    id: "instructions",
    title: "Instructions",
  },
  {
    description: "The secrets Sessions ask for by name.",
    group: "workspace",
    id: "secrets",
    title: "Secrets",
  },
  {
    description:
      "The code hosts Maia reads repositories, pull requests and issues from, through your own signed-in CLI.",
    group: "code",
    id: "source-control",
    title: "Source control & issues",
  },
  {
    description:
      "The CLIs Sessions run on, the accounts they are signed in with, and how much of each is used.",
    group: "node",
    id: "clis",
    title: "CLIs and accounts",
  },
  {
    description:
      "The machines this Node runs Sessions on, their health and the Sessions on each.",
    group: "node",
    id: "machines",
    title: "Machines",
  },
  {
    description:
      "The Node's version, health, network, updates and outbound webhooks.",
    group: "node",
    id: "node",
    title: "Node",
  },
] as const satisfies readonly Row[];

export type SectionId = (typeof CATALOG)[number]["id"];

export type SectionEntry = {
  readonly description: string;
  readonly group: GroupId;
  readonly id: SectionId;
  readonly title: string;
};

/** Every section, in the order the list shows them. */
export const SECTIONS: readonly SectionEntry[] = CATALOG;

export const SECTION_IDS: readonly SectionId[] = CATALOG.map(({ id }) => id);

export const entryOf = (id: SectionId): SectionEntry => {
  const found = SECTIONS.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No section ${id}.`);
  return found;
};

export type SectionGroup = {
  readonly id: GroupId;
  readonly sections: readonly SectionEntry[];
  readonly title: string;
};

const GROUP_TITLES: Readonly<Record<GroupId, string>> = {
  code: "Code",
  node: "Node and capacity",
  person: "Personal",
  workspace: "Workspace",
};

const GROUP_ORDER: readonly GroupId[] = ["person", "workspace", "code", "node"];

/** The list's groups: what belongs to the person, to the Workspace, to its code, and to the Node that runs it. */
export const SECTION_GROUPS: readonly SectionGroup[] = GROUP_ORDER.map(
  (id) => ({
    id,
    sections: SECTIONS.filter((entry) => entry.group === id),
    title: GROUP_TITLES[id],
  }),
);

/** The section the wide layout shows beside the list at the bare Settings address. */
export const DEFAULT_SECTION: SectionId = "account";

export const APP_HREF = "/preview";
export const SETTINGS_HREF = "/preview/settings";

export const sectionHref = (id: SectionId): string => `${SETTINGS_HREF}/${id}`;

/** The section an address segment names; none for a segment that is not one. */
export const sectionOf = (segment?: string): SectionEntry | undefined =>
  SECTIONS.find(({ id }) => id === segment);

/** A Workspace screen that took over a section whose one job was to link to it. */
export type MovedScreen = "agents" | "goals" | "routines";

/** Where an old section's address leads now: the section it merged into, or the Workspace screen it linked to. */
export type MovedTo =
  { readonly screen: MovedScreen } | { readonly section: SectionId };

/**
 * The sections that left the list (purpose review, 28 → 13), each with its
 * new home, so an old link or bookmark still lands where the capability is.
 * Members, Teams, Roles, Security and the Audit log were not offered by any
 * Node: their addresses lead to the section closest to them.
 */
const MOVED: Readonly<Record<string, MovedTo>> = {
  about: { section: "node" },
  agents: { screen: "agents" },
  audit: { section: "node" },
  executors: { section: "clis" },
  goals: { screen: "goals" },
  inbox: { section: "notifications" },
  integrations: { section: "source-control" },
  members: { section: "workspace" },
  projects: { section: "workspace" },
  providers: { section: "clis" },
  roles: { section: "workspace" },
  routines: { screen: "routines" },
  rules: { section: "instructions" },
  security: { section: "workspace" },
  ["sign-in"]: { section: "account" },
  teams: { section: "workspace" },
  updates: { section: "node" },
  webhooks: { section: "node" },
};

/** The old addresses, which the build prerenders too so a static export keeps them. */
export const MOVED_IDS: readonly string[] = Object.keys(MOVED);

/** The new home of an address segment that named a section which moved; none for any other. */
export const movedOf = (segment?: string): MovedTo | undefined =>
  segment === undefined || !Object.hasOwn(MOVED, segment)
    ? undefined
    : MOVED[segment];

/**
 * A page of Settings: a section, the Machines list, one machine, the old
 * address of a section that moved (it opens the new home), or an address
 * that names none.
 */
export type SettingsScreen =
  | { readonly id: SectionId; readonly kind: "section"; readonly title: string }
  | { readonly id: string; readonly kind: "machine" }
  | { readonly kind: "default" }
  | { readonly kind: "machines" }
  | { readonly kind: "missing" }
  | { readonly kind: "moved"; readonly to: MovedTo };

export type FrameView = {
  /** The section the address names, for the list's current row. */
  readonly active?: SectionId;
  /** Whether the address is a section: below `lg` the list and a section are two pages. */
  readonly inSection: boolean;
};

/** What the layout shows for the segment under it: no segment is the Settings address itself. */
export const frameOf = (segment?: string): FrameView => {
  const active = sectionOf(segment)?.id;
  return {
    ...(active === undefined ? {} : { active }),
    inSection: segment !== undefined,
  };
};

/** A screen outside any Workspace that a Settings section leads to. */
export type ScreenLink = { readonly href: string };

/**
 * The screens outside a Workspace that Settings leads to. The Workspace's
 * own screens (Agents, Inbox, Routines, goals) take its id (`linkView`).
 */
export const SCREENS: Readonly<Record<"onboarding" | "updates", ScreenLink>> = {
  onboarding: { href: `${APP_HREF}/onboarding` },
  updates: { href: "/updates" },
};
