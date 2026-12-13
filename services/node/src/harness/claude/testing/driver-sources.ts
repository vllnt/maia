/** Stand-ins for the claude binary that the Session tests write to disk and run. */

// A stand-in for the claude binary: echoes each stdin line and records its launch.
export const DRIVER_SOURCE = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log] = process.argv.slice(2);
writeFileSync(log, JSON.stringify({ argv: process.argv.slice(3), cwd: process.cwd(), env: process.env }));
createInterface({ input: process.stdin }).on("line", (line) => {
  process.stdout.write(JSON.stringify({ echo: line }) + "\\n");
});
`;

// A stand-in that, like Claude Code, sends each turn to ANTHROPIC_BASE_URL; it logs its bearer token as a digest alone.
export const GATEWAY_DRIVER_SOURCE = `
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log] = process.argv.slice(2);
const { __CF_USER_TEXT_ENCODING: _darwin, ...env } = process.env;
writeFileSync(log, JSON.stringify({ argv: process.argv.slice(3), env: { ...env, ANTHROPIC_AUTH_TOKEN: env.ANTHROPIC_AUTH_TOKEN === undefined ? undefined : "sha256:" + createHash("sha256").update(env.ANTHROPIC_AUTH_TOKEN).digest("hex") } }));
createInterface({ input: process.stdin }).on("line", async (line) => {
  await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
    body: JSON.stringify({ messages: [{ content: line, role: "user" }], model: process.env.ANTHROPIC_MODEL }),
    headers: { authorization: "Bearer " + process.env.ANTHROPIC_AUTH_TOKEN, "content-type": "application/json" },
    method: "POST",
  });
  process.stdout.write(JSON.stringify({ echo: line }) + "\\n");
});
`;

// Claude Code 2.1.302's own refusal on a Linux host without its sandbox tools.
export const SANDBOX_DRIVER_SOURCE = `
process.stderr.write("Error: sandbox required but unavailable: sandbox is enabled but dependencies are missing: bubblewrap (bwrap) not installed, socat not installed · install missing tools (e.g. apt install bubblewrap socat) or see https://code.claude.com/docs/en/sandboxing\\n  sandbox.failIfUnavailable is set — refusing to start without a working sandbox.\\n");
process.exitCode = 1;
`;

// A start failure Maia does not recognise, whose text echoes a key.
export const UNRECOGNISED_DRIVER_SOURCE = `
process.stderr.write("Error: invalid x-api-key sk-ant-api03-never-repeat-me\\n");
process.exitCode = 3;
`;
