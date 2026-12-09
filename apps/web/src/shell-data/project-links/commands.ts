import {
  mergeProjectLinks,
  type ProjectLinksAnswer,
  type ProjectLinksChangeConfirmResult,
  type ProjectLinksChangePreviewResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  type NodeEntry,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { NodeChoice } from "../../host";
import type {
  LinkMachine,
  LinkRequest,
  LinkScope,
  ProjectLinks,
} from "../../preview-shell/project-settings";

/** The page's own Node where the host reaches one Node alone. */
const ONE_NODE: LinkMachine = { key: "node", label: "This Node" };

/** The page's own machine: the Node its connection reaches. */
export const ownMachineOf = (choice: NodeChoice | undefined): LinkMachine =>
  choice === undefined
    ? ONE_NODE
    : { key: choice.current.key, label: choice.current.label };

/** The Nodes besides the page's own that the host lists as reachable; none when the list fails. */
const othersOf = (
  choice: NodeChoice | undefined,
): Effect.Effect<readonly NodeEntry[]> =>
  choice === undefined
    ? Effect.succeed([])
    : choice.list.pipe(
        Effect.map((entries) =>
          entries.filter(
            ({ key, reachable }) => reachable && key !== choice.current.key,
          ),
        ),
        Effect.orElseSucceed(() => []),
      );

/**
 * Runs `program` on the Node of the machine `node` names: the page's own
 * connection for its own Node, else that Node's own connection. A machine
 * the host no longer lists fails as `offline`.
 */
export const onMachine = <TValue, TError>(
  choice: NodeChoice | undefined,
  node: string,
  program: Effect.Effect<TValue, TError, Connection>,
): Effect.Effect<TValue, Fault | TError, Connection> =>
  choice === undefined || node === choice.current.key
    ? program
    : choice.list.pipe(
        Effect.flatMap((entries): Effect.Effect<TValue, Fault | TError> => {
          const entry = entries.find(({ key }) => key === node);
          return entry === undefined
            ? Effect.fail("offline")
            : choice.runOn(entry, program);
        }),
      );

const scopeOf = ({ projectId, workspaceId }: LinkScope) => ({
  containerId: workspaceId,
  projectId,
});

const listOn = (scope: LinkScope) =>
  readNode((client, options) =>
    client.listProjectLinks(scopeOf(scope), options),
  );

/** The other machines' answers, each over its own Node's connection, and the machines that gave none. */
const readOthers = (choice: NodeChoice | undefined, scope: LinkScope) =>
  othersOf(choice).pipe(
    Effect.flatMap((others) =>
      Effect.forEach(
        others,
        (entry) =>
          onMachine(choice, entry.key, listOn(scope)).pipe(
            Effect.match({
              onFailure: () => ({ entry, result: undefined }),
              onSuccess: (result) => ({ entry, result }),
            }),
          ),
        { concurrency: "unbounded" },
      ),
    ),
    Effect.map((reads) => ({
      answered: reads.flatMap(({ entry, result }) =>
        result === undefined ? [] : [{ entry, result }],
      ),
      silent: reads.flatMap(({ entry, result }) =>
        result === undefined ? [entry] : [],
      ),
    })),
  );

/**
 * A Project's links from every machine the page reaches
 * (`project.links.list` on each Node, over that Node's own connection),
 * merged here: no Node reads or relays another Node's links. The page's
 * own Node must answer; the section names any other that does not, and
 * shows the rest.
 */
export const readProjectLinks = (
  choice: NodeChoice | undefined,
  scope: LinkScope,
): Effect.Effect<ProjectLinks, Fault, Connection> =>
  Effect.gen(function* () {
    const own = ownMachineOf(choice);
    const first = yield* listOn(scope);
    const others = yield* readOthers(choice, scope);
    const answers: readonly ProjectLinksAnswer[] = [
      { node: own.key, result: first },
      ...others.answered.map(({ entry, result }) => ({
        node: entry.key,
        result,
      })),
    ];
    return {
      machines: [
        own,
        ...others.answered.map(({ entry }) => ({
          key: entry.key,
          label: entry.label,
        })),
      ],
      tags: mergeProjectLinks(answers),
      unread: others.silent.map(({ label }) => label),
    };
  });

/** The folders the Node on `node`'s machine found (`project.discover`), for the folder field to suggest. */
export const suggestedFolders = (
  choice: NodeChoice | undefined,
  node: string,
): Effect.Effect<readonly string[], Fault, Connection> =>
  onMachine(
    choice,
    node,
    readNode((client, options) => client.call("project.discover", {}, options)),
  ).pipe(
    Effect.map(({ repositories }) => repositories.map(({ path }) => path)),
  );

/** A preview and the machine whose Node issued it, which alone may confirm it. */
export type LinkPreview = {
  readonly machine: LinkMachine;
  readonly preview: ProjectLinksChangePreviewResult;
};

const asFailure = Effect.mapError(
  (failure: Fault | WriteFailure): WriteFailure =>
    typeof failure === "string" ? { text: FAULT_MESSAGES[failure] } : failure,
);

/**
 * Asks the Node of the machine the request names what the change would do
 * (`project.links.change.preview`). That Node checks a folder on its own
 * machine; nothing changes yet.
 */
export const previewLinkChange = (
  choice: NodeChoice | undefined,
  { machine, ...request }: LinkRequest,
): Effect.Effect<LinkPreview, WriteFailure, Connection> =>
  onMachine(
    choice,
    machine.key,
    writeNode<ProjectLinksChangePreviewResult>(
      (client, { commandId, options }) =>
        client.previewProjectLinkChange(
          { ...scopeOf(request), change: request.change, commandId },
          options,
        ),
    ),
  ).pipe(
    asFailure,
    Effect.map((preview) => ({ machine, preview })),
  );

/** Confirms a preview on the Node that issued it, under its command ID, so a retry gets the same receipt. */
export const confirmLinkChange = (
  choice: NodeChoice | undefined,
  { machine, preview }: LinkPreview,
): Effect.Effect<ProjectLinksChangeConfirmResult, WriteFailure, Connection> =>
  onMachine(
    choice,
    machine.key,
    writeNode<ProjectLinksChangeConfirmResult>(
      (client, { options }) =>
        client.confirmProjectLinkChange(
          {
            change: preview.change,
            commandId: preview.commandId,
            containerId: preview.containerId,
            inputDigest: preview.inputDigest,
            projectId: preview.projectId,
            proof: preview.proof,
          },
          options,
        ),
      preview.commandId,
    ),
  ).pipe(asFailure);
