import { createHash, randomBytes } from "node:crypto";

import {
  type LocalNodeRequestEnvelope,
  NODE_API_PANEL_OBSERVATION_PATH,
  NODE_API_PANEL_PATH,
  NODE_API_PANEL_TICKET_PARAMETER,
} from "@maiaos/protocol";
import { Clock, DateTime, Duration, Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../errors/index.js";
import type { LocalNodeRequestExecutor } from "../request/index.js";

import type { NodeApiPanelAssets } from "./assets.js";

export const PANEL_COOKIE_NAME = "maia-panel";
const TICKET_TTL_MS = 30_000;
const MAX_TICKETS = 64;
// A session half, a code and a ticket are each 32 bytes in canonical base64url.
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/** What a panel sign-in returns: the cookie half and the header half of its session credential. */
export type PanelSessionGrant = {
  readonly clientId: string;
  readonly cookie: string;
  readonly expiresAt: string;
  readonly pairingId: string;
  readonly role: "operator" | "reader";
  readonly session: string;
};

/**
 * The panel sessions the Node keeps in its pairing store. A `key` stands for
 * one session in the store's terms (its digest), so the transport never
 * holds a session secret past the request that carried it.
 */
export type NodeApiPanelSessions = {
  /** Signs the session out and revokes its pairing. */
  readonly end: (key: string) => Effect.Effect<unknown, NodeRuntimeError>;
  /** Runs an operation the session's role admits, as a paired client's credential does. */
  readonly execute: (
    request: LocalNodeRequestEnvelope,
    key: string,
  ) => ReturnType<LocalNodeRequestExecutor>;
  readonly key: (cookie: string, session: string) => string;
  /** The live session's expiry and role; a revoked, expired or unknown one fails. */
  readonly resolve: (key: string) => Effect.Effect<
    {
      readonly expiresAt: string;
      readonly role: PanelSessionGrant["role"];
    },
    NodeRuntimeError
  >;
  /** Redeems a one-time pairing code for a new session. */
  readonly start: (
    code: string,
  ) => Effect.Effect<PanelSessionGrant, NodeRuntimeError>;
};

/** The local web panel (#389): its build and its sessions. Absent, the Node serves no panel. */
export type NodeApiPanelInput = {
  readonly assets: NodeApiPanelAssets;
  /**
   * The one extra origin the panel admits, `https://host[:port]` as
   * `normalizePanelOrigin` returns it: a reverse proxy on the operator's
   * private network forwards its Host and Origin. Absent, the panel admits its
   * own loopback origin alone.
   */
  readonly origin?: string;
  readonly sessions: NodeApiPanelSessions;
};

/** A 32-byte secret in canonical base64url. */
export const isPanelSecret = (value: unknown): value is string =>
  typeof value === "string" &&
  SECRET_PATTERN.test(value) &&
  Buffer.from(value, "base64url").toString("base64url") === value;

/** The panel cookie's value when the Cookie header carries it once, and no second time. */
export const panelCookie = (header: string | undefined): string | undefined => {
  const prefix = `${PANEL_COOKIE_NAME}=`;
  const values = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix));
  return values.length === 1 ? values[0]?.slice(prefix.length) : undefined;
};

/** `Secure` when the browser reached the panel over HTTPS, through the configured origin; sign-out sends the same attributes. */
const cookieAttributes = (secure: boolean) =>
  `HttpOnly; SameSite=Strict; Path=${NODE_API_PANEL_PATH}${secure ? "; Secure" : ""}`;

/** Sets the cookie half for the session's remaining lifetime. */
export const panelSessionCookie = (
  cookie: string,
  expiresAt: string,
  secure: boolean,
): Effect.Effect<string> =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const seconds = Math.max(
      0,
      Math.floor((Date.parse(expiresAt) - now) / 1000),
    );
    return `${PANEL_COOKIE_NAME}=${cookie}; ${cookieAttributes(secure)}; Max-Age=${String(seconds)}`;
  });

/** Clears the cookie with the attributes that set it. */
export const clearedPanelCookie = (secure: boolean): string =>
  `${PANEL_COOKIE_NAME}=; ${cookieAttributes(secure)}; Max-Age=0`;

/** The ticket of a panel upgrade: the one query parameter, a 32-byte secret. */
export const panelTicket = (url: string): string | undefined => {
  const query = url.slice(NODE_API_PANEL_OBSERVATION_PATH.length);
  if (!query.startsWith("?")) return undefined;
  const parameters = [...new URLSearchParams(query.slice(1))];
  const [name, value] = parameters[0] ?? [];
  return parameters.length === 1 &&
    name === NODE_API_PANEL_TICKET_PARAMETER &&
    isPanelSecret(value)
    ? value
    : undefined;
};

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export type ResolvedStreamGrant = {
  readonly localCredential: string;
  readonly principalId: string;
  readonly role: PanelSessionGrant["role"];
  readonly sessionEnded: Effect.Effect<void>;
};

const resolveStreamKey = (
  commits: CommitSignal,
  panel: NodeApiPanelInput | undefined,
  [kind, key, localCredential]: readonly [
    "pairing" | "panel",
    string | undefined,
    string,
  ],
) =>
  panel === undefined || key === undefined
    ? Effect.succeed(Option.none<ResolvedStreamGrant>())
    : Effect.map(Effect.option(panel.sessions.resolve(key)), (live) =>
        Option.map(live, ({ role }): ResolvedStreamGrant => ({
          localCredential,
          principalId: `principal_${kind}_${sha256Hex(key).slice(0, 32)}`,
          role,
          sessionEnded: panelSessionEnded(commits, panel.sessions, key),
        })),
      );

/** Resolves a panel observation ticket or a paired credential for an observation upgrade. */
export const resolveStreamGrant = (
  commits: CommitSignal,
  panel: NodeApiPanelInput | undefined,
  grant:
    | { readonly kind: "pairing"; readonly secret: string }
    | {
        readonly kind: "panel";
        readonly ticket: string;
        readonly tickets: PanelTickets;
      },
) =>
  grant.kind === "pairing"
    ? resolveStreamKey(commits, panel, [
        "pairing",
        `sha256:${sha256Hex(grant.secret)}`,
        grant.secret,
      ])
    : Effect.flatMap(grant.tickets.take(grant.ticket), (key) =>
        resolveStreamKey(commits, panel, ["panel", key, grant.ticket]),
      );

/** One-use observation tickets of one listener; each names the session that asked for it. */
export type PanelTickets = {
  readonly issue: (key: string) => Effect.Effect<{
    readonly expiresAt: string;
    readonly ticket: string;
  }>;
  /** The session that asked for an unexpired ticket; taking a ticket spends it in every case. */
  readonly take: (ticket: string) => Effect.Effect<string | undefined>;
};

type IssuedTickets = Map<
  string,
  { readonly expiresAt: number; readonly key: string }
>;

/** Drops expired tickets, then the oldest one while the bound is full. */
const pruneTickets = (issued: IssuedTickets, now: number): void => {
  issued.forEach((entry, digest) => {
    if (entry.expiresAt <= now) issued.delete(digest);
  });
  const oldest = issued.keys().next();
  if (issued.size >= MAX_TICKETS && oldest.done !== true)
    issued.delete(oldest.value);
};

const issueTicket = (issued: IssuedTickets, key: string) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    pruneTickets(issued, now);
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = now + TICKET_TTL_MS;
    issued.set(sha256Hex(ticket), { expiresAt, key });
    return {
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
      ticket,
    };
  });

const takeTicket = (issued: IssuedTickets, ticket: string) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const digest = sha256Hex(ticket);
    const entry = issued.get(digest);
    issued.delete(digest);
    return entry !== undefined && entry.expiresAt > now ? entry.key : undefined;
  });

/**
 * At most 64 tickets wait at once, each for 30 seconds; a new one past the
 * bound evicts the oldest. The listener owns them, so a restart spends them.
 */
export const makePanelTickets = (): PanelTickets => {
  const issued: IssuedTickets = new Map();
  return {
    issue: (key) => issueTicket(issued, key),
    take: (ticket) => takeTicket(issued, ticket),
  };
};

type CommitSignal = {
  readonly awaitAfter: (generation: number) => Effect.Effect<void>;
  readonly generation: Effect.Effect<number>;
};

/** Whether the session still resolves; while it does, waits for the next commit or its expiry. */
const sessionStillLive = (
  commits: CommitSignal,
  sessions: Pick<NodeApiPanelSessions, "resolve">,
  key: string,
) =>
  Effect.gen(function* () {
    const generation = yield* commits.generation;
    const session = yield* Effect.option(sessions.resolve(key));
    if (Option.isNone(session)) return false;
    const remaining =
      Date.parse(session.value.expiresAt) - (yield* Clock.currentTimeMillis);
    yield* commits
      .awaitAfter(generation)
      .pipe(Effect.timeoutOption(Duration.millis(Math.max(remaining, 0))));
    return true;
  });

/**
 * Completes once the session no longer resolves: a revocation commits a
 * journal event, which wakes the check, and the expiry wakes it too. No timer
 * polls the store between them.
 */
export const panelSessionEnded = (
  commits: CommitSignal,
  sessions: Pick<NodeApiPanelSessions, "resolve">,
  key: string,
): Effect.Effect<void> =>
  sessionStillLive(commits, sessions, key).pipe(
    Effect.repeat({ while: (live) => live }),
    Effect.asVoid,
  );
