"use client";

import { useMemo, useRef } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import { type LiveSource, useFlow, useLiveSource } from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type {
  ProjectRead,
  ProjectRequest,
  ProjectSetup,
} from "../../preview-shell/project-settings";

import {
  confirmProjectChange,
  previewProjectChange,
  readProjectSetup,
} from "./commands";
import { projectChangeReceipt, projectChangeReview } from "./reviews";

/** How often Project Settings reads the Node again. */
const EVERY = "15 seconds";

/** Project Settings' read of the Node; `refresh` reads again after a change it confirmed. */
export const useLiveProjectRead = (projectId: string): ProjectRead => {
  const source = useMemo(
    (): LiveSource<ProjectSetup, Fault> => ({
      every: EVERY,
      onDefect: "offline",
      read: readProjectSetup(projectId),
    }),
    [projectId],
  );
  const { refresh, state } = useLiveSource(source);
  if (state.status === "ready")
    return { refresh, setup: state.value, status: "ready" };
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  return { status: "loading" };
};

/**
 * One Project change through the Node: the preview at the revision it
 * holds now, the person's confirmation, then the receipt. `onDone` (the
 * page's read) shows the Node's answer at once.
 */
export const useLiveProjectChange = (): ChangeFlow<ProjectRequest> => {
  const request = useRef<ProjectRequest | undefined>(undefined);
  const flow = useFlow({
    confirm: confirmProjectChange,
    onDone: () => {
      request.current?.onDone?.();
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail({ text: "Nothing to change yet." })
        : previewProjectChange(request.current),
    receipt: projectChangeReceipt,
    review: projectChangeReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
