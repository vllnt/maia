/**
 * The Effect probe of `pnpm native:gate effect-probe --islands-report`: the
 * smallest program of the root catalog's Effect core (a service, a layer,
 * a generator, a synchronous run), so its Node island reasons are Effect's
 * own. scriptc measures it and never runs it.
 */
import console from "node:console";

import { Context, Effect, Layer } from "effect";

class Greeter extends Context.Service<
  Greeter,
  { readonly greet: (name: string) => Effect.Effect<string> }
>()("Greeter") {}

const greeterLayer = Layer.succeed(Greeter, {
  greet: (name) => Effect.succeed(`hello ${name}`),
});

const program = Effect.gen(function* () {
  const greeter = yield* Greeter;
  return yield* greeter.greet("probe");
});

console.log(Effect.runSync(program.pipe(Effect.provide(greeterLayer))));
