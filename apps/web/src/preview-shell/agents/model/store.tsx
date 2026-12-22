"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";

import type { AgentDetail, AgentEntry } from "./model";

/** What the Node answered for one confirmed change: the Agent at its new revision. */
export type ConfirmedAgent = {
  readonly detail: Pick<
    AgentDetail,
    "effort" | "enabled" | "executor" | "instruction" | "model"
  >;
  readonly id: string;
  readonly name: string;
  readonly revision: string;
};

type AgentList = {
  readonly agents: readonly AgentEntry[];
  /** Shows the Node's answer to a confirmed change until a read holds that revision. */
  readonly confirmed: (agent: ConfirmedAgent) => void;
  /** The clock of the Node's last read (ISO): ages and new Agents count from it. */
  readonly now: string;
  /** Reads the Node again now. */
  readonly refresh: () => void;
};

const AgentListContext = createContext<AgentList | undefined>(undefined);

const NONE: readonly AgentEntry[] = [];
const EPOCH = new Date(0).toISOString();
const NO_REFRESH = () => {
  // Outside the live shell there is no Node to read.
};

/** Whether a read still holds an older revision than the Node confirmed. */
const isNewer = (confirmed: ConfirmedAgent, listed: AgentEntry) =>
  listed.revision === undefined ||
  Number(confirmed.revision) > Number(listed.revision);

/** One listed Agent with the Node's newer answer on top, if any. */
const withConfirmed = (
  agent: AgentEntry,
  confirmed: ConfirmedAgent | undefined,
): AgentEntry =>
  confirmed === undefined || !isNewer(confirmed, agent)
    ? agent
    : {
        ...agent,
        detail: { ...agent.detail, ...confirmed.detail },
        name: confirmed.name,
        revision: confirmed.revision,
      };

/**
 * The Node's Agents, with the Node's own answer to a change this page
 * confirmed until the next read lists that revision. Nothing here marks an
 * Agent changed without the Node's answer.
 */
const useList = (
  base: readonly AgentEntry[],
  now: string,
  refresh: () => void,
): AgentList => {
  const [answers, setAnswers] = useState<ReadonlyMap<string, ConfirmedAgent>>(
    () => new Map(),
  );
  const agents = useMemo(
    () => base.map((agent) => withConfirmed(agent, answers.get(agent.id))),
    [answers, base],
  );
  return useMemo(
    () => ({
      agents,
      confirmed: (agent: ConfirmedAgent) => {
        setAnswers((before) => new Map(before).set(agent.id, agent));
      },
      now,
      refresh,
    }),
    [agents, now, refresh],
  );
};

/** Holds the Agents for every page under it; `base` is what the Node listed at `now`. */
export const AgentListProvider = ({
  base = NONE,
  children,
  now = EPOCH,
  refresh = NO_REFRESH,
}: {
  readonly base?: readonly AgentEntry[];
  readonly children: ReactNode;
  readonly now?: string;
  readonly refresh?: () => void;
}) => {
  const list = useList(base, now, refresh);
  return (
    <AgentListContext.Provider value={list}>
      {children}
    </AgentListContext.Provider>
  );
};

/** The nearest provider's Agents; without one, an empty list of its own. */
export const useAgentList = (): AgentList => {
  const shared = useContext(AgentListContext);
  const own = useList(NONE, EPOCH, NO_REFRESH);
  return shared ?? own;
};
