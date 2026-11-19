import { expect, run, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  [
    { arguments_: ["frobnicate"], code: 64 },
    { arguments_: ["session", "show"], code: 64 },
    { arguments_: ["session", "show", "session_unknown"], code: 66 },
  ].forEach(({ arguments_, code }) => {
    const { body, status } = run(arguments_);
    const clear =
      body?.ok === false &&
      typeof body.error?.code === "string" &&
      typeof body.error.message === "string";
    expect(
      status === code && clear,
      `maia ${arguments_.join(" ")} is not a clear exit ${String(code)}`,
    );
  });
});
