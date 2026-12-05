import { createHash } from "node:crypto";

import { resolveLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { describe, expect, it } from "vitest";

import { layoutOf } from "../release/index.js";

import {
  isRenderable,
  labelFor,
  MANAGED_COMMENT,
  pinnedPathOf,
  renderDefinition,
  type ServicePins,
  userService,
} from "./definition.js";

const TEMPORARY = "/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T";
const PINNED_PATH =
  "/Users/ada/.maia/bin:/opt/tools/bin:/Users/ada/.maia/runtime/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

const pins = (overrides: Partial<ServicePins> = {}): ServicePins => ({
  pathDirectories: ["/opt/tools/bin", "/Users/ada/.maia/runtime/bin"],
  temporaryDirectory: TEMPORARY,
  ...overrides,
});

const service = (overrides: Partial<Parameters<typeof userService>[0]> = {}) =>
  userService({
    layout: layoutOf("/Users/ada/.maia"),
    pins: pins(),
    profile: "work",
    userHome: "/Users/ada",
    ...overrides,
  });

/** The environment a rendered definition gives the Node, read back from its text. */
const environmentOf = (definition: string): Map<string, string> => {
  const [, entries = ""] =
    /<key>EnvironmentVariables<\/key>\n {2}<dict>\n([\s\S]*?) {2}<\/dict>/u.exec(
      definition,
    ) ?? [];
  return new Map(
    [
      ...entries.matchAll(
        /<key>([^<]*)<\/key>\n {4}<string>([^<]*)<\/string>/gu,
      ),
    ].map(([, name = "", value = ""]) => [name, value]),
  );
};

/** Where a Node of this user and profile publishes its descriptor, given the temporary directory it reads. */
const descriptorPathOf = (temporaryDirectory: string, profile: string) =>
  resolveLocalNodeProfileLocation({
    effectiveUserIdentity: "501",
    platform: "darwin",
    profile,
    systemTemporaryDirectory: temporaryDirectory,
  }).connectionDescriptorPath;

const EXPECTED = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by Maia (maia.user-service/v1) -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.maia.node.work</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string>
    <string>-u</string>
    <string>NODE_OPTIONS</string>
    <string>-u</string>
    <string>NODE_PATH</string>
    <string>-u</string>
    <string>NODE_EXTRA_CA_CERTS</string>
    <string>/Users/ada/.maia/bin/maia-node</string>
    <string>--desktop</string>
    <string>--profile</string>
    <string>work</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/Users/ada/.maia/bin:/opt/tools/bin:/Users/ada/.maia/runtime/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>TMPDIR</key>
    <string>/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T</string>
    <key>MAIA_HOME</key>
    <string>/Users/ada/.maia</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>/Users/ada/.maia</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ExitTimeOut</key>
  <integer>30</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>SoftResourceLimits</key>
  <dict>
    <key>Core</key>
    <integer>0</integer>
  </dict>
  <key>HardResourceLimits</key>
  <dict>
    <key>Core</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>/Users/ada/Library/Logs/Maia/node-work.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/ada/Library/Logs/Maia/node-work.log</string>
</dict>
</plist>
`;

/** Every value the definition holds, without the markup and the document type line. */
const valuesOf = (definition: string): readonly string[] =>
  [...definition.matchAll(/<string>([^<]*)<\/string>/gu)].map(
    ([, value]) => value ?? "",
  );

describe("the per-user service definition", () => {
  it("renders the exact text for one profile", () => {
    expect(renderDefinition(service())).toBe(EXPECTED);
  });

  it("lives under the user's home, never in a system-wide folder", () => {
    const { logPath, unitName, unitPath } = service();
    expect(unitName).toBe(labelFor("work"));
    expect(unitPath).toBe(
      "/Users/ada/Library/LaunchAgents/dev.maia.node.work.plist",
    );
    expect(logPath.startsWith("/Users/ada/Library/Logs/")).toBe(true);
    expect(renderDefinition(service())).not.toMatch(
      /UserName|GroupName|\/Library\/LaunchDaemons|\/System\//u,
    );
  });

  it("runs the home's launcher, so it names no release and no interpreter", () => {
    const definition = renderDefinition(service());
    expect(definition).toContain(
      "<string>/Users/ada/.maia/bin/maia-node</string>",
    );
    expect(definition).not.toMatch(/versions\/|canary|nightly|\.mjs/u);
  });

  it("names no address, port or listener: the Node binds what it binds without it", () => {
    const values = valuesOf(renderDefinition(service()));
    const options = values.filter((value) => value.startsWith("-"));
    expect(options).toEqual(["-u", "-u", "-u", "--desktop", "--profile"]);
    values.forEach((value) => {
      expect(value).not.toMatch(/\d{1,3}(?:\.\d{1,3}){3}/u);
      expect(value).not.toMatch(/\[?[0-9a-f]*:[0-9a-f]*:[0-9a-f:]*\]?/iu);
      expect(value).not.toMatch(/localhost|host|listen|bind|port|reach/iu);
    });
    expect(renderDefinition(service())).not.toMatch(
      /Sockets|inetdCompatibility|SockNodeName|SockServiceName/u,
    );
  });

  it("holds three environment entries, a PATH of pinned directories, the temporary directory and the Maia home, no secret, and drops the injected runtime variables", () => {
    const definition = renderDefinition(service());
    expect([...environmentOf(definition)]).toEqual([
      ["PATH", PINNED_PATH],
      ["TMPDIR", TEMPORARY],
      ["MAIA_HOME", "/Users/ada/.maia"],
    ]);
    expect(pinnedPathOf(definition)).toBe(PINNED_PATH);
    expect(pinnedPathOf("<plist/>\n")).toBeUndefined();
    expect(definition).not.toMatch(/TOKEN|SECRET|PASSWORD|KEY=/u);
    expect(definition.match(/MAIA_[A-Z_]+/gu)).toEqual(["MAIA_HOME"]);
    ["NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS"].forEach((name) => {
      expect(definition).toContain(
        `<string>-u</string>\n    <string>${name}</string>`,
      );
    });
  });

  it("pins the Maia home it runs, so a Nightly home's Node never reads ~/.maia", () => {
    const nightly = renderDefinition(
      service({
        layout: layoutOf("/Users/ada/.maia-nightly"),
        profile: "nightly",
      }),
    );
    expect(environmentOf(nightly).get("MAIA_HOME")).toBe(
      "/Users/ada/.maia-nightly",
    );
    expect(nightly).toContain(
      "<string>/Users/ada/.maia-nightly/bin/maia-node</string>",
    );
  });

  it("lists each PATH directory once, the home's bin first, the pinned ones in their order and the system directories last", () => {
    const pinned = pins({
      pathDirectories: ["/usr/bin", "/opt/tools/bin", "/opt/tools/bin"],
    });
    expect(pinnedPathOf(renderDefinition(service({ pins: pinned })))).toBe(
      "/Users/ada/.maia/bin:/usr/bin:/opt/tools/bin:/usr/local/bin:/bin:/usr/sbin:/sbin",
    );
  });

  it.each(["default", "work"])(
    "gives the Node of profile %s the descriptor path of one started by hand",
    (profile) => {
      const definition = renderDefinition(service({ profile }));
      const served = descriptorPathOf(
        environmentOf(definition).get("TMPDIR") ?? "",
        profile,
      );
      const hash = createHash("sha256")
        .update(`501:${profile}`)
        .digest()
        .subarray(0, 8)
        .toString("hex");
      expect(definition).toContain(
        `<string>--desktop</string>\n    <string>--profile</string>\n    <string>${profile}</string>`,
      );
      expect(served).toBe(descriptorPathOf(TEMPORARY, profile));
      expect(served).toBe(`${TEMPORARY}/maia-501/${hash}/connection.json`);
    },
  );

  it("would publish the descriptor elsewhere without the pinned temporary directory", () => {
    expect(descriptorPathOf("/tmp", "work")).not.toBe(
      descriptorPathOf(TEMPORARY, "work"),
    );
  });

  it("carries the comment that marks a file Maia wrote", () => {
    expect(renderDefinition(service()).split("\n")[2]).toBe(MANAGED_COMMENT);
  });

  it.each([
    ["a home with a space", { userHome: "/Users/ada lovelace" }],
    ["a Maia home with markup", { layout: layoutOf("/Users/ada/<maia>") }],
    [
      "a temporary directory with a quote",
      { pins: pins({ temporaryDirectory: '/t/"x"' }) },
    ],
    [
      "a relative temporary directory",
      { pins: pins({ temporaryDirectory: "var/tmp" }) },
    ],
    [
      "a temporary directory that climbs",
      { pins: pins({ temporaryDirectory: "/var/../t" }) },
    ],
    [
      "a pinned directory with a quote",
      { pins: pins({ pathDirectories: ['/opt/"x"/bin'] }) },
    ],
    [
      "a relative pinned directory",
      { pins: pins({ pathDirectories: ["tools/bin"] }) },
    ],
    [
      "a pinned directory that climbs",
      { pins: pins({ pathDirectories: ["/opt/../bin"] }) },
    ],
    ["a service without pins", { pins: undefined }],
    ["a profile that is not a profile name", { profile: "a b" }],
    ["a profile with markup", { profile: "</string>" }],
  ])("refuses %s instead of escaping it", (_name, overrides) => {
    const unsafe = service(overrides);
    expect(isRenderable(unsafe)).toBe(false);
    expect(() => renderDefinition(unsafe)).toThrow(TypeError);
  });

  it.each<readonly [string, readonly (readonly [string, string])[]]>([
    ["a third entry", [...service().environment, ["NODE_OPTIONS", "/x"]]],
    [
      "an entry of another name",
      [
        ["PATH", "/bin"],
        ["MAIA_TOKEN", "/x"],
      ],
    ],
    ["the temporary directory alone", [["TMPDIR", TEMPORARY]]],
    ["the entries the other way round", service().environment.toReversed()],
    ["no Maia home", service().environment.slice(0, 2)],
    [
      "a relative Maia home",
      [...service().environment.slice(0, 2), ["MAIA_HOME", ".maia"]],
    ],
  ])("refuses an environment of %s", (_name, environment) => {
    expect(isRenderable({ ...service(), environment })).toBe(false);
  });
});
