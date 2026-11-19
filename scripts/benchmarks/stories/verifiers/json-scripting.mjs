import { expect, run, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  [
    ["version"],
    ["status"],
    ["project", "list"],
    ["session", "list", "--all"],
    ["connection", "list"],
    ["receipt", "list"],
  ].forEach((arguments_) => {
    const { body, status } = run(arguments_);
    const json =
      status === 0 &&
      body?.ok === true &&
      typeof body.result?.command === "string";
    expect(json, `maia ${arguments_.join(" ")} gives no JSON result`);
  });
});
