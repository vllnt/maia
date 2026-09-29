import { Text } from "@tamagui/core";

import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";

import type { VoiceHealth } from "./voice-health";

export function VoiceHealthStatus({
  health,
}: {
  readonly health?: VoiceHealth;
}) {
  if (health === undefined || health.revoked) return null;
  return (
    <Text
      {...semanticLabelProps("Local voice health")}
      color="$mutedForeground"
      fontSize="$caption"
      userSelect="text"
    >
      Local voice health: {health.status}; capture{" "}
      {health.capture ? "active" : "inactive"}; playback{" "}
      {health.playback ? "active" : "inactive"}; Node configuration{" "}
      {health.acknowledged ? "acknowledged" : "awaiting acknowledgement"};
      received audio events {health.audioEvents}; transcription events{" "}
      {health.transcriptionEvents}. Audio sent unavailable; physical audibility
      unknown. Not Node execution evidence.
    </Text>
  );
}
