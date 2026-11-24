"use client";

import { useMemo } from "react";

import { useSearchParams } from "next/navigation";

import { SESSION_PARAMETER } from "../navigation";
import { type ProjectSummary, useProjectScope } from "../projects";
import {
  focusedSessionOf,
  majorSessionOf,
  type SessionEntry,
  subSessionsOf,
} from "../session-state";

import { useSessionsScope } from "./scope";

const NONE: readonly SessionEntry[] = [];

/** What the page works on: the Project, its Sessions, and the one the centre shows. */
export type Selection = {
  readonly active?: ProjectSummary;
  /** The Session the centre shows: the one the address names, else the major one. */
  readonly focused?: SessionEntry;
  /** True when the centre shows the Project's major Session. */
  readonly isMajor: boolean;
  /** The clock at the last read of the Sessions, in milliseconds; 0 before the first. */
  readonly now: number;
  /** The Project's Sessions other than its major one. */
  readonly threads: readonly SessionEntry[];
};

/**
 * The Project the address names (else the first), and from the Sessions read
 * for it the major Session, the one the address drills into, and the rest.
 */
export const useSelection = (): Selection => {
  const { active } = useProjectScope();
  const { sessions } = useSessionsScope();
  const requested = useSearchParams().get(SESSION_PARAMETER) ?? undefined;
  const entries =
    sessions.status === "ready" && active !== undefined
      ? (sessions.value.byProject.get(active.id) ?? NONE)
      : NONE;
  const now = sessions.status === "ready" ? sessions.value.readAt : 0;
  return useMemo(() => {
    const focused = focusedSessionOf(entries, requested);
    return {
      ...(active === undefined ? {} : { active }),
      ...(focused === undefined ? {} : { focused }),
      isMajor: focused?.session.id === majorSessionOf(entries)?.session.id,
      now,
      threads: subSessionsOf(entries),
    };
  }, [active, entries, now, requested]);
};
