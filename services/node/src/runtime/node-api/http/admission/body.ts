import type { IncomingMessage } from "node:http";

import { MAX_NODE_API_BODY_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

const REQUEST_DEADLINE = "5 seconds";

type BodyResume = (effect: Effect.Effect<Buffer, NodeRuntimeError>) => void;

class HttpBodyReader {
  private readonly chunks: Buffer[] = [];
  private settled = false;
  private total = 0;

  readonly onAborted = (): void => {
    this.finish(
      Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Node API request was aborted.",
          true,
        ),
      ),
    );
  };

  readonly onData = (chunk: Buffer): void => {
    this.total += chunk.byteLength;
    if (this.total <= MAX_NODE_API_BODY_BYTES) {
      this.chunks.push(chunk);
      return;
    }
    this.finish(
      Effect.fail(
        makeNodeRuntimeError(
          "frame_too_large",
          "The Node API request exceeds its body limit.",
        ),
      ),
    );
    this.request.pause();
  };

  readonly onEnd = (): void => {
    this.finish(Effect.succeed(Buffer.concat(this.chunks)));
  };

  readonly onError = (error: Error): void => {
    this.finish(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API request body could not be read.",
        ),
      ),
    );
  };

  constructor(
    private readonly request: IncomingMessage,
    private readonly resume: BodyResume,
  ) {}

  register(): Effect.Effect<unknown> {
    this.request.on("aborted", this.onAborted);
    this.request.on("data", this.onData);
    this.request.on("end", this.onEnd);
    this.request.on("error", this.onError);
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private cleanup(): void {
    this.request.off("aborted", this.onAborted);
    this.request.off("data", this.onData);
    this.request.off("end", this.onEnd);
    this.request.off("error", this.onError);
  }

  private finish(effect: Effect.Effect<Buffer, NodeRuntimeError>): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.resume(effect);
  }
}

const readBody = (
  request: IncomingMessage,
): Effect.Effect<Buffer, NodeRuntimeError> =>
  Effect.callback<Buffer, NodeRuntimeError>((resume) =>
    new HttpBodyReader(request, resume).register(),
  );

/** The bytes of one request body, within the Node API body limit and the request deadline. */
export const readNodeApiHttpBody = (request: IncomingMessage) =>
  readBody(request).pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The Node API request body deadline expired before dispatch.",
            true,
          ),
        ),
    }),
  );
