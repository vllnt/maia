use tauri::{Manager, WebviewWindow};

pub(crate) fn is_trusted_renderer_window(window: &WebviewWindow) -> bool {
    let Ok(url) = window.url() else {
        return false;
    };
    window.label() == "main"
        && is_trusted_renderer_origin(&url, window.config().build.dev_url.as_ref())
}

fn is_trusted_renderer_origin(actual: &tauri::Url, development: Option<&tauri::Url>) -> bool {
    let trusted_production = (actual.scheme() == "tauri"
        && actual.host_str() == Some("localhost")
        && actual.port().is_none())
        || (actual.scheme() == "http"
            && actual.host_str() == Some("tauri.localhost")
            && actual.port_or_known_default() == Some(80));
    let trusted_development =
        cfg!(debug_assertions) && development.is_some_and(|expected| same_origin(actual, expected));
    trusted_production || trusted_development
}

fn same_origin(actual: &tauri::Url, expected: &tauri::Url) -> bool {
    actual.scheme() == expected.scheme()
        && actual.host_str() == expected.host_str()
        && actual.port_or_known_default() == expected.port_or_known_default()
        && actual.username() == expected.username()
        && actual.password() == expected.password()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_origin_must_match_the_exact_configured_origin() {
        let configured = tauri::Url::parse("http://localhost:1420").expect("configured URL");
        let exact_route =
            tauri::Url::parse("http://localhost:1420/workspace").expect("renderer URL");
        let arbitrary_port =
            tauri::Url::parse("http://localhost:1421/workspace").expect("renderer URL");
        assert!(is_trusted_renderer_origin(&exact_route, Some(&configured)));
        assert!(!is_trusted_renderer_origin(
            &arbitrary_port,
            Some(&configured)
        ));
    }
}
