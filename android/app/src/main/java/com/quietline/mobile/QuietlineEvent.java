package com.quietline.mobile;

import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Versioned event body carried inside QuietlineEndpoint's authenticated UUID frame. */
public record QuietlineEvent(Kind kind, String text, UUID target) {
    public enum Kind { TEXT(1), DELIVERED(2), READ(3);
        final int code;
        Kind(int code) { this.code = code; }
    }

    public byte[] encode() throws Exception {
        if (kind == Kind.TEXT) {
            if (text == null || target != null) throw new IllegalArgumentException("Invalid text event");
            var encoded = StandardCharsets.UTF_8.newEncoder().encode(java.nio.CharBuffer.wrap(text));
            if (encoded.remaining() == 0 || encoded.remaining() > 4094) {
                throw new IllegalArgumentException("Invalid text length");
            }
            return ByteBuffer.allocate(2 + encoded.remaining()).put((byte) 1).put((byte) kind.code).put(encoded).array();
        }
        if (kind == null || text != null || target == null) throw new IllegalArgumentException("Invalid receipt event");
        return ByteBuffer.allocate(18).put((byte) 1).put((byte) kind.code)
                .putLong(target.getMostSignificantBits()).putLong(target.getLeastSignificantBits()).array();
    }

    public static QuietlineEvent decode(byte[] data) throws Exception {
        if (data.length < 3 || data.length > 4096 || data[0] != 1) {
            throw new IllegalArgumentException("Unknown or malformed event");
        }
        var payload = ByteBuffer.wrap(data, 2, data.length - 2);
        if (data[1] == 1) {
            String text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT).decode(payload).toString();
            return new QuietlineEvent(Kind.TEXT, text, null);
        }
        if (data.length != 18 || (data[1] != 2 && data[1] != 3)) {
            throw new IllegalArgumentException("Malformed receipt");
        }
        return new QuietlineEvent(data[1] == 2 ? Kind.DELIVERED : Kind.READ, null,
                new UUID(payload.getLong(), payload.getLong()));
    }
}
