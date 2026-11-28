import type {
  AgentRecord,
  ConnectionDetectResult,
  InstalledHarnessListResult,
  ProjectInstructions,
  SkillsSyncShowResult,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import { type Fault, readNode } from "../../connection";
import { type LiveSource, shownAgain, whenShown } from "../../host";

/** The most Agents one Project lists here: the Node's page limit. */
const AGENT_PAGE = 100;

/** The CLIs this machine has: when the Node refuses one read, the other still counts. */
export type ExecutorsReading = {
  readonly detected?: ConnectionDetectResult;
  readonly installed?: InstalledHarnessListResult;
};

/**
 * The Workspace set's pin on this Node for one key, every 30 seconds while
 * the page is on screen and at once when it appears again.
 */
export const pinSource = (
  key: string,
): LiveSource<SkillsSyncShowResult, Fault> => ({
  every: "30 seconds",
  onDefect: "offline",
  read: Effect.andThen(
    whenShown,
    readNode((client, options) =>
      client.showSkillsSync({ workspace: key }, options),
    ),
  ),
  wake: shownAgain,
});

/**
 * The CLIs found on this machine. Detection runs each CLI, so it reads
 * once, then every 5 minutes while on screen; a CLI installed meanwhile
 * shows when the page appears again.
 */
export const executorsSource: LiveSource<ExecutorsReading, Fault> = {
  every: "5 minutes",
  onDefect: "offline",
  read: Effect.andThen(
    whenShown,
    Effect.all(
      {
        detected: Effect.option(
          readNode((client, options) => client.detectConnections({}, options)),
        ),
        installed: Effect.option(
          readNode((client, options) =>
            client.listInstalledHarnesses({}, options),
          ),
        ),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ detected, installed }): ExecutorsReading => ({
        ...Option.match(detected, {
          onNone: () => ({}),
          onSome: (value) => ({ detected: value }),
        }),
        ...Option.match(installed, {
          onNone: () => ({}),
          onSome: (value) => ({ installed: value }),
        }),
      })),
    ),
  ),
  wake: shownAgain,
};

/** A Project's active Agents with their instructions, every 30 seconds while on screen. */
export const agentsSource = (
  projectId: string,
): LiveSource<readonly AgentRecord[], Fault> => ({
  every: "30 seconds",
  onDefect: "offline",
  read: Effect.andThen(
    whenShown,
    readNode((client, options) =>
      client.listAgents(
        { limit: AGENT_PAGE, projectId, state: "active" },
        options,
      ),
    ).pipe(Effect.map(({ items }) => items)),
  ),
  wake: shownAgain,
});

/**
 * The note the Node keeps for a Project apart from its repository
 * (`project.instructions`), which every Session of it receives; `null`
 * before its first write. The screens show it without an editor: the
 * Project's instructions are its repository files.
 */
export const overlaySource = (
  projectId: string,
): LiveSource<null | ProjectInstructions, Fault> => ({
  every: "60 seconds",
  onDefect: "offline",
  read: Effect.andThen(
    whenShown,
    readNode((client, options) =>
      client.showProjectInstructions({ projectId }, options),
    ).pipe(Effect.map(({ instructions }) => instructions)),
  ),
  wake: shownAgain,
});
