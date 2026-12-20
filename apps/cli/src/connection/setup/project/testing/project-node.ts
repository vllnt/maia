import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../../../../index.js";
import {
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../../../testing/scripted-node.js";

/** A Git repository root (a `.git` folder is all setup looks for) and a folder inside it. */
export const outside = realpathSync(mkdtempSync(join(tmpdir(), "maia-setup-")));
export const root = join(outside, "maia-demo");
export const inside = join(root, "src");
mkdirSync(join(root, ".git"), { recursive: true });
mkdirSync(inside);

export const at = "2026-10-02T10:00:00.000Z";
export const later = "2026-10-02T10:01:00.000Z";
export const digest = `sha256:${"b".repeat(64)}`;
export const proof = "p".repeat(43);
export const grantId = `grant_${"a".repeat(32)}`;
export const scope = { id: "project_demo", kind: "project" } as const;

export const receipt = (
  method: string,
  target: { readonly id: string; readonly type: string },
  receiptId: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "setup_0123",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});

export const codex = (action: "create" | "existing") => ({
  auth: "vendor-login",
  connection: {
    action,
    ...(action === "existing" ? { connectionId: "connection_codex" } : {}),
    maxConcurrentSessions: 2,
    name: "codex",
  },
  executable: {
    action: action === "create" ? "approve" : "existing",
    path: "/opt/bin/codex",
    version: "0.160.0",
  },
  executor: "codex-cli",
});
export const previewOf = (action: "create" | "existing") => ({
  actorId: "actor_local_user",
  commandId: "command_setup",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  items: [
    { auth: "none", executor: "claude-code", reason: "missing" },
    codex(action),
  ],
  method: "connection.system.preview",
  proof,
});
export const connection = {
  configRoot: { kind: "system-default" },
  connectionId: "connection_codex",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
};
export const confirmed = {
  actorId: "actor_local_user",
  commandId: "command_setup",
  delivery: "new",
  inputDigest: digest,
  items: [
    {
      approvalReceipt: receipt(
        "integration.apply.codex",
        { id: "codex", type: "integration-authorization" },
        "receipt_approval",
      ),
      connection,
      connectionReceipt: receipt(
        "connection.create",
        { id: "connection_codex", type: "connection" },
        "receipt_account",
      ),
      executor: "codex-cli",
    },
  ],
  method: "connection.system.confirm",
};

export const record = {
  createdAt: at,
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
} as const;
export const registered = {
  checkout: {
    ...record,
    baseRevision: "a".repeat(40),
    branch: "main",
    dirty: false,
    headRevision: "a".repeat(40),
    id: "checkout_demo",
    locationId: "location_demo",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_demo",
    role: "primary",
    state: "ready",
    workspaceId: "workspace_demo",
  },
  delivery: "new",
  method: "project.register",
  project: { ...record, id: "project_demo", name: "maia-demo" },
  receipt: receipt(
    "project.register",
    { id: "project_demo", type: "project" },
    "receipt_project",
  ),
  repository: {
    ...record,
    id: "repository_demo",
    locationId: "location_demo",
    name: "maia-demo",
    projectId: "project_demo",
    vcs: "git",
  },
  workspace: {
    ...record,
    id: "workspace_demo",
    kind: "local-main",
    name: "main",
    projectId: "project_demo",
    state: "ready",
  },
};
export const grant = {
  connectionId: "connection_codex",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  state: "active",
  updatedAt: at,
} as const;
/** The grant preview echoes the request, so its command ID is the one setup derived. */
export const grantPreview = (
  parameters: Readonly<Record<string, unknown>>,
) => ({
  ...parameters,
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "connection.grant.set.preview",
  proof,
});
export const grantConfirmed = (
  parameters: Readonly<Record<string, unknown>>,
) => ({
  actorId: "actor_local_user",
  commandId: parameters.commandId,
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest: digest,
  method: "connection.grant.set.confirm",
  receipt: {
    ...receipt(
      "connection.grant.set.confirm",
      { id: grantId, type: "connection_grant" },
      "receipt_grant",
    ),
    commandId: parameters.commandId,
  },
});
export const resolved = {
  id: "project_demo",
  kind: "project",
  label: "maia-demo",
  match: "path",
  method: "reference.resolve",
  outcome: "resolved",
};
export const NOT_FOUND: ScriptedAnswer = {
  error: {
    code: "resource_not_found",
    message: "No registered Project contains this folder.",
    retryable: false,
  },
  ok: false,
};

export type Request = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};
export type Answer = (parameters: Readonly<Record<string, unknown>>) => unknown;

/** The Node's reply to a method, or not found when it has none. */
const answering =
  (answers: Readonly<Record<string, Answer>>) =>
  (payload: unknown): ScriptedAnswer => {
    const { method, parameters } = payload as Request;
    const reply = answers[method];
    return reply === undefined
      ? NOT_FOUND
      : { ok: true, result: reply(parameters) };
  };

/** The CLI over a scripted Node whose transport and typed calls give the same answers. */
const cliOn = (
  answer: (payload: unknown) => ScriptedAnswer,
  requests: Request[],
) =>
  makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      { call: scriptedCall(answer, requests) },
    ),
  );

/** A CLI on a scripted Node in `cwd`; the Node answers a method it has no reply for with not found. */
export const fixture = (
  answers: Readonly<Record<string, Answer>>,
  { cwd = inside, stdin }: { cwd?: string; stdin?: string } = {},
) => {
  const out: string[] = [];
  const errors: string[] = [];
  const requests: Request[] = [];
  const answer = answering(answers);
  const io: CliIo = {
    cwd,
    interactive: false,
    stderr: (text) => errors.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => out.push(text),
  };
  const cli = cliOn(answer, requests);
  return {
    errors,
    methods: () => requests.map(({ method }) => method),
    out: () => out.join(""),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
  };
};

export type Step = {
  readonly executor?: string;
  readonly state: string;
  readonly step: string;
  readonly text: string;
};
export type Plan = {
  readonly digest: string;
  readonly noProject?: string;
  readonly project?: { readonly path: string; readonly projectId?: string };
  readonly steps: readonly Step[];
};
export type Printed = {
  readonly ok: boolean;
  readonly result: {
    readonly result: {
      readonly plan?: Plan;
      readonly preview?: { readonly plan: Plan };
      readonly project?: unknown;
    };
  };
};
export const printed = (text: string): Printed => JSON.parse(text) as Printed;

export const id = ["--command-id", "command_setup"];
export const NEW = {
  ["connection.system.preview"]: () => previewOf("create"),
} as const;
export const APPLY = {
  ...NEW,
  ["connection.grant.set.confirm"]: grantConfirmed,
  ["connection.grant.set.preview"]: grantPreview,
  ["connection.system.confirm"]: () => confirmed,
  ["project.register"]: () => registered,
} as const;
export const DONE = {
  ["connection.grant.list"]: () => ({
    items: [grant],
    method: "connection.grant.list",
  }),
  ["connection.system.preview"]: () => previewOf("existing"),
  ["reference.resolve"]: () => resolved,
} as const;

export const dryRun = async (
  answers: Readonly<Record<string, Answer>> = NEW,
  more: readonly string[] = [],
  cwd = inside,
) => {
  const run = fixture(answers, { cwd });
  const code = await run.run(["--json", "setup", "--dry-run", ...more, ...id]);
  return { code, plan: printed(run.out()).result.result.plan, run };
};
