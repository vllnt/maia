/**
 * Options renamed to give each concept one name (the grammar lint, CLI-1a),
 * by the command that took them. A command reads the old spelling as the new
 * one for one canary, then its entry goes. A usage lists the current spelling,
 * so the lint finds no second one.
 */
const DEPRECATED_OPTIONS: ReadonlyMap<
  string,
  ReadonlyMap<string, string>
> = new Map([
  ["connection create", new Map([["--executor", "--harness"]])],
  ["node snapshot restore", new Map([["--preview", "--dry-run"]])],
  [
    "session create",
    new Map([
      ["--executor", "--harness"],
      ["--message", "--text"],
    ]),
  ],
  ["session switch", new Map([["--executor", "--harness"]])],
]);

/**
 * The command's tokens with each deprecated option spelled as its current one,
 * `--executor=codex-cli` as well as `--executor`. Tokens after `--` are text.
 */
export const currentOptionSpellings = (
  path: readonly string[],
  tokens: readonly string[],
): readonly string[] => {
  const renamed = DEPRECATED_OPTIONS.get(path.join(" "));
  if (renamed === undefined) return tokens;
  const separator = tokens.indexOf("--");
  const options = separator === -1 ? tokens : tokens.slice(0, separator);
  return [
    ...options.map((token) => {
      const name = token.split("=", 1)[0] ?? token;
      const current = renamed.get(name);
      return current === undefined
        ? token
        : `${current}${token.slice(name.length)}`;
    }),
    ...tokens.slice(options.length),
  ];
};
