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

export class MaiaClientError extends Error {
  public readonly code: MaiaClientErrorCode;
  public readonly remoteError?: ProtocolError;

  public constructor(
    code: MaiaClientErrorCode,
    message: string,
    options?: ErrorOptions & { readonly remoteError?: ProtocolError },
  ) {
    super(message, options);
    this.name = "MaiaClientError";
    this.code = code;
    this.remoteError = options?.remoteError;
  }
}
