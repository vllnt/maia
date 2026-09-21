use serde::Deserialize;
use serde_json::Value;

// Mechanically checked against the protocol-owned catalog by the foundation test.
const CATALOG_VERSION: &str = "maia.presentation.directory/v1";
const CATALOG_DIGEST: &str =
    "sha256:230e73fb1eee2797f3977459e95cdc320c0c52a3eddb1e1fd9fb1f8e32119dbe";

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum PresentationRequest {
    #[serde(rename = "presentation.catalog.show")]
    Catalog(Empty),
    #[serde(rename = "presentation.workspace-directory.show")]
    Directory(Directory),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Directory {
    catalog_version: String,
    catalog_digest: String,
    view_id: String,
    generation: u32,
    page: Page,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    limit: u8,
    #[serde(default)]
    after_cursor: Option<String>,
}
pub(crate) fn valid_request(payload: &Value, valid_id: fn(&str) -> bool) -> bool {
    if payload["parameters"]["page"]
        .get("afterCursor")
        .is_some_and(Value::is_null)
    {
        return false;
    }
    match serde_json::from_value::<PresentationRequest>(payload.clone()) {
        Ok(PresentationRequest::Catalog(_)) => true,
        Ok(PresentationRequest::Directory(input)) => {
            input.catalog_version == CATALOG_VERSION
                && input.catalog_digest == CATALOG_DIGEST
                && valid_id(&input.view_id)
                && input.generation <= i32::MAX as u32
                && (1..=100).contains(&input.page.limit)
                && input
                    .page
                    .after_cursor
                    .is_none_or(|cursor| valid_id(&cursor))
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn valid_id(value: &str) -> bool {
        !value.is_empty()
            && value.len() <= 128
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    }
    fn directory() -> Value {
        json!({"method":"presentation.workspace-directory.show","parameters":{
            "catalogVersion":CATALOG_VERSION,"catalogDigest":CATALOG_DIGEST,
            "viewId":"view_one","generation":0,"page":{"limit":20}
        }})
    }
    #[test]
    fn admits_only_the_exact_bounded_read_profile() {
        assert!(valid_request(
            &json!({"method":"presentation.catalog.show","parameters":{}}),
            valid_id
        ));
        let mut input = directory();
        assert!(valid_request(&input, valid_id));
        input["parameters"]["generation"] = json!(2_147_483_647_u32);
        input["parameters"]["page"]["afterCursor"] = json!("cursor_next");
        assert!(valid_request(&input, valid_id));
        for (field, value) in [
            ("catalogVersion", json!("unknown")),
            ("catalogDigest", json!("sha256:bad")),
            ("viewId", json!("bad id")),
            ("generation", json!(-1)),
            ("generation", json!(2_147_483_648_u32)),
            ("generation", json!(1.5)),
            ("actorId", json!("actor_fabricated")),
            ("invocation", json!({})),
            ("page", json!({"limit":0})),
            ("page", json!({"limit":101})),
            ("page", json!({"limit":20,"afterCursor":null})),
            ("page", json!({"limit":20,"extra":true})),
        ] {
            let mut invalid = directory();
            invalid["parameters"][field] = value;
            assert!(!valid_request(&invalid, valid_id), "accepted {field}");
        }
    }
    #[test]
    fn rejects_invocation_and_unknown_methods_or_catalog_parameters() {
        for input in [
            json!({"method":"presentation.catalog.show","parameters":{"actorId":"actor_fake"}}),
            json!({"method":"presentation.catalog.show","parameters":{},"invocation":{}}),
            json!({"method":"presentation.action.run","parameters":{}}),
        ] {
            assert!(!valid_request(&input, valid_id));
        }
    }
}
