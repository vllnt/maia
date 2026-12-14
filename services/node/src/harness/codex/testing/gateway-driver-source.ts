/**
 * Emulates Codex on a custom model_provider: it reads the -c overrides and
 * sends each turn to base_url/responses with the key from env_key, and
 * logs that key as a digest alone.
 */
export const GATEWAY_DRIVER_SOURCE = `
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
const [log, ...argv] = process.argv.slice(2);
const tomlString = (value) => /^"[^"]*"$/.test(value) ? JSON.parse(value) : value;
const overrides = Object.fromEntries(argv.flatMap((value, index) => argv[index - 1] === "-c" ? [[value.slice(0, value.indexOf("=")), tomlString(value.slice(value.indexOf("=") + 1))]] : []));
const provider = "model_providers." + overrides.model_provider;
const { __CF_USER_TEXT_ENCODING: _darwin, ...env } = process.env;
writeFileSync(log + ".launch", JSON.stringify({ argv, env: { ...env, MAIA_GATEWAY_API_KEY: env.MAIA_GATEWAY_API_KEY === undefined ? undefined : "sha256:" + createHash("sha256").update(env.MAIA_GATEWAY_API_KEY).digest("hex") } }));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    appendFileSync(log, line + "\\n");
    if (message.method === "initialize") {
      send({ id: message.id, result: { codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.153.4 (test)" } });
    } else if (message.method === "account/read") {
      send({ id: message.id, result: { account: null, requiresOpenaiAuth: overrides.model_provider === undefined } });
    } else if (message.method === "config/read") {
      send({ id: message.id, result: { config: {}, origins: {} } });
    } else if (message.method === "thread/start") {
      send({ id: message.id, result: { sandbox: { type: "readOnly" }, thread: { id: "thread_gw" } } });
    } else if (message.method === "turn/start") {
      send({ id: message.id, result: { turn: { id: "turn_gw", status: "inProgress" } } });
      void fetch(overrides[provider + ".base_url"] + "/responses", {
        body: JSON.stringify({ input: message.params.input, model: overrides.model }),
        headers: { authorization: "Bearer " + process.env[overrides[provider + ".env_key"]], "content-type": "application/json" },
        method: "POST",
      }).then(() => {
        send({ method: "item/completed", params: { item: { id: "item_1", text: "from gateway", type: "agentMessage" } } });
        send({ method: "turn/completed", params: { threadId: "thread_gw", turn: { id: "turn_gw", status: "completed" } } });
      });
    }
  }
});
`;
