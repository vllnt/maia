import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { ConnectorError, makePinnedFetch } from "./connector.js";

type Seen = {
  body: string;
  host?: string;
  path?: string;
};

const servers: Server[] = [];
const noResponse = (): void => {
  // never answers, so the headers never arrive
};
const serve = async (
  status: number,
  seen: Seen[],
  headers: Record<string, string> = {},
): Promise<number> => {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        body: Buffer.concat(chunks).toString(),
        host: request.headers.host,
        path: request.url,
      });
      response.writeHead(status, headers);
      response.end("secret receiver text");
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
};

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      await new Promise<void>((done) => {
        server.close(() => {
          done();
        });
        server.closeAllConnections();
      });
    }),
  );
});

const codeOf = async (promise: Promise<unknown>): Promise<unknown> =>
  await promise.then(
    () => "resolved",
    (error: unknown) =>
      error instanceof Error && "code" in error ? error.code : error,
  );

/** A host whose interfaces carry a public IPv4 and IPv6 address beside loopback. */
const ownInterfaces = () => [
  "127.0.0.1",
  "93.184.216.34",
  "2606:4700:4700::1111",
];

describe("makePinnedFetch", () => {
  it("connects to the validated address while the name stays the Host", async () => {
    const seen: Seen[] = [];
    const port = await serve(204, seen);
    const fetcher = makePinnedFetch({
      allowPrivate: true,
      resolve: () => Effect.succeed(["127.0.0.1"]),
    });
    const response = await fetcher(
      `http://receiver.example:${String(port)}/hook?x=1`,
      {
        body: '{"a":1}',
        headers: { accept: "application/json" },
        method: "POST",
      },
    );
    expect(response.status).toBe(204);
    expect(seen).toEqual([
      {
        body: '{"a":1}',
        host: `receiver.example:${String(port)}`,
        path: "/hook?x=1",
      },
    ]);
  });

  it("discards the response body and follows no redirect", async () => {
    const seen: Seen[] = [];
    const port = await serve(302, seen, {
      location: "http://127.0.0.1:1/other",
    });
    const fetcher = makePinnedFetch({ allowPrivate: true });
    const response = await fetcher(`http://127.0.0.1:${String(port)}/`, {
      method: "POST",
    });
    expect(response.status).toBe(302);
    expect(await response.text()).toBe("");
    expect(seen).toHaveLength(1);
  });

  it("refuses without sending when any answer is refused", async () => {
    const seen: Seen[] = [];
    const port = await serve(200, seen);
    const mixed = makePinnedFetch({
      allowPrivate: false,
      resolve: () => Effect.succeed(["127.0.0.1", "10.0.0.1"]),
    });
    expect(await codeOf(mixed(`http://r.example:${String(port)}/`))).toBe(
      "address_refused",
    );
    const metadata = makePinnedFetch({ allowPrivate: true });
    expect(await codeOf(metadata("https://169.254.169.254/"))).toBe(
      "address_refused",
    );
    expect(seen).toHaveLength(0);
  });

  it("never sends to the Node's loopback for a hook that does not allow private addresses", async () => {
    const seen: Seen[] = [];
    const port = await serve(204, seen);
    const named = makePinnedFetch({
      allowPrivate: false,
      resolve: () => Effect.succeed(["127.0.0.1"]),
    });
    const literal = makePinnedFetch({ allowPrivate: false });
    expect(
      await codeOf(
        named(`http://rebound.example:${String(port)}/`, { method: "POST" }),
      ),
    ).toBe("address_refused");
    expect(
      await codeOf(
        literal(`http://127.0.0.1:${String(port)}/`, { method: "POST" }),
      ),
    ).toBe("address_refused");
    expect(seen).toHaveLength(0);
  });

  it.each([
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://127.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://0.0.0.0/",
    "http://[::]/",
  ])(
    "refuses %s without a lookup for a hook that does not allow private addresses",
    async (url) => {
      const fetcher = makePinnedFetch({
        allowPrivate: false,
        resolve: () => Effect.succeed(["93.184.216.34"]),
      });
      expect(await codeOf(fetcher(url, { method: "POST" }))).toBe(
        "address_refused",
      );
    },
  );

  it("refuses a public address of the Node's own interfaces, as private, unless the hook allows private addresses", async () => {
    const seen: Seen[] = [];
    const port = await serve(204, seen);
    const strict = (answer: string) =>
      makePinnedFetch({
        allowPrivate: false,
        deadlineMilliseconds: 200,
        interfaceAddresses: ownInterfaces,
        resolve: () => Effect.succeed([answer]),
      });
    expect(await codeOf(strict("93.184.216.34")("https://own.example/"))).toBe(
      "address_refused",
    );
    expect(
      await codeOf(strict("2606:4700:4700::1111")("https://own.example/")),
    ).toBe("address_refused");
    const open = makePinnedFetch({
      allowPrivate: true,
      interfaceAddresses: () => ["127.0.0.1"],
    });
    const response = await open(`http://127.0.0.1:${String(port)}/`, {
      method: "POST",
    });
    expect(response.status).toBe(204);
    expect(seen).toHaveLength(1);
  });

  it("refuses plain HTTP to a non-loopback address", async () => {
    const fetcher = makePinnedFetch({
      allowPrivate: false,
      resolve: () => Effect.succeed(["93.184.216.34"]),
    });
    expect(await codeOf(fetcher("http://r.example/"))).toBe(
      "insecure_destination",
    );
  });

  it("refuses URL credentials, other schemes and unresolvable names", async () => {
    const fetcher = makePinnedFetch({
      allowPrivate: false,
      resolve: () => Effect.fail(new ConnectorError({ code: "unresolvable" })),
    });
    expect(await codeOf(fetcher("https://user:pass@r.example/"))).toBe(
      "invalid_url",
    );
    expect(await codeOf(fetcher("ftp://r.example/"))).toBe("invalid_url");
    expect(await codeOf(fetcher("https://r.example/"))).toBe("unresolvable");
  });

  it("reports a refused connection as a network error", async () => {
    const fetcher = makePinnedFetch({ allowPrivate: true });
    expect(await codeOf(fetcher("http://127.0.0.1:1/"))).toBe("network");
  });

  it("times out one overall deadline when the headers never arrive", async () => {
    const server = createServer(noResponse);
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    const fetcher = makePinnedFetch({
      allowPrivate: true,
      deadlineMilliseconds: 150,
    });
    expect(await codeOf(fetcher(`http://127.0.0.1:${String(port)}/`))).toBe(
      "timeout",
    );
  });

  it("includes name resolution in the deadline", async () => {
    const fetcher = makePinnedFetch({
      allowPrivate: false,
      deadlineMilliseconds: 100,
      resolve: () => Effect.never,
    });
    expect(await codeOf(fetcher("https://slow.example/"))).toBe("timeout");
  });

  it("re-validates every attempt, so a rebind to a private address is refused", async () => {
    const answers = [["93.184.216.34"], ["10.0.0.5"]];
    let call = 0;
    const fetcher = makePinnedFetch({
      allowPrivate: false,
      deadlineMilliseconds: 100,
      resolve: () => Effect.succeed(answers[call++] ?? []),
    });
    expect(await codeOf(fetcher("https://rebind.example/"))).not.toBe(
      "address_refused",
    );
    expect(await codeOf(fetcher("https://rebind.example/"))).toBe(
      "address_refused",
    );
  });

  it("completes only after the response socket closes", async () => {
    const seen: Seen[] = [];
    const port = await serve(204, seen);
    const fetcher = makePinnedFetch({ allowPrivate: true });
    const response = await fetcher(`http://127.0.0.1:${String(port)}/`, {
      method: "POST",
    });
    expect(response.status).toBe(204);
    const server = servers.at(-1);
    expect(
      await new Promise<number>((done) =>
        server?.getConnections((_error, count) => {
          done(count);
        }),
      ),
    ).toBe(0);
  });

  it("fails only after the socket closes when the receiver resets it", async () => {
    const server = createServer((request) => {
      request.socket.destroy();
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const fetcher = makePinnedFetch({ allowPrivate: true });
    expect(
      await codeOf(
        fetcher(`http://127.0.0.1:${String(port)}/`, { method: "POST" }),
      ),
    ).toBe("network");
    expect(
      await new Promise<number>((done) =>
        server.getConnections((_error, count) => {
          done(count);
        }),
      ),
    ).toBe(0);
  });
});
