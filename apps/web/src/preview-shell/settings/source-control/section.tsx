import type { StatusTone } from "@maiaos/client-core/status-tone";
import type {
  SourceControlProvider,
  SourceControlState,
  SourceControlStatusResult,
} from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { LoadingState } from "../states";

import {
  ActionButton,
  Block,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  StatusChip,
} from "..";

/** What the section shows: the Node's answer, a read under way, or why there is none. */
export type SourceControlRead =
  | {
      readonly onCheckAgain: () => void;
      readonly result: SourceControlStatusResult;
      readonly status: "ready";
    }
  | {
      readonly onCheckAgain?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | { readonly status: "loading" };

const TONES: Readonly<Record<SourceControlState, StatusTone>> = {
  ["host_authority_off"]: "off",
  ready: "ok",
  ["signed_out"]: "needs-you",
  ["tool_missing"]: "needs-you",
  ["tool_outdated"]: "needs-you",
  unavailable: "broken",
};

/** Each state in words, the same for every provider. */
const STATE_TEXT: Readonly<Record<SourceControlState, string>> = {
  ["host_authority_off"]: "Off on this Node",
  ready: "Signed in",
  ["signed_out"]: "Signed out",
  ["tool_missing"]: "CLI not installed",
  ["tool_outdated"]: "CLI out of date",
  unavailable: "Not answering",
};

type Supported = Extract<
  SourceControlProvider,
  { readonly support: "supported" }
>;

/** The provider's accounts, one line each: the login, its host, the active one, and its scopes. */
const Accounts = ({
  accounts,
}: {
  readonly accounts: Supported["accounts"];
}) =>
  accounts.length === 0 ? null : (
    <ul className="mt-1 space-y-0.5">
      {accounts.map(({ active, host, login, scopes }) => (
        <li
          className={cn(META_TEXT, SECONDARY, "[overflow-wrap:anywhere]")}
          key={`${host}/${login}`}
        >
          <span className={PRIMARY}>{login}</span> on {host}
          {active ? " · active" : ""}
          {scopes.length === 0 ? null : (
            <span className={MUTED}> · scopes {scopes.join(", ")}</span>
          )}
        </li>
      ))}
    </ul>
  );

/** One provider Maia reads: its name and state, its CLI, its accounts, then the one-line fix. */
const SupportedRow = ({
  provider: { accounts, command, label, reason, state, tool },
}: {
  readonly provider: Supported;
}) => (
  <Item>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>{label}</p>
      <StatusChip tone={TONES[state]}>{STATE_TEXT[state]}</StatusChip>
      <span className={cn("ml-auto", META_TEXT, MUTED)}>
        <code className="code-pill">
          {tool.command}
          {tool.version === undefined ? "" : ` ${tool.version}`}
        </code>
      </span>
    </div>
    <Accounts accounts={accounts} />
    {reason === undefined ? null : (
      <p className={cn("mt-1", META_TEXT, SECONDARY)}>{reason}</p>
    )}
    {command === undefined ? null : (
      <p className={cn("mt-1 [overflow-wrap:anywhere]", META_TEXT, MUTED)}>
        Run: <code className="code-pill">{command}</code>
      </p>
    )}
  </Item>
);

/** The providers as a list the data draws: a provider Maia does not read yet is a muted line, never a control. */
const Providers = ({
  providers,
}: {
  readonly providers: SourceControlStatusResult["providers"];
}) => (
  <ItemList>
    {providers.map((provider) =>
      provider.support === "supported" ? (
        <SupportedRow key={provider.id} provider={provider} />
      ) : (
        <Item key={provider.id}>
          <p className={cn(ROW_TEXT, MUTED)}>
            {provider.label}: not supported yet
          </p>
        </Item>
      ),
    )}
  </ItemList>
);

/** The note under the list, and the button that reads the Node again. */
const Footer = ({
  label,
  onCheckAgain,
}: {
  readonly label: string;
  readonly onCheckAgain?: () => void;
}) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
    <p className={cn("min-w-0 flex-1", META_TEXT, MUTED)}>
      More providers later. Maia reads your repositories, pull requests and
      issues through your own signed-in CLI, never a token of its own.
    </p>
    {onCheckAgain === undefined ? null : (
      <ActionButton onClick={onCheckAgain}>{label}</ActionButton>
    )}
  </div>
);

/**
 * Settings › Source control & issues: each provider the Node reads through
 * the person's own CLI, where it stands and the one command that fixes it.
 * GitHub through `gh` is the one provider today.
 */
export const SourceControlSection = ({
  read,
}: {
  readonly read: SourceControlRead;
}) => {
  if (read.status === "loading")
    return <LoadingState label="Reading the source-control providers" />;
  if (read.status === "failed")
    return (
      <div className="space-y-2">
        <Block title="Providers">
          <ItemList>
            <Item>
              <p className={cn(ROW_TEXT, SECONDARY)} role="alert">
                {read.text}
              </p>
            </Item>
          </ItemList>
        </Block>
        <Footer
          label="Try again"
          {...(read.onCheckAgain === undefined
            ? {}
            : { onCheckAgain: read.onCheckAgain })}
        />
      </div>
    );
  const { onCheckAgain, result } = read;
  return (
    <div className="space-y-2">
      <Block count={result.providers.length} title="Providers">
        <Providers providers={result.providers} />
      </Block>
      <Footer label="Check again" onCheckAgain={onCheckAgain} />
    </div>
  );
};
