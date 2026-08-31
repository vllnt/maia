import { createServer, type Server, type Socket } from "node:net";

import { Effect } from "effect";

import { asNodeRuntimeError, type NodeRuntimeError } from "./errors.js";

export type LocalServerListenerInput = {
  readonly activeSockets: Set<Socket>;
  readonly address: string;
  readonly maxConnections: number;
  readonly onAccepted: (socket: Socket) => void;
  readonly onLimit: () => void;
};

const bindFailure = (error: Error) =>
  Effect.fail(
    asNodeRuntimeError(
      error,
      "transport_failed",
      "Could not bind the Maia local IPC server.",
    ),
  );

const bindServer = (input: LocalServerListenerInput, server: Server) =>
  Effect.callback<Server, NodeRuntimeError>((resume) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      resume(bindFailure(error));
    };
    const onListening = (): void => {
      server.off("error", onError);
      resume(Effect.succeed(server));
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(input.address);
    return Effect.sync(() => {
      server.off("error", onError);
      server.off("listening", onListening);
      if (server.listening) server.close();
    });
  });

const releaseAcceptedSocket = (
  activeSockets: Set<Socket>,
  socket: Socket,
): void => {
  activeSockets.delete(socket);
};

const pruneDestroyedSockets = (activeSockets: Set<Socket>): void => {
  [...activeSockets]
    .filter((socket) => socket.destroyed)
    .forEach((socket) => {
      activeSockets.delete(socket);
    });
};

const acceptSocket = (
  input: LocalServerListenerInput,
  socket: Socket,
): void => {
  pruneDestroyedSockets(input.activeSockets);
  if (input.activeSockets.size >= input.maxConnections) {
    socket.destroy();
    input.onLimit();
    return;
  }
  input.activeSockets.add(socket);
  socket.once("close", () => {
    releaseAcceptedSocket(input.activeSockets, socket);
  });
  input.onAccepted(socket);
};

export const acquireLocalServerListener = (input: LocalServerListenerInput) =>
  Effect.sync(() => {
    const server = createServer((socket) => {
      acceptSocket(input, socket);
    });
    server.on("drop", input.onLimit);
    return server;
  }).pipe(Effect.flatMap((server) => bindServer(input, server)));
