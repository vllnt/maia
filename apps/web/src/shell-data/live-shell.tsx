"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";

import { Effect, Fiber } from "effect";

import { runInBrowser } from "../browser-store";
import { HostProvider, useCommand, useHost, useSignInState } from "../host";
import {
  pathOf,
  type Route,
  routeOfSegments,
  type ShellBoot,
  type ShellFailure,
  type ShellSource,
  ShellSourceProvider,
  type ShellStatus,
} from "../preview-shell";
import { type AgentEntry, AgentListProvider } from "../preview-shell/agents";
import { type GoalSource, GoalSourceProvider } from "../preview-shell/goals";
import {
  useReplace,
  useShellPath,
  useShellSegments,
} from "../preview-shell/navigation";
import {
  NodeSwitchProvider,
  type NodeSwitchView,
} from "../preview-shell/node-switch";
import { needsOnboarding, readDismissed } from "../preview-shell/onboarding";
import {
  type RoutineBoard,
  RoutineBoardProvider,
} from "../preview-shell/routines";
import {
  SCREENS,
  type SettingsData,
  SettingsSourceProvider,
} from "../preview-shell/settings";
import { FleetHealthProvider } from "../preview-shell/settings/machines";

import {
  agentEntriesOf,
  type LiveSnapshot,
  routineEntriesOf,
  standInPathOf,
  workspacesOf,
} from "./assemble";
import { LiveChanges } from "./changes";
import type { Fork } from "./control";
import {
  LiveBoot,
  LiveChannel,
  type LiveLink,
  LiveLinkState,
  LiveUnconfirmedSignOut,
  NO_BUILD,
  type ShellBuild,
  withLink,
} from "./host-state";
import {
  settingsOf,
  useLiveReads,
  usePickerOffer,
  useSettingsReads,
} from "./live-reads";
import {
  goalIdOf,
  goalSourceOf,
  sourceOf,
  type StartedState,
  useGoalThread,
  workspaceIn,
} from "./live-source";
import { applyFleetUpdate, EMPTY_FLEET, LiveFleetHealth } from "./machines";
import { LiveNodes, OPEN_PARAMETER } from "./nodes";
import { sectionCountsOf } from "./settings";
import { LiveUpdateCard } from "./update-card";
import { levelUsageOf, LiveUsageScope, type UsageLevels } from "./usage-stats";

/**
 * The page's command, and a fork that runs never-failing programs in the
 * page's runtime, one fiber each, so no read drops another's answer.
 */
const useCommands = () => {
  const command = useCommand<unknown>();
  const host = useHost();
  const { runtime } = host;
  const fork = useCallback<Fork>(
    (program, onDone) => {
      const fiber = runtime.runFork(
        program.pipe(
          Effect.flatMap((value) =>
            Effect.sync(() => {
              onDone(value);
            }),
          ),
        ),
      );
      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
    [runtime],
  );
  return { command, fork, host };
};

/** The last Session a background start opened, kept for the page's "Started … · Open". */
const useStarted = (): StartedState => {
  const [value, setValue] = useState<StartedState["value"]>();
  return {
    clear: () => {
      setValue(undefined);
    },
    set: setValue,
    ...(value === undefined ? {} : { value }),
  };
};

/** What the live reader gives the shell: where it stands, and the sources once the Node answered. */
type LiveParts = {
  readonly agents?: readonly AgentEntry[];
  /** Why the Node's first read failed, and its Retry, while `status` is `failed`. */
  readonly failure?: ShellFailure;
  readonly goals?: GoalSource;
  /** The clock of the Node's last read (ISO). */
  readonly now?: string;
  readonly routines?: RoutineBoard;
  /** The Node's settings, once a Settings page read them. */
  readonly settings?: SettingsData;
  readonly source?: ShellSource;
  readonly status: ShellStatus;
  /** The usage views' levels, found in the Node's last snapshot. */
  readonly usage?: UsageLevels;
};

/** The usage views' levels over one snapshot of the Node. */
const usageLevelsOf = (live: LiveSnapshot): UsageLevels => {
  const snapshot = { ...live, workspaces: workspacesOf(live) };
  return { of: (level) => levelUsageOf(snapshot, level), readAt: live.readAt };
};

/** Whether the address asks for New Session once the Node answers (a pick of a Node from New Session). */
const opensNewSession = () =>
  new URLSearchParams(globalThis.location.search).get(OPEN_PARAMETER) ===
  "new-session";

/**
 * `/preview` names no page: once the Node answered, a Node with no Project
 * opens onboarding first, unless this browser dismissed it; any other opens
 * its first Workspace, at New Session when the address asks for it. When a
 * route sits on the stand-in Workspace and real Workspaces replace it, the
 * address moves to the real Workspace in place.
 */
const useOpenFirstPage = (
  live: LiveSnapshot | undefined,
  route: Route | undefined,
  atRoot: boolean,
) => {
  const replace = useReplace();
  const standIn = live === undefined ? undefined : standInPathOf(live, route);
  const first = live === undefined ? undefined : workspacesOf(live)[0]?.id;
  const projects = live?.projects.length;
  useEffect(() => {
    if (standIn !== undefined) {
      replace(`${standIn}${globalThis.location.search}`);
      return;
    }
    if (!atRoot || projects === undefined) return;
    if (needsOnboarding(projects, runInBrowser(readDismissed)))
      replace(SCREENS.onboarding.href);
    else if (first !== undefined)
      replace(
        pathOf({
          kind: opensNewSession() ? "new" : "workspace",
          workspaceId: first,
        }),
      );
  }, [atRoot, first, projects, replace, standIn]);
};

/**
 * Reads the signed-in Node and hands the shell its sources through
 * `onParts`. It wraps nothing: the shell's tree sits beside it, so the page
 * connecting after hydration and the Node's first answer re-render the
 * shell but never mount it again (a wrapper that appeared at that moment
 * re-created the whole frame, and a phone's open menu with it).
 */
const LiveSource = memo(function LiveSource({
  onParts,
}: {
  readonly onParts: (parts: LiveParts) => void;
}) {
  const replace = useReplace();
  const signIn = useSignInState();
  const segments = useShellSegments();
  const route = routeOfSegments(segments);
  const {
    failure,
    live: ready,
    status,
    ...sourceReads
  } = useLiveReads(signIn, route);
  const thread = useGoalThread(goalIdOf(useShellPath(), ready));
  const reading = useSettingsReads(route?.kind === "settings");
  const offer = usePickerOffer(signIn === "signed-in");
  const commands = useCommands();
  const { taskUpdates } = useHost();
  const submissions = useMemo(() => new WeakMap<object, string>(), []);
  const started = useStarted();
  const workspaceId = ready === undefined ? "" : workspaceIn(route, ready);
  const agents =
    ready === undefined ? undefined : agentEntriesOf(ready, workspaceId);
  const routines =
    ready === undefined ? undefined : routineEntriesOf(ready, workspaceId);
  const parts: LiveParts =
    ready === undefined
      ? { ...(failure === undefined ? {} : { failure }), status }
      : {
          ...(agents === undefined ? {} : { agents }),
          goals: goalSourceOf({
            canUpdate: taskUpdates !== false,
            command: commands.command,
            live: ready,
            refresh: sourceReads.refresh,
            submissions,
            ...(thread === undefined ? {} : { thread }),
            transcripts: sourceReads.transcripts,
          }),
          now: new Date(ready.readAt).toISOString(),
          ...(routines === undefined ? {} : { routines }),
          settings:
            reading === undefined
              ? undefined
              : settingsOf(reading, ready, {
                  counts: sectionCountsOf(agents, routines),
                  workspaceId,
                }),
          source: sourceOf({
            ...sourceReads,
            ...commands,
            live: ready,
            ...(offer === undefined ? {} : { offer }),
            replace,
            started,
          }),
          status,
          usage: usageLevelsOf(ready),
        };
  // Each read builds new sources; `memo` keeps the shell's renders from rendering this again.
  useEffect(() => {
    onParts(parts);
  });
  // Pages outside the routes, such as onboarding, stay where they are.
  useOpenFirstPage(ready, route, segments.length === 0);
  return null;
});

const STARTING: LiveParts = { status: "starting" };

const ConnectedSettings = ({
  children,
  parts,
}: {
  readonly children: ReactNode;
  readonly parts: LiveParts;
}) => (
  <SettingsSourceProvider
    {...(parts.settings === undefined ? {} : { data: parts.settings })}
  >
    <LiveUsageScope
      {...(parts.usage === undefined ? {} : { levels: parts.usage })}
    >
      {children}
    </LiveUsageScope>
  </SettingsSourceProvider>
);

/**
 * The shell's data source: the page's one connection to the Node that
 * served it, and the Node's data while that Node signs the page in. The
 * server render, a signed-out page and a page before the Node's first
 * answer show no data at all. The shell's tree keeps its place before and
 * after the page connects.
 */
export const LiveShellProvider = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [parts, setParts] = useState<LiveParts>(STARTING);
  const [link, setLink] = useState<LiveLink>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [boot, setBoot] = useState<ShellBoot>();
  const [build, setBuild] = useState<ShellBuild>(NO_BUILD);
  const [nodes, setNodes] = useState<NodeSwitchView>();
  const [fleet, updateFleet] = useReducer(applyFleetUpdate, EMPTY_FLEET);
  const signedOut =
    parts.status === "starting" || parts.status === "signed-out";
  return (
    <FleetHealthProvider
      dismissDisk={(id, at) => {
        updateFleet({ at, id, kind: "dismiss-disk" });
      }}
      value={signedOut ? EMPTY_FLEET : fleet}
    >
      <HostProvider fallback={null}>
        <LiveSource onParts={setParts} />
        <LiveLinkState onLink={setLink} />
        <LiveUnconfirmedSignOut onUnconfirmed={setUnconfirmed} />
        <LiveBoot onBoot={setBoot} />
        <LiveChannel onChannel={setBuild} />
        <LiveNodes onNodes={setNodes} />
        <LiveFleetHealth onUpdate={updateFleet} />
        <LiveUpdateCard />
      </HostProvider>
      <ShellSourceProvider
        {...(boot === undefined ? {} : { boot })}
        {...build}
        {...(parts.source === undefined
          ? {}
          : { source: withLink(link, parts.source) })}
        {...(parts.failure === undefined ? {} : { failure: parts.failure })}
        status={parts.status}
        unconfirmedSignOut={unconfirmed}
      >
        <GoalSourceProvider
          {...(parts.goals === undefined ? {} : { source: parts.goals })}
        >
          <AgentListProvider
            {...(parts.agents === undefined ? {} : { base: parts.agents })}
            {...(parts.now === undefined ? {} : { now: parts.now })}
          >
            <RoutineBoardProvider
              {...(parts.routines === undefined
                ? {}
                : { base: parts.routines })}
            >
              <LiveChanges>
                <ConnectedSettings parts={parts}>
                  <NodeSwitchProvider
                    {...(nodes === undefined ? {} : { value: nodes })}
                  >
                    {children}
                  </NodeSwitchProvider>
                </ConnectedSettings>
              </LiveChanges>
            </RoutineBoardProvider>
          </AgentListProvider>
        </GoalSourceProvider>
      </ShellSourceProvider>
    </FleetHealthProvider>
  );
};
