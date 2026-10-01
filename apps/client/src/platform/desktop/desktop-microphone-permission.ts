export type DesktopMicrophonePermission =
  "authorized" | "denied" | "not_required" | "unavailable";

export type DesktopMicrophoneInvoke = <T>(
  command: "microphone_permission",
) => Promise<T>;

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

// Import the Tauri API on first use, after the Desktop host check.
const invokeTauri: DesktopMicrophoneInvoke = async <T>(
  command: "microphone_permission",
): Promise<T> => {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command);
};

/** Asks the Desktop host for OS microphone permission; browsers need no host grant. */
export const makeDesktopMicrophonePermission =
  (invokeNative: DesktopMicrophoneInvoke, hostAvailable: () => boolean) =>
  async (): Promise<DesktopMicrophonePermission> => {
    if (!hostAvailable()) return "not_required";
    const result = await invokeNative<{ readonly state?: string }>(
      "microphone_permission",
    );
    if (result.state === "authorized") return "authorized";
    if (result.state === "denied") return "denied";
    return "unavailable";
  };

export const requestDesktopMicrophonePermission =
  makeDesktopMicrophonePermission(invokeTauri, tauriAvailable);
