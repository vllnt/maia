import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type MaiaUserConfig = {
  readonly agent: {
    readonly model?: string;
    readonly thinking?: string;
  };
  readonly runtime: {
    readonly profile: string;
  };
  readonly schemaVersion: 1;
};

const quoted = /^"(?:\\.|[^"\\])*"$/u;
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const unquote = (value: string): string => {
  if (!quoted.test(value)) {
    throw new TypeError("Maia config.toml string values must be quoted.");
  }
  return JSON.parse(value) as string;
};

const parseScalar = (value: string): number | string => {
  if (value === "1") return 1;
  return unquote(value);
};

type TomlSection = "agent" | "root" | "runtime";

type TomlState = {
  agent: { model?: string; thinking?: string };
  profile: string;
  schemaVersion?: 1;
  section: TomlSection;
};

const applyRootAssignment = (state: TomlState, parsed: number | string) => {
  if (parsed !== 1) {
    throw new TypeError("Maia config.toml schema_version must be 1.");
  }
  state.schemaVersion = 1;
};

const applyAgentField = (
  state: TomlState,
  key: string,
  parsed: number | string,
): boolean => {
  if (typeof parsed !== "string" || (key !== "model" && key !== "thinking")) {
    return false;
  }
  state.agent[key] = parsed;
  return true;
};

const applyTomlAssignment = (
  state: TomlState,
  key: string,
  parsed: number | string,
): void => {
  if (state.section === "root" && key === "schema_version") {
    applyRootAssignment(state, parsed);
    return;
  }
  if (
    state.section === "runtime" &&
    key === "profile" &&
    typeof parsed === "string"
  ) {
    state.profile = parsed;
    return;
  }
  if (state.section === "agent" && applyAgentField(state, key, parsed)) return;
  throw new TypeError(`Unknown Maia config.toml key: ${state.section}.${key}`);
};

const consumeTomlLine = (state: TomlState, raw: string): TomlState => {
  const line = raw.trim();
  if (line.length === 0 || line.startsWith("#")) return state;
  if (line === "[agent]" || line === "[runtime]") {
    return { ...state, section: line === "[agent]" ? "agent" : "runtime" };
  }
  if (line.startsWith("[")) {
    throw new TypeError(`Unknown Maia config.toml table: ${line}`);
  }
  const separator = line.indexOf("=");
  if (separator < 1) {
    throw new TypeError("Maia config.toml keys must use key = value.");
  }
  const key = line.slice(0, separator).trim();
  if (!identifier.test(key)) {
    throw new TypeError("Maia config.toml keys are invalid.");
  }
  applyTomlAssignment(
    state,
    key,
    parseScalar(line.slice(separator + 1).trim()),
  );
  return state;
};

export const parseMaiaUserToml = (text: string): MaiaUserConfig => {
  const state = text.split("\n").reduce(consumeTomlLine, {
    agent: {},
    profile: "default",
    section: "root" as const,
  });
  if (state.schemaVersion !== 1) {
    throw new TypeError("Maia config.toml must set schema_version = 1.");
  }
  return {
    agent: state.agent,
    runtime: { profile: state.profile },
    schemaVersion: 1,
  };
};

export const resolveMaiaHome = (environment: NodeJS.ProcessEnv): string =>
  resolve(environment.MAIA_HOME ?? join(homedir(), ".maia"));

export const resolveMaiaAuthPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "auth.json");

export const resolveMaiaConfigPath = (environment: NodeJS.ProcessEnv): string =>
  join(resolveMaiaHome(environment), "config.toml");

export const resolveMaiaAgentDirectory = (
  environment: NodeJS.ProcessEnv,
): string =>
  resolve(
    environment.MAIA_AGENT_HOME ?? join(resolveMaiaHome(environment), "agent"),
  );
