import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  PlatformError,
} from "effect";

export type ScriptedProcess = {
  readonly environment?: Readonly<Record<string, string>>;
  readonly files?: Readonly<Record<string, string>>;
};

/** An environment and a disk of the test's own: the settings read nothing from the real ones. */
export const scriptedProcess = (
  scripted: ScriptedProcess,
): Layer.Layer<FileSystem.FileSystem> =>
  Layer.merge(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { ...scripted.environment } }),
    ),
    FileSystem.layerNoop({
      readFileString: (path) => {
        const text = scripted.files?.[path];
        return text === undefined
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                method: "readFileString",
                module: "FileSystem",
                pathOrDescriptor: path,
              }),
            )
          : Effect.succeed(text);
      },
    }),
  );
