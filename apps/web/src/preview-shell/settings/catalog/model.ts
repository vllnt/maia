import type { ExecutorReadiness } from "@maiaos/client-core/status-tone";

import type { ExecutorKind } from "../..";

/**
 * What the Settings page renders. Each record follows the SDK answer the
 * adapter will map it from (each type names the operation), cut to the
 * fields the page shows, so a section never learns where its data came from.
 */

export type PrincipalKind = "client" | "machine" | "person" | "session";

/** `context.show`: who the Node takes the caller to be, and until when. */
export type InvocationContext = {
  /** `actor_local_user`, or `actor_<session-id>` for a Session credential. */
  readonly actorId: string;
  readonly deviceId?: string;
  readonly expiresAt?: string;
  readonly issuedAt?: string;
  readonly nodeId?: string;
  readonly principal: {
    /** The name a paired person gave; an Agent or a device has none. */
    readonly displayName?: string;
    readonly id: string;
    readonly kind: PrincipalKind;
  };
};

export type PairingRole = "operator" | "reader";

export type PairingState = "active" | "expired" | "pending" | "revoked";

/** One item of `node.pairing.show`: a credential this Node issued, or a code that waits for a device. */
export type Pairing = {
  readonly clientId?: string;
  readonly createdAt: string;
  /** The code's expiry while pending, the credential's once redeemed. */
  readonly expiresAt: string;
  readonly pairingId: string;
  readonly role: PairingRole;
  readonly state: PairingState;
};

/** One item of `panel.passkey.list`: a passkey of the person on this Node. */
export type PanelPasskey = {
  readonly createdAt: string;
  readonly lastUsedAt?: string;
  readonly name: string;
  readonly passkeyId: string;
  /** This device holds the passkey. */
  readonly thisDevice: boolean;
};

/** One item of `panel.session.list`: a browser signed in to this Node. */
export type PanelSession = {
  readonly browser: string;
  /** The browser that asked. */
  readonly current: boolean;
  readonly device: string;
  readonly lastActiveAt: string;
  readonly sessionId: string;
};

export type NodeLifecycle =
  "draining" | "failed" | "ready" | "starting" | "stopped";

/** The fields of `node.status` the page shows. */
export type NodeStatus = {
  /** The most Sessions it runs at once; absent on a Node that sends no caps. */
  readonly admissionCaps?: { readonly maximumActiveSessions: number };
  /** What the vendor executors' sandboxes find on a Linux host; absent elsewhere. */
  readonly executorHost?: {
    readonly bubblewrap: "found" | "missing";
    readonly readDenials?: "inside_tmp" | "outside_tmp" | "unreadable";
    readonly socat: "found" | "missing";
    readonly userNamespaces: "allowed" | "no_nesting" | "restricted";
  };
  /** Whether the owner allows host-authority Sessions (D-198). */
  readonly hostAuthority?: "disabled" | "enabled";
  readonly instanceId: string;
  readonly lifecycle: NodeLifecycle;
  /** The Node's profile name. */
  readonly profile: string;
  readonly startedAt: string;
  readonly storage: {
    readonly integrity: "ok" | "unavailable";
    readonly schemaVersion: number;
  };
  /** Absent on a Node that predates the field. */
  readonly version?: string;
};

/** `node.reach.show`: the private-network listener. */
export type NodeReach = {
  readonly bind?: { readonly address: string; readonly port: number };
  readonly code?: string;
  readonly state: "failed" | "listening" | "off";
};

export type UpdatePolicy = "automatic" | "manual" | "notify";

/** The fields of `node.update.check` the page shows. */
export type UpdateCheck = {
  readonly available?: string;
  readonly channel: string;
  readonly checkedAt?: string;
  readonly current: string;
  readonly paused: boolean;
  readonly policy: UpdatePolicy;
};

/**
 * A Node this browser holds a session for. The browser keeps one session, for
 * the origin that served the page, so this is not an SDK record; the page
 * reads it from its own address and session storage.
 */
export type BrowserNode = {
  readonly current: boolean;
  readonly name: string;
  readonly origin: string;
};

export type UsageWindow = {
  readonly id: string;
  readonly kind: "other" | "session" | "weekly";
  readonly resetsAt?: string;
  /** 0 to 100. */
  readonly usedPercent: number;
  readonly windowMinutes?: number;
};

export type UsageUnavailableReason =
  "probeFailed" | "signedOut" | "unsupported";

/** The `connection.usage.show` snapshot of a Connection. */
export type ConnectionUsage = {
  readonly account?: { readonly email?: string; readonly plan?: string };
  readonly checkedAt: string;
  readonly unavailable?: {
    readonly message?: string;
    readonly reason: UsageUnavailableReason;
  };
  readonly windows: readonly UsageWindow[];
};

/** One item of `connection.list`: a provider account, with its usage when the Node read it. */
export type ConnectionRecord = {
  readonly connectionId: string;
  readonly executor: "gateway" | ExecutorKind;
  /** The protocol id of the CLI the account signs in, for its name; absent for a gateway. */
  readonly executorId?: string;
  readonly limitedUntil?: string;
  readonly maxConcurrentSessions: number;
  readonly name: string;
  readonly state: "disabled" | "enabled";
  readonly usage?: ConnectionUsage;
};

/** Plain Workspace and Project entries, as the rail's switcher lists them. */
export type NamedEntry = {
  readonly id: string;
  readonly name: string;
};

/**
 * The counts the linking sections show, each from a list operation of its
 * screen; absent when the page does not read that list.
 */
export type SectionCounts = {
  /** `agents.list` */
  readonly agents?: number;
  /** `inbox.list`: the items still open. */
  readonly inbox?: number;
  /** `routine.list` */
  readonly routines?: number;
};

/** A coding CLI the Node detected (`connection.detect`), with where it stands with Maia. */
/**
 * An installed CLI as the Node found it on its machine, with the person's
 * own login: `connection.detect` reads it and Maia never changes it.
 */
export type ExistingCli = {
  /** The system-default account Maia keeps for this login, when a person set it up. */
  readonly account?: string;
  /** The host a custom endpoint points at; never its key. */
  readonly host?: string;
  /** How the vendor says the login signed in, such as `chatgpt` or `api-key`. */
  readonly kind?: string;
  readonly login: "custom-endpoint" | "signed-in" | "signed-out" | "unknown";
  readonly path: string;
};

export type DetectedCli = {
  /** What the row offers: install a missing CLI, or update one the Node proposes a newer release for. */
  readonly change?: "install" | "update";
  readonly executorId: string;
  readonly existing?: ExistingCli;
  readonly kind: ExecutorKind;
  readonly name: string;
  readonly readiness: ExecutorReadiness;
  /** How a new account signs in: a device code the Node starts for the named account, or a terminal command. */
  readonly signIn?:
    | {
        readonly command: string;
        readonly kind: "device-code";
        readonly name: string;
      }
    | { readonly command: string; readonly kind: "terminal" };
  readonly version?: string;
};

/**
 * What Settings shows, from the Node that signed the page in. Each read the
 * Node may refuse or not offer is absent then, and the sections that need it
 * say the Node does not offer it.
 */
export type SettingsData = {
  /** The Nodes this browser signed in to: no Node reports them yet. */
  readonly browserNodes?: readonly BrowserNode[];
  /** `connection.detect` with its upkeep, read against `connection.list` */
  readonly clis?: readonly DetectedCli[];
  /** `connection.list` and `connection.usage.show` */
  readonly connections?: readonly ConnectionRecord[];
  /** `context.show` */
  readonly context?: InvocationContext;
  readonly counts: SectionCounts;
  /** `node.status` */
  readonly node?: NodeStatus;
  /** The clock the relative times read, in milliseconds. */
  readonly now: number;
  /** `node.pairing.show` */
  readonly pairings?: readonly Pairing[];
  /** A browser's passkeys: no Node offers them to a browser yet (G16). */
  readonly panelPasskeys?: readonly PanelPasskey[];
  /** The browsers signed in: no Node offers them to a browser yet (G16). */
  readonly panelSessions?: readonly PanelSession[];
  readonly projects: readonly NamedEntry[];
  /** `node.reach.show` */
  readonly reach?: NodeReach;
  /** This browser keeps the sign-in beyond the tab (`remembers` in the connection module). */
  readonly remembered: boolean;
  /** `node.update.check` and `node.update.policy.get` */
  readonly update?: UpdateCheck;
  /** `webhooks.list`: the ones still active. */
  readonly webhooks?: readonly WebhookEntry[];
  readonly workspaceId: string;
  readonly workspaces: readonly NamedEntry[];
};

/** One outbound webhook that still posts: where, on which events, and the class of its last failure. */
export type WebhookEntry = {
  readonly events: readonly string[];
  readonly id: string;
  readonly lastErrorClass?: string;
  readonly url: string;
};

/** A part of the settings the Node may not give. */
export type SettingsPart =
  | "browserNodes"
  | "connections"
  | "context"
  | "node"
  | "pairings"
  | "panelPasskeys"
  | "panelSessions"
  | "reach"
  | "update"
  | "webhooks";

/** The settings with the parts `TPart` present: what a section that reads them takes. */
export type WithParts<TPart extends SettingsPart> = SettingsData & {
  readonly [P in TPart]-?: NonNullable<SettingsData[P]>;
};

/** Whether the Node gave every part of `parts`. */
export const hasParts = <TPart extends SettingsPart>(
  data: SettingsData,
  parts: readonly TPart[],
): data is WithParts<TPart> => parts.every((part) => data[part] !== undefined);

export { type ExecutorKind } from "../..";
