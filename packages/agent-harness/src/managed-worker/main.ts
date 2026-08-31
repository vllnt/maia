#!/usr/bin/env node

import { createInterface } from "node:readline";

import {
  encodeManagedPiWorkerEvent,
  ManagedPiWorkerProtocolError,
  parseManagedPiWorkerCommand,
} from "./protocol.js";
import { ManagedPiWorker } from "./worker.js";

const write = async (text: string): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(text, (error) => {
      if (error === null || error === undefined) resolve();
      else reject(error);
    });
  });
};

const worker = new ManagedPiWorker((event) =>
  write(encodeManagedPiWorkerEvent(event)),
);
const input = createInterface({ crlfDelay: Infinity, input: process.stdin });
const pending = new Set<Promise<void>>();
let closing = false;

const dispatch = (line: string): void => {
  try {
    const command = parseManagedPiWorkerCommand(line);
    const operation = worker
      .handle(command)
      .catch(() => {
        process.exitCode = 1;
      })
      .finally(() => pending.delete(operation));
    pending.add(operation);
  } catch (error) {
    const message =
      error instanceof ManagedPiWorkerProtocolError
        ? error.message
        : "The worker command is invalid.";
    void write(
      encodeManagedPiWorkerEvent({
        code: "invalid_request",
        fatal: false,
        message,
        type: "error",
      }),
    ).catch(() => {
      process.exitCode = 1;
    });
  }
};

const close = async (): Promise<void> => {
  if (closing) return;
  closing = true;
  input.close();
  await worker.close();
  await Promise.allSettled(pending);
};

input.on("line", dispatch);
input.on("close", () => {
  void close();
});
(["SIGINT", "SIGTERM"] as const).forEach((signal) => {
  process.once(signal, () => {
    void close().finally(() => {
      process.exitCode = 128 + (signal === "SIGINT" ? 2 : 15);
    });
  });
});
