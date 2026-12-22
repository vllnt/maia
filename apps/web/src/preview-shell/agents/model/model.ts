/**
 * The Agents view model. `executor`, `model`, `effort`, `instruction` and
 * `enabled` (the protocol `active` / `disabled` state) mirror an Agent
 * record (`packages/protocol/src/agents`); `lastRunAt` and `createdBy` have
 * no protocol field yet and come from mock data.
 */

import type { AgentRow } from "../..";

/** What an Agent runs on and the instruction it follows. */
export type AgentSetup = {
  readonly effort?: string;
  /** The protocol executor (harness) id. */
  readonly executor: string;
  readonly instruction: string;
  /** The registered MCP servers its Sessions start with, by name: Claude Code and Codex alone. */
  readonly mcpServers?: readonly string[];
  readonly model?: string;
  /** The tool groups its Sessions start with; absent or empty leaves the Node's own set. */
  readonly tools?: readonly string[];
};

export type AgentDetail = AgentSetup & {
  /** Prototype: who made the Agent. */
  readonly createdBy: string;
  /** The protocol `active` state; false reads as `disabled`. */
  readonly enabled: boolean;
  /** Prototype: when its last Session started. ISO time. */
  readonly lastRunAt?: string;
};

/** An Agent with its setup, as every Agents view lists it. */
export type AgentEntry = AgentRow & {
  readonly detail: AgentDetail;
  /** The Agent record's revision, as the Node last listed it. */
  readonly revision?: string;
};

/** The scope chips above the table. */
export type AgentScopeFilter = "all" | "project" | "workspace";

/** The create form's fields, as the person types them. */
export type AgentDraft = AgentSetup & { readonly name: string };

export type AgentDraftErrors = Partial<
  Record<"executor" | "instruction" | "name", string>
>;
