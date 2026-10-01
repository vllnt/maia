# `@maiaos/protocol` rules

Follow the root [AGENTS.md](../../AGENTS.md) and these narrower rules. Read the
[protocol README](./README.md) and the
[normative contracts](../../docs/reference/contracts.md) before changing a
public schema.

- Organize source by protocol concept (`envelope`, `capability`, `local-node`,
  `configuration`), never by declaration kind. Do not add `common`,
  `constants`, `helpers`, `types`, `shared`, or `utils` catch-all modules.
- A wire tag, compatibility version, identifier grammar, frame bound, or other
  public policy value stays beside the runtime schema that enforces it.
- Derive exported TypeScript types from their owning runtime schemas. A manual
  generic type is allowed only when the runtime-schema library cannot express
  the generic relationship without losing type safety.
- Effect Schema is the sole runtime validator. Import it from the public
  `effect/Schema` subpath, compile synchronous service-free decoders once, and
  expose only the Maia-owned `RuntimeParser`/`RuntimeSchema` facade from the
  package root. Zod imports, re-exports, dynamic loads, and dependencies are
  forbidden.
- Every object boundary rejects excess properties with input reporting
  disabled. Never use an empty `Schema.Struct({})` as an exact empty object or a
  constrained `Schema.Record` when invalid keys could be discarded; preserve
  these Effect-specific invariants with negative fixtures.
- Protocol runtime modules are a static schema graph. Do not use dynamic
  `import()` or CommonJS `require`; a real lazy adapter boundary belongs outside
  `@maiaos/protocol`.
- `src/index.ts` is the curated public package surface only. Source modules
  import the semantic module they need and never use the package entrypoint as
  an internal dependency.
- A scope's `index.ts` is its transport-neutral entry, and the package entry
  re-exports from it, so it never exports an Effect Schema value. Other scopes
  reach Effect Schema values through the scope's one private `effect-schema.ts`
  entry, which no `index.ts` imports
  ([D-062](../../docs/decisions.md#d-062)). Value-only imports of Effect
  Schema leave no trace in emitted declarations; re-exports and type
  references do.
- Protocol wire values and public facade types remain transport-neutral. Raw
  Effect Schema composition stays private; do not import Effect runtime
  services, XState, Node built-ins, client adapters, storage implementations,
  or service handlers.
- Every exported schema or public policy change requires strict positive and
  negative fixtures plus compatibility documentation. Do not export a private
  implementation limit merely to remove a duplicate literal.
