import { dirname } from "node:path";

import { FAKE_PNPM_VERSION, PACKAGES } from "./assets.js";

export type PnpmBehavior =
  | "fail"
  | "hard-link-helper"
  | "hard-link-linux-helper"
  | "link-main-outside"
  | "link-outside"
  | "no-main-bundle"
  | "ok"
  | "pnpm-12"
  | "pnpm-12-offline";

/**
 * What `pnpm --version` prints. pnpm 12, as installed or through Corepack,
 * runs the exact pnpm the project's `packageManager` names and its own
 * version without one; offline, it cannot fetch the pinned pnpm and fails
 * as real pnpm 12 does. The other behaviors are the release's pnpm.
 */
const versionScript = (behavior: PnpmBehavior): string => {
  const pinned = `pinned=$(sed -n 's/.*"packageManager":"pnpm@\\([0-9.]*\\)".*/\\1/p' package.json)`;
  if (behavior === "pnpm-12")
    return `[ "$*" = "--version" ] && { ${pinned}; echo "\${pinned:-12.26.0}"; exit 0; }`;
  if (behavior === "pnpm-12-offline")
    return `[ "$*" = "--version" ] && { ${pinned}; [ -n "$pinned" ] && { echo "Failed to resolve pnpm@$pinned in package mirror" >&2; exit 1; }; echo 12.26.0; exit 0; }`;
  return `[ "$*" = "--version" ] && { echo '${FAKE_PNPM_VERSION}'; exit 0; }`;
};

export const fakePnpmScript = (input: {
  readonly behavior: PnpmBehavior;
  readonly bundle: string;
  readonly log: string;
}) => `#!/bin/sh
{ printf 'args:'; printf ' %s' "$@"; printf '\\n'; printf 'cwd:%s\\n' "$PWD"; env | sort | sed 's/^/env:/'; } >> '${input.log}'
${versionScript(input.behavior)}
case "$*" in "install --frozen-lockfile --ignore-scripts"*) ;; *) exit 2 ;; esac
[ '${input.behavior}' = fail ] && { echo "ERR_PNPM_LOCKFILE_CONFIG_MISMATCH" >&2; exit 1; }
version=$(sed -n 's/^lock for \\(.*\\)$/\\1/p' pnpm-lock.yaml | head -1)
for name in ${PACKAGES.join(" ")}; do
  mkdir -p "node_modules/@maiaos/$name/dist/bin"
  printf '{"version":"%s"}\\n' "$version" > "node_modules/@maiaos/$name/package.json"
done
printf 'import "./maia-node-main.mjs";\\n' > node_modules/@maiaos/node/dist/bin/maia-node.mjs
[ '${input.behavior}' = no-main-bundle ] || cp '${input.bundle}' node_modules/@maiaos/node/dist/bin/maia-node-main.mjs
cp '${input.bundle}' node_modules/@maiaos/cli/dist/bin/maia.mjs
helper=node_modules/@maiaos/node/dist/bin/maia-process-host-darwin-arm64
linux_helper=node_modules/@maiaos/node/dist/bin/maia-process-host-linux-x64
printf 'helper' > "$helper"
printf 'helper' > "$linux_helper"
[ '${input.behavior}' = hard-link-helper ] && ln "$helper" "$helper.link"
[ '${input.behavior}' = hard-link-linux-helper ] && ln "$linux_helper" "$linux_helper.link"
outside='${dirname(input.log)}/outside'
[ '${input.behavior}' = link-main-outside ] && mkdir -p "$outside" && mv node_modules/@maiaos/node/dist/bin/maia-node-main.mjs "$outside/main.mjs" && ln -s "$outside/main.mjs" node_modules/@maiaos/node/dist/bin/maia-node-main.mjs
[ '${input.behavior}' = link-outside ] && mkdir -p "$outside" && mv node_modules/@maiaos/node "$outside/node" && ln -s "$outside/node" node_modules/@maiaos/node
exit 0
`;
