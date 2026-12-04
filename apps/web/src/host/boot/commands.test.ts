import { describe, expect, it } from "vitest";

import { NO_CAPABILITIES } from "./capabilities";
import { bootActionOf } from "./commands";

const commandsOf = (action: ReturnType<typeof bootActionOf>) => ({
  fold: action.fold?.steps.map(({ command }) => command),
  steps: action.steps.map(({ command }) => command),
});

describe("the boot screen's action for a Node that does not run", () => {
  it("checks the service when the shell reports it installed", () => {
    const action = bootActionOf(
      {
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: true,
        pairing: false,
      },
      "work",
    );
    expect(action.kind).toBe("installed");
    expect(action.lead).toBe("The Node service is installed but not running.");
    expect(commandsOf(action)).toEqual({
      fold: undefined,
      steps: ["maia-node service show --profile work"],
    });
  });

  it("gives the service steps when the shell can run the service", () => {
    const action = bootActionOf(
      {
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: false,
        pairing: false,
      },
      "work",
    );
    expect(action.kind).toBe("service");
    expect(action.lead).toBe(
      "Install the Maia Node program first: maia-node release install, then maia-node release use.",
    );
    expect(commandsOf(action)).toEqual({
      fold: [
        "maia-node service show --profile work",
        "maia-node service remove --profile work --yes",
      ],
      steps: [
        "maia-node service install --profile work",
        "maia-node service install --profile work --yes",
      ],
    });
  });

  it("gives the terminal line when the shell reported neither", () => {
    const action = bootActionOf(NO_CAPABILITIES, "work");
    expect(action.kind).toBe("terminal");
    expect(commandsOf(action)).toEqual({
      fold: undefined,
      steps: ["maia-node --desktop --profile work"],
    });
  });

  it("shows the profile placeholder and its note when the shell named none, never default", () => {
    const action = bootActionOf(NO_CAPABILITIES);
    expect(commandsOf(action).steps).toEqual([
      "maia-node --desktop --profile <profile>",
    ]);
    expect(action.note).toBe("Use the profile this app was opened with.");
    const service = bootActionOf({
      folderPicker: false,
      nodeService: true,
      nodeServiceInstalled: false,
      pairing: false,
    });
    expect(JSON.stringify(service)).not.toContain("default");
    expect(service.note).toBe("Use the profile this app was opened with.");
  });

  it("prints default only when the shell said default, with no note", () => {
    const action = bootActionOf(NO_CAPABILITIES, "default");
    expect(commandsOf(action).steps).toEqual([
      "maia-node --desktop --profile default",
    ]);
    expect(action.note).toBeUndefined();
  });
});
