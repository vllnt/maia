import { useEffect } from "react";

import type { GatewayRealtimeSessionProps } from "../realtime";

export default function GatewayRealtimeSession({
  onError,
}: GatewayRealtimeSessionProps) {
  useEffect(onError, [onError]);
  return null;
}
