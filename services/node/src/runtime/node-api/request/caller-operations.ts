import { Context, Option } from "effect";

/**
 * The operations the caller's credential admits when a gate narrower than
 * the operator's applies: a paired client's role. None for the operator.
 * A read that runs another read for its caller, such as a Page's `live`
 * blocks, checks each one here, so it never reads what the caller could not
 * call directly.
 */
export class CallerOperations extends Context.Reference<
  Option.Option<ReadonlySet<string>>
>("@maiaos/node/request/CallerOperations", {
  defaultValue: Option.none,
}) {}
