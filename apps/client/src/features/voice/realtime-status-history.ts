import type { RealtimeStatus } from "./gateway-realtime-session.types";

export type RealtimeStatusSnapshot = {
  readonly generation: number;
  readonly status: RealtimeStatus;
};

export type RealtimeStatusTransition = {
  readonly closesAttempt: boolean;
  readonly snapshot: RealtimeStatusSnapshot;
};

export const advanceRealtimeStatus = (
  previous: RealtimeStatusSnapshot,
  generation: number,
  status: RealtimeStatus,
): RealtimeStatusTransition => {
  const previousStatus =
    previous.generation === generation ? previous.status : "disconnected";
  return {
    closesAttempt:
      (status === "disconnected" || status === "error") &&
      (previousStatus === "connecting" || previousStatus === "connected"),
    snapshot: { generation, status },
  };
};
