import ExpoModulesCore

/// The shell's one native module: the view that hosts the web UI.
public final class MaiaShellModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MaiaShell")

    View(MaiaShellView.self) {}
  }
}
