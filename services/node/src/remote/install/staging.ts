import { Effect, Option, Schema } from "effect";

import {
  AGENT_DIRECTORY,
  type FileTree,
  type InstallPlan,
  keyValues,
  PANEL_DIRECTORY,
  renderCommitScript,
  renderPackageUploadScript,
  renderUploadScript,
} from "../host/index.js";

import {
  RemoteInstallError,
  runStep,
  uploadArchive,
  uploadFile,
} from "./step/index.js";

const versionOutputSchema = (name: "maia" | "maia-node") =>
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(true),
      result: Schema.Struct({
        command: Schema.Literal("version"),
        name: Schema.Literal(name),
        version: Schema.String,
      }),
    }),
  );
const decodeVersionOutput = {
  cli: Schema.decodeUnknownOption(versionOutputSchema("maia")),
  node: Schema.decodeUnknownOption(versionOutputSchema("maia-node")),
};

type Upload = {
  readonly file: InstallPlan["runtime"]["file"];
  readonly id: string;
  readonly kind: "runtime" | "versions";
};

const pendingUploads = (plan: InstallPlan): readonly Upload[] => [
  ...(plan.release.upload
    ? plan.release.files.map((file): Upload => ({
        file,
        id: plan.release.id,
        kind: "versions",
      }))
    : []),
  ...(plan.runtime.upload
    ? [
        {
          file: plan.runtime.file,
          id: plan.runtime.id,
          kind: "runtime" as const,
        },
      ]
    : []),
];

/** Uploads a folder of the release as one archive into `directory`; the host checks each file. */
const uploadTree = (
  plan: InstallPlan,
  nonce: string,
  upload: {
    readonly directory: typeof AGENT_DIRECTORY | typeof PANEL_DIRECTORY;
    readonly step: string;
    readonly tree: FileTree;
  },
) =>
  uploadArchive(
    upload.step,
    renderPackageUploadScript({
      directory: upload.directory,
      id: plan.release.id,
      nonce,
      root: plan.root,
      tree: upload.tree,
    }),
    upload.tree,
  );

/** Uploads what the host lacks; the host checks each file on arrival. */
export const uploadRelease = (plan: InstallPlan, nonce: string) =>
  Effect.forEach(
    pendingUploads(plan),
    (upload) =>
      uploadFile(
        `Upload ${upload.file.name}`,
        renderUploadScript({ ...upload, nonce, root: plan.root }),
        upload.file.source,
      ),
    { discard: true },
  ).pipe(
    Effect.andThen(
      plan.release.upload
        ? uploadTree(plan, nonce, {
            directory: AGENT_DIRECTORY,
            step: "Upload @maiaos/agent",
            tree: plan.release.agent,
          })
        : Effect.void,
    ),
    Effect.andThen(
      plan.release.upload && plan.release.panel !== undefined
        ? uploadTree(plan, nonce, {
            directory: PANEL_DIRECTORY,
            step: "Upload the local panel",
            tree: plan.release.panel,
          })
        : Effect.void,
    ),
  );

/** The version a `--json version` line reports, when it decodes. */
const reportedVersion = (
  decode: (typeof decodeVersionOutput)["cli"],
  line: string | undefined,
): string | undefined => Option.getOrUndefined(decode(line))?.result.version;

/**
 * Moves the upload into place, records it in the staged manifest, and
 * proves the runtime runs this bundle and its CLI at the release version.
 */
export const verifyRelease = (plan: InstallPlan, nonce: string) =>
  runStep("Verify", renderCommitScript({ nonce, plan, root: plan.root })).pipe(
    Effect.flatMap((result) => {
      const values = keyValues(result.stdout);
      const expected = plan.release.maiaVersion;
      const mismatch = [
        [
          "bundle",
          reportedVersion(decodeVersionOutput.node, values.get("version")),
        ],
        [
          "bin/maia",
          reportedVersion(decodeVersionOutput.cli, values.get("cli")),
        ],
      ].find(([, version]) => version !== expected);
      return mismatch === undefined
        ? Effect.void
        : Effect.fail(
            new RemoteInstallError({
              code: "step_failed",
              message: `The installed ${mismatch[0] ?? ""} does not report version ${expected}.`,
            }),
          );
    }),
  );
