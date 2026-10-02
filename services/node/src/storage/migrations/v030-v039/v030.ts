export const migrationThirtySql = `
ALTER TABLE voice_pi_relay_previews ADD COLUMN managed_metadata_json TEXT;
ALTER TABLE voice_pi_relay_previews ADD COLUMN managed_confirmation_digest TEXT;
ALTER TABLE voice_pi_relay_previews ADD COLUMN managed_receipt_json TEXT;

DROP TRIGGER command_receipts_voice_pi_relay_preview_reservation;
CREATE TRIGGER command_receipts_voice_pi_relay_preview_reservation
BEFORE INSERT ON command_receipts
WHEN EXISTS (
  SELECT 1 FROM voice_pi_relay_previews preview
  WHERE preview.command_id = NEW.command_id
)
AND NOT EXISTS (
  SELECT 1 FROM voice_pi_relays relay
  WHERE relay.command_id = NEW.command_id AND relay.phase = 'acknowledged'
)
AND NOT EXISTS (
  SELECT 1 FROM voice_pi_relay_previews preview
  WHERE preview.command_id = NEW.command_id
    AND preview.command_id GLOB 'managed_voice_*'
    AND NEW.method = 'turn.send' AND NEW.target_type = 'turn'
    AND preview.actor_id = NEW.actor_id
    AND preview.consumed_at IS NOT NULL
    AND preview.consumed_at_ms < preview.expires_at_ms
    AND preview.consumed_at = NEW.created_at
    AND preview.managed_confirmation_digest = preview.proof_digest
    AND preview.managed_receipt_json = NEW.result_json
    AND CASE WHEN json_valid(preview.managed_metadata_json) THEN
      json_type(preview.managed_metadata_json) = 'object'
      AND json_extract(preview.managed_metadata_json, '$.action') = 'turn.send'
      AND json_extract(preview.managed_metadata_json, '$.version') = 1
      AND json_type(preview.managed_metadata_json, '$.authorityDigest') = 'text'
      AND length(json_extract(preview.managed_metadata_json, '$.authorityDigest')) = 64
      AND json_extract(preview.managed_metadata_json, '$.authorityDigest') NOT GLOB '*[^a-f0-9]*'
      AND json_extract(preview.managed_metadata_json, '$.actorId') = NEW.actor_id
      AND json_extract(preview.managed_metadata_json, '$.sessionId') = preview.session_id
      AND json_extract(preview.managed_metadata_json, '$.inputDigest') = preview.body_intent_digest
      AND json_extract(preview.managed_metadata_json, '$.requestDigest') = NEW.request_digest
      AND json_extract(NEW.result_json, '$.sessionId') = preview.session_id
      AND json_extract(NEW.result_json, '$.id') = NEW.target_id
      AND json_extract(NEW.result_json, '$.state') = 'queued'
      AND json_extract(NEW.result_json, '$.createdAt') = NEW.created_at
      AND json_extract(NEW.result_json, '$.sessionRevision') =
        CAST(CAST(json_extract(preview.managed_metadata_json, '$.expectedRevision') AS INTEGER) + 1 AS TEXT)
      AND json_type(preview.managed_metadata_json, '$.expectedRevision') = 'text'
      AND json_extract(preview.managed_metadata_json, '$.expectedRevision') GLOB '[1-9]*'
      AND json_extract(preview.managed_metadata_json, '$.expectedRevision') NOT GLOB '*[^0-9]*'
    ELSE 0 END
)
BEGIN
  SELECT RAISE(ABORT, 'voice_pi_relay_preview_command_id_reserved');
END;
`;
