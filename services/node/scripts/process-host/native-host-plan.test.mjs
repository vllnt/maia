import { expect, test } from "vitest";

import { planNativeProcessHosts } from "./native-host-plan.mjs";

const prebuilt = "/staged/maia-process-host-linux-x64";
const prebuiltDarwin = "/staged/maia-process-host-darwin-arm64";

test("builds the local host alone when no prebuilt host is given", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "darwin-arm64",
      prebuiltLinuxProcessHost: undefined,
    }),
  ).toEqual([{ prebuiltPath: undefined, target: "darwin-arm64" }]);
  expect(
    planNativeProcessHosts({
      localTarget: "win32-x64",
      prebuiltLinuxProcessHost: undefined,
    }),
  ).toEqual([{ prebuiltPath: undefined, target: "win32-x64" }]);
});

test("adds the prebuilt linux-x64 host to the local one", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "darwin-arm64",
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([
    { prebuiltPath: undefined, target: "darwin-arm64" },
    { prebuiltPath: prebuilt, target: "linux-x64" },
  ]);
});

test("places the prebuilt host instead of compiling the local one for its target", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "linux-x64",
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([{ prebuiltPath: prebuilt, target: "linux-x64" }]);
});

test("bundles the prebuilt host alone on a machine that compiles none", () => {
  expect(
    planNativeProcessHosts({
      localTarget: undefined,
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([{ prebuiltPath: prebuilt, target: "linux-x64" }]);
});

test("bundles no host when nothing builds and nothing is prebuilt", () => {
  expect(
    planNativeProcessHosts({
      localTarget: undefined,
      prebuiltLinuxProcessHost: undefined,
    }),
  ).toEqual([]);
});

test("sorts by target whatever the machine", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "win32-x64",
      prebuiltLinuxProcessHost: prebuilt,
    }).map(({ target }) => target),
  ).toEqual(["linux-x64", "win32-x64"]);
});

test("places both prebuilt hosts on a linux-x64 machine, sorted by target", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "linux-x64",
      prebuiltDarwinProcessHost: prebuiltDarwin,
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([
    { prebuiltPath: prebuiltDarwin, target: "darwin-arm64" },
    { prebuiltPath: prebuilt, target: "linux-x64" },
  ]);
});

test("ships the linux-x64 host alone when no macOS runner built a darwin-arm64 one", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "linux-x64",
      prebuiltDarwinProcessHost: undefined,
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([{ prebuiltPath: prebuilt, target: "linux-x64" }]);
});

test("places the prebuilt darwin-arm64 host instead of compiling the local one", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "darwin-arm64",
      prebuiltDarwinProcessHost: prebuiltDarwin,
      prebuiltLinuxProcessHost: undefined,
    }),
  ).toEqual([{ prebuiltPath: prebuiltDarwin, target: "darwin-arm64" }]);
});

test("reads an empty path as no prebuilt host", () => {
  expect(
    planNativeProcessHosts({
      localTarget: "linux-x64",
      prebuiltDarwinProcessHost: "",
      prebuiltLinuxProcessHost: prebuilt,
    }),
  ).toEqual([{ prebuiltPath: prebuilt, target: "linux-x64" }]);
  expect(
    planNativeProcessHosts({
      localTarget: "linux-x64",
      prebuiltDarwinProcessHost: "",
      prebuiltLinuxProcessHost: "",
    }),
  ).toEqual([{ prebuiltPath: undefined, target: "linux-x64" }]);
  expect(
    planNativeProcessHosts({
      localTarget: undefined,
      prebuiltDarwinProcessHost: "",
      prebuiltLinuxProcessHost: "",
    }),
  ).toEqual([]);
});
