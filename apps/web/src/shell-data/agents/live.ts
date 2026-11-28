"use client";

import { useRef } from "react";

import type { AgentsChangeConfirmResult } from "@maiaos/sdk";
import { Effect } from "effect";

import type { WriteFailure } from "../../connection";
import { useFlow } from "../../host";
import {
  type AgentRequest,
  type ConfirmedAgent,
  useAgentList,
} from "../../preview-shell/agents";
import type { ChangeFlow } from "../../preview-shell/node-flow";

import { confirmAgentChange, previewAgentChange } from "./commands";
import { agentChangeReceipt, agentChangeReview } from "./reviews";

/** The Agent the Node confirmed, as the Agents views show it. */
const confirmedOf = ({ agent }: AgentsChangeConfirmResult): ConfirmedAgent => ({
  detail: {
    ...(agent.spec.effort === undefined ? {} : { effort: agent.spec.effort }),
    enabled: agent.state === "active",
    executor: agent.spec.harness,
    instruction: agent.spec.instruction,
    ...(agent.spec.model === undefined ? {} : { model: agent.spec.model }),
  },
  id: agent.id,
  name: agent.spec.name,
  revision: agent.revision,
});

const NOTHING_ASKED: WriteFailure = { text: "Nothing to change yet." };

/**
 * One Agent change through `agents.change`: the preview from the Node's
 * current state, the person's confirmation, then the receipt. The views
 * show the Node's answer at once and read the Node again.
 */
export const useLiveAgentChange = (): ChangeFlow<AgentRequest> => {
  const { confirmed, refresh } = useAgentList();
  const request = useRef<AgentRequest | undefined>(undefined);
  const flow = useFlow({
    confirm: confirmAgentChange,
    onDone: (result) => {
      confirmed(confirmedOf(result));
      refresh();
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail(NOTHING_ASKED)
        : previewAgentChange(request.current),
    receipt: agentChangeReceipt,
    review: agentChangeReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
