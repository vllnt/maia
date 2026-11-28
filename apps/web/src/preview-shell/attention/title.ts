/**
 * The tab title's count of what waits on the person, like "(3) Maia": the
 * Workspaces' NEEDS YOU counts (`waitingOf`, as the switcher shows them)
 * and the open Workspace's Sessions in no Project, so the tab agrees with
 * the rail, the panel, the Inbox and the bell.
 */

import { Effect, Stream } from "effect";

import { Notifier } from "./notifier";

import type { PreviewData } from "..";
import { waitingOf } from "..";

/** What waits on the person across their Workspaces. */
export const waitingCountOf = (
  data: Pick<PreviewData, "looseSessions" | "projects" | "workspaces">,
): number => {
  const loose = waitingOf({ looseSessions: data.looseSessions, projects: [] });
  const { workspaces } = data;
  if (workspaces === undefined || workspaces.length === 0)
    return waitingOf(data).length;
  return workspaces.reduce(
    (sum, { needsYou = 0 }) => sum + needsYou,
    loose.length,
  );
};

const COUNT_PREFIX = /^\(\d+\)\s+/u;

/** A title with the count in front, or with none when nothing waits; a new count takes an old one's place. */
export const titleWithCount = (title: string, count: number): string => {
  const bare = title.replace(COUNT_PREFIX, "");
  return count > 0 ? `(${String(count)}) ${bare}` : bare;
};

/**
 * Keeps the count in the tab's title while it runs: now, and again each
 * time the page sets its own title (every navigation does). Interrupt it to
 * stop; the next count starts its own.
 */
export const keepTabCount = (count: number) =>
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const apply = Effect.gen(function* () {
      const title = yield* notifier.title;
      yield* notifier.setTitle(titleWithCount(title, count));
    });
    yield* apply;
    yield* Stream.runForEach(notifier.titleChanges, () => apply);
  });
