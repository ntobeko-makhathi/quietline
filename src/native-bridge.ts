import { createMessaging, type NativeStore } from './messaging.ts';
import { createRelayTransport, type RelayRequest } from './relay-transport.ts';

const storeMethods = [
  'encryptAndQueueText', 'nextOutbound', 'markAccepted', 'inboxCursor',
  'applyInbound', 'queueReadReceipt',
] as const;

function isNativeStore(value: unknown): value is NativeStore {
  if (!value || typeof value !== 'object') return false;
  const module = value as Record<string, unknown>;
  return storeMethods.every(method => typeof module[method] === 'function');
}

export function connectQuietline(
  signalModule: unknown,
  relayUrl: string,
  deviceToken: () => Promise<string>,
  nativeRequest: RelayRequest,
) {
  if (!isNativeStore(signalModule)) {
    throw new Error('Quietline requires the complete native Signal module');
  }
  return createMessaging(signalModule, createRelayTransport(relayUrl, deviceToken, nativeRequest));
}
