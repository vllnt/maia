import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

const DISCOVERY_METHODS = new Set<string>([
  "discovery.sessions.list",
  "import.t3.confirm",
  "import.t3.preview",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.history.read",
]);

export type DiscoveryRequest = Extract<
  LocalNodeRequestPayload,
  {
    method:
      | "discovery.sessions.list"
      | "import.t3.confirm"
      | "import.t3.preview"
      | "session.adopt.confirm"
      | "session.adopt.preview"
      | "session.history.read";
  }
>;

export type DiscoveryResult = Extract<
  LocalNodeSuccessResult,
  { method: DiscoveryRequest["method"] }
>;

export const isDiscoveryRequest = (request: {
  readonly method: string;
}): request is DiscoveryRequest => DISCOVERY_METHODS.has(request.method);
