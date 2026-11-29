use tauri::WebviewWindow;

pub(crate) fn is_trusted_renderer_window(window: &WebviewWindow) -> bool {
    let Ok(url) = window.url() else {
        return false;
    };
    window.label() == "main" && is_trusted_renderer_origin(&url)
}

/// Only the app's own origins: development loads the same built export
/// (`tauri dev --no-dev-server`), so no development origin exists to trust.
fn is_trusted_renderer_origin(actual: &tauri::Url) -> bool {
    (actual.scheme() == "tauri"
        && actual.host_str() == Some("localhost")
        && actual.port().is_none())
        || (actual.scheme() == "http"
            && actual.host_str() == Some("tauri.localhost")
            && actual.port_or_known_default() == Some(80))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_app_origins_are_trusted_in_every_build() {
        for trusted in [
            "tauri://localhost/workspace",
            "http://tauri.localhost/workspace",
        ] {
            let url = tauri::Url::parse(trusted).expect("renderer URL");
            assert!(is_trusted_renderer_origin(&url), "{trusted}");
        }
        for untrusted in [
            "http://localhost:1420/workspace",
            "http://127.0.0.1:1430/",
            "http://tauri.localhost:8080/",
            "tauri://localhost:1420/",
            "https://tauri.localhost/",
            "tauri://example.com/",
        ] {
            let url = tauri::Url::parse(untrusted).expect("renderer URL");
            assert!(!is_trusted_renderer_origin(&url), "{untrusted}");
        }
    }
}
