import type {
  LocalNodeOperationErrorCode,
  ProtocolError,
} from "@maiaos/protocol";

export type MaiaClientErrorCode =
  | "cancelled"
  | "correlation_mismatch"
  | "invalid_request"
  | "invalid_response"
  | "remote_error"
  | "transport_failure"
  | LocalNodeOperationErrorCode;

/** Registered, so every copy of the SDK in one process shares it. */
const brand = Symbol.for("@maiaos/sdk/MaiaClientError");

export class MaiaClientError extends Error {
  /**
   * Lets an Effect program catch it with `Effect.catchTag("MaiaClientError", …)`.
   * An error from another copy of the SDK matches `instanceof` (by its brand)
   * but carries `_tag` from a copy that has it, and no other.
   */
  public readonly _tag = "MaiaClientError" as const;
  public readonly code: MaiaClientErrorCode;
  public readonly remoteError?: ProtocolError;
  /** True when the SDK or its bridge built `remoteError`: the Node did not say it. */
  public readonly synthetic: boolean;

  public constructor(
    code: MaiaClientErrorCode,
    message: string,
    options?: ErrorOptions & {
      readonly remoteError?: ProtocolError;
      readonly synthetic?: true;
    },
  ) {
    super(message, options);
    this.name = "MaiaClientError";
    this.code = code;
    this.remoteError = options?.remoteError;
    this.synthetic = options?.synthetic === true;
    Object.defineProperty(this, brand, { value: true });
  }

  /**
   * Keeps the prototype check and also recognizes an error from another copy
   * of the SDK, as a bundled CLI hands to an installed package. A subclass
   * keeps the plain prototype check.
   */
  public static override [Symbol.hasInstance](value: unknown): boolean {
    return (
      super[Symbol.hasInstance](value) ||
      (this === MaiaClientError &&
        typeof value === "object" &&
        value !== null &&
        brand in value)
    );
  }
}

const MAX_ISSUE_LENGTH = 512;

/**
 * The `invalid_request` of a request its protocol schema refused, naming the
 * rule it broke. The schemas never report input, so the text names fields
 * and rules, never values.
 *
 * @example
 * invalidRequestError("The Maia request", schemaError).message;
 * // "The Maia request failed runtime validation: Expected …"
 */
export const invalidRequestError = (
  subject: string,
  cause: unknown,
): MaiaClientError => {
  const issue =
    cause instanceof Error ? cause.message.replaceAll(/\s+/gu, " ").trim() : "";
  const bounded =
    issue.length > MAX_ISSUE_LENGTH
      ? `${issue.slice(0, MAX_ISSUE_LENGTH)}…`
      : issue;
  return new MaiaClientError(
    "invalid_request",
    `${subject} failed runtime validation${bounded === "" ? "" : `: ${bounded}`}.`,
  );
};
