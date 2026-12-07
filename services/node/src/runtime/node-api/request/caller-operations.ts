import { Context, Option } from "effect";

/**
 * The operations the caller's credential admits when a gate narrower than
 * the operator's applies: a paired client's role. None means the operator.
 * A read that runs another read for its caller, such as a Page's `live`
 * blocks, checks each one here, so it never reads what the caller could not
 * call directly. Every executor that admits a credential narrower than the
 * operator's into the person path must provide it, as the pairing executor
 * does; a Session credential never reaches that path.
 */
export class CallerOperations extends Context.Reference<
  Option.Option<ReadonlySet<string>>
>("@maiaos/node/request/CallerOperations", {
  defaultValue: Option.none,
}) {}
