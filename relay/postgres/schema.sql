CREATE SCHEMA IF NOT EXISTS quietline;

CREATE TABLE IF NOT EXISTS quietline.direct_conversations (
    id uuid PRIMARY KEY,
    next_seq bigint NOT NULL DEFAULT 1 CHECK (next_seq > 0)
);

CREATE TABLE IF NOT EXISTS quietline.direct_members (
    conversation_id uuid NOT NULL REFERENCES quietline.direct_conversations(id),
    device_id uuid NOT NULL,
    slot smallint NOT NULL CHECK (slot IN (1, 2)),
    acknowledged bigint NOT NULL DEFAULT 0 CHECK (acknowledged >= 0),
    PRIMARY KEY (conversation_id, device_id),
    UNIQUE (conversation_id, slot)
);

CREATE TABLE IF NOT EXISTS quietline.direct_sends (
    conversation_id uuid NOT NULL,
    sender_device uuid NOT NULL,
    client_id uuid NOT NULL,
    seq bigint NOT NULL CHECK (seq > 0),
    payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
    PRIMARY KEY (conversation_id, sender_device, client_id),
    UNIQUE (conversation_id, seq),
    FOREIGN KEY (conversation_id, sender_device)
        REFERENCES quietline.direct_members(conversation_id, device_id)
);

CREATE TABLE IF NOT EXISTS quietline.direct_envelopes (
    conversation_id uuid NOT NULL,
    seq bigint NOT NULL,
    recipient_device uuid NOT NULL,
    protocol text NOT NULL CHECK (protocol IN ('signal', 'prekey')),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 16500),
    PRIMARY KEY (conversation_id, seq),
    FOREIGN KEY (conversation_id, seq) REFERENCES quietline.direct_sends(conversation_id, seq),
    FOREIGN KEY (conversation_id, recipient_device)
        REFERENCES quietline.direct_members(conversation_id, device_id)
);

CREATE INDEX IF NOT EXISTS direct_mailbox_order
    ON quietline.direct_envelopes (conversation_id, recipient_device, seq);
