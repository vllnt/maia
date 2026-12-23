import { Effect } from "effect";

import {
  normalizeProcessLaunch,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type SkillsLaunchAuthorization,
} from "../contract/index.js";
import {
  inspectDarwinVouchedTarget,
  inspectSkillsFiles,
  type ResolvedSkillsPackage,
  sameRequest,
  SKILLS_PACKAGE_VERSION,
} from "../launch/index.js";

/** The arguments the listing starts with, after the entry file. */
export const SKILLS_LISTING_ARGUMENTS = ["list", "-g", "--json"] as const;

/** Fixed values the listing always carries; another value fails the launch. */
export const SKILLS_LISTING_FIXED_ENVIRONMENT = {
  ["DISABLE_TELEMETRY"]: "1",
  ["DO_NOT_TRACK"]: "1",
  ["NODE_DISABLE_COMPILE_CACHE"]: "1",
} as const;

/** Keys the Node copies from its own environment when it has them. */
export const SKILLS_LISTING_INHERITED_KEYS = [
  "HOME",
  "LANG",
  "LC_ALL",
  "PATH",
  "USER",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
] as const;

/** The keys the listing may carry. */
const ENVIRONMENT_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(SKILLS_LISTING_FIXED_ENVIRONMENT),
  ...SKILLS_LISTING_INHERITED_KEYS,
]);

const FIXED_VALUES: Readonly<Record<string, string>> =
  SKILLS_LISTING_FIXED_ENVIRONMENT;

const validEnvironment = (environment: Readonly<NodeJS.ProcessEnv>): boolean =>
  Object.entries(environment).every(
    ([key, value]) =>
      ENVIRONMENT_KEYS.has(key) &&
      typeof value === "string" &&
      (FIXED_VALUES[key] === undefined || FIXED_VALUES[key] === value),
  ) &&
  Object.entries(FIXED_VALUES).every(
    ([key, value]) => environment[key] === value,
  );

const validSkillsAuthorization = (
  authorization: SkillsLaunchAuthorization,
  request: ProcessResourceLaunchRequest,
): boolean => {
  const normalized = normalizeProcessLaunch(authorization.launchRequest);
  const { artifact } = authorization;
  return (
    normalized.state === "valid" &&
    request.owner.kind === "skills-listing" &&
    artifact.version === SKILLS_PACKAGE_VERSION &&
    artifact.interpreterPath === request.executable &&
    request.arguments_.length === SKILLS_LISTING_ARGUMENTS.length + 1 &&
    request.arguments_[0] === artifact.entryPath &&
    SKILLS_LISTING_ARGUMENTS.every(
      (value, index) => request.arguments_[index + 1] === value,
    ) &&
    request.standardInput === "ignore" &&
    validEnvironment(request.environment) &&
    sameRequest(normalized.request, request)
  );
};

export const skillsAuthorizationForRequest = (
  request: ProcessResourceLaunchRequest,
  launchAuthorization?: ProcessLaunchAuthorization,
): SkillsLaunchAuthorization | undefined => {
  if (request.owner.kind !== "skills-listing") return;
  const authorization = launchAuthorization?.skills;
  return authorization !== undefined &&
    validSkillsAuthorization(authorization, request)
    ? authorization
    : undefined;
};

/** The package's files plus the vouch policy's digest of the interpreter that will run them. */
export const inspectSkillsPackage = (
  input: Parameters<typeof inspectSkillsFiles>[0],
) =>
  inspectSkillsFiles(input).pipe(
    Effect.flatMap((found) =>
      inspectDarwinVouchedTarget(found.interpreterPath, "skills").pipe(
        Effect.map((interpreter): ResolvedSkillsPackage => ({
          ...found,
          interpreterSha256: interpreter.sha256,
        })),
      ),
    ),
  );
