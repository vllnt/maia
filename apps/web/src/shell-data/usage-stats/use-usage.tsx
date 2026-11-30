"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";

import { Effect, type Option } from "effect";

import type { Connection, Fault } from "../../connection";
import { useLiveSource } from "../../host";

import type { SessionUsage } from "./aggregate";
import type { UsageSession } from "./read";
import {
  makePollingUsageSource,
  sessionsUsage,
  sessionUsage,
  UsageSource,
  type UsageSourceService,
} from "./source";

const SourceContext = createContext<undefined | UsageSourceService>(undefined);

/**
 * The page's one usage source, so every usage view shares its cache and a
 * view opened again shows at once what the page already read. Pass `source`
 * to use another (a push source, a test's).
 */
export const UsageSourceScope = ({
  children,
  source,
}: {
  readonly children: ReactNode;
  readonly source?: UsageSourceService;
}) => {
  const held = useMemo(() => source ?? makePollingUsageSource(), [source]);
  return <SourceContext value={held}>{children}</SourceContext>;
};

/** The scope's source; outside one, a source of the view's own. */
const useSource = (): UsageSourceService => {
  const scoped = useContext(SourceContext);
  const own = useMemo(() => makePollingUsageSource(), []);
  return scoped ?? own;
};

/**
 * Follows a usage program as the page's live source: polling sets `every`,
 * push sets `wake` (the source's changes), and the last figures stay on
 * screen while it reads again, until the Node refuses the read.
 */
const useFollowedUsage = <TValue,>(
  source: UsageSourceService,
  read: Effect.Effect<TValue, Fault, Connection>,
) => {
  const live = useMemo(
    () => ({
      ...(source.every === undefined ? {} : { every: source.every }),
      onDefect: "offline" as const,
      read,
      ...(source.changes === undefined ? {} : { wake: source.changes }),
    }),
    [read, source],
  );
  return useLiveSource<TValue>(live);
};

/**
 * One Session's use, followed: read at once, then at each change the source
 * reports or after its wait. The read depends on the Session's id, Project
 * and executor, so a new turn never resets the view to loading.
 */
export const useSessionUsage = ({ executor, id, projectId }: UsageSession) => {
  const source = useSource();
  const connectionId = executor?.connectionId;
  const kind = executor?.kind;
  const model = executor?.model;
  const program = useMemo(
    () =>
      sessionUsage({
        executor:
          connectionId === undefined || kind === undefined
            ? undefined
            : { connectionId, kind, ...(model === undefined ? {} : { model }) },
        id,
        projectId,
      }).pipe(Effect.provideService(UsageSource, source)),
    [connectionId, id, kind, model, projectId, source],
  );
  return useFollowedUsage<SessionUsage>(source, program);
};

/**
 * The use of a level's Sessions, followed like `useSessionUsage`; the value
 * is none when the set is past the bound or not wholly listed. Pass a
 * `sessions` array that stays the same while the set does (`useMemo` it on
 * the ids), since a new array starts a new read.
 */
export const useSessionsUsage = (
  sessions: readonly UsageSession[],
  listed: boolean,
) => {
  const source = useSource();
  const program = useMemo(
    () =>
      sessionsUsage(sessions, listed).pipe(
        Effect.provideService(UsageSource, source),
      ),
    [listed, sessions, source],
  );
  return useFollowedUsage<Option.Option<readonly SessionUsage[]>>(
    source,
    program,
  );
};
