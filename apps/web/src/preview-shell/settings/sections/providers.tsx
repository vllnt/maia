import { cn } from "@vllnt/ui";

import { asciiBar } from "../../ascii";

import {
  connectionStatus,
  meterOf,
  type MeterView,
  unavailableText,
} from "./usage";

import { StatusChip, TONE_TEXT } from "..";
import {
  Block,
  cliNameOf,
  type ConnectionRecord,
  countText,
  ExecutorMark,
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
} from "..";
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
      <GapItem
        reason="This page reads the accounts and their usage. Adding an account, disabling one or signing one out is not offered here yet."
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

/**
 * The CLIs Sessions can run on, read from the accounts: a CLI with no
 * account is not in that read, so the page names the CLI line that lists
 * every CLI the Node detected.
 */
export const ExecutorsSection = ({
  data,
}: {
  readonly data: WithParts<"connections">;
}) => {
  const executors = executorsOf(data.connections);
  return (
    <Block count={executors.length} title="CLIs with an account">
      <ItemList>
        {executors.map(({ accounts, enabled, executor, name }) => (
          <Item className="flex items-center gap-x-3" key={executor}>
            <ExecutorMark kind={executor} />
            <p
              className={cn(
                "min-w-0 flex-1 truncate",
                ROW_TEXT,
                MEDIUM,
                PRIMARY,
              )}
            >
              {name}
            </p>
            <span className={cn(META_TEXT, SECONDARY)}>
              {countText(accounts, "account", "accounts")}, {String(enabled)} on
            </span>
          </Item>
        ))}
      </ItemList>
    </Block>
  );
};
