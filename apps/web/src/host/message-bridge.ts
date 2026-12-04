import type { ShellBridge } from "../connection";

/** The native message handler a shell that sets `__MAIA_SHELL__` registers for the page. */
const HANDLER = "maiaShell";

const isRecord = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const field = (value: unknown, name: string): unknown =>
  isRecord(value) ? Reflect.get(value, name) : undefined;

/** An answer the page cannot read: the SDK reads a rejection without a reason as a transport failure. */
const unreadable = () => new Error("The shell's answer was unreadable.");

/** The shell's typed refusal as an error that keeps its `reason`, which the SDK maps to its own codes. */
const refusalOf = (error: unknown): Error => {
  const reason = field(error, "reason");
  const message = field(error, "message");
  return typeof reason === "string"
    ? Object.assign(new Error(typeof message === "string" ? message : reason), {
        reason,
      })
    : unreadable();
};

/**
 * The shell's reply as the page's answer: `{ ok: true, value }` resolves
 * with the value, `{ ok: false, error }` rejects with the shell's typed
 * refusal (`{ reason, message }`) as an error that keeps its reason.
 */
export const answerOf = (reply: unknown): Promise<unknown> => {
  const ok = field(reply, "ok");
  if (ok === true) return Promise.resolve(field(reply, "value"));
  return Promise.reject(
    ok === false ? refusalOf(field(reply, "error")) : unreadable(),
  );
};

/** The message handler's post, which answers with the shell's reply. */
type Post = (body: unknown) => Promise<unknown>;

/** The handler the shell registered on this window; a page without it fails each command. */
const postOf = (window: object): Post => {
  const handler = field(
    field(field(window, "webkit"), "messageHandlers"),
    HANDLER,
  );
  const post = field(handler, "postMessage");
  return typeof post === "function"
    ? (body) => Promise.resolve(Reflect.apply(post, handler, [body]))
    : () => Promise.reject(unreadable());
};

/** A channel the shell sends no frames on: this shell relays no stream yet, and refuses the stream commands. */
const NO_CHANNEL = Object.freeze({});

/**
 * The adapter over a shell that speaks through a native message handler
 * (D-381), the phone's: each command posts `{ command, parameters }` and the
 * reply settles it. `shell-page.ts` loads it in a window marked
 * `__MAIA_SHELL__` and nowhere else.
 */
export const messageBridgeOf = (window: object): ShellBridge => {
  const post = postOf(window);
  const command = (name: string, parameters?: Record<string, unknown>) =>
    post({ command: name, parameters: parameters ?? {} }).then(answerOf);
  return {
    command,
    openChannel: () => NO_CHANNEL,
    request: command,
  };
};
