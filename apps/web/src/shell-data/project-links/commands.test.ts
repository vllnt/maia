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
  type FakePage,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  confirmLinkChange,
  type LinkPreview,
  previewLinkChange,
  readProjectLinks,
} from "./commands";
import { linkChangeReceipt, linkChangeReview } from "./reviews";

const scope = {
  projectId: `project_${"a".repeat(32)}`,
  workspaceId: "container_main",
} as const;
const wire = { containerId: scope.workspaceId, projectId: scope.projectId };
const at = "2026-12-07T09:00:00.000Z";
const repo = {
  host: "github.com",
  kind: "repo",
  repository: "example-org/app",
} as const;
const folder = { kind: "folder", path: "/srv/work/design" } as const;

const entryOf = (name: string, reachable = true): NodeEntry => ({
  key: `remote:${name}`,
  label: name,
  live: false,
  reachable,
  route: { kind: "shell", target: `remote:${name}` },
});
const NODE_B = entryOf("node-b");
const NODE_C = entryOf("node-c");
const NODE_D = entryOf("node-d", false);

const payloadOf = (sent: Sent) => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return {
    method: String(Reflect.get(payload, "method")),
    parameters: Reflect.get(payload, "parameters"),
  };
};

const recordOf = (
  linkId: string,
  target: typeof folder | typeof repo,
  revision = "1",
) => ({
  ...wire,
  actorId: "actor_local_user",
  createdAt: at,
  linkId: `link_${linkId.repeat(32)}`,
  revision,
  schemaVersion: "maia.project-link/v1" as const,
  state: "active" as const,
  target,
  updatedAt: at,
});

/** A Node that lists `items` for the Project and stops at any change. */
const listing = (items: readonly object[]) =>
  fakePage((sent) =>
    payloadOf(sent).method === "project.links.list"
      ? succeeded(sent, { ...wire, items, method: "project.links.list" })
      : failedWith(sent, { code: "storage_conflict", message: "Stop here." }),
  );

const silent = () =>
  fakePage((sent) =>
    failedWith(sent, { code: "node_unavailable", message: "Down." }, 503),
  );

/** The page's own Node is `own`; the host lists node-b, node-c and an unreachable node-d. */
const choiceOf = (
  own: FakePage,
  pages: Readonly<Record<string, FakePage>>,
): NodeChoice => ({
  current: LOCAL_SHELL_NODE,
  list: Effect.succeed([LOCAL_SHELL_NODE, NODE_B, NODE_C, NODE_D]),
  runOn: (entry, program) => {
    const page = pages[entry.key];
    return page === undefined
      ? Effect.die("The page asked a Node it should not.")
      : Effect.provideService(
          program,
          Connection,
          makeConnection(page.platform),
        );
  },
  select: () => {
    // The section never switches the page's Node.
  },
});

const onOwn = <TValue, TError>(
  own: FakePage,
  program: Effect.Effect<TValue, TError, Connection>,
) =>
  Effect.runPromise(
    Effect.provideService(program, Connection, makeConnection(own.platform)),
  );

describe("Project links across machines", () => {
  it("reads each reachable Node over its own connection and merges on the page", async () => {
    const own = listing([recordOf("a", repo)]);
    const nodeB = listing([recordOf("b", folder), recordOf("c", repo)]);
    const nodeC = silent();
    const links = await onOwn(
      own,
      readProjectLinks(
        choiceOf(own, { [NODE_B.key]: nodeB, [NODE_C.key]: nodeC }),
        scope,
      ),
    );
    expect(links.machines.map(({ label }) => label)).toEqual([
      LOCAL_SHELL_NODE.label,
      "node-b",
    ]);
    expect(links.unread).toEqual(["node-c"]);
    expect(links.tags).toMatchObject([
      {
        holders: [{ node: LOCAL_SHELL_NODE.key }, { node: NODE_B.key }],
        kind: "repo",
        repository: "example-org/app",
      },
      { holder: { node: NODE_B.key }, kind: "folder", path: folder.path },
    ]);
    [own, nodeB, nodeC].forEach((page) => {
      expect(page.sent.map((sent) => payloadOf(sent))).toEqual([
        { method: "project.links.list", parameters: wire },
      ]);
    });
  });

  it("fails when the page's own Node does not answer, whatever the others say", async () => {
    const own = silent();
    const failure = await onOwn(
      own,
      readProjectLinks(
        choiceOf(own, { [NODE_B.key]: listing([]) }),
        scope,
      ).pipe(Effect.flip),
    );
    expect(failure).toBe("offline");
  });

  it("previews a folder on the machine the request names, and only there", async () => {
    const own = listing([]);
    const nodeB = listing([]);
    const failure = await onOwn(
      own,
      previewLinkChange(choiceOf(own, { [NODE_B.key]: nodeB }), {
        ...scope,
        change: { kind: "link", target: folder },
        machine: { key: NODE_B.key, label: NODE_B.label },
      }).pipe(Effect.flip),
    );
    expect(failure.text).toBe("Stop here.");
    expect(own.sent).toEqual([]);
    const [sent] = nodeB.sent;
    if (sent === undefined) throw new Error("node-b got no preview.");
    expect(payloadOf(sent)).toMatchObject({
      method: "project.links.change.preview",
      parameters: { ...wire, change: { kind: "link", target: folder } },
    });
  });

  it("confirms on the Node that issued the preview, under its command ID", async () => {
    const own = listing([]);
    const nodeB = listing([]);
    const preview = {
      ...wire,
      actorId: "actor_local_user",
      change: {
        expectedRevision: "1",
        kind: "unlink",
        linkId: `link_${"b".repeat(32)}`,
      },
      commandId: "command_link_7",
      current: recordOf("b", folder),
      expiresAt: "2026-12-07T09:00:30.000Z",
      inputDigest: `sha256:${"d".repeat(64)}`,
      issuedAt: at,
      method: "project.links.change.preview",
      proof: "p".repeat(43),
    } satisfies LinkPreview["preview"];
    await onOwn(
      own,
      confirmLinkChange(choiceOf(own, { [NODE_B.key]: nodeB }), {
        machine: { key: NODE_B.key, label: "node-b" },
        preview,
      }).pipe(Effect.flip),
    );
    expect(own.sent).toEqual([]);
    const [sent] = nodeB.sent;
    if (sent === undefined) throw new Error("node-b got no confirmation.");
    expect(payloadOf(sent)).toEqual({
      method: "project.links.change.confirm",
      parameters: {
        ...wire,
        change: preview.change,
        commandId: "command_link_7",
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
    expect(
      linkChangeReview({
        machine: { key: NODE_B.key, label: "node-b" },
        preview,
      }),
    ).toMatchObject({
      confirm: "Unlink",
      title: "Unlink /srv/work/design?",
    });
  });

  it("refuses a change for a machine the host no longer lists", async () => {
    const own = listing([]);
    const failure = await onOwn(
      own,
      previewLinkChange(choiceOf(own, {}), {
        ...scope,
        change: { kind: "link", target: repo },
        machine: { key: "remote:gone", label: "gone" },
      }).pipe(Effect.flip),
    );
    expect(failure.text).toMatch(/did not answer/u);
    expect(own.sent).toEqual([]);
  });

  it("quotes the receipt", () => {
    expect(
      linkChangeReceipt({
        delivery: "new",
        kind: "link",
        link: { revision: "1" },
        receipt: { receiptId: "receipt_one" },
      }),
    ).toBe("Linked at revision 1. Receipt receipt_one.");
  });
});
