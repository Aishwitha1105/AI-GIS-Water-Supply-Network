-- Store normalized complaint photographs privately and transactionally.
-- Existing metadata-only rows, if any, are retained without inventing image bytes.
ALTER TABLE citizen.complaint_attachments
    ADD COLUMN image_bytes BYTEA;

ALTER TABLE citizen.complaint_attachments
    ADD CONSTRAINT complaint_attachment_image_consistency CHECK (
        image_bytes IS NULL OR (
            mime_type = 'image/jpeg'
            AND octet_length(image_bytes) = size_bytes
            AND size_bytes BETWEEN 1 AND 2097152
        )
    );

CREATE UNIQUE INDEX complaint_attachment_photo_hash_unique
    ON citizen.complaint_attachments(complaint_id, sha256)
    WHERE image_bytes IS NOT NULL;