import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { acquireLocalServerListener } from "./local-server-listener.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => {
      roots.delete(root);
      await rm(root, { force: true, recursive: true });
    }),
  );
});

const waitForClose = (socket: Socket): Promise<void> =>
  socket.destroyed
    ? Promise.resolve()
    : new Promise((resolve) => {
        socket.once("close", () => {
          resolve();
        });
      });

const connectUnix = (address: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    socket.once("connect", () => {
      resolve(socket);
    });
    socket.once("error", reject);
  });

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const waitForCount = async (
  sockets: Set<Socket>,
  count: number,
  remaining = 50,
): Promise<void> => {
  if (sockets.size === count) return;
  if (remaining === 0) {
    expect(sockets.size).toBe(count);
    return;
  }
  await delay(10);
  await waitForCount(sockets, count, remaining - 1);
};

const listenUnix = (
  address: string,
  activeSockets: Set<Socket>,
  onLimit: () => void,
) =>
  Effect.runPromise(
    acquireLocalServerListener({
      activeSockets,
      address,
      maxConnections: 1,
      onAccepted: () => {
        return;
      },
      onLimit,
    }),
  );

const closeServer = (server: { close: (done: () => void) => void }) =>
  new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });

describe("local server listener slot accounting", () => {
  it("releases an accepted slot when the peer closes before the handler finishes", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ipc-"));
    roots.add(root);
    const address = join(root, "node.sock");
    const activeSockets = new Set<Socket>();
    const limits: number[] = [];
    const server = await listenUnix(address, activeSockets, () => {
      limits.push(1);
    });
    try {
      const first = await connectUnix(address);
      await waitForCount(activeSockets, 1);
      first.destroy();
      await waitForClose(first);
      await waitForCount(activeSockets, 0);
      const second = await connectUnix(address);
      await waitForCount(activeSockets, 1);
      expect(limits).toEqual([]);
      second.destroy();
      await waitForClose(second);
    } finally {
      await closeServer(server);
    }
  });

  it("forgets destroyed sockets before applying the connection limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ipc-"));
    roots.add(root);
    const address = join(root, "node.sock");
    const ghost = new Socket();
    ghost.destroy();
    const activeSockets = new Set<Socket>([ghost]);
    const limits: number[] = [];
    const server = await listenUnix(address, activeSockets, () => {
      limits.push(1);
    });
    try {
      const first = await connectUnix(address);
      await waitForCount(activeSockets, 1);
      expect(limits).toEqual([]);
      expect(activeSockets.has(ghost)).toBe(false);
      first.destroy();
      await waitForClose(first);
    } finally {
      await closeServer(server);
    }
  });

  it("rejects extras in the accept handler instead of letting Node drop them", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ipc-"));
    roots.add(root);
    const address = join(root, "node.sock");
    const activeSockets = new Set<Socket>();
    const limits: number[] = [];
    const server = await listenUnix(address, activeSockets, () => {
      limits.push(1);
    });
    try {
      expect(
        server.maxConnections === undefined || server.maxConnections > 1,
      ).toBe(true);
      const first = await connectUnix(address);
      await waitForCount(activeSockets, 1);
      const extra = await connectUnix(address);
      await waitForClose(extra);
      expect(limits).toEqual([1]);
      expect(activeSockets.size).toBe(1);
      first.destroy();
      await waitForClose(first);
    } finally {
      await closeServer(server);
    }
  });
});
