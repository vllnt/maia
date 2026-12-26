import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import { Effect, Option } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import {
  type PendingPermit,
  rejectNodeApiUpgrade,
  takePendingPermit,
  withStreamAdmission,
} from "../http/index.js";
import { withOrigin } from "../http-routes/index.js";
import {
  panelTicket,
  takePanelTicket,
  validPanelUpgrade,
} from "../panel/index.js";

import {
  bindPairedUpgrade,
  bindPanelTicket,
  closeWhenSessionEnds,
  isPanelUpgrade,
  observeWebSocket,
  pairedUpgradeSecret,
  type StreamAdmit,
  type UpgradeContext,
  type UpgradeRequest,
  type UpgradeResume,
  validateUpgrade,
} from "./upgrade-binding.js";

class WebSocketUpgradeReceiver {
  private settled = false;

  constructor(
    private readonly server: NodeWS.WebSocketServer,
    private readonly upgrade: UpgradeRequest,
    private readonly resume: UpgradeResume,
  ) {}

  readonly onClose = (): void => {
    this.fail();
  };

  readonly onError = (error: Error): void => {
    this.fail(error);
  };

  register(): Effect.Effect<void> {
    this.upgrade.socket.once("close", this.onClose);
    this.upgrade.socket.once("error", this.onError);
    try {
      this.server.handleUpgrade(
        this.upgrade.request,
        this.upgrade.socket,
        this.upgrade.head,
        (webSocket) => {
          this.settle(Effect.succeed(webSocket));
        },
      );
    } catch (error) {
      this.fail(error);
    }
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private cleanup(): void {
    this.upgrade.socket.off("close", this.onClose);
    this.upgrade.socket.off("error", this.onError);
  }

  private fail(error?: unknown): void {
    this.settle(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API observation upgrade failed.",
        ),
      ),
    );
  }

  private settle(
    effect: Effect.Effect<NodeWS.WebSocket, NodeRuntimeError>,
  ): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.resume(effect);
  }
}

const upgradeWebSocket = (
  server: NodeWS.WebSocketServer,
  upgrade: UpgradeRequest,
) =>
  Effect.callback<NodeWS.WebSocket, NodeRuntimeError>((resume) =>
    new WebSocketUpgradeReceiver(server, upgrade, resume).register(),
  );

const observeUpgrade = (
  context: UpgradeContext,
  upgrade: UpgradeRequest,
  admit?: StreamAdmit,
) =>
  upgradeWebSocket(context.runtime.webSocketServer, upgrade).pipe(
    Effect.flatMap((webSocket) =>
      closeWhenSessionEnds(
        observeWebSocket(webSocket, context, admit),
        webSocket,
        context.sessionEnded,
      ),
    ),
  );

/** A pending permit alone until the subscription authenticates, then an established stream's slots. */
const admitHandshake = (
  context: UpgradeContext,
  upgrade: UpgradeRequest,
  held?: PendingPermit,
) =>
  Effect.gen(function* () {
    const pending =
      held ?? (yield* takePendingPermit(context.admission.handshakes));
    if (!pending.held)
      return yield* rejectNodeApiUpgrade(
        upgrade.socket,
        400,
        "The Node API pending observation limit was reached.",
      );
    const admit: StreamAdmit = (stream) =>
      pending.release.pipe(
        Effect.andThen(
          withStreamAdmission(context.admission, Effect.as(stream, true), () =>
            Effect.succeed(false),
          ),
        ),
      );
    yield* withOrigin(
      observeUpgrade(context, upgrade, admit),
      context.bind,
      upgrade.request,
    );
  }).pipe(Effect.scoped);

/** Refuses an upgrade while the stream slots are full; a local loopback peer takes them at once. */
const admitUpgrade = (
  context: UpgradeContext,
  upgrade: UpgradeRequest,
  held?: PendingPermit,
) => {
  const refuse = (reason: string) =>
    rejectNodeApiUpgrade(upgrade.socket, 400, reason);
  if (!context.bind.reach)
    return withStreamAdmission(
      context.admission,
      withOrigin(
        observeUpgrade(context, upgrade),
        context.bind,
        upgrade.request,
      ),
      refuse,
    );
  return withStreamAdmission(
    context.admission,
    Effect.succeed(true),
    (reason) => refuse(reason).pipe(Effect.as(false)),
  ).pipe(
    Effect.flatMap((open) =>
      open ? admitHandshake(context, upgrade, held) : Effect.void,
    ),
  );
};

const admitPanelUpgrade = Effect.fn("NodeApiServer.admitPanelUpgrade")(
  function* (context: UpgradeContext, upgrade: UpgradeRequest) {
    const ticket = panelTicket(upgrade.request.url ?? "");
    const { host } = context.bind;
    if (
      ticket === undefined ||
      !validPanelUpgrade(upgrade.request, host, context.input.panel?.origin)
    )
      return yield* rejectNodeApiUpgrade(
        upgrade.socket,
        400,
        "Invalid Node API panel observation upgrade.",
      );
    const grant = yield* takePanelTicket(
      context.input.database.observationCommits,
      context.input.panel,
      { ticket, tickets: context.admission.panelTickets },
    );
    const admitted = bindPanelTicket(context, grant);
    yield* Option.isSome(admitted)
      ? admitUpgrade(admitted.value, upgrade)
      : rejectNodeApiUpgrade(
          upgrade.socket,
          401,
          "The panel observation ticket is not valid.",
        );
  },
);

const admitPairedUpgrade = Effect.fn("NodeApiServer.admitPairedUpgrade")(
  function* (context: UpgradeContext, upgrade: UpgradeRequest) {
    const held = context.bind.reach
      ? yield* takePendingPermit(context.admission.handshakes)
      : undefined;
    if (held !== undefined && !held.held)
      return yield* rejectNodeApiUpgrade(
        upgrade.socket,
        400,
        "The Node API pending observation limit was reached.",
      );
    const secret = yield* pairedUpgradeSecret(upgrade.request);
    const resolve = context.input.resolvePairedCredential;
    const live =
      secret !== undefined && resolve !== undefined
        ? yield* Effect.option(resolve(secret))
        : Option.none();
    yield* Option.isSome(live) && secret !== undefined && resolve !== undefined
      ? admitUpgrade(bindPairedUpgrade(context, secret, resolve), upgrade, held)
      : rejectNodeApiUpgrade(
          upgrade.socket,
          401,
          "Node API pairing authentication failed.",
        );
  },
  Effect.scoped,
);

const handleUpgrade =
  (context: UpgradeContext) =>
  (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const { admission, bind } = context;
    admission.headers.complete(request.socket);
    // An upgrade must not bypass the unary limit or write ahead of its response.
    if (admission.unarySockets.has(request.socket)) {
      socket.pause();
      return;
    }
    if (isPanelUpgrade(request, bind)) {
      void admission.run(admitPanelUpgrade(context, { head, request, socket }));
      return;
    }
    if (!validateUpgrade(request, bind)) {
      void admission.run(
        rejectNodeApiUpgrade(
          socket,
          400,
          "Invalid Node API observation upgrade.",
        ),
      );
      return;
    }
    if (request.headersDistinct.authorization !== undefined) {
      void admission.run(
        admitPairedUpgrade(context, { head, request, socket }),
      );
      return;
    }
    void admission.run(admitUpgrade(context, { head, request, socket }));
  };

export const installRuntimeHandlers = (context: UpgradeContext) =>
  Effect.sync(() => {
    const { admission, runtime } = context;
    runtime.httpServer.on("connection", (socket) => {
      runtime.sockets.add(socket);
      socket.once("close", () => {
        runtime.sockets.delete(socket);
      });
      void admission.run(admission.headers.guard(socket));
    });
    runtime.httpServer.on("upgrade", handleUpgrade(context));
    runtime.httpServer.on("dropRequest", admission.dropPipeline);
    return runtime;
  });
