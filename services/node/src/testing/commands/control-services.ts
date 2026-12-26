import type { executeLocalControlRequest } from "../../application/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

type ControlServices = Parameters<typeof executeLocalControlRequest>[0];

type FixtureServices = Omit<
  ControlServices,
  | "codex"
  | "database"
  | "execution"
  | "installedHarnesses"
  | "maiaVersion"
  | "monitor"
  | "profile"
  | "runtimeDirectory"
  | "terminal"
>;

const inaccessible = (): never => {
  throw new Error("The fixture touched an unrelated control service.");
};

/** Control dispatch with the optional services a test exercises. */
export const fixtureControlServices = (
  database: NodeDatabaseResource,
  root: string,
  provided: FixtureServices,
): ControlServices => ({
  ...provided,
  get codex(): never {
    return inaccessible();
  },
  database,
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  maiaVersion: "0.0.0-test",
  get monitor(): never {
    return inaccessible();
  },
  profile: "test",
  runtimeDirectory: root,
  get terminal(): never {
    return inaccessible();
  },
});
