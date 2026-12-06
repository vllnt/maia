import type {
  Connection as ConnectionRecord,
  ConnectionExecutor,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { CliLogin, CliSignInAsk } from "../../preview-shell/cli-sign-in";
import { vendorOf } from "../cli-change";

const NO_CODE: WriteFailure = {
  text: "The Node started no device-code sign-in. Sign in at a terminal on the Node's machine with 'maia login'.",
};

/** A new Maia-managed account (`connection.create`): its own folder, so the person's own CLI login stays untouched. */
const createAccount = (executor: ConnectionExecutor, name: string) =>
  writeNode((client, call) =>
    client.createConnection(
      {
        commandId: call.commandId,
        configRootKind: "maia-managed",
        executor,
        name,
      },
      call.options,
    ),
  );

/** The vendor's device-code sign-in in the account's folder (`connection.login.start`), at the revision the create gave. */
const startDeviceCode = (
  connection: Pick<ConnectionRecord, "connectionId" | "revision">,
) =>
  writeNode((client, call) =>
    client.startConnectionLogin(
      {
        commandId: call.commandId,
        connectionId: connection.connectionId,
        expectedRevision: connection.revision,
        flow: "device-code",
      },
      call.options,
    ),
  );

/**
 * Signs a new account in, as `maia login codex --device-code` does: the Node
 * creates a Maia-managed account, then starts the vendor's device-code
 * sign-in in its folder (`connection.login.start`). The page gets the code
 * and the address to open; the vendor finishes the sign-in and the Node
 * never hands the page a credential.
 */
export const startCliSignIn = ({
  executorId,
  name,
}: CliSignInAsk): Effect.Effect<CliLogin, WriteFailure, Connection> =>
  vendorOf(executorId).pipe(
    Effect.flatMap((executor) => createAccount(executor, name)),
    Effect.flatMap(({ connection }) => startDeviceCode(connection)),
    Effect.flatMap(({ connection, login, receipt }) =>
      login.userCode === undefined || login.verificationUrl === undefined
        ? Effect.fail(NO_CODE)
        : Effect.succeed({
            account: connection.name,
            expiresAt: login.expiresAt,
            receiptId: receipt.receiptId,
            userCode: login.userCode,
            verificationUrl: login.verificationUrl,
          }),
    ),
  );
