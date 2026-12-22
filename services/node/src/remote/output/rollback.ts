import { Effect } from "effect";

import {
  rollbackRemoteNode,
  type RollbackReport,
  uninstallRemoteNode,
} from "../install/index.js";

import { readySummary } from "./install.js";
import {
  EXIT_OK,
  type RemoteTarget,
  type ReplyEffect,
  seconds,
} from "./reply.js";

/** The sentence for a manual rollback: the release switch, and that the database stays as found. */
export const rollbackSentence = (
  host: string,
  report: Pick<RollbackReport, "from" | "readyMs" | "to"> & {
    readonly pid: number;
  },
): string =>
  `Rolled ${host} back from ${report.from} to ${report.to}; pid ${String(report.pid)} ready in ${seconds(report.readyMs)}. The database was not restored.\n`;

export const rollbackReply = (command: RemoteTarget): ReplyEffect =>
  rollbackRemoteNode(command).pipe(
    Effect.map((report) => ({
      code: EXIT_OK,
      human: rollbackSentence(command.host, {
        ...report,
        pid: report.ready.hello.status.pid,
      }),
      result: {
        command: "remote.rollback",
        from: report.from,
        host: command.host,
        ready: readySummary(report.ready),
        readyMs: report.readyMs,
        to: report.to,
      },
    })),
  );

const remainingLine = (remaining: readonly string[]): string =>
  remaining.length === 0
    ? "  Nothing Maia installed remains."
    : `  Kept (not installed by Maia, or state kept without --purge): ${remaining.join(", ")}`;

export const uninstallReply = (
  command: RemoteTarget & { readonly purge: boolean },
): ReplyEffect =>
  uninstallRemoteNode(command).pipe(
    Effect.map((report) => ({
      code: EXIT_OK,
      human: [
        `Removed the Maia install from ${command.host}:${command.rootText}:`,
        ...report.removed.map((path) => `  - ${path}`),
        remainingLine(report.remaining),
        "",
      ].join("\n"),
      result: { command: "remote.uninstall", host: command.host, ...report },
    })),
  );
