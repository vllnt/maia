use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum InteractionRequest {
    #[serde(rename = "interaction.list")]
    List(ListParameters),
    #[serde(rename = "interaction.show")]
    Show {
        #[serde(rename = "interactionId")]
        interaction_id: String,
    },
    #[serde(rename = "interaction.respond")]
    Respond(RespondParameters),
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListParameters {
    project_id: String,
    session_id: String,
    limit: u8,
    #[serde(default)]
    after_cursor: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RespondParameters {
    command_id: String,
    interaction_id: String,
    expected_revision: String,
    answer: Answer,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Answer {
    Text {
        value: String,
    },
    Selection {
        #[serde(rename = "optionIds")]
        option_ids: Vec<String>,
    },
}
fn valid_option(value: &str) -> bool {
    value.len() <= 32
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_lowercase())
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_' || byte == b'-'
        })
}
fn valid_text(value: &str) -> bool {
    if value.is_empty() || value.len() > 16_384 {
        return false;
    }
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\r' && chars.peek() != Some(&'\n') {
            return false;
        }
        if matches!(character, '\u{0}'..='\u{8}' | '\u{b}'..='\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}'..='\u{9f}')
        {
            return false;
        }
    }
    true
}
fn valid_answer(answer: Answer) -> bool {
    match answer {
        Answer::Text { value } => valid_text(&value),
        Answer::Selection { option_ids } => {
            (1..=8).contains(&option_ids.len())
                && option_ids.iter().all(|value| valid_option(value))
                && option_ids
                    .iter()
                    .collect::<std::collections::HashSet<_>>()
                    .len()
                    == option_ids.len()
        }
    }
}
/// Validate this mounted surface, not a generic mutation or Session capability.
pub(crate) fn valid_request(payload: &Value, valid_id: fn(&str) -> bool) -> bool {
    if payload["parameters"]
        .get("afterCursor")
        .is_some_and(Value::is_null)
    {
        return false;
    }
    match serde_json::from_value::<InteractionRequest>(payload.clone()) {
        Ok(InteractionRequest::List(input)) => {
            valid_id(&input.project_id)
                && valid_id(&input.session_id)
                && (1..=8).contains(&input.limit)
                && input.after_cursor.is_none_or(|cursor| valid_id(&cursor))
        }
        Ok(InteractionRequest::Show { interaction_id }) => valid_id(&interaction_id),
        Ok(InteractionRequest::Respond(input)) => {
            valid_id(&input.command_id)
                && valid_id(&input.interaction_id)
                && input
                    .expected_revision
                    .parse::<i64>()
                    .is_ok_and(|revision| {
                        revision > 0 && revision.to_string() == input.expected_revision
                    })
                && valid_answer(input.answer)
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
    fn respond(answer: Value) -> Value {
        json!({"method":"interaction.respond","parameters":{"commandId":"command_01","interactionId":"interaction_01","expectedRevision":"1","answer":answer}})
    }
    #[test]
    fn literal_text_and_frozen_option_tokens_are_bounded() {
        for answer in [
            json!({"kind":"text","value":"<script>data</script>\n\r\n\tLiteral"}),
            json!({"kind":"selection","optionIds":["yes","decisions-only"]}),
        ] {
            assert!(valid_request(&respond(answer), valid_id));
        }
        for answer in [
            json!({"kind":"text","value":""}),
            json!({"kind":"text","value":"💬".repeat(4097)}),
            json!({"kind":"text","value":"bad\u{1b}"}),
            json!({"kind":"text","value":"bad\rreturn"}),
            json!({"kind":"selection","optionIds":[]}),
            json!({"kind":"selection","optionIds":["yes","yes"]}),
            json!({"kind":"selection","optionIds":["Yes"]}),
            json!({"kind":"selection","optionIds":["x".repeat(33)]}),
            json!({"kind":"text","value":"yes","action":"approve"}),
        ] {
            assert!(!valid_request(&respond(answer), valid_id));
        }
    }
    #[test]
    fn deny_unknown_fields_scope_omission_and_unmounted_mutations() {
        let list = json!({"method":"interaction.list","parameters":{"projectId":"project_01","sessionId":"session_01","limit":8}});
        assert!(valid_request(&list, valid_id));
        for (field, value) in [
            ("sessionId", json!(null)),
            ("limit", json!(9)),
            ("afterCursor", json!(null)),
            ("actorId", json!("actor_other")),
            ("lifecycleStatus", json!("pending")),
        ] {
            let mut changed = list.clone();
            changed["parameters"][field] = value;
            assert!(!valid_request(&changed, valid_id));
        }
        let original = respond(json!({"kind":"text","value":"yes"}));
        for (field, value) in [
            ("expectedRevision", json!("01")),
            ("expectedRevision", json!("0")),
            ("expectedRevision", json!("9223372036854775808")),
            ("proof", json!("forbidden")),
            ("wakeDisposition", json!("wake")),
        ] {
            let mut changed = original.clone();
            changed["parameters"][field] = value;
            assert!(!valid_request(&changed, valid_id));
        }
        for method in [
            "interaction.create",
            "interaction.cancel",
            "session.start",
            "workspace.select",
        ] {
            let mut changed = original.clone();
            changed["method"] = json!(method);
            assert!(!valid_request(&changed, valid_id));
        }
        let mut attached = original;
        attached["invocation"] = json!({"credential":"not-human"});
        assert!(!valid_request(&attached, valid_id));
        assert!(valid_request(
            &json!({"method":"interaction.show","parameters":{"interactionId":"interaction_01"}}),
            valid_id
        ));
        assert!(!valid_request(
            &json!({"method":"interaction.show","parameters":{"interactionId":"interaction_01","actorId":"actor_other"}}),
            valid_id
        ));
    }
}
