import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";

import type { NodeApiServerResource } from "../../runtime/node-api/index.js";

/** What the readiness record and the connection descriptor state about a running Node. */
export type NodeApiRecordInput = {
  readonly context: { readonly instanceId: string };
  readonly nodeApi: NodeApiServerResource;
  readonly paths: { readonly credentialPath: string; readonly profile: string };
  readonly startedAt: string;
};

const nodeApiEndpoint = (origin: string) => ({
  observationPath: NODE_API_OBSERVATION_PATH,
  operationPath: NODE_API_OPERATION_PATH,
  origin,
  transport: "http-websocket" as const,
});

export const createReadyRecord = (
  input: NodeApiRecordInput,
): NodeApiReadyRecord =>
  nodeApiReadyRecordSchema.parse({
    endpoint: nodeApiEndpoint(input.nodeApi.origin),
    instanceId: input.context.instanceId,
    kind: "maia.node-api.ready",
    lifecycle: "ready",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: input.startedAt,
  });

export const createConnectionDescriptor = (
  input: NodeApiRecordInput,
): NodeApiConnectionDescriptor =>
  nodeApiConnectionDescriptorSchema.parse({
    credentialPath: input.paths.credentialPath,
    descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: nodeApiEndpoint(input.nodeApi.origin),
    instanceId: input.context.instanceId,
    kind: "maia.node-api.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: input.startedAt,
  });
