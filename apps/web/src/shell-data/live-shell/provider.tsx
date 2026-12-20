"use client";

import {
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";

import { HostProvider, useSignInState } from "../../host";
import {
  routeOfSegments,
  type ShellBoot,
  ShellSourceProvider,
} from "../../preview-shell";
import { AgentListProvider } from "../../preview-shell/agents";
import { GoalSourceProvider } from "../../preview-shell/goals";
import {
  useReplace,
  useShellPath,
  useShellSegments,
} from "../../preview-shell/navigation";
import {
  NodeSwitchProvider,
  type NodeSwitchView,
} from "../../preview-shell/node-switch";
import { RoutineBoardProvider } from "../../preview-shell/routines";
import { SettingsSourceProvider } from "../../preview-shell/settings";
import { FleetHealthProvider } from "../../preview-shell/settings/machines";
import { LiveChanges } from "../changes";
import { applyFleetUpdate, EMPTY_FLEET, LiveFleetHealth } from "../machines";
import { LiveNodes } from "../nodes";
import { LiveUpdateCard } from "../update-card";
import { LiveUsageScope } from "../usage-stats";

import {
  LiveBoot,
  LiveChannel,
  type LiveLink,
  LiveLinkState,
  LiveUnconfirmedSignOut,
  NO_BUILD,
  type ShellBuild,
  withLink,
} from "./host";
import {
  type LiveParts,
  partsOf,
  useCommands,
  useOpenFirstPage,
  useStarted,
} from "./parts";
import { useLiveReads, usePickerOffer, useSettingsReads } from "./reads";
import { goalIdOf, useGoalThread } from "./source";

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
  const { failure, live, status, ...sourceReads } = useLiveReads(signIn, route);
  const { command, fork, host } = useCommands();
  const parts = partsOf({
    command,
    failure,
    fork,
    host,
    live,
    offer: usePickerOffer(signIn === "signed-in"),
    reading: useSettingsReads(route?.kind === "settings"),
    replace,
    route,
    sourceReads,
    started: useStarted(),
    status,
    submissions: useMemo(() => new WeakMap<object, string>(), []),
    taskUpdates: host.taskUpdates,
    thread: useGoalThread(goalIdOf(useShellPath(), live)),
  });
  // Each read builds new sources; `memo` keeps the shell's renders from rendering this again.
  useEffect(() => {
    onParts(parts);
  });
  // Pages outside the routes, such as onboarding, stay where they are.
  useOpenFirstPage(live, route, segments.length === 0);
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
