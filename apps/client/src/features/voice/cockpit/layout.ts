export const VOICE_COCKPIT_COMPACT_MAX_WIDTH = 719;

export type VoiceCockpitLayout = "compact" | "wide";

export const projectVoiceCockpitLayout = (dimensions: {
  readonly height: number;
  readonly width: number;
}): VoiceCockpitLayout =>
  dimensions.width <= VOICE_COCKPIT_COMPACT_MAX_WIDTH ? "compact" : "wide";
