import assert from "node:assert/strict";
import test from "node:test";

import { nodeUnitProperties, unitArguments } from "./unit.mjs";

void test("the unit delegates its cgroup to the node subgroup and runs env -i with the lab environment, unexpanded", () => {
  const command = ["/n/node", "/b/maia-node.mjs"];
  const arguments_ = unitArguments({
    command,
    directory: "/lab/1",
    environment: { ["HOME"]: "/h", ["TERM"]: undefined, ["X"]: "a $HOME %n" },
    log: "/lab/1/node.log",
    properties: nodeUnitProperties,
    unit: "maia-p.service",
  });
  [
    "--expand-environment=no",
    "--property=Type=exec",
    "--property=Delegate=yes",
    "--property=DelegateSubgroup=node",
    "--property=KillMode=mixed",
    "--property=TimeoutStopSec=60",
    "--property=StandardOutput=append:/lab/1/node.log",
    "--property=StandardError=append:/lab/1/node.log",
  ].forEach((argument) => {
    assert.ok(arguments_.includes(argument), argument);
  });
  assert.deepEqual(arguments_.slice(arguments_.indexOf("--") + 1), [
    "/usr/bin/env",
    "-i",
    "HOME=/h",
    "X=a $HOME %n",
    ...command,
  ]);
});
