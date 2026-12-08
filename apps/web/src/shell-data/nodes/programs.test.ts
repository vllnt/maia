import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  LOCAL_SHELL_NODE,
  makeConnection,
  type NodeEntry,
} from "../../connection";
import type { NodeChoice } from "../../host";
import {
  failedWith,
  fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";

import { landingOn, NEW_SESSION_LANDING, sessionPathOn } from "./programs";

const NODE_B: NodeEntry = {
  key: "remote:node-b",
  label: "node-b",
  live: false,
  reachable: true,
  route: { kind: "shell", target: "remote:node-b" },
};

/** The path a pick of `session_b` on node-b opens, with node-b answering `answer` and the page's Node answering nothing. */
const choiceFor = (answer: (sent: Sent) => Response): NodeChoice => {
  const nodeB = fakePage(answer);
  return {
    current: LOCAL_SHELL_NODE,
    list: Effect.succeed([LOCAL_SHELL_NODE, NODE_B]),
    readOn: (entry, read) =>
      entry.key === NODE_B.key
        ? Effect.provideService(
            read,
            Connection,
            makeConnection(nodeB.platform),
          )
        : Effect.die("The page asked the wrong Node."),
    select: () => {
      // Opening reads the path; the caller picks the Node.
    },
  };
};

const pathFor = (answer: (sent: Sent) => Response) =>
  Effect.runPromise(sessionPathOn(choiceFor(answer), NODE_B, "session_b"));

describe("opening a Session another Node holds", () => {
  it("opens it in the Workspace and Project that Node names", async () => {
    expect(
      await pathFor((request) =>
        succeeded(request, {
          method: "session.show",
          session: sessionRecord("session_b", {
            projectId: "project_b",
            workspaceId: "workspace_b",
          }),
        }),
      ),
    ).toBe("/preview/w/workspace_b/p/project_b/s/session_b");
  });

  it("opens that Node's first Workspace when it does not say", async () => {
    expect(
      await pathFor((request) =>
        failedWith(
          request,
          { code: "resource_not_found", message: "No." },
          404,
        ),
      ),
    ).toBe("/preview");
  });
});

describe("where a pick of a Node lands", () => {
  const choice = choiceFor((request) =>
    succeeded(request, {
      method: "session.show",
      session: sessionRecord("session_b", {
        projectId: "project_b",
        workspaceId: "workspace_b",
      }),
    }),
  );

  it("finds a Node the switch's list has not loaded yet in the host's list, so a launcher pick still opens it", async () => {
    expect(
      await Effect.runPromise(
        landingOn(choice, {
          key: NODE_B.key,
          landing: { sessionId: "session_b" },
        }),
      ),
    ).toEqual({
      entry: NODE_B,
      path: "/preview/w/workspace_b/p/project_b/s/session_b",
    });
    expect(
      await Effect.runPromise(
        landingOn(choice, { key: NODE_B.key, landing: "new-session" }, []),
      ),
    ).toEqual({ entry: NODE_B, path: NEW_SESSION_LANDING });
  });

  it("keeps the Workspace container route when a notice switches Nodes", async () => {
    const href = "/preview/w/container_b/p/project_b/s/session_b";
    expect(
      await Effect.runPromise(
        landingOn(choice, { key: NODE_B.key, landing: { href } }),
      ),
    ).toEqual({ entry: NODE_B, path: href });
  });

  it("lands nowhere for a key no list names", async () => {
    expect(
      await Effect.runPromise(
        landingOn(choice, { key: "remote:gone", landing: "workspace" }),
      ),
    ).toBeUndefined();
  });
});
