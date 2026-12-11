import { createRelay } from './relay.mjs';
const tokens = [process.env.QUIETLINE_DEVICE_A, process.env.QUIETLINE_DEVICE_B];
if (tokens.some(token => !token)) throw new Error('Set both device tokens before running the relay.');
const ids = [process.env.QUIETLINE_DEVICE_A_UUID, process.env.QUIETLINE_DEVICE_B_UUID];
const server = createRelay(process.env.QUIETLINE_DB ?? 'quietline.sqlite', tokens, ids.some(Boolean) ? ids : undefined);
server.listen(8787, '127.0.0.1', () => console.log('Quietline relay listening on http://127.0.0.1:8787'));
