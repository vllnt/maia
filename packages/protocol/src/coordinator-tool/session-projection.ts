import {
  SESSION_ROLE_OPERATIONS,
  type SessionRole,
} from "../session-guard/index.js";
import {
  SESSION_TOOL_GROUP_IDS,
  SESSION_TOOL_GROUPS,
  type SessionToolGroup,
  type SessionToolsShowResult,
} from "../session-tool/index.js";

import { coordinatorToolName, sessionToolGroup } from "./registry.js";

/**
 * What the Node knows of one Session when it decides which tools to show.
 * Every field but `chosen` is a fact the Node already owns.
 */
export type SessionToolFacts = {
  /** Its role admits a child, and so do its Project's depth guard and the spawn depth cap. */
  readonly canCreateChild: boolean;
  /** The children it ever created, ended ones included. */
  readonly children: number;
  /**
   * The groups its creator or its Agent selected; absent, the facts alone
   * decide. A selection narrows the start and never adds a group the facts
   * withhold.
   */
  readonly chosen?: readonly SessionToolGroup[];
  /** The children that have not ended. */
  readonly liveChildren: number;
  /** A top-level orchestrator: its Project's main Session. */
  readonly manager: boolean;
  /** It belongs to a Project. */
  readonly project: boolean;
  /**
   * Its executor lists tools again when the list changes. One that does not
   * gets every offered group at once, since it could never load one later.
   */
  readonly relists: boolean;
  readonly role: SessionRole;
};

/** `shown` from the start, `offered` to load, or `none`: not for this Session now. */
type Standing = "none" | "offered" | "shown";

/**
 * A Session that may still create its first child and cannot list tools
 * again needs the tools that drive a child from the start.
 */
const awaitsChild = ({ canCreateChild, relists }: SessionToolFacts): boolean =>
  canCreateChild && !relists;

/**
 * A person may spawn a child under a worker at any time, and the child's wake
 * names a turn the worker reads with `turn_show`, the one child tool its role
 * holds. A worker that cannot list tools again holds it from the start.
 */
const awaitsSpawn = ({ relists, role }: SessionToolFacts): boolean =>
  role === "worker" && !relists;

const childrenStanding = (facts: SessionToolFacts): Standing => {
  if (facts.liveChildren > 0) return "shown";
  return facts.children > 0 || awaitsChild(facts) || awaitsSpawn(facts)
    ? "offered"
    : "none";
};

/** A group that works on children the Session has: loaded on request once it has one. */
const childAidStanding = (facts: SessionToolFacts): Standing =>
  facts.children > 0 || awaitsChild(facts) ? "offered" : "none";

/**
 * `goal_list` reads a Session's own goal, so a Session of a Project loads
 * the goals group without a child; an orchestrator's also holds the tools
 * that drive a child's goal. With no Project, it waits for a child.
 */
const goalsStanding = (facts: SessionToolFacts): Standing =>
  facts.project ? "offered" : childAidStanding(facts);

const projectStanding = ({ manager, project }: SessionToolFacts): Standing => {
  if (!project) return "none";
  return manager ? "shown" : "offered";
};

/**
 * The facts-to-groups table. A Session with no child sees nothing that
 * drives one, and one that may not create a child never sees `spawn`.
 */
const standings = (
  facts: SessionToolFacts,
): Readonly<Record<SessionToolGroup, Standing>> => ({
  board: "offered",
  browser: "offered",
  children: childrenStanding(facts),
  core: "shown",
  fork: "offered",
  goals: goalsStanding(facts),
  inbox: "offered",
  mailbox: "offered",
  pages: facts.project ? "offered" : "none",
  project: projectStanding(facts),
  pulls: "offered",
  queue: childAidStanding(facts),
  routines: facts.project ? "offered" : "none",
  runtime: "offered",
  secrets: "offered",
  spawn: facts.canCreateChild ? "shown" : "none",
  triggers: "offered",
});

/** Each group's standing for one Session; a group its role holds no tool of has none. */
const standingOf = (facts: SessionToolFacts) => {
  const table = standings(facts);
  return (group: SessionToolGroup): Standing =>
    SESSION_ROLE_OPERATIONS[facts.role].some(
      (operation) => sessionToolGroup(operation) === group,
    )
      ? table[group]
      : "none";
};

const toolNames = (
  role: SessionRole,
  groups: ReadonlySet<SessionToolGroup>,
): string[] =>
  SESSION_ROLE_OPERATIONS[role]
    .filter((operation) => groups.has(sessionToolGroup(operation)))
    .map(coordinatorToolName);

const offeredGroup = (facts: SessionToolFacts, group: SessionToolGroup) => ({
  group,
  ...SESSION_TOOL_GROUPS[group],
  tools: toolNames(facts.role, new Set([group])),
});

/**
 * A Session with a selection loads the chosen groups its facts allow, and
 * `core`, from the start. An executor that lists tools again keeps every
 * other allowed group to load; one that does not holds that set alone.
 */
const showChosenTools = (
  facts: SessionToolFacts,
  chosen: readonly SessionToolGroup[],
  load: readonly SessionToolGroup[],
): SessionToolsShowResult => {
  const standing = standingOf(facts);
  const allowed = SESSION_TOOL_GROUP_IDS.filter(
    (group) => standing(group) !== "none",
  );
  const picked = (group: SessionToolGroup) =>
    group === "core" || chosen.includes(group);
  const rest = facts.relists ? allowed.filter((group) => !picked(group)) : [];
  const loaded = allowed.filter(
    (group) => picked(group) || (rest.includes(group) && load.includes(group)),
  );
  const offered = rest.filter((group) => !loaded.includes(group));
  return {
    loaded,
    method: "session.tools.show",
    offered: offered.map((group) => offeredGroup(facts, group)),
    source: "saved",
    tools: toolNames(facts.role, new Set(loaded)),
    unavailable: SESSION_TOOL_GROUP_IDS.filter(
      (group) =>
        load.includes(group) &&
        !loaded.includes(group) &&
        !offered.includes(group),
    ),
  };
};

/**
 * The tools the Node shows a Session, from its facts, its selection and the
 * groups it has loaded. It decides what a tool list names and nothing else:
 * the role gate answers every call, so a group shown here grants nothing and
 * one withheld takes nothing away.
 */
export const showSessionTools = (
  facts: SessionToolFacts,
  load: readonly SessionToolGroup[] = [],
): SessionToolsShowResult => {
  if (facts.chosen !== undefined)
    return showChosenTools(facts, facts.chosen, load);
  const standing = standingOf(facts);
  const within = (wanted: Standing) =>
    SESSION_TOOL_GROUP_IDS.filter((group) => standing(group) === wanted);
  const loaded = within("offered").filter(
    (group) =>
      group === "inbox" ||
      group === "secrets" ||
      load.includes(group) ||
      !facts.relists,
  );
  return {
    loaded,
    method: "session.tools.show",
    offered: within("offered")
      .filter((group) => !loaded.includes(group))
      .map((group) => offeredGroup(facts, group)),
    source: "node-defaults",
    tools: toolNames(facts.role, new Set([...within("shown"), ...loaded])),
    unavailable: within("none").filter((group) => load.includes(group)),
  };
};
