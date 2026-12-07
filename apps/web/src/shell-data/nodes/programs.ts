import { Effect } from "effect";

import { type NodeEntry, readNode } from "../../connection";
import type { NodeChoice } from "../../host";
import { pathOf, PREVIEW_PATH } from "../../preview-shell/frame";
import type { NodeLanding } from "../../preview-shell/node-switch";

import { entryOfKey } from "./view";

/** The search parameter that opens New Session on the Node's first Workspace once it answers. */
export const OPEN_PARAMETER = "open";

/** Where a pick of a Node from New Session lands: the new Node's first Workspace, at New Session. */
export const NEW_SESSION_LANDING = `${PREVIEW_PATH}?${OPEN_PARAMETER}=new-session`;

/**
 * Where a Session of another Node opens: its page in the Workspace and
 * Project that Node names (`session.show`), read over that Node's own
 * connection; the Node's first Workspace when it does not answer.
 */
export const sessionPathOn = (
  choice: NodeChoice,
  entry: NodeEntry,
  sessionId: string,
): Effect.Effect<string> =>
  choice
    .readOn(
      entry,
      readNode((client, options) => client.showSession({ sessionId }, options)),
    )
    .pipe(
      Effect.map(({ session }) =>
        pathOf({
          kind: "session",
          projectId: session.projectId,
          sessionId,
          workspaceId: session.workspaceId,
        }),
      ),
      Effect.orElseSucceed(() => PREVIEW_PATH),
    );

/**
 * The Node a pick names and where the page lands on it. The Node comes from
 * the switch's list when it has loaded, else from a read of the host's
 * list, so a pick made before the switch's list loads still opens its
 * Node. A key no list names lands nowhere.
 */
export const landingOn = (
  choice: NodeChoice,
  { key, landing }: { readonly key: string; readonly landing: NodeLanding },
  listed?: readonly NodeEntry[],
): Effect.Effect<
  undefined | { readonly entry: NodeEntry; readonly path: string }
> =>
  Effect.gen(function* () {
    const entry =
      entryOfKey(key, choice.current, listed) ??
      entryOfKey(
        key,
        choice.current,
        yield* Effect.orElseSucceed(choice.list, () => []),
      );
    if (entry === undefined) return entry;
    if (typeof landing === "object" && "href" in landing)
      return { entry, path: landing.href };
    if (typeof landing === "object")
      return {
        entry,
        path: yield* sessionPathOn(choice, entry, landing.sessionId),
      };
    return {
      entry,
      path: landing === "new-session" ? NEW_SESSION_LANDING : PREVIEW_PATH,
    };
  });
