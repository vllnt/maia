/**
 * What a browser cannot do to a machine yet: why, in the person's words, the
 * command that does it on the Node's machine when one exists, and the Node's
 * operation it waits on. The screens never show the operation; the paired
 * surface guard (`shell-data/machines/commands.test.ts`) checks it.
 */
export type Unavailable = {
  readonly command?: string;
  /** The protocol operation, bare (`node.remote.remove.preview/confirm`); a comment says more. */
  readonly operation: string;
  readonly reason: string;
};

/** A machine action the page shows disabled, beside why. */
export type UnavailableAction = {
  readonly detail: string;
  readonly id: "move" | "pause" | "remove";
  readonly label: string;
  readonly unavailable: Unavailable;
};

export const PAUSE: UnavailableAction = {
  detail:
    "Stop new Sessions from starting here. Running Sessions keep going until they end.",
  id: "pause",
  label: "Pause new Sessions",
  unavailable: {
    // For a machine: a hold names a Project or an account today.
    operation: "hold.place.preview/confirm",
    reason:
      "A hold names a Project or an account today, not a machine, so there is no command for it yet.",
  },
};

export const MOVE: UnavailableAction = {
  detail: "Take a Session to another machine and go on there.",
  id: "move",
  label: "Move a Session…",
  unavailable: {
    command: "maia session move <session-id> --to-node <name>",
    operation: "session.move.preview/confirm",
    reason:
      "A browser can't move a Session between machines yet. The CLI moves one from a summary.",
  },
};

/** Removing a machine while the Node keeps it to its own CLI. */
export const removeUnavailable = (name: string): UnavailableAction => ({
  detail: "Take this machine off the list. Its receipts stay readable.",
  id: "remove",
  label: "Remove…",
  unavailable: {
    command: `maia node remove ${name}`,
    operation: "node.remote.remove.preview/confirm",
    reason: "The Node doesn't let an operator's browser remove a machine yet.",
  },
});

/** Registering a running machine while the Node keeps it to its own CLI. */
export const REGISTER_UNAVAILABLE: Unavailable = {
  command: "maia node register <host>",
  operation: "node.remote.register.preview/confirm",
  reason: "The Node doesn't let an operator's browser register a machine yet.",
};

/** Installing Maia elsewhere: it uses the Node user's SSH keys, so it waits for the passkey step. */
export const INSTALL_UNAVAILABLE: Unavailable = {
  command: "maia node install <host> --release <maia-node.release.json>",
  operation: "node.remote.install.preview/confirm",
  reason:
    "Installing Maia on another machine uses the Node's SSH keys, so a browser starts it only after a passkey check. Run it on the Node's machine for now.",
};

/** Pairing a device: an access change, behind the same passkey step. */
export const PAIR_UNAVAILABLE: Unavailable = {
  command: "maia node pair --role <operator|reader>",
  operation: "node.pairing.preview/confirm",
  reason:
    "Pairing changes who reaches the Node, so a browser creates a code only after a passkey check.",
};

/** Desktop's own Node joining this one: no operation exists yet. */
export const JOIN_UNAVAILABLE: Unavailable = {
  operation: "node.home.join.preview/confirm",
  reason:
    "A Desktop's own Node can't join this one yet: a laptop is often out of reach over SSH.",
};

/** Seeing another machine's Sessions and live state: through this Node's relay (D-343). */
export const RELAY_UNAVAILABLE: Unavailable = {
  // With node.grant.issue.
  operation: "node.forward",
  reason:
    "This Node can't relay a request to another machine yet, so its Sessions, load and sign-ins don't show here.",
};

/** Another machine's live CPU, memory and disk: a stream through this Node to that one. */
export const REMOTE_USAGE_UNAVAILABLE: Unavailable = {
  // Through this Node's relay.
  operation: "node.host.watch",
  reason:
    "Another machine's CPU, memory and disk need a live stream from its Node through this one. This page shows none rather than a guess.",
};

/** CPU and memory per running Session: no reading exists yet. */
export const SESSION_USAGE_UNAVAILABLE: Unavailable = {
  operation: "session.usage.watch",
  reason:
    "The Node doesn't read CPU and memory per Session yet, so each Session's share shows nowhere.",
};

/** Ports that agents' apps open on a machine: no reading or control exists yet. */
export const PORTS_UNAVAILABLE: Unavailable = {
  // With port.listen.watch, port.process.stop.preview/confirm and port.preview.open.
  operation: "port.listen.list",
  reason:
    "The Node doesn't list the ports apps listen on yet, nor stop the process that owns one or preview it through the Node. Port leases it hands to Sessions are not those ports.",
};
