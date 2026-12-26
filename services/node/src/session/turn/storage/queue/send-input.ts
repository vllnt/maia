import type {
  TurnAttachmentLimits,
  TurnSendParameters,
} from "@maiaos/protocol";

export type SendTurnInput = {
  readonly actorId: string;
  /** What the Node takes as attachments; a path that passes none takes no file. */
  readonly attachmentLimits?: TurnAttachmentLimits;
  /** With `delivery: "now"`: interrupt the turn found running, where its executor cannot take the text. */
  readonly interruptRunning?: boolean;
  readonly parameters: TurnSendParameters;
  readonly requestDigest: string;
  /**
   * This send resumed or started the Session itself (`session.resume` or
   * `session.start` under its derived command ID): it holds at the revision
   * the Session reached since, within this stop generation.
   */
  readonly resumeStopRevision?: string;
  /** A declared command line, which runs alone: a Session that holds its source's turns keeps them for the next message. */
  readonly runsCommand?: boolean;
  /** The recovery worker sets this to the turn that hit the limit. */
  readonly usageLimitTurnId?: string;
};
