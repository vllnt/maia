use serde::Deserialize;
use serde_json::Value;

// Mechanically checked against the protocol-owned catalog by the foundation test.
const CATALOG_VERSION: &str = "maia.presentation.portfolio/v2";
const CATALOG_DIGEST: &str =
    "sha256:6bdd1ea5e5143b698ea459b343bda968675eb0b327e9138256ed2ef8587da64d";

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum PresentationRequest {
    #[serde(rename = "presentation.catalog.show")]
    Catalog(Empty),
    #[serde(rename = "presentation.workspace-directory.show")]
    Directory(Directory<Page>),
    #[serde(rename = "presentation.project-list.show")]
    Projects(Directory<ProjectPage>),
    #[serde(rename = "presentation.session-list.show")]
    Sessions(SessionDirectory),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Directory<P> {
    catalog_version: String,
    catalog_digest: String,
    view_id: String,
    generation: u32,
    page: P,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    limit: u8,
    #[serde(default)]
    after_cursor: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectPage {
    container_id: String,
    limit: u8,
    #[serde(default)]
    after_cursor: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionDirectory {
    catalog_version: String,
    catalog_digest: String,
    view_id: String,
    generation: u32,
    page: SessionPage,
    target: SessionTarget,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionPage {
    project_id: String,
    limit: u8,
    after_cursor: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionTarget {
    container_id: String,
    container_revision: String,
    project_id: String,
    project_revision: String,
    membership_cursor: Option<String>,
}
fn revision(value: &str, positive: bool) -> bool {
    !value.is_empty()
        && value.len() <= 19
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && (value == "0" || !value.starts_with('0'))
        && value
            .parse::<i64>()
            .is_ok_and(|number| number >= i64::from(positive))
}
fn valid_sessions(input: SessionDirectory, valid_id: fn(&str) -> bool) -> bool {
    input.catalog_version == CATALOG_VERSION
        && input.catalog_digest == CATALOG_DIGEST
        && valid_id(&input.view_id)
        && input.generation <= i32::MAX as u32
        && valid_id(&input.target.container_id)
        && input
            .target
            .container_id
            .strip_prefix("container_")
            .is_some_and(|suffix| {
                !suffix.is_empty()
                    && suffix
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
            })
        && revision(&input.target.container_revision, true)
        && revision(&input.target.project_revision, true)
        && valid_id(&input.target.project_id)
        && input.page.project_id == input.target.project_id
        && input
            .target
            .membership_cursor
            .is_none_or(|cursor| valid_id(&cursor))
        && (1..=100).contains(&input.page.limit)
        && revision(&input.page.after_cursor, false)
}
fn valid_binding<P>(input: &Directory<P>, valid_id: fn(&str) -> bool) -> bool {
    input.catalog_version == CATALOG_VERSION
        && input.catalog_digest == CATALOG_DIGEST
        && valid_id(&input.view_id)
        && input.generation <= i32::MAX as u32
}
pub(crate) fn valid_request(payload: &Value, valid_id: fn(&str) -> bool) -> bool {
    if payload["parameters"]["target"]
        .get("membershipCursor")
        .is_some_and(Value::is_null)
    {
        return false;
    }
    if payload["parameters"]["page"]
        .get("afterCursor")
        .is_some_and(Value::is_null)
    {
        return false;
    }
    match serde_json::from_value::<PresentationRequest>(payload.clone()) {
        Ok(PresentationRequest::Catalog(_)) => true,
        Ok(PresentationRequest::Directory(input)) => {
            valid_binding(&input, valid_id)
                && (1..=100).contains(&input.page.limit)
                && input
                    .page
                    .after_cursor
                    .is_none_or(|cursor| valid_id(&cursor))
        }
        Ok(PresentationRequest::Projects(input)) => {
            valid_binding(&input, valid_id)
                && input.page.container_id.starts_with("container_")
                && input.page.container_id.len() > "container_".len()
                && valid_id(&input.page.container_id)
                && input.page.container_id["container_".len()..]
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
                && (1..=100).contains(&input.page.limit)
                && input
                    .page
                    .after_cursor
                    .is_none_or(|cursor| valid_id(&cursor))
        }
        Ok(PresentationRequest::Sessions(input)) => valid_sessions(input, valid_id),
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
    fn projects() -> Value {
        let mut input = directory();
        input["method"] = json!("presentation.project-list.show");
        input["parameters"]["page"]["containerId"] = json!("container_one");
        input
    }
    #[test]
    fn projects_require_exact_parent_and_bounded_page() {
        let mut input = projects();
        assert!(valid_request(&input, valid_id));
        input["parameters"]["page"]["afterCursor"] = json!("cursor_used");
        input["parameters"]["page"]["limit"] = json!(100);
        assert!(valid_request(&input, valid_id));
        for page in [
            json!({"limit":20}),
            json!({"containerId":"container_","limit":20}),
            json!({"containerId":"project_one","limit":20}),
            json!({"containerId":"container_bad id","limit":20}),
            json!({"containerId":format!("container_{}", "a".repeat(128)),"limit":20}),
            json!({"containerId":null,"limit":20}),
            json!({"containerId":"container_one","limit":0}),
            json!({"containerId":"container_one","limit":101}),
            json!({"containerId":"container_one","limit":20,"afterCursor":null}),
            json!({"containerId":"container_one","limit":20,"afterCursor":"bad cursor"}),
            json!({"containerId":"container_one","limit":20,"afterCursor":"a".repeat(129)}),
            json!({"containerId":"container_one","limit":20,"actorId":"actor_forged"}),
        ] {
            let mut invalid = projects();
            invalid["parameters"]["page"] = page;
            assert!(!valid_request(&invalid, valid_id), "accepted {invalid}");
        }
    }
    #[test]
    fn projects_reject_wrong_binding_and_attached_authority() {
        for (field, value) in [
            ("catalogVersion", json!("maia.presentation.directory/v1")),
            ("catalogDigest", json!("sha256:bad")),
            ("viewId", json!("bad id")),
            ("generation", json!(-1)),
            ("generation", json!(2_147_483_648_u32)),
            ("generation", json!(1.5)),
            ("actorId", json!("actor_forged")),
            ("invocation", json!({})),
        ] {
            let mut invalid = projects();
            invalid["parameters"][field] = value;
            assert!(!valid_request(&invalid, valid_id), "accepted {field}");
        }
        let mut invalid = projects();
        invalid["invocation"] = json!({});
        assert!(!valid_request(&invalid, valid_id));
    }
    fn sessions() -> Value {
        json!({"method":"presentation.session-list.show","parameters":{
            "catalogVersion":CATALOG_VERSION,"catalogDigest":CATALOG_DIGEST,"viewId":"view_one","generation":1,
            "page":{"projectId":"project_one","limit":20,"afterCursor":"0"},
            "target":{"containerId":"container_one","containerRevision":"2","projectId":"project_one","projectRevision":"3","membershipCursor":"cursor_membership"}
        }})
    }
    #[test]
    fn sessions_require_exact_membership_and_distinct_bounded_cursors() {
        assert!(valid_request(&sessions(), valid_id));
        for (path, value) in [
            ("/parameters/target/containerId", json!("container_")),
            ("/parameters/target/containerRevision", json!("0")),
            (
                "/parameters/target/projectRevision",
                json!("9223372036854775808"),
            ),
            ("/parameters/target/projectRevision", json!("01")),
            ("/parameters/target/projectId", json!("project_other")),
            ("/parameters/target/membershipCursor", Value::Null),
            ("/parameters/target/membershipCursor", json!("bad cursor")),
            ("/parameters/page/afterCursor", json!("cursor_membership")),
            ("/parameters/page/afterCursor", json!("-1")),
            ("/parameters/page/afterCursor", json!("01")),
            ("/parameters/page/afterCursor", json!("9223372036854775808")),
            ("/parameters/page/afterCursor", Value::Null),
            ("/parameters/page/limit", json!(101)),
            ("/parameters/generation", json!(-1)),
            (
                "/parameters/catalogVersion",
                json!("maia.presentation.portfolio/v1"),
            ),
        ] {
            let mut input = sessions();
            *input.pointer_mut(path).unwrap() = value;
            assert!(!valid_request(&input, valid_id), "accepted {path}");
        }
        let mut input = sessions();
        input["parameters"]["page"]["afterCursor"] = json!("9223372036854775807");
        input["parameters"]["target"]
            .as_object_mut()
            .unwrap()
            .remove("membershipCursor");
        assert!(valid_request(&input, valid_id));
        input["parameters"]["target"]["actorId"] = json!("forged");
        assert!(!valid_request(&input, valid_id));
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
