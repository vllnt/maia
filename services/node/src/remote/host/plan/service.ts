import {
  helperUnitNameFor,
  type InstallManifest,
  unitNameFor,
} from "../assessment/index.js";

import {
  BUNDLE_FILE,
  CURRENT_LINK,
  LAUNCH_FILE,
  RUNTIME_FILE,
  runtimeBinFor,
  unitPath,
} from "./layout.js";
import type { ServiceDefinition } from "./model.js";

/** Where a profile's unit, launcher and state live, whatever release runs. */
export type ServiceLocation = Pick<
  ServiceDefinition,
  | "entryPath"
  | "helperUnitName"
  | "helperUnitPath"
  | "launcherPath"
  | "unitName"
  | "unitPath"
  | "workingDirectory"
>;

export const serviceLocation = (input: {
  readonly home: string;
  readonly profile: string;
  readonly root: string;
}): ServiceLocation => {
  const unitName = unitNameFor(input.profile);
  const helperUnitName = helperUnitNameFor(input.profile);
  const profileDirectory = `${input.root}/profiles/${input.profile}`;
  return {
    entryPath: `${input.root}/${CURRENT_LINK}/${LAUNCH_FILE}`,
    helperUnitName,
    helperUnitPath: `${input.home}/.config/systemd/user/${helperUnitName}`,
    launcherPath: `${profileDirectory}/bridge`,
    unitName,
    unitPath: `${input.home}/.config/systemd/user/${unitName}`,
    workingDirectory: profileDirectory,
  };
};

/** The unit and launcher for one installed release; rollback reuses it. */
export const serviceDefinition = (input: {
  readonly home: string;
  readonly pathDirectories?: readonly string[];
  readonly profile: string;
  readonly releaseId: string;
  readonly root: string;
  readonly runtimeId: string;
}): ServiceDefinition => {
  const location = serviceLocation(input);
  const runtimeBin = runtimeBinFor(input.root, input.runtimeId);
  return {
    ...location,
    environment: [
      ["MAIA_HOME", input.root],
      ["PATH", unitPath(input)],
      ["XDG_RUNTIME_DIR", `${input.root}/run`],
      ["XDG_STATE_HOME", `${location.workingDirectory}/state`],
    ],
    execStart: [
      `${runtimeBin}/${RUNTIME_FILE}`,
      `${input.root}/versions/${input.releaseId}/${BUNDLE_FILE}`,
      "--desktop",
      "--profile",
      input.profile,
    ],
  };
};

/** The release a manifest names as active, when it lists it. */
export const activeOf = (manifest: InstallManifest | undefined) =>
  manifest?.releases.find((release) => release.id === manifest.active);
