import type { Session } from "@maiaos/sdk";

import type { CommandState } from "../../../../command/index.js";
import { makeSession } from "../../../../testing/fixture-node.js";
import type { ChatCreated } from "../chat.js";

/** The Session a chat creates, before it starts. */
export const IDLE: Session = { ...makeSession(), revision: "1", state: "idle" };

/** What the creation of a chat answers: the idle Session and the command that made it. */
export const CREATED: ChatCreated = {
  agentName: "Reviewer",
  commandId: "command_chat",
  session: IDLE,
};

/** A command that failed. */
export type Failure = Extract<
  CommandState<unknown>,
  { readonly status: "failed" }
>;

/** A failed command with a reason and no code. */
export const failed = (
  reason: "conflict" | "denied" | "offline" | "unavailable",
): Failure => ({ reason, status: "failed" });
