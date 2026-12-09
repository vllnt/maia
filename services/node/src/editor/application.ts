import { join, sep } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type {
  EditorListResult,
  EditorOpenParameters,
  EditorOpenResult,
  LocalNodeRequestPayload,
  SessionShowResult,
} from "@maiaos/protocol";
import { Config, Effect, FileSystem, Layer, Option } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { CurrentNodeSettings } from "../settings/index.js";

import {
  type EditorDatabaseOperations,
  editorOpenIdentity,
} from "./journal.js";
import {
  CONFIGURED_EDITOR_ID,
  configuredLauncher,
  launchEditor,
  listEditorLaunchers,
} from "./launchers.js";

export type EditorRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `editor.${string}` }
>;

/** The Node reads that find what an open targets, beside its receipt journal. */
export type EditorRequestServices = {
  readonly database: EditorDatabaseOperations & {
    readonly readPrecheckWorkspace: (
      projectId: string,
    ) => Effect.Effect<{ readonly rootPath: string }, NodeRuntimeError>;
    readonly readSessionWorkingDirectory: (
      sessionId: string,
    ) => Effect.Effect<string | undefined, NodeRuntimeError>;
    readonly showSession: (sessionId: string) => Effect.Effect<
      {
        readonly session: Pick<
          SessionShowResult["session"],
          "workspaceId" | "worktree"
        >;
      },
      NodeRuntimeError
    >;
  };
  /** The operating system the Node runs on, which decides what it can detect. */
  readonly platform: NodeJS.Platform;
  readonly profile: string;
  readonly worktrees?: {
    readonly path: (
      workspaceId: string,
    ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  };
};

const platformLayer = Layer.provideMerge(
  NodeChildProcessSpawner.layer,
  Layer.merge(NodeFileSystem.layer, NodePath.layer),
);

const failure = (code: NodeRuntimeError["code"], message: string) =>
  Effect.fail(makeNodeRuntimeError(code, message));

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Opening an editor needs the operator without an Invocation attachment.",
  );

const searchPathOf = Effect.orElseSucceed(Config.String("PATH"), () => "");

const launchersOf = (platform: NodeJS.Platform) =>
  Effect.gen(function* () {
    const settings = yield* CurrentNodeSettings;
    const searchPath = yield* searchPathOf;
    return yield* listEditorLaunchers({ platform, searchPath, settings });
  });

/** The configured editor when a request names it or none and the Node finds it: no detection to wait for. */
const configuredFirst = (requested?: string) =>
  requested === undefined || requested === CONFIGURED_EDITOR_ID
    ? Effect.gen(function* () {
        const configured = yield* configuredLauncher(
          yield* CurrentNodeSettings,
          yield* searchPathOf,
        );
        return Option.filter(configured, ({ editor }) => editor.available);
      })
    : Effect.succeed(Option.none());

const sessionFolderOf = (services: EditorRequestServices, sessionId: string) =>
  Effect.gen(function* () {
    const { session } = yield* services.database.showSession(sessionId);
    if (session.worktree === undefined)
      return yield* Effect.filterOrFail(
        services.database.readSessionWorkingDirectory(sessionId),
        (folder) => folder !== undefined,
        () =>
          makeNodeRuntimeError(
            "configuration_invalid",
            "The Session has not started yet, so it has no folder to open.",
          ),
      );
    const readPath =
      session.worktree.state === "removed"
        ? Effect.undefined
        : (services.worktrees?.path(session.workspaceId) ?? Effect.undefined);
    return yield* Effect.filterOrFail(
      readPath,
      (path) => path !== undefined,
      () =>
        makeNodeRuntimeError(
          "resource_not_found",
          "The Session's worktree is unavailable on this Node.",
        ),
    );
  });

/** The folder an open targets: the Session's worktree (or checkout) or the Project's folder. */
const rootOf = (
  services: EditorRequestServices,
  parameters: EditorOpenParameters,
) =>
  parameters.sessionId === undefined
    ? Effect.map(
        services.database.readPrecheckWorkspace(parameters.projectId ?? ""),
        ({ rootPath }) => rootPath,
      )
    : sessionFolderOf(services, parameters.sessionId);

/**
 * The real path an open hands the editor: the folder itself, or the file
 * under it. The Node refuses a link that leads outside the folder, so a path names
 * nothing beyond the worktree.
 */
const confinedPath = (root: string, path?: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const folder = yield* Effect.mapError(files.realPath(root), () =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "The folder to open is gone from this machine.",
      ),
    );
    if (path === undefined) return folder;
    const file = yield* Effect.mapError(
      files.realPath(join(folder, path)),
      () =>
        makeNodeRuntimeError("resource_not_found", `No file ${path} to open.`),
    );
    return file.startsWith(`${folder}${sep}`)
      ? file
      : yield* failure(
          "configuration_invalid",
          `${path} leads outside the folder, so the Node does not open it.`,
        );
  });

/** The editor a request names, or the default one, when this machine has it. */
const chosenLauncher = (platform: NodeJS.Platform, requested?: string) =>
  Effect.gen(function* () {
    const configured = yield* configuredFirst(requested);
    if (Option.isSome(configured)) return configured.value;
    const { defaultEditorId, launchers } = yield* launchersOf(platform);
    const editorId = requested ?? defaultEditorId;
    const launcher = launchers.find(({ editor }) => editor.id === editorId);
    return launcher?.editor.available === true
      ? launcher
      : yield* failure(
          "resource_not_found",
          editorId === undefined
            ? "This machine has no editor to open; set editor_command in config.toml."
            : `No editor ${editorId} on this machine; maia editor list names them.`,
        );
  });

const open = (
  services: EditorRequestServices,
  actorId: string,
  parameters: EditorOpenParameters,
): Effect.Effect<EditorOpenResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const identity = editorOpenIdentity(actorId, parameters);
    const replayed = yield* services.database.findEditorOpen(identity);
    if (replayed !== undefined) return replayed;
    const root = yield* rootOf(services, parameters);
    const target = yield* confinedPath(root, parameters.path);
    const launcher = yield* chosenLauncher(
      services.platform,
      parameters.editorId,
    );
    yield* launchEditor(launcher, {
      cwd: root,
      folder: parameters.path === undefined,
      ...(parameters.line === undefined ? {} : { line: parameters.line }),
      path: target,
    });
    return yield* services.database.recordEditorOpen(identity, {
      editor: { id: launcher.editor.id, label: launcher.editor.label },
      ...(parameters.path === undefined ? {} : { path: parameters.path }),
    });
  }).pipe(Effect.provide(platformLayer));

const list = (platform: NodeJS.Platform): Effect.Effect<EditorListResult> =>
  Effect.map(launchersOf(platform), ({ defaultEditorId, launchers }) => ({
    ...(defaultEditorId === undefined ? {} : { defaultEditorId }),
    editors: launchers.map(({ editor }) => editor),
    method: "editor.list" as const,
  })).pipe(Effect.provide(platformLayer));

/**
 * Precondition: the transport authenticated the profile's operator, a
 * person, on loopback. An editor opens on that person's screen, so an
 * attached principal or a Session never reaches it.
 */
export const executeEditorRequest = Effect.fn("Editor.executeRequest")(
  function* (
    services: EditorRequestServices,
    request: EditorRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<EditorListResult | EditorOpenResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return request.method === "editor.list"
      ? yield* list(services.platform)
      : yield* open(services, client.actorId, request.parameters);
  },
);
