import type {
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewResult,
  DiscoverySessionsListResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { readNode, type WriteFailure, writeNode } from "../../connection";
import type {
  ImportPreview,
  ImportPreviewLine,
  ReceiptLine,
} from "../../preview-shell/onboarding";

import { importable, sessionsIn } from "./view";

type Discovered = DiscoverySessionsListResult["items"][number];
type Group = DiscoverySessionsListResult["groups"][number];

/** The Node's preview of setting up accounts from the CLIs' own sign-ins (`connection.system.preview`). */
export const previewAccounts = writeNode((client, call) =>
  client.previewSystemConnections({ commandId: call.commandId }, call.options),
);

type ConfirmedItem = ConnectionSystemConfirmResult["items"][number];

/** The receipts one confirmed executor setup wrote, as lines. */
const receiptLinesOf = (item: ConfirmedItem): readonly ReceiptLine[] => [
  ...(item.connectionReceipt === undefined
    ? []
    : [
        {
          id: item.connectionReceipt.receiptId,
          text: `Account ${item.connection.name} created`,
        },
      ]),
  ...(item.approvalReceipt === undefined
    ? []
    : [
        {
          id: item.approvalReceipt.receiptId,
          text: `Executable of ${item.connection.name} approved`,
        },
      ]),
];

const confirmCall = (preview: ConnectionSystemPreviewResult) =>
  writeNode(
    (client, call) =>
      client.confirmSystemConnections(
        {
          commandId: preview.commandId,
          inputDigest: preview.inputDigest,
          ...(preview.maxConcurrentSessions === undefined
            ? {}
            : { maxConcurrentSessions: preview.maxConcurrentSessions }),
          proof: preview.proof,
        },
        call.options,
      ),
    preview.commandId,
  );

/**
 * Confirms the previewed account setup with the preview's digest and
 * proof, as the same command, and gives the receipts the Node wrote.
 */
export const confirmAccounts = (preview: ConnectionSystemPreviewResult) =>
  confirmCall(preview).pipe(
    Effect.map(({ items }): readonly ReceiptLine[] =>
      items.flatMap(receiptLinesOf),
    ),
  );

/** Registers a Git repository as a Project (`project.register`); the Node answers with its receipt and primary Workspace. */
export const registerRepository = (input: {
  readonly name: string;
  readonly path: string;
}) =>
  writeNode((client, call) =>
    client.registerProject(
      {
        commandId: call.commandId,
        expectedRevision: "0",
        name: input.name,
        rootPath: input.path,
      },
      call.options,
    ),
  );

/** One Node preview an import confirms. */
export type PendingAdoption = {
  readonly commandId: string;
  readonly inputDigest: string;
  readonly key: string;
  readonly previewId: string;
};

/** The import's preview as the page shows it, and the previews the confirmation sends. */
export type PreparedImport = {
  readonly pending: readonly PendingAdoption[];
  readonly view: ImportPreview;
};

const baseName = (path: string) =>
  path.split("/").findLast((part) => part !== "") ?? path;

const titleOf = (item: Discovered) =>
  item.content?.title ?? `${baseName(item.cwd)} · ${item.nativeId.slice(0, 8)}`;

/** The primary Workspace of a registered Project: the one in its own checkout. */
const primaryWorkspace = (projectId: string) =>
  readNode((client, options) =>
    client.listWorkspaces({ limit: 100, projectId }, options),
  ).pipe(
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not list the Project's Workspaces.",
    })),
    Effect.flatMap(({ items }) => {
      const primary = items.find(({ kind }) => kind === "local-main");
      return primary === undefined
        ? Effect.fail<WriteFailure>({
            text: "The Project has no Workspace in its own checkout.",
          })
        : Effect.succeed(primary.id);
    }),
  );

/** The Workspace a group's sessions go to: its Project's, registering the repository first when no Project holds it. */
const workspaceFor = (group: Group) =>
  group.registeredProjectId === undefined
    ? registerRepository({
        name: baseName(group.repository?.rootPath ?? ""),
        path: group.repository?.rootPath ?? "",
      }).pipe(
        Effect.map((result) => ({
          receipt: {
            id: result.receipt.receiptId,
            text: `Project ${result.project.name} registered`,
          } satisfies ReceiptLine,
          workspaceId: result.workspace.id,
        })),
      )
    : primaryWorkspace(group.registeredProjectId).pipe(
        Effect.map(
          (workspaceId): { receipt?: ReceiptLine; workspaceId: string } => ({
            workspaceId,
          }),
        ),
      );

/** One session's preview line, and the preview a confirmation sends when the Node can adopt it. */
type PreviewOutcome = {
  readonly line: ImportPreviewLine;
  readonly pending?: PendingAdoption;
};

/** One line of the import's preview for a session. */
const lineOf = (
  item: Discovered,
  outcome: ImportPreviewLine["outcome"],
  text: string,
): ImportPreviewLine => ({
  executorId: item.executor,
  key: item.nativeId,
  outcome,
  text,
  title: titleOf(item),
});

/** Where an adopted session resumes, as the Node's preview names it. */
const resumesIn = (preview: {
  readonly workingDirectory: string;
  readonly workingDirectoryOrigin?: string;
}) =>
  preview.workingDirectoryOrigin === "relocated"
    ? `Resumes in ${preview.workingDirectory} (moved)`
    : `Resumes in ${preview.workingDirectory}`;

/** Asks the Node to preview adopting one session into a Workspace (`session.adopt.preview`). */
const adoptPreview = (item: Discovered, workspaceId: string, attest: boolean) =>
  writeNode((client, call) =>
    client.previewSessionAdopt(
      {
        ...(attest && item.liveness === "unknown"
          ? { attestEnded: true as const }
          : {}),
        commandId: call.commandId,
        executor: item.executor,
        nativeId: item.nativeId,
        workspaceId,
      },
      call.options,
    ),
  );

/** The Node's preview of adopting one session, as a line of the import's preview. */
const previewOne = (item: Discovered, workspaceId: string, attest: boolean) =>
  adoptPreview(item, workspaceId, attest).pipe(
    Effect.match({
      onFailure: ({ text }): PreviewOutcome => ({
        line: lineOf(item, "refused", text),
      }),
      onSuccess: (outcome): PreviewOutcome =>
        "alreadyAdopted" in outcome
          ? { line: lineOf(item, "already", "Already a Maia Session") }
          : {
              line: lineOf(item, "ready", resumesIn(outcome)),
              pending: {
                commandId: outcome.commandId,
                inputDigest: outcome.inputDigest,
                key: item.nativeId,
                previewId: outcome.previewId,
              },
            },
    }),
  );

/**
 * Prepares the import of the chosen groups: registers each repository no
 * Project holds yet (reversible, with its receipt), then asks the Node to
 * preview the adoption of every session the import can take. Nothing is
 * adopted until `confirmImport`. A session the Node refuses stays a line
 * with the Node's words; a group whose Project cannot be had fails the whole.
 */
type ImportInput = {
  readonly attest: boolean;
  readonly discovery: DiscoverySessionsListResult;
  readonly keys: ReadonlySet<string>;
};

/** One chosen group: its Project's Workspace (registering the repository when needed), then a preview per importable session. */
const prepareGroup = (group: Group, input: ImportInput) =>
  Effect.gen(function* () {
    const { receipt, workspaceId } = yield* workspaceFor(group);
    const previews = yield* Effect.forEach(
      sessionsIn(group, input.discovery.items).filter((item) =>
        importable(item, input.attest),
      ),
      (item) => previewOne(item, workspaceId, input.attest),
      { concurrency: 2 },
    );
    return { previews, ...(receipt === undefined ? {} : { receipt }) };
  });

type PreparedGroup = {
  readonly previews: readonly PreviewOutcome[];
  readonly receipt?: ReceiptLine;
};

const preparedOf = (groups: readonly PreparedGroup[]): PreparedImport => ({
  pending: groups.flatMap(({ previews }) =>
    previews.flatMap(({ pending }) => (pending === undefined ? [] : [pending])),
  ),
  view: {
    lines: groups.flatMap(({ previews }) => previews.map(({ line }) => line)),
    registered: groups.flatMap(({ receipt }) =>
      receipt === undefined ? [] : [receipt],
    ),
  },
});

export const prepareImport = (input: ImportInput) =>
  Effect.forEach(
    input.discovery.groups.filter(
      (group) =>
        group.kind === "repository" &&
        input.keys.has(group.repository?.gitCommonDirectory ?? ""),
    ),
    (group) => prepareGroup(group, input),
    { concurrency: 3 },
  ).pipe(Effect.map(preparedOf));

/**
 * Confirms every previewed adoption with its digest, one at a time, and
 * gives a receipt line per session; a refused one says why and the rest go on.
 */
export const confirmImport = (pending: readonly PendingAdoption[]) =>
  Effect.forEach(
    pending,
    (adoption) =>
      writeNode(
        (client, call) =>
          client.confirmSessionAdopt(
            {
              inputDigest: adoption.inputDigest,
              previewId: adoption.previewId,
            },
            call.options,
          ),
        adoption.commandId,
      ).pipe(
        Effect.match({
          onFailure: ({ text }): ReceiptLine => ({
            id: adoption.key,
            text: `Not imported: ${text}`,
          }),
          onSuccess: (result): ReceiptLine => ({
            id: result.receipt.receiptId,
            text: `Imported as Session ${result.session.id}`,
          }),
        }),
      ),
    { concurrency: 3 },
  );
