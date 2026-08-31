export type TerminalOutputBatch = {
  readonly accept: () => void;
  readonly bytes: readonly Uint8Array[];
  readonly cursor: string;
  readonly deliveryId: number;
  readonly reject: () => void;
};

export const advanceTerminalOutputCursor = <TCursor>(
  next: TCursor,
  accepted: boolean,
): TCursor | undefined => (accepted ? next : undefined);
