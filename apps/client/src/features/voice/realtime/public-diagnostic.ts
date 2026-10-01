const realtimeErrorCodes = [
  "invalid_request_error",
  "unsupported_parameter",
  "invalid_value",
  "authentication_error",
  "invalid_api_key",
  "rate_limit_exceeded",
  "rate_limit_error",
] as const;
const realtimeErrorParameters = [
  "session.output_modalities",
  "session.modalities",
  "session.audio.output.voice",
  "session.audio.input.transcription",
  "session.audio.output.transcription",
  "session.audio.input.turn_detection",
  "session.voice",
  "session.tools",
] as const;

export type RealtimePublicDiagnostic = {
  readonly code: "provider_error" | (typeof realtimeErrorCodes)[number];
  readonly parameter?: (typeof realtimeErrorParameters)[number];
};

type RealtimeError = {
  readonly code?: string;
  readonly message?: string;
  readonly raw?: unknown;
};

const rawError = (raw: unknown) => {
  if (raw === null || typeof raw !== "object" || !("error" in raw)) return;
  const error = raw.error;
  if (error === null || typeof error !== "object") return;
  return {
    code: "code" in error ? error.code : undefined,
    parameter: "param" in error ? error.param : undefined,
    type: "type" in error ? error.type : undefined,
  };
};

const messageCode = (message: string): RealtimePublicDiagnostic["code"] => {
  if (
    message.startsWith("Unknown parameter:") ||
    message.startsWith("Unsupported parameter:")
  )
    return "unsupported_parameter";
  if (message.startsWith("Invalid value:")) return "invalid_value";
  if (message.startsWith("Invalid request:")) return "invalid_request_error";
  return "provider_error";
};

// Provider text can select fixed labels, never become public output.
export const classifyRealtimeError = (
  event: RealtimeError,
): RealtimePublicDiagnostic => {
  const error = rawError(event.raw);
  const message = (event.message ?? "").slice(0, 2048);
  const code =
    realtimeErrorCodes.find(
      (value) => value === event.code || value === error?.code,
    ) ??
    realtimeErrorCodes.find((value) => value === error?.type) ??
    messageCode(message);
  const parameter =
    realtimeErrorParameters.find((value) => value === error?.parameter) ??
    realtimeErrorParameters.find((value) =>
      [
        "Unknown parameter",
        "Unsupported parameter",
        "Invalid parameter",
        "Invalid value",
      ].some((prefix) => message.startsWith(`${prefix}: '${value}'`)),
    );
  return parameter === undefined ? { code } : { code, parameter };
};

export const realtimeRecoveryAction = (
  code: RealtimePublicDiagnostic["code"],
): string => {
  if (code === "invalid_api_key" || code === "authentication_error")
    return "Check Gateway authentication before reconnecting.";
  if (code === "rate_limit_error" || code === "rate_limit_exceeded")
    return "Wait before reconnecting; check provider quota.";
  if (code === "provider_error")
    return "Copy this diagnostic for investigation before reconnecting.";
  return "Check Realtime session configuration before reconnecting.";
};
