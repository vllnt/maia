"use client";

import { useRef } from "react";

import { Effect } from "effect";

import type { WriteFailure } from "../../connection";
import { useFlow } from "../../host";
import type { CliChangeRequest } from "../../preview-shell/cli-change";
import type { ChangeFlow } from "../../preview-shell/node-flow";

import { confirmCliChange, previewCliChange } from "./commands";
import { cliChangeReceipt, cliChangeReview } from "./reviews";

const NOTHING_ASKED: WriteFailure = { text: "Nothing to install yet." };

const IGNORE_DONE = () => {
  // Settings reads the Node again on its own pace; the receipt says what changed.
};

/**
 * One CLI install or update through `harness.install.*` or
 * `harness.update.*`: the Node's plan, the person's confirmation, then the
 * receipt of the install and of the approval of the new binary.
 */
export const useLiveCliChange = (): ChangeFlow<CliChangeRequest> => {
  const request = useRef<CliChangeRequest | undefined>(undefined);
  const flow = useFlow({
    confirm: confirmCliChange,
    onDone: IGNORE_DONE,
    preview: () =>
      request.current === undefined
        ? Effect.fail(NOTHING_ASKED)
        : previewCliChange(request.current),
    receipt: cliChangeReceipt,
    review: cliChangeReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
