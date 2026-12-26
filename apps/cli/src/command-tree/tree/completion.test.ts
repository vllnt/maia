import assert from "node:assert/strict";
import test from "node:test";

import { completionScript, isCompletionShell } from "./completion.js";
import { commandTree, treeNodes } from "./tree.js";

void test("completes every group's commands in bash, zsh and fish from the tree", () => {
  const groups = [commandTree(), ...treeNodes()].filter(
    (node) => node.children.length > 0,
  );
  const bash = completionScript("bash");
  const zsh = completionScript("zsh");
  const fish = completionScript("fish");
  assert.match(bash, /^_maia\(\) \{/u);
  assert.match(bash, /\ncomplete -F _maia maia\n$/u);
  assert.ok(zsh.startsWith("autoload -U +X bashcompinit && bashcompinit\n"));
  assert.ok(zsh.endsWith(bash));
  assert.deepEqual(
    groups.flatMap((node) => {
      const path = node.path.join(" ");
      const words = node.children.map((child) => child.name).join(" ");
      return [
        ...(bash.includes(`    "${path}") words="${words}" ;;\n`)
          ? []
          : [`bash ${path}`]),
        ...(fish.includes(
          `complete -c maia -f -n 'test "(__maia_path)" = "${path}"' -a '${words}'\n`,
        )
          ? []
          : [`fish ${path}`]),
      ];
    }),
    [],
  );
  assert.ok(
    bash.includes(`"session approval") words="list show approve deny answer"`),
  );
  assert.equal(isCompletionShell("zsh"), true);
  assert.equal(isCompletionShell("powershell"), false);
  assert.equal((bash + zsh + fish).includes(""), false);
});
