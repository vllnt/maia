import { Data } from "effect";

/** Why a service command will not act: it understood the request and changed nothing. */
export type ServiceRefusalReason =
  | "definition_differs"
  | "definition_foreign"
  | "executable_missing"
  | "executable_not_installed"
  | "path_linked"
  | "path_unsafe"
  | "plan_changed"
  | "platform_unsupported"
  | "profile_not_served"
  | "service_missing";

/** A refusal, or a step that failed: a file or the service manager. */
export class ServiceError extends Data.TaggedError("ServiceError")<{
  readonly message: string;
  readonly reason: "file_failed" | "manager_failed" | ServiceRefusalReason;
}> {}

export const refusal = (
  reason: ServiceRefusalReason,
  message: string,
): ServiceError => new ServiceError({ message, reason });

/** True for a refusal, false for a step that failed. */
export const isRefusal = ({ reason }: ServiceError): boolean =>
  reason !== "file_failed" && reason !== "manager_failed";
