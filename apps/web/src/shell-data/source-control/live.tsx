"use client";

import type { SourceControlStatusResult } from "@maiaos/protocol";

import { type Fault, FAULT_MESSAGES, readNode } from "../../connection";
import { HostProvider, type LiveSource, useLiveSource } from "../../host";
import {
  type SourceControlRead,
  SourceControlSection,
} from "../../preview-shell/settings/source-control";

/** Where each provider stands (`source-control.status`), read again while the section shows: a person may sign in meanwhile. */
const SOURCE: LiveSource<SourceControlStatusResult, Fault> = {
  every: "30 seconds",
  onDefect: "offline",
  read: readNode((client, options) =>
    client.call("source-control.status", {}, options),
  ),
};

const SourceControl = () => {
  const { refresh, state } = useLiveSource(SOURCE);
  const read: SourceControlRead =
    state.status === "ready"
      ? { onCheckAgain: refresh, result: state.value, status: "ready" }
      : state.status === "failed"
        ? {
            onCheckAgain: refresh,
            status: "failed",
            text: FAULT_MESSAGES[state.fault],
          }
        : { status: "loading" };
  return <SourceControlSection read={read} />;
};

/**
 * Settings › Source control & issues over the page's connection. Settings
 * renders a section outside the frame's own provider, so it mounts the
 * page's connection itself and shows a loading line until the page connects.
 */
export const SourceControlLive = () => (
  <HostProvider
    fallback={<SourceControlSection read={{ status: "loading" }} />}
  >
    <SourceControl />
  </HostProvider>
);
