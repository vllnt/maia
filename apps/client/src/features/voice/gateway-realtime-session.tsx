import { useEffect } from "react";

import type { GatewayRealtimeSessionProps } from "./gateway-realtime-session.types";

export default function GatewayRealtimeSession({
  onError,
}: GatewayRealtimeSessionProps) {
  useEffect(onError, [onError]);
  return null;
}
