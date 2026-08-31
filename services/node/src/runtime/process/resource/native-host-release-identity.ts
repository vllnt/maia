import {
  PROCESS_HOST_PROTOCOL_VERSION,
  type ProcessHostTargetTriple,
} from "./host-protocol-contract.js";

declare const MAIA_NODE_PROCESS_HOST_BASENAME: string | undefined;
declare const MAIA_NODE_PROCESS_HOST_PROTOCOL_VERSION: number | undefined;
declare const MAIA_NODE_PROCESS_HOST_SHA256: string | undefined;
declare const MAIA_NODE_PROCESS_HOST_TARGET_TRIPLE: string | undefined;

const sha256Pattern = /^[0-9a-f]{64}$/u;
const targetTriples = new Set<ProcessHostTargetTriple>([
  "darwin-arm64",
  "linux-x64",
  "win32-x64",
]);

const expectedBasename = (targetTriple: string): string =>
  `maia-process-host-${targetTriple}${targetTriple === "win32-x64" ? ".exe" : ""}`;

export type NativeProcessHostReleaseIdentity = {
  readonly basename: string;
  readonly protocolVersion: number;
  readonly sha256: string;
  readonly targetTriple: ProcessHostTargetTriple;
};

type EmbeddedIdentity = {
  readonly basename?: string;
  readonly protocolVersion?: number;
  readonly sha256?: string;
  readonly targetTriple?: string;
};

export const validateNativeProcessHostReleaseIdentity = (
  input: EmbeddedIdentity,
): NativeProcessHostReleaseIdentity | undefined => {
  const values = [
    input.basename,
    input.protocolVersion,
    input.sha256,
    input.targetTriple,
  ];
  if (values.every((value) => value === undefined)) return undefined;
  if (
    input.basename === undefined ||
    input.protocolVersion !== PROCESS_HOST_PROTOCOL_VERSION ||
    input.sha256 === undefined ||
    input.targetTriple === undefined ||
    input.basename !== expectedBasename(input.targetTriple) ||
    !sha256Pattern.test(input.sha256) ||
    !targetTriples.has(input.targetTriple as ProcessHostTargetTriple)
  ) {
    throw new TypeError(
      "The embedded native process-host identity is invalid.",
    );
  }
  return {
    basename: input.basename,
    protocolVersion: input.protocolVersion,
    sha256: input.sha256,
    targetTriple: input.targetTriple as ProcessHostTargetTriple,
  };
};

export const NATIVE_PROCESS_HOST_EMBEDDED_DEFINE_IDENTIFIERS = [
  "MAIA_NODE_PROCESS_HOST_BASENAME",
  "MAIA_NODE_PROCESS_HOST_PROTOCOL_VERSION",
  "MAIA_NODE_PROCESS_HOST_SHA256",
  "MAIA_NODE_PROCESS_HOST_TARGET_TRIPLE",
] as const;

const embeddedDefine = (value: number | string | undefined): string =>
  JSON.stringify(value) ?? "undefined";

export const embeddedNativeProcessHostDefines = (
  identity?: NativeProcessHostReleaseIdentity,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    NATIVE_PROCESS_HOST_EMBEDDED_DEFINE_IDENTIFIERS.map((identifier, index) => [
      identifier,
      embeddedDefine(
        [
          identity?.basename,
          identity?.protocolVersion,
          identity?.sha256,
          identity?.targetTriple,
        ][index],
      ),
    ]),
  );

export const readEmbeddedNativeProcessHostReleaseIdentity = () =>
  validateNativeProcessHostReleaseIdentity({
    basename: MAIA_NODE_PROCESS_HOST_BASENAME,
    protocolVersion: MAIA_NODE_PROCESS_HOST_PROTOCOL_VERSION,
    sha256: MAIA_NODE_PROCESS_HOST_SHA256,
    targetTriple: MAIA_NODE_PROCESS_HOST_TARGET_TRIPLE,
  });
