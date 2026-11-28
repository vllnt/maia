"use client";

import { createContext, type ReactNode, use, useState } from "react";

import { Option } from "effect";

import { HostProvider } from "../../host";
import {
  StatsEmpty,
  type StatsGap,
  StatsLoading,
  StatsPanel,
} from "../../preview-shell/stats";
import {
  type UsageLevel,
  UsageViewProvider,
} from "../../preview-shell/usage-slot";

import { type LevelUsage, setKeyOf, type SetLevel } from "./level";
import { SESSION_SET_BOUND, type UsageSession } from "./read";
import {
  UsageSourceScope,
  useSessionsUsage,
  useSessionUsage,
} from "./use-usage";
import {
  type Names,
  sessionStatsOf,
  setStatsOf,
  tooManyGap,
  WINDOWS,
} from "./view";

/**
 * What the usage views resolve their level against: the Sessions of each
 * level in the shell's last snapshot of the Node, and the instant of it.
 */
export type UsageLevels = {
  readonly of: (level: UsageLevel) => LevelUsage;
  /** The clock of the snapshot, in milliseconds: the windows count back from it. */
  readonly readAt: number;
};

const LevelsContext = createContext<undefined | UsageLevels>(undefined);

const FIRST_WINDOW = WINDOWS[0]?.id ?? "all";

/** A read that never answered: the source keeps the last figures once it has some. */
const NOT_READ: StatsGap = {
  body: "The Node did not answer the read of the Session events. The page asks again in a moment.",
  title: "Usage did not load",
};

/** One Session's usage panel, followed while it shows. */
const SessionPanel = ({
  readAt,
  session,
}: {
  readonly readAt: number;
  readonly session: UsageSession;
}) => {
  const [span, setSpan] = useState(FIRST_WINDOW);
  const { state } = useSessionUsage(session);
  if (state.status === "loading") return <StatsLoading />;
  if (state.status === "failed") return <StatsEmpty gap={NOT_READ} />;
  return (
    <StatsPanel
      onWindow={setSpan}
      view={sessionStatsOf(state.value, { now: readAt, readAt, window: span })}
      window={span}
      windows={WINDOWS}
    />
  );
};

/**
 * The set as long as its Sessions and their executors stay the same: each
 * snapshot builds new arrays, and a new array would start a new read.
 */
const useStableSet = (
  sessions: readonly UsageSession[],
): readonly UsageSession[] => {
  const key = setKeyOf(sessions);
  const [held, setHeld] = useState({ key, sessions });
  if (held.key !== key) setHeld({ key, sessions });
  return held.key === key ? held.sessions : sessions;
};

/** The usage panel of a set of Sessions, followed while it shows. */
const SetPanel = ({
  level,
  names,
  readAt,
  sessions,
}: {
  readonly level: SetLevel;
  readonly names: Names;
  readonly readAt: number;
  readonly sessions: readonly UsageSession[];
}) => {
  const [span, setSpan] = useState(FIRST_WINDOW);
  const { state } = useSessionsUsage(useStableSet(sessions), true);
  if (state.status === "loading") return <StatsLoading />;
  if (state.status === "failed") return <StatsEmpty gap={NOT_READ} />;
  if (Option.isNone(state.value))
    return (
      <StatsEmpty gap={tooManyGap(level, sessions.length, SESSION_SET_BOUND)} />
    );
  return (
    <StatsPanel
      onWindow={setSpan}
      view={setStatsOf(state.value.value, {
        names,
        now: readAt,
        readAt,
        window: span,
      })}
      window={span}
      windows={WINDOWS}
    />
  );
};

/** The usage of a level, from the shell's last snapshot of the Node. */
const LevelView = ({ level }: { readonly level: UsageLevel }) => {
  const levels = use(LevelsContext);
  if (levels === undefined) return <StatsLoading />;
  const usage = levels.of(level);
  switch (usage.kind) {
    case "missing":
      return <StatsEmpty gap={usage.gap} />;
    case "session":
      return <SessionPanel readAt={levels.readAt} session={usage.session} />;
    case "set":
      return (
        <SetPanel
          level={usage.level}
          names={usage.names}
          readAt={levels.readAt}
          sessions={usage.sessions}
        />
      );
  }
};

/**
 * The view the usage slot renders: it reads through the page's connection
 * (the same one the shell reads through), so it stands under the host.
 */
const LiveUsage = ({ level }: { readonly level: UsageLevel }) => (
  <HostProvider fallback={<StatsLoading />}>
    <LevelView level={level} />
  </HostProvider>
);

const liveUsage = (level: UsageLevel) => <LiveUsage level={level} />;

/**
 * Fills the shell's usage slot from the Node: each view resolves its level
 * through `levels` (absent until the Node's first answer), and every usage
 * view shares one source and its cache.
 */
export const LiveUsageScope = ({
  children,
  levels,
}: {
  readonly children: ReactNode;
  readonly levels?: UsageLevels;
}) => (
  <LevelsContext value={levels}>
    <UsageSourceScope>
      <UsageViewProvider view={liveUsage}>{children}</UsageViewProvider>
    </UsageSourceScope>
  </LevelsContext>
);
