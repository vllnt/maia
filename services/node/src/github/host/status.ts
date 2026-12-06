import type { SourceControlProvider } from "@maiaos/protocol";
import { Option, Schema } from "effect";

/** A provider Maia reads, with where it stands on this Node. */
export type SupportedProvider = Extract<
  SourceControlProvider,
  { readonly support: "supported" }
>;
type State = SupportedProvider["state"];
type Account = SupportedProvider["accounts"][number];

const GITHUB_HOST = "github.com";
const SIGN_IN = "gh auth login";
const MAX_ACCOUNTS = 16;
const MAX_SCOPES = 64;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(?:\[bot\])?$/u;
const SCOPE = /^[a-z0-9:_-]{1,64}$/u;
const VERSION = /^gh version ([0-9][0-9A-Za-z.+-]{0,63})\b/u;

/** What each state other than `ready` says, and the one command that fixes it when there is one. */
const FIXES: Readonly<
  Record<Exclude<State, "ready">, { command?: string; reason: string }>
> = {
  ["host_authority_off"]: {
    reason:
      'Maia runs the host\'s gh CLI only with host authority, which is off on this Node. Its owner sets host_authority = "enabled" under [node] in config.toml and restarts the Node.',
  },
  ["signed_out"]: {
    command: SIGN_IN,
    reason:
      "The gh CLI on this Node has no sign-in to github.com. Sign in as the user the Node runs as.",
  },
  ["tool_missing"]: {
    reason:
      "The gh CLI is not on this Node's PATH. Install it from cli.github.com, then sign in with gh auth login as the user the Node runs as.",
  },
  ["tool_outdated"]: {
    reason:
      "This gh CLI cannot report its sign-in to Maia. Update gh to a current release.",
  },
  ["unavailable"]: {
    reason:
      "The gh CLI did not answer in time. Maia asks again on the next read.",
  },
};

/** GitHub as Maia shows it, in one state; the fix comes with every state but `ready`. */
export const githubProvider = (
  state: State,
  version?: string,
  accounts: readonly Account[] = [],
): SupportedProvider => {
  const fix = state === "ready" ? {} : FIXES[state];
  return {
    accounts: [...accounts],
    ...fix,
    id: "github",
    label: "GitHub",
    state,
    support: "supported",
    tool: { command: "gh", ...(version === undefined ? {} : { version }) },
  };
};

/** The version `gh --version` printed first; none when it printed something else. */
export const ghVersionOf = (stdout: string): string | undefined =>
  VERSION.exec(stdout)?.[1];

/**
 * The part of `gh auth status --json hosts` Maia reads. The answer carries
 * no token without `--show-token`, which Maia never passes; the token source
 * and other fields are not read.
 */
const authStatusBody = Schema.fromJsonString(
  Schema.Struct({
    hosts: Schema.Record(
      Schema.String,
      Schema.Array(
        Schema.Struct({
          active: Schema.optional(Schema.Boolean),
          host: Schema.optional(Schema.String),
          login: Schema.optional(Schema.String),
          scopes: Schema.optional(Schema.String),
          state: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);

const scopesOf = (scopes: string | undefined): string[] =>
  (scopes ?? "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => SCOPE.test(scope))
    .slice(0, MAX_SCOPES);

/**
 * The github.com accounts `gh` holds a working sign-in for, from its JSON
 * status; none when the body is not that JSON.
 */
export const accountsOfAuthStatus = (
  body: string,
): Option.Option<readonly Account[]> =>
  Option.map(Schema.decodeUnknownOption(authStatusBody)(body), ({ hosts }) =>
    (Object.hasOwn(hosts, GITHUB_HOST) ? (hosts[GITHUB_HOST] ?? []) : [])
      .flatMap((entry) =>
        entry.state === "success" &&
        entry.login !== undefined &&
        LOGIN.test(entry.login)
          ? [
              {
                active: entry.active === true,
                host: GITHUB_HOST,
                login: entry.login,
                scopes: scopesOf(entry.scopes),
              },
            ]
          : [],
      )
      .slice(0, MAX_ACCOUNTS),
  );

/** `ready` with an active working sign-in, else `signed_out`. */
export const providerOfAccounts = (
  version: string | undefined,
  accounts: readonly Account[],
): SupportedProvider =>
  githubProvider(
    accounts.some(({ active }) => active) ? "ready" : "signed_out",
    version,
    accounts,
  );
