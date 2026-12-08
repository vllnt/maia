import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

const DISCOVERY_METHODS = new Set<string>([
  "discovery.sessions.list",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.detach.confirm",
  "session.detach.preview",
  "session.history.read",
  "session.history.search",
]);

export type DiscoveryRequest = Extract<
  LocalNodeRequestPayload,
  {
    method:
      | "discovery.sessions.list"
      | "session.adopt.confirm"
      | "session.adopt.preview"
      | "session.detach.confirm"
      | "session.detach.preview"
      | "session.history.read"
      | "session.history.search";
  }
>;

export type DiscoveryResult = Extract<
  LocalNodeSuccessResult,
  { method: DiscoveryRequest["method"] }
>;

export const isDiscoveryRequest = (request: {
  readonly method: string;
}): request is DiscoveryRequest => DISCOVERY_METHODS.has(request.method);
