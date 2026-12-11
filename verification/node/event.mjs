const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function uuidBytes(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid event UUID');
  return Buffer.from(id.replaceAll('-', ''), 'hex');
}
export function readUuid(data) {
  if (data.length !== 16) throw new Error('Invalid event UUID length');
  const id = Buffer.from(data).toString('hex');
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

const kinds = new Map([['text', 1], ['delivered', 2], ['read', 3]]);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function encodeFrame(id, event) {
  const type = kinds.get(event.type);
  if (!type) throw new Error('Unknown event type');
  let content;
  if (type === 1) {
    if (typeof event.text !== 'string' || event.target !== undefined) throw new Error('Invalid text event');
    content = Buffer.from(event.text, 'utf8');
    if (!content.length || content.length > 4094 || utf8.decode(content) !== event.text) {
      throw new Error('Invalid UTF-8 text');
    }
  } else {
    if (event.text !== undefined) throw new Error('Invalid receipt event');
    content = uuidBytes(event.target);
  }
  return Buffer.concat([uuidBytes(id), Buffer.from([1, type]), content]);
}

export function decodeFrame(bytes, expectedId) {
  if (bytes.length < 19 || bytes.length > 4112 || bytes[16] !== 1) throw new Error('Malformed event frame');
  const id = readUuid(bytes.subarray(0, 16));
  if (id !== expectedId.toLowerCase()) throw new Error('Message ID authentication failed');
  const payload = bytes.subarray(18);
  if (bytes[17] === 1) return { type: 'text', text: utf8.decode(payload) };
  if (bytes[17] === 2 || bytes[17] === 3) {
    return { type: bytes[17] === 2 ? 'delivered' : 'read', target: readUuid(payload) };
  }
  throw new Error('Unknown event type');
}
