import { createServer, type IncomingMessage, type Server } from "node:http";

/** One request the fake gateway received, with the headers that carry a key. */
export type RecordedGatewayRequest = {
  readonly authorization?: string;
  readonly body: string;
  readonly method: string;
  readonly path: string;
  readonly xApiKey?: string;
};

export type FakeGateway = {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
  readonly requests: readonly RecordedGatewayRequest[];
};

type Reply = {
  readonly body: string;
  /** A `Location` header, for a redirect. */
  readonly location?: string;
  readonly status: number;
};

/** `/v1/models` answers; the rest answer like a model that says "gateway". */
export type FakeGatewayOptions = {
  readonly models?: Reply;
};

const json = (status: number, value: unknown): Reply => ({
  body: JSON.stringify(value),
  status,
});

const anthropicMessage = json(200, {
  content: [{ text: "gateway", type: "text" }],
  id: "msg_gateway",
  model: "gateway-model",
  role: "assistant",
  type: "message",
});
const openAiResponse = json(200, {
  id: "resp_gateway",
  output: [
    {
      content: [{ text: "gateway", type: "output_text" }],
      role: "assistant",
      type: "message",
    },
  ],
  status: "completed",
});

const replyFor = (
  options: FakeGatewayOptions,
  method: string,
  path: string,
): Reply => {
  if (method === "GET" && path === "/v1/models")
    return options.models ?? json(200, { data: [], object: "list" });
  if (method === "POST" && path === "/v1/messages") return anthropicMessage;
  if (method === "POST" && path === "/v1/responses") return openAiResponse;
  return json(404, { error: "not found" });
};

const header = (request: IncomingMessage, name: string) => {
  const value = request.headers[name];
  return typeof value === "string" ? { value } : undefined;
};

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });

const record = (
  request: IncomingMessage,
  body: string,
): RecordedGatewayRequest => {
  const authorization = header(request, "authorization");
  const xApiKey = header(request, "x-api-key");
  return {
    ...(authorization === undefined
      ? {}
      : { authorization: authorization.value }),
    body,
    method: request.method ?? "",
    path: request.url ?? "",
    ...(xApiKey === undefined ? {} : { xApiKey: xApiKey.value }),
  };
};

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("The fake gateway has no TCP address.");
  return address.port;
};

/**
 * A real loopback HTTP server that speaks enough of `/v1/models`,
 * Anthropic `/v1/messages` and OpenAI `/v1/responses` to record each request.
 */
export const startFakeGateway = async (
  options: FakeGatewayOptions = {},
): Promise<FakeGateway> => {
  const requests: RecordedGatewayRequest[] = [];
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const recorded = record(request, body);
      requests.push(recorded);
      const reply = replyFor(options, recorded.method, recorded.path);
      response.writeHead(reply.status, {
        ["content-type"]: "application/json",
        ...(reply.location === undefined ? {} : { location: reply.location }),
      });
      response.end(reply.body);
    });
  });
  const port = await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
    requests,
  };
};
