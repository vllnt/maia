import { Effect } from "effect";

import type {
  PiRpcLaunchAuthorization,
  ProcessResourceLaunchRequest,
} from "../contract/index.js";

/** A Pi RPC probe launch built on `base`. */
export const piRpcRequest = (
  base: ProcessResourceLaunchRequest,
): PiRpcLaunchAuthorization["launchRequest"] => ({
  ...base,
  arguments_: ["/opt/pi/dist/cli.js", "--mode", "rpc"],
  executable: "/opt/node/bin/node",
  owner: {
    commandId: "command_pi_probe_01",
    kind: "pi-rpc-probe",
    sessionId: "session_pi_probe_01",
  },
  standardInput: "pipe",
});

/** The Pi package a test Pi RPC launch runs, with fake digests. */
const piRpcArtifact: PiRpcLaunchAuthorization["artifact"] = {
  entryPath: "/opt/pi/dist/cli.js",
  entrySha256: "a".repeat(64),
  interpreterPath: "/opt/node/bin/node",
  interpreterSha256: "b".repeat(64),
  interpreterVersion: "24.22.1",
  packageClosureSha256: "c".repeat(64),
  packageName: "@earendil-works/pi-coding-agent",
  packageVersion: "0.84.2",
};

/** A Pi RPC launch authorization for `request` whose hooks do nothing. */
export const piRpcAuthorization = (
  request: PiRpcLaunchAuthorization["launchRequest"],
): PiRpcLaunchAuthorization => ({
  artifact: piRpcArtifact,
  authorizationRevision: "pi_revision_1",
  fenceId: "fence_pi_probe_01",
  launchRequest: request,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: "/tmp/pi/sessions",
    id: "session_pi_probe_01",
  },
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "permit_pi_probe_01",
  policy: {
    adapterVersion: "pi-rpc-v1",
    conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
    vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
  },
});
