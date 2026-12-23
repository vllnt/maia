import { createHash, randomBytes } from "node:crypto";

import { DEFAULT_SECRET_HEADER } from "@maiaos/protocol";
import { Effect, Option, Ref } from "effect";
import type * as HttpClient from "effect/http/HttpClient";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";

import type { SecretRecords } from "./records.js";
import type { SecretBinding, SecretUser } from "./store.js";

/** How long a reference stays usable; it works once. */
export const SECRET_REFERENCE_TTL_MILLISECONDS = 10 * 60 * 1000;
/** The live references one Session may hold at once. */
export const MAX_LIVE_SECRET_REFERENCES_PER_SESSION = 16;

/** What a live reference names: the Session that asked, the secret and when it runs out. */
export type LiveReference = {
  readonly expiresAt: number;
  readonly name: string;
  readonly sessionId: string;
};
export type References = Ref.Ref<ReadonlyMap<string, LiveReference>>;
/** Where a secret goes: its origin and the header that carries it. */
export type Bound = { readonly header: string; readonly origin: string };

export type SecretUseInput = {
  readonly client: HttpClient.HttpClient;
  readonly records: SecretRecords;
  /** A Node built without a secret store holds no value and sends nothing. */
  readonly store?: SecretStoreService;
};

export type UseContext = SecretUseInput & { readonly references: References };

export const refused = (code: NodeRuntimeErrorCode, message: string) =>
  Effect.fail(makeNodeRuntimeError(code, message));

/** The journal and the in-memory map key a reference by its digest, never by itself. */
export const referenceDigest = (reference: string): string =>
  `use_${createHash("sha256").update(reference).digest("hex")}`;

const requireBound = (
  name: string,
  binding: SecretBinding | undefined,
): Effect.Effect<Bound, NodeRuntimeError> => {
  if (binding === undefined)
    return refused(
      "secret_not_set",
      `No value is set for the secret ${name}; ask your user with secret_request.`,
    );
  return binding.origin === undefined
    ? refused(
        "secret_unbound",
        `The secret ${name} has no origin, so it goes nowhere. Your user sets a new secret with 'maia secret set <name> --origin https://<host>'.`,
      )
    : Effect.succeed({
        header: binding.header ?? DEFAULT_SECRET_HEADER,
        origin: binding.origin,
      });
};

const outOfScope = (name: string) =>
  refused(
    "secret_session_refused",
    `The secret ${name} is not set for this Session's Workspace and Project. Your user sets it for them with 'maia secret set ${name} --origin <https origin> --workspace <id> --project <id>', or answers this Session's secret_request.`,
  );

const hostRefused = (name: string) =>
  refused(
    "secret_session_refused",
    `This Session has host authority: it runs as the Node's user, so the Node gives it no secret but one it asked for itself with secret_request, and ${name} answers no request of this Session. Ask for it, or use a sandboxed Session.`,
  );

/**
 * A host-authority Session uses the one secret whose set answered its own
 * card while the Session ran (D-198, amended); the Node refuses it every
 * other secret. A Session without host authority needs no ask.
 */
const requireOwnAsk = (
  context: UseContext,
  name: string,
  user: SecretUser & { readonly sessionId: string },
) =>
  user.hostAuthority
    ? context.records
        .answered(name, user.sessionId)
        .pipe(
          Effect.flatMap((answered) =>
            answered ? Effect.void : hostRefused(name),
          ),
        )
    : Effect.void;

/**
 * The binding, for a Session of the exact Workspace and Project the person
 * set the secret for. A secret set for no Workspace reaches no Session, and
 * a host-authority Session reaches no secret but one it asked for.
 */
export const boundOf = (
  context: UseContext,
  name: string,
  user: SecretUser & { readonly sessionId: string },
) =>
  context.records.binding(name).pipe(
    Effect.flatMap((binding) =>
      requireBound(name, binding).pipe(
        Effect.filterOrElse(
          () =>
            binding?.workspaceId === user.workspaceId &&
            binding.projectId === user.projectId,
          () => outOfScope(name),
        ),
      ),
    ),
    Effect.tap(() => requireOwnAsk(context, name, user)),
  );

/** The Session that asks, from the Node's own records; the Node refuses a Session it does not know. */
export const userOf = (context: UseContext, sessionId: string) =>
  context.records
    .user(sessionId)
    .pipe(
      Effect.flatMap((user) =>
        user === undefined
          ? refused(
              "secret_session_refused",
              "The Node does not know this Session.",
            )
          : Effect.succeed({ ...user, sessionId }),
      ),
    );

export const requireStore = (store: SecretStoreService | undefined) =>
  store === undefined
    ? refused("command_not_implemented", "This Node has no secret store.")
    : Effect.succeed(store);

/** Drops references that ran out, so the map holds live ones alone. */
const live = (
  references: ReadonlyMap<string, LiveReference>,
  now: number,
): Map<string, LiveReference> =>
  new Map([...references].filter(([, entry]) => entry.expiresAt > now));

const heldBy = (
  references: ReadonlyMap<string, LiveReference>,
  sessionId: string,
): number =>
  [...references.values()].filter((entry) => entry.sessionId === sessionId)
    .length;

const referenceLimit = () =>
  refused(
    "secret_request_limit",
    `The Session already holds ${String(MAX_LIVE_SECRET_REFERENCES_PER_SESSION)} live secret references; use one or let it run out first.`,
  );

/** Mints a handle and keeps its digest; a Session at its limit gets none. */
export const issue = (
  references: References,
  entry: LiveReference,
  now: number,
) =>
  Ref.modify(references, (current) => {
    const kept = live(current, now);
    if (heldBy(kept, entry.sessionId) >= MAX_LIVE_SECRET_REFERENCES_PER_SESSION)
      return [Option.none<string>(), kept] as const;
    const reference = `secretref_${randomBytes(32).toString("hex")}`;
    kept.set(referenceDigest(reference), entry);
    return [Option.some(reference), kept] as const;
  }).pipe(
    Effect.flatMap(
      Option.match({ onNone: referenceLimit, onSome: Effect.succeed }),
    ),
  );

const invalidReference = () =>
  refused(
    "secret_reference_invalid",
    "The secret reference is unknown, used, expired or another Session's. Ask for a new one with secret_reference.",
  );

/** Removes the reference whatever happens next, so it works once even when the send fails. */
export const take = (
  references: References,
  digest: string,
  { now, sessionId }: { readonly now: number; readonly sessionId: string },
) =>
  Ref.modify(references, (current) => {
    const entry = current.get(digest);
    const kept = live(current, now);
    kept.delete(digest);
    return [entry, kept] as const;
  }).pipe(
    Effect.flatMap((entry) =>
      entry?.sessionId !== sessionId || entry.expiresAt <= now
        ? invalidReference()
        : Effect.succeed(entry),
    ),
  );
