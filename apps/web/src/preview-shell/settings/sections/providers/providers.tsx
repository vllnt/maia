import { EXECUTOR_READINESS } from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";

import { asciiBar } from "../../../ascii";
import { type CliChange, cliChange } from "../../../cli-change";
import { type CliSignInHook, useCliSignInHook } from "../../../cli-sign-in";
import { GatewayItem } from "../../../gateway-add";
import { FlowButton } from "../../../node-flow";
import { StatusChip, TONE_TEXT } from "../..";
import {
  ActionButton,
  Block,
  cliNameOf,
  type ConnectionRecord,
  countText,
  type DetectedCli,
  ExecutorMark,
  type ExistingCli,
  formatInstant,
  GapItem,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  type WithParts,
} from "../..";

import {
  connectionStatus,
  meterOf,
  type MeterView,
  unavailableText,
} from "./usage";
/** One quota window: its length, a text bar, the Node's figure and when it resets. */
const Meter = ({
  owner,
  view,
}: {
  readonly owner: string;
  readonly view: MeterView;
}) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <span className={cn("w-8 shrink-0", META_TEXT, SECONDARY)}>
      {view.label}
    </span>
    <span
      aria-label={`${owner}, ${view.label} window`}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={view.percent}
      aria-valuetext={`${view.figure} used`}
      className={cn("font-mono", META_TEXT, TONE_TEXT[view.tone])}
      role="meter"
    >
      {asciiBar(view.percent / 100)}
    </span>
    <span className={cn("w-12 text-right tabular-nums", META_TEXT, PRIMARY)}>
      {view.figure}
    </span>
    {view.reset === undefined ? null : (
      <span className={cn(META_TEXT, MUTED)}>{view.reset}</span>
    )}
  </div>
);

const UsageLines = ({
  connection,
  now,
}: {
  readonly connection: ConnectionRecord;
  readonly now: number;
}) => {
  const { name, usage } = connection;
  if (usage === undefined)
    return (
      <p className={cn(META_TEXT, MUTED)}>This account reports no usage.</p>
    );
  if (usage.unavailable !== undefined)
    return (
      <p className={cn(META_TEXT, MUTED)}>
        {unavailableText(usage.unavailable)}
      </p>
    );
  return (
    <div className="space-y-1.5">
      {usage.windows.map((window) => (
        <Meter key={window.id} owner={name} view={meterOf(window, now)} />
      ))}
      <p className={cn(META_TEXT, MUTED)}>
        Checked {formatInstant(usage.checkedAt)}
      </p>
    </div>
  );
};

const ConnectionItem = ({
  connection,
  now,
}: {
  readonly connection: ConnectionRecord;
  readonly now: number;
}) => {
  const status = connectionStatus(connection, now);
  const account = connection.usage?.account;
  const detail = [
    cliNameOf(connection),
    account?.plan,
    account?.email,
    `up to ${String(connection.maxConcurrentSessions)} Sessions at once`,
  ].filter((part) => part !== undefined);
  return (
    <Item className="space-y-2.5">
      <div className="flex items-center gap-x-3">
        <ExecutorMark kind={connection.executor} />
        <div className="min-w-0 flex-1">
          <p
            className={cn("truncate", ROW_TEXT, MEDIUM, PRIMARY)}
            title={connection.name}
          >
            {connection.name}
          </p>
          <p
            className={cn("truncate", META_TEXT, SECONDARY)}
            title={detail.join(" · ")}
          >
            {detail.join(" · ")}
          </p>
        </div>
        <StatusChip tone={status.tone}>{status.label}</StatusChip>
      </div>
      <UsageLines connection={connection} now={now} />
    </Item>
  );
};

/** The provider accounts Sessions run on, each with the usage the Node last read. */
export const ProvidersSection = ({
  data,
}: {
  readonly data: WithParts<"connections">;
}) => (
  <Block count={data.connections.length} title="Accounts">
    <ItemList>
      {data.connections.map((connection) => (
        <ConnectionItem
          connection={connection}
          key={connection.connectionId}
          now={data.now}
        />
      ))}
      <GatewayItem taken={new Set(data.connections.map(({ name }) => name))} />
      <GapItem
        reason="Disabling an account or signing one out is not offered here yet."
        title="Managing accounts"
      />
    </ItemList>
  </Block>
);

/** The CLIs that have an account here, each with its name and its count of accounts and of the ones that are on. */
export const executorsOf = (connections: readonly ConnectionRecord[]) =>
  [...new Set(connections.map(({ executor }) => executor))].map((executor) => {
    const own = connections.filter((record) => record.executor === executor);
    return {
      accounts: own.length,
      enabled: own.filter(({ state }) => state === "enabled").length,
      executor,
      name: own[0] === undefined ? "CLI" : cliNameOf(own[0]),
    };
  });

const CHANGE_LABEL: Readonly<Record<CliChange, string>> = {
  install: "Install",
  update: "Update",
};

/** Install or update one CLI: the Node previews the release, the person confirms, the receipt shows under it. */
const CliChangeButton = ({
  change,
  executorId,
}: {
  readonly change: CliChange;
  readonly executorId: string;
}) => {
  const flow = cliChange.useChange();
  return (
    <FlowButton
      controls={flow}
      label={CHANGE_LABEL[change]}
      onAsk={() => {
        flow.ask({ change, executorId });
      }}
    />
  );
};

/** A device-code sign-in for a new account: the button, then the code and the address the person opens. */
const DeviceCodeSignIn = ({
  executorId,
  hook,
  name,
}: {
  readonly executorId: string;
  readonly hook: CliSignInHook;
  readonly name: string;
}) => {
  const { start, state } = hook();
  if (state.status === "done") {
    const login = state.value;
    return (
      <div className={cn("space-y-1", META_TEXT, SECONDARY)} role="status">
        <p>
          Open{" "}
          <a
            className={cn("underline", PRIMARY)}
            href={login.verificationUrl}
            rel="noreferrer"
            target="_blank"
          >
            {login.verificationUrl}
          </a>{" "}
          and enter{" "}
          <code className={cn("font-mono", MEDIUM, PRIMARY)}>
            {login.userCode}
          </code>{" "}
          before {login.expiresAt.slice(11, 16)} UTC.
        </p>
        <p className={MUTED}>
          Account {login.account} takes the sign-in once you finish. Receipt{" "}
          {login.receiptId}.
        </p>
      </div>
    );
  }
  return (
    <span className="inline-flex flex-col items-start gap-y-1">
      <ActionButton
        disabled={state.status === "running"}
        onClick={() => {
          start({ executorId, name });
        }}
      >
        {state.status === "running" ? "Asking the Node…" : "Sign in"}
      </ActionButton>
      {state.status === "failed" ? (
        <p className={cn(META_TEXT, TONE_TEXT.broken)} role="alert">
          {state.text}
        </p>
      ) : null}
    </span>
  );
};

/** How a new account signs in on this row: here with a device code, or at a terminal on the Node's machine. */
const SignInAction = ({
  executorId,
  signIn,
}: {
  readonly executorId: string;
  readonly signIn: NonNullable<DetectedCli["signIn"]>;
}) => {
  const hook = useCliSignInHook();
  if (signIn.kind === "device-code" && hook !== undefined)
    return (
      <DeviceCodeSignIn
        executorId={executorId}
        hook={hook}
        name={signIn.name}
      />
    );
  return (
    <p className={cn(META_TEXT, SECONDARY)}>
      {"Sign a new account in at a terminal on the Node's machine: "}
      <code className="font-mono">{signIn.command}</code>
    </p>
  );
};

/** One CLI's line: its mark and name, a fact beside the name, its status when the Node detected it, and what it offers. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  ["api-key"]: " with an API key",
  chatgpt: " with ChatGPT",
};

/** What the Node found of a CLI and the person's own login, in words; Maia reads it and changes nothing. */
export const existingWords = (name: string, existing: ExistingCli): string => {
  const kind =
    existing.kind === undefined
      ? ""
      : (KIND_WORDS[existing.kind] ?? ` (${existing.kind})`);
  const login = {
    ["custom-endpoint"]: `Your own ${name} settings send requests to ${existing.host ?? "a custom endpoint"}.`,
    ["signed-in"]: `Your own ${name} login is signed in${kind}.`,
    ["signed-out"]: `Your own ${name} login is signed out.`,
    unknown: `The Node could not read your own ${name} login.`,
  }[existing.login];
  const usable =
    existing.login === "signed-in" || existing.login === "custom-endpoint";
  const setUp = usable
    ? " Run 'maia setup' on the Node's machine to let Sessions use it."
    : "";
  const use =
    existing.account === undefined
      ? setUp
      : ` Sessions can use it as account ${existing.account}.`;
  return `Found at ${existing.path}. ${login}${use} Maia reads it and never changes it.`;
};

const CliItem = ({
  cli,
  kind,
  meta,
  name,
}: {
  /** The CLI as the Node detected it, with what its row offers. */
  readonly cli?: Pick<
    DetectedCli,
    "change" | "executorId" | "existing" | "readiness" | "signIn"
  >;
  readonly kind: ConnectionRecord["executor"];
  readonly meta: string;
  readonly name: string;
}) => (
  <Item className="flex flex-wrap items-center gap-x-3 gap-y-2">
    <ExecutorMark kind={kind} />
    <p className={cn("min-w-28 flex-1 truncate", ROW_TEXT, MEDIUM, PRIMARY)}>
      {name}
    </p>
    <span className={cn(META_TEXT, SECONDARY)}>{meta}</span>
    {cli === undefined ? null : (
      <StatusChip tone={EXECUTOR_READINESS[cli.readiness].tone}>
        {EXECUTOR_READINESS[cli.readiness].label}
      </StatusChip>
    )}
    {cli?.existing === undefined ? null : (
      <p
        className={cn(
          "basis-full [overflow-wrap:anywhere]",
          META_TEXT,
          SECONDARY,
        )}
      >
        {existingWords(name, cli.existing)}
      </p>
    )}
    {cli?.change === undefined ? null : (
      <div className="basis-full">
        <CliChangeButton change={cli.change} executorId={cli.executorId} />
      </div>
    )}
    {cli?.signIn === undefined ? null : (
      <div className="basis-full">
        <SignInAction executorId={cli.executorId} signIn={cli.signIn} />
      </div>
    )}
  </Item>
);

/**
 * The CLIs Sessions can run on: each one the Node detected with its status
 * (green ready, yellow an update or something to settle, red missing or
 * signed out), then the other CLIs and gateways that have an account.
 */
export const ExecutorsSection = ({
  data,
}: {
  readonly data: WithParts<"connections">;
}) => {
  const clis = data.clis ?? [];
  const detected = new Set(clis.map(({ executorId }) => executorId));
  const others = executorsOf(
    data.connections.filter(
      ({ executorId }) => executorId === undefined || !detected.has(executorId),
    ),
  );
  const accountsOf = (id: string) =>
    executorsOf(
      data.connections.filter(({ executorId }) => executorId === id),
    )[0];
  return (
    <Block count={clis.length + others.length} title="Coding CLIs">
      <ItemList>
        {clis.map((cli) => {
          const { executorId, kind, name, version } = cli;
          const own = accountsOf(executorId);
          return (
            <CliItem
              cli={cli}
              key={executorId}
              kind={kind}
              meta={[
                version,
                own === undefined
                  ? "no account"
                  : `${countText(own.accounts, "account", "accounts")}, ${String(own.enabled)} on`,
              ]
                .filter((part) => part !== undefined)
                .join(" · ")}
              name={name}
            />
          );
        })}
        {others.map(({ accounts, enabled, executor, name }) => (
          <CliItem
            key={executor}
            kind={executor}
            meta={`${countText(accounts, "account", "accounts")}, ${String(enabled)} on`}
            name={name}
          />
        ))}
      </ItemList>
    </Block>
  );
};
