import {
  detectedReadinessOf,
  EXECUTOR_SIGN_IN,
  type ExecutorAccount,
  executorAccountOf,
  type ExecutorReadiness,
} from "@maiaos/client-core/status-tone";
import {
  type ConnectionDetectResult,
  type ConnectionListResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
  type IntegrationStatusAntigravityResult,
} from "@maiaos/sdk";

/**
 * One check that changes nothing; a failed one names the next command to run.
 * A harness that was not set up passes with `state: "not-set-up"` and the
 * command that sets it up.
 */
export type DoctorCheck = {
  readonly code: string;
  readonly detail?: string;
  readonly next?: string;
  readonly ok: boolean;
  readonly state?: "not-set-up";
};

/** The words `maia integration` and `maia login` use for an executor. */
const vendorWords = (
  executor: DetectedExecutor["executor"],
): { readonly integration: string; readonly login: string } =>
  executor === EXECUTOR_IDS.codex
    ? { integration: "codex", login: "codex" }
    : { integration: EXECUTOR_IDS.claudeCode, login: "claude" };

type Account = ExecutorAccount &
  Partial<Pick<ConnectionListResult["items"][number], "revision">>;

/** The command that changes an account's state, or the list that shows its revision. */
const connectionCommand = (verb: "disable" | "enable", account: Account) =>
  account.revision === undefined
    ? "maia connection list"
    : `maia connection ${verb} ${account.connectionId} --expected-revision ${account.revision}`;

/**
 * The Node's render of Codex's prompt with the worker keys (D-105): a Codex
 * that ignores them sends every worker its Skills list again.
 */
const workerPromptChecks = (
  item: DetectedExecutor,
  version: string | undefined,
): readonly DoctorCheck[] => {
  const code = `${item.executor}.worker-prompt`;
  switch (item.workerPrompt) {
    case undefined:
      return [];
    case "ok":
      return [{ code, ok: true }];
    case "inconclusive":
      return [{ code, detail: "probe inconclusive", ok: true }];
    case "failed":
      return [
        {
          code,
          detail: `skills.* keys no longer honored by ${version === undefined ? "this Codex" : `Codex ${version}`}`,
          next: "update Maia",
          ok: false,
        },
      ];
  }
};

/**
 * A CLI with no account, with the reason `maia setup` skips it, from the same
 * detection, and the step that helps: install it, put it on the Node's PATH,
 * sign in with the CLI itself, or run setup.
 */
const notSetUp = (item: DetectedExecutor): DoctorCheck => {
  const check = (detail: string, next: string): DoctorCheck => ({
    code: item.executor,
    detail,
    next,
    ok: true,
    state: "not-set-up",
  });
  const { login: signIn, status: signInStatus } =
    EXECUTOR_SIGN_IN[item.executor];
  if (!item.binary.found)
    return check("not installed", `maia connection install ${item.executor}`);
  if (!item.binary.onNodePath)
    return check(
      "not on the Node's PATH",
      "start the Node from a shell that finds it, then maia setup",
    );
  if (item.auth === "none")
    return check("signed out", `${signIn}, then maia setup`);
  if (item.auth === "unknown")
    return check("sign-in unknown", `${signInStatus}, then maia setup`);
  if (item.endpoint?.credential === "env-key")
    return check(
      "custom endpoint reads a key variable",
      item.endpoint.hint ?? "maia setup --dry-run",
    );
  return check("no account", "maia setup");
};

/** A turned-off account: a person's choice, never a failure. */
const accountOff = (item: DetectedExecutor, account: Account): DoctorCheck => ({
  code: item.executor,
  detail: "account off",
  next: connectionCommand("enable", account),
  ok: true,
  state: "not-set-up",
});

/** The account check of a set-up CLI, from the shared readiness. */
const accountCheck = (
  item: DetectedExecutor,
  account: Account,
  readiness: ExecutorReadiness,
): DoctorCheck => {
  const code = `${item.executor}.account`;
  if (readiness === "account-off")
    return {
      code,
      detail: `limited until ${account.limitedUntil ?? ""}`,
      ok: true,
    };
  if (readiness !== "signed-out") return { code, ok: true };
  return {
    code,
    detail: "signed out",
    next:
      account.configRoot.kind === "system-default"
        ? EXECUTOR_SIGN_IN[item.executor].login
        : `maia login ${vendorWords(item.executor).login}`,
    ok: false,
  };
};

/** The executable checks of a set-up CLI: installed and approved, and Codex's worker prompt. */
const executableChecks = (
  item: DetectedExecutor,
  account: Account,
): readonly DoctorCheck[] => {
  const code = `${item.executor}.executable`;
  if (!item.binary.found)
    return [
      {
        code,
        detail: "not installed",
        next: `maia connection install ${item.executor}, or ${connectionCommand("disable", account)}`,
        ok: false,
      },
    ];
  return [
    item.executableApproved
      ? { code, ok: true }
      : {
          code,
          next: `maia integration plan ${vendorWords(item.executor).integration}`,
          ok: false,
        },
    ...workerPromptChecks(item, item.binary.version),
  ];
};

/** One CLI's checks, and whether a Session can run on it now. */
type Harness = {
  readonly checks: readonly DoctorCheck[];
  readonly ready: boolean;
};

/**
 * A CLI counts as set up once it has an account, which `maia setup` or
 * `maia login` made. Its readiness comes from the mapping web and `maia
 * connection detect` share: a set-up CLI fails when its account has no
 * sign-in, or its executable is missing or lacks approval. A CLI with no
 * account, or with turned-off accounts alone, passes as not set up: the
 * `worker` check fails when no CLI is ready.
 */
const harnessOf = (
  item: DetectedExecutor,
  accounts: readonly Account[],
  now: number,
): Harness => {
  const account = executorAccountOf(item, accounts);
  if (account === undefined) return { checks: [notSetUp(item)], ready: false };
  if (account.state !== "enabled")
    return { checks: [accountOff(item, account)], ready: false };
  const readiness = detectedReadinessOf(item, account, now);
  return {
    checks: [
      accountCheck(item, account, readiness),
      ...executableChecks(item, account),
    ],
    ready: readiness === "ready" || readiness === "update-available",
  };
};

/** A failed `session-cli` check: why, in one sentence, and the fix. */
const sessionCliFailed = (detail: string, next: string): DoctorCheck => ({
  code: "session-cli",
  detail,
  next,
  ok: false,
});

/** The maia a Session runs as one check. */
const sessionCliCheck = (
  sessionCli: NonNullable<ConnectionDetectResult["sessionCli"]>,
): DoctorCheck => {
  switch (sessionCli.state) {
    case "missing":
      return sessionCliFailed(
        "Sessions find no maia on the Node's PATH",
        "install the Maia CLI on the Node's PATH, then restart the Node",
      );
    case "broken":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, does not start`,
        `fix or remove ${sessionCli.path}, then restart the Node`,
      );
    case "mismatched":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, ${sessionCli.version === undefined ? "names no version" : `is ${sessionCli.version}`} and this Node is ${sessionCli.nodeVersion}`,
        `put this Node's maia first on its PATH or remove ${sessionCli.path}, then restart the Node`,
      );
    case "ok":
      return { code: "session-cli", detail: sessionCli.path, ok: true };
  }
};

/** The maia a Session runs; a Node too old to report it adds no check. */
const sessionCliChecks = (
  sessionCli: ConnectionDetectResult["sessionCli"],
): readonly DoctorCheck[] =>
  sessionCli === undefined ? [] : [sessionCliCheck(sessionCli)];

export const nodeChecks = (
  detected: ConnectionDetectResult | undefined,
  connections: ConnectionListResult | undefined,
  now: number,
): readonly DoctorCheck[] => {
  if (detected === undefined)
    return [{ code: "vendors", next: "maia connection detect", ok: false }];
  if (connections === undefined)
    return [{ code: "accounts", next: "maia connection list", ok: false }];
  const harnesses = detected.executors.map((item) =>
    harnessOf(item, connections.items, now),
  );
  return [
    ...harnesses.flatMap(({ checks }) => checks),
    ...sessionCliChecks(detected.sessionCli),
    ...(harnesses.some(({ ready }) => ready)
      ? []
      : [
          {
            code: "worker",
            detail: "no Claude Code or Codex worker is ready",
            next: "install Claude Code or Codex, then maia setup",
            ok: false,
          },
        ]),
  ];
};

export const failed = (
  code: string,
  detail: string,
  next?: string,
): DoctorCheck => ({
  code,
  detail,
  ...(next === undefined ? {} : { next }),
  ok: false,
});

export const antigravityChecks = (
  status?: IntegrationStatusAntigravityResult,
): readonly DoctorCheck[] => {
  const item = status?.items[0];
  if (item === undefined) return [];
  const id = EXECUTOR_IDS.antigravity;
  const code = `${id}.integration`;
  if (!item.authorizationAvailable)
    return [{ code, detail: "not authorized", ok: true }];
  const { state } = item.authorization;
  if (state === "cleanup_unknown")
    return [
      failed(code, "fenced (cleanup_unknown)", `maia integration remove ${id}`),
    ];
  if (state === "revoking")
    return [failed(code, state, `maia integration status ${id}`)];
  return [
    { code, detail: state === "active" ? "authorized" : state, ok: true },
  ];
};
