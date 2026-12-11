import type {RelayRequest} from './relay-transport';

export type PublicBundle = {
  registrationId: number;
  deviceId: number;
  preKeyId: number;
  signedPreKeyId: number;
  kyberId: number;
  preKey: string;
  signedPreKey: string;
  signature: string;
  identity: string;
  kyberKey: string;
  kyberSignature: string;
};

export function createPrekeyDirectory(origin: string, request: RelayRequest, token: string) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Configure a clean HTTPS relay URL.');
  }
  const base = url.href.replace(/\/$/, '');

  async function call(query = '', body?: object) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await request(base + '/prekeys' + query, {
        headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
        body: body && JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.status === 404) throw new Error('The directory or peer bundle is unavailable.');
      if (response.status === 409) throw new Error('The relay has a newer bundle or a different identity for this device.');
      if (response.status !== 200) throw new Error('Prekey request failed (' + response.status + ').');
      return JSON.parse(response.body);
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async publish(deviceId: string, bundle: PublicBundle) {
      const result = await call('', {deviceId, bundle});
      if (result?.deviceId !== deviceId || result.generation !== bundle.preKeyId) {
        throw new Error('Unexpected prekey acknowledgement.');
      }
    },
    async lookup(peerId: string): Promise<PublicBundle> {
      const result = await call('?peer=' + encodeURIComponent(peerId));
      if (result?.deviceId !== peerId || typeof result?.bundle?.identity !== 'string') {
        throw new Error('Unexpected peer bundle.');
      }
      return result.bundle;
    },
  };
}
