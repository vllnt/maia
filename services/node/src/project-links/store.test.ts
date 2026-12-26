import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectLinkChange,
  ProjectLinksChangeConfirmResult,
  ProjectLinksChangePreviewResult,
} from "@maiaos/protocol";
import { Cause, Clock, Effect, Exit, Schema, Semaphore } from "effect";
import { beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import { kernelCall } from "../kernel/index.js";
import { NodeRuntimeError } from "../runtime/errors/index.js";
import { onBeforeCommit } from "../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  makeProjectLinksDatabaseOperations,
  type ProjectLinksDatabaseOperations,
} from "./application.js";
import type { ProjectLinksRequest } from "./contract.js";

const actorId = "actor_local_user";
const repo = {
  host: "github.com",
  kind: "repo",
  repository: "example-org/app",
} as const;
const folder = {
  kind: "folder",
  label: "Assets",
  path: "/srv/assets",
} as const;
/** A Project another Node holds: this Node has no row for it. */
const remote = {
  containerId: "container_remote",
  projectId: "project_remote01",
} as const;
let clock = 0;
let commands = 0;
const tick = (): string =>
  new Date(
    Date.parse("2026-12-06T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
const nextCommand = (): string => `command_link_${String(++commands)}`;

type Scope = { readonly containerId: string; readonly projectId: string };

/** One wrapper per database, as one Node holds: its previews and confirmations share a proof key. */
const operations = new WeakMap<DatabaseSync, ProjectLinksDatabaseOperations>();
const operationsOf = (database: DatabaseSync) => {
  const known = operations.get(database);
  if (known !== undefined) return known;
  const made = makeProjectLinksDatabaseOperations(
    database,
    Semaphore.makeUnsafe(1),
  );
  operations.set(database, made);
  return made;
};

/** A clock that always answers `iso`. */
const clockAt = (iso: string): Clock.Clock => {
  const millis = Date.parse(iso);
  return {
    currentTimeMillis: Effect.succeed(millis),
    currentTimeMillisUnsafe: () => millis,
    currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n,
    monotonicTimeNanos: Effect.succeed(0n),
    monotonicTimeNanosUnsafe: () => 0n,
    sleep: () => Effect.void,
  };
};

/** A list or a preview through the store, a confirmation through the kernel, at `now` on a fixed clock. */
const run = (
  database: DatabaseSync,
  request: ProjectLinksRequest,
  input: { readonly actor?: string; readonly now?: string } = {},
) => {
  const actor = input.actor ?? actorId;
  const store = operationsOf(database);
  const call =
    request.method === "project.links.change.confirm"
      ? kernelCall(store.confirmProjectLinksChange, {
          authenticate: Effect.succeed({ actorId: actor }),
          input: request.parameters,
        })
      : store.executeProjectLinksRequest(actor, request);
  const exit = Effect.runSyncExit(
    Effect.provideService(call, Clock.Clock, clockAt(input.now ?? tick())),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  throw Cause.squash(exit.cause);
};

const preview = (
  database: DatabaseSync,
  scope: Scope,
  change: ProjectLinkChange,
): ProjectLinksChangePreviewResult => {
  const result = run(database, {
    method: "project.links.change.preview",
    parameters: { ...scope, change, commandId: nextCommand() },
  });
  if (result.method !== "project.links.change.preview")
    throw new Error("preview");
  return result;
};

const confirmOf = (
  database: DatabaseSync,
  shown: ProjectLinksChangePreviewResult,
  input: {
    readonly actor?: string;
    readonly inputDigest?: string;
    readonly now?: string;
    readonly projectId?: string;
  } = {},
): ProjectLinksChangeConfirmResult => {
  const result = run(
    database,
    {
      method: "project.links.change.confirm",
      parameters: {
        change: shown.change,
        commandId: shown.commandId,
        containerId: shown.containerId,
        inputDigest: input.inputDigest ?? shown.inputDigest,
        projectId: input.projectId ?? shown.projectId,
        proof: shown.proof,
      },
    },
    input,
  );
  if (result.method !== "project.links.change.confirm")
    throw new Error("confirm");
  return result;
};

const change = (
  database: DatabaseSync,
  scope: Scope,
  input: ProjectLinkChange,
) => confirmOf(database, preview(database, scope, input));

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError)
      return `${error.code}: ${error.message}`;
    throw error;
  }
  return "";
};

const list = (database: DatabaseSync, scope: Scope) => {
  const result = run(database, {
    method: "project.links.list",
    parameters: scope,
  });
  if (result.method !== "project.links.list") throw new Error("list");
  return result.items.map(
    ({ revision, target }) =>
      `${target.kind === "repo" ? target.repository : target.path}@${revision}`,
  );
};

/** Every table one confirmation writes: the link, its event and receipt, and the preview it consumes. */
const rowsWritten = (target: DatabaseSync) =>
  Object.fromEntries(
    [
      "command_receipts",
      "domain_events",
      "project_link_previews",
      "project_links",
    ].map((table) => [
      table,
      Number(target.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n),
    ]),
  );

let database: DatabaseSync;
let local: Scope;
beforeEach(() => {
  database = makeSessionTestDatabase();
  const { containerId } = Schema.decodeUnknownSync(
    Schema.Struct({ containerId: Schema.String }),
  )(
    database
      .prepare(
        "SELECT container_id AS containerId FROM projects WHERE project_id = 'project_01'",
      )
      .get(),
  );
  local = { containerId, projectId: "project_01" };
});

describe("Project link store", () => {
  it("links a repository and a folder through preview, confirm and a receipt", () => {
    const shown = preview(database, local, { kind: "link", target: repo });
    expect(shown.current).toBeUndefined();
    expect(list(database, local)).toEqual([]);
    const linked = confirmOf(database, shown);
    expect(linked).toMatchObject({
      delivery: "new",
      kind: "link",
      link: { ...local, revision: "1", state: "active", target: repo },
    });
    expect(linked.receipt).toMatchObject({
      method: "project.links.change.confirm",
      target: { id: linked.link.linkId, type: "project_link" },
    });
    change(database, local, { kind: "link", target: folder });
    expect(list(database, local)).toEqual([
      "example-org/app@1",
      "/srv/assets@1",
    ]);
  });

  it("holds a link for a Project another Node owns, scoped by its Workspace", () => {
    change(database, remote, { kind: "link", target: folder });
    expect(list(database, remote)).toEqual(["/srv/assets@1"]);
    expect(
      list(database, { ...remote, containerId: "container_other" }),
    ).toEqual([]);
    expect(list(database, local)).toEqual([]);
  });

  it("refuses a Project this Node files under another Workspace", () => {
    expect(
      refused(() =>
        preview(
          database,
          { ...local, containerId: "container_other" },
          { kind: "link", target: repo },
        ),
      ),
    ).toContain("resource_not_found");
  });

  it("replays an exact retry as the same receipt", () => {
    const shown = preview(database, local, { kind: "link", target: repo });
    const first = confirmOf(database, shown);
    const again = confirmOf(database, shown);
    expect(again.delivery).toBe("duplicate");
    expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
  });

  it("rolls back a confirmation that fails before commit, with no partial rows, and a retry then commits it", () => {
    const shown = preview(database, local, { kind: "link", target: repo });
    const before = rowsWritten(database);
    let failNext = true;
    onBeforeCommit(database, () => {
      if (!failNext) return;
      failNext = false;
      throw new Error("disk full");
    });
    expect(refused(() => confirmOf(database, shown))).toContain(
      "storage_failed",
    );
    expect(rowsWritten(database)).toEqual(before);
    expect(list(database, local)).toEqual([]);
    expect(confirmOf(database, shown)).toMatchObject({
      delivery: "new",
      link: { revision: "1", state: "active", target: repo },
    });
    expect(list(database, local)).toEqual(["example-org/app@1"]);
  });

  it("refuses a wrong digest, actor, Project or time, and changes nothing", () => {
    const shown = preview(database, local, { kind: "link", target: repo });
    const later = (offsetMs: number) =>
      new Date(Date.parse(shown.issuedAt) + offsetMs).toISOString();
    [
      { inputDigest: `sha256:${"0".repeat(64)}` },
      { actor: "actor_other" },
      { projectId: "project_other" },
      { now: later(-1000) },
      { now: later(30_000) },
    ].forEach((input) => {
      expect(refused(() => confirmOf(database, shown, input))).toContain(
        "no longer matches",
      );
    });
    expect(list(database, local)).toEqual([]);
    confirmOf(database, shown, { now: later(1000) });
    expect(list(database, local)).toEqual(["example-org/app@1"]);
  });

  it("refuses a repository already linked in any case, and an unlink of a missing or stale link", () => {
    const linked = change(database, local, { kind: "link", target: repo });
    expect(
      refused(() =>
        preview(database, local, {
          kind: "link",
          target: { ...repo, repository: "Example-Org/App" },
        }),
      ),
    ).toContain("already links that target");
    expect(
      refused(() =>
        preview(database, local, {
          expectedRevision: "1",
          kind: "unlink",
          linkId: `link_${"f".repeat(32)}`,
        }),
      ),
    ).toContain("not active at that revision");
    expect(
      refused(() =>
        preview(database, local, {
          expectedRevision: "2",
          kind: "unlink",
          linkId: linked.link.linkId,
        }),
      ),
    ).toContain("not active at that revision");
    expect(
      refused(() =>
        preview(database, remote, {
          expectedRevision: "1",
          kind: "unlink",
          linkId: linked.link.linkId,
        }),
      ),
    ).toContain("not active at that revision");
  });

  it("unlinks with a receipt, keeps the row, and revives the target at the next revision", () => {
    const linked = change(database, local, { kind: "link", target: folder });
    const { linkId } = linked.link;
    const shown = preview(database, local, {
      expectedRevision: "1",
      kind: "unlink",
      linkId,
    });
    expect(shown.current).toMatchObject({ linkId, revision: "1" });
    expect(confirmOf(database, shown)).toMatchObject({
      kind: "unlink",
      link: { linkId, revision: "2", state: "removed" },
    });
    expect(list(database, local)).toEqual([]);
    const revived = change(database, local, {
      kind: "link",
      target: { kind: "folder", path: folder.path },
    });
    expect(revived.link).toMatchObject({
      linkId,
      revision: "3",
      target: { kind: "folder", path: folder.path },
    });
    expect(
      listAggregateEvents(database, {
        afterAggregateSequence: "0",
        aggregateId: linkId,
        aggregateType: "project_link",
        limit: 10,
      }).map((event) => event.eventType),
    ).toEqual([
      "project-link.linked",
      "project-link.unlinked",
      "project-link.linked",
    ]);
  });

  it("refuses a different change under a command ID already previewed", () => {
    const commandId = nextCommand();
    run(database, {
      method: "project.links.change.preview",
      parameters: {
        ...local,
        change: { kind: "link", target: repo },
        commandId,
      },
    });
    expect(
      refused(() =>
        run(database, {
          method: "project.links.change.preview",
          parameters: {
            ...local,
            change: { kind: "link", target: folder },
            commandId,
          },
        }),
      ),
    ).toContain("different Project link change");
  });
});
