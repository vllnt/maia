import type { StatusTone } from "@maiaos/client-core/status-tone";
import type {
  ProjectPage,
  ProjectPageActor,
  ProjectPageHistoryResult,
} from "@maiaos/protocol";

export type PageHistoryEntry = ProjectPageHistoryResult["entries"][number];

/** A Project's Home page at its current revision, and its latest revisions, newest first. */
export type PageView = {
  readonly history: readonly PageHistoryEntry[];
  /** There are older revisions than the ones `history` holds. */
  readonly olderRevisions: boolean;
  readonly page: ProjectPage;
};

/** What the Page tab shows: the page, a read in flight, or why there is none. */
export type PageRead =
  | {
      /** Reads again now; absent where there is no Node to ask. */
      readonly retry?: () => void;
      readonly status: "failed";
      readonly text: string;
    }
  | {
      readonly refresh: () => void;
      readonly status: "ready";
      readonly view: PageView;
    }
  | { readonly status: "loading" };

/** Who made a revision: the Agent and its Session when one did, else the person or the Node. */
export const actorText = ({
  agent,
  principal,
  sessionId,
}: ProjectPageActor): string => {
  if (agent !== undefined) return `Agent ${agent}`;
  if (sessionId !== undefined) return `Session ${sessionId}`;
  if (principal.kind === "node") return "Maia";
  return principal.kind === "bot" ? `Bot ${principal.id}` : "A person";
};

/** The page's tones as the app's: green reads ok, yellow needs someone, red reads broken, gray reads off. */
export const TONE_OF: Readonly<
  Record<"gray" | "green" | "red" | "yellow", StatusTone>
> = {
  gray: "off",
  green: "ok",
  red: "broken",
  yellow: "needs-you",
};

/** "3 min ago", "2 h ago" or "under a minute ago"; empty before the first clock reading or for an unreadable instant. */
export const agoOf = (instant: string, now?: number): string => {
  if (now === undefined) return "";
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "under a minute ago";
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? `${String(hours)} h ago`
    : `${String(Math.floor(hours / 24))} d ago`;
};
