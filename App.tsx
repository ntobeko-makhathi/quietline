import React, {useEffect, useRef, useState} from 'react';
import {
  AppState, FlatList, NativeModules, Pressable, ScrollView, StyleSheet, Switch,
  Text, TextInput, View,
} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {connectQuietline} from './src/native-bridge';
import {createPrekeyDirectory, type PublicBundle} from './src/prekeys';
import type {RelayRequest} from './src/relay-transport';

type ChatMessage = {id: string; outgoing: boolean; text: string; status: string};
type Messaging = ReturnType<typeof connectQuietline>;
const colors = {paper: '#f7f5eb', panel: '#fffdf5', ink: '#243d33', muted: '#52665a', green: '#dce8d6'};
const native = NativeModules.QuietlineSignal;
const https = NativeModules.QuietlineHttps;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function Action({label, onPress, disabled = false}: {
  label: string; onPress: () => void; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={[styles.button, disabled && styles.disabled]}>
    <Text style={styles.buttonText}>{label}</Text>
  </Pressable>;
}

function Field({label, value, setValue, secret = false}: {
  label: string; value: string; setValue: (value: string) => void; secret?: boolean;
}) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false}
      value={value} onChangeText={setValue} secureTextEntry={secret} style={styles.input}/>
  </View>;
}

function Quietline() {
  const [relay, setRelay] = useState('');
  const [token, setToken] = useState('');
  const [local, setLocal] = useState('');
  const [peer, setPeer] = useState('');
  const [slot, setSlot] = useState<1 | 2>(1);
  const [receipt, setReceipt] = useState(false);
  const [client, setClient] = useState<Messaging>();
  const [setup, setSetup] = useState(true);
  const [directory, setDirectory] = useState<ReturnType<typeof createPrekeyDirectory>>();
  const [ownBundle, setOwnBundle] = useState<PublicBundle>();
  const [peerBundle, setPeerBundle] = useState<PublicBundle>();
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [notice, setNotice] = useState('');

  async function perform(job: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice('');
    try {
      await job();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Quietline could not complete the operation.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function configure() {
    const deviceToken = token.trim();
    if (!uuid.test(local.trim()) || !uuid.test(peer.trim()) || !/^[\da-f]{64}$/i.test(deviceToken)) {
      throw new Error('Enter two device UUIDs and the 64-character relay token for this slot.');
    }
    const request: RelayRequest = async (url, options) => {
        if (options.signal.aborted) throw new Error('Relay request expired');
        const result = await https.request(url, options.headers.Authorization, options.body ?? null);
        if (options.signal.aborted) throw new Error('Relay request expired');
        return result;
      };
    const messaging = connectQuietline(native, relay.trim(), async () => deviceToken, request);
    const prekeys = createPrekeyDirectory(relay.trim(), request, deviceToken);
    await native.configure(local.trim(), peer.trim(), slot, receipt);
    setToken('');
    setClient(messaging);
    setDirectory(prekeys);
    setMessages(await native.messages());
  }

  async function sync(messaging: Messaging) {
    try {
      for (let page = 0; page < 8; page++) {
        const result = await messaging.sync();
        if (!result.more) return;
      }
      setNotice('More events are pending. Sync again to continue.');
    } finally {
      setMessages(await native.messages());
    }
  }

  useEffect(() => {
    if (!client || setup) return;
    const observer = AppState.addEventListener('change', state => {
      if (state === 'active') void perform(() => sync(client));
    });
    return () => observer.remove();
  }, [client, setup]);

  return <SafeAreaView style={styles.screen}>
    <View style={styles.header}><Text style={styles.title}>Quietline</Text><Text style={styles.label}>Android test build</Text></View>
    {!native || !https ? <Text style={styles.notice}>The native modules are unavailable in this build.</Text> :
      setup ? <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.heading}>Connect two test devices</Text>
        {client && directory ? <>
          <Text style={styles.body}>On a new pair, publish from the receiving phone. On the sending phone, fetch the peer key and compare it through a trusted channel before accepting it.</Text>
          <Action label={ownBundle ? "Retry publishing my key" : "Publish my public key"} disabled={busy}
            onPress={() => void perform(async () => {
              const bundle = ownBundle ?? await native.createPublicBundle() as PublicBundle;
              setOwnBundle(bundle);
              await directory.publish(local.trim().toLowerCase(), bundle);
              setNotice('Public key published.');
            })}/>
          {!!ownBundle && <Text selectable style={styles.bundle}>My identity key: {ownBundle.identity}</Text>}
          <Action label="Fetch peer key" disabled={busy} onPress={() => void perform(async () => {
            setPeerBundle(undefined);
            setPeerBundle(await directory.lookup(peer.trim().toLowerCase()));
          })}/>
          {!!peerBundle && <>
            <Text selectable style={styles.bundle}>Peer identity key: {peerBundle.identity}</Text>
            <Action label="Accept verified peer key" disabled={busy} onPress={() => void perform(async () => {
              await native.establish(peerBundle);
              setPeerBundle(undefined);
              setNotice('Peer key accepted.');
            })}/>
          </>}
          <Action label="Open chat" disabled={busy} onPress={() => {setSetup(false); void perform(() => sync(client));}}/>
        </> : <>
          <Field label="HTTPS relay URL" value={relay} setValue={setRelay}/>
          <Field label="This device UUID" value={local} setValue={setLocal}/>
          <Field label="Peer device UUID" value={peer} setValue={setPeer}/>
          <Field label="Relay token" value={token} setValue={setToken} secret/>
          <View style={styles.row}>
            <Action label={slot === 1 ? 'Slot A selected' : 'Slot A'} onPress={() => setSlot(1)}/>
            <Action label={slot === 2 ? 'Slot B selected' : 'Slot B'} onPress={() => setSlot(2)}/>
          </View>
          <View style={styles.row}><Text style={styles.label}>Send read receipts</Text><Switch value={receipt} onValueChange={setReceipt}/></View>
          <Action label="Connect device" disabled={busy} onPress={() => void perform(configure)}/>
        </>}
        {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
      </ScrollView> : client && <>
        <FlatList data={messages} keyExtractor={item => (item.outgoing ? 'out-' : 'in-') + item.id}
          contentContainerStyle={styles.content}
          ListEmptyComponent={<Text style={styles.body}>Send sample text or sync to check your inbox.</Text>}
          renderItem={({item}) => <View style={[styles.bubble, item.outgoing && styles.outgoing]}>
            <Text style={styles.body}>{item.text}</Text>
            {item.outgoing && <Text style={styles.label}>{item.status}</Text>}
            {!item.outgoing && receipt && item.status !== 'read' && <Action label="Mark as read" disabled={busy}
              onPress={() => void perform(async () => {await client.markRead(item.id); await sync(client);})}/>}
          </View>}/>
        {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
        <View style={styles.composer}>
          <TextInput accessibilityLabel="Message" placeholder="Write a test message…" value={draft}
            maxLength={1000} onChangeText={setDraft} style={[styles.input, styles.grow]}/>
          <Action label="Send" disabled={!draft.trim() || busy} onPress={() => void perform(async () => {
            await client.sendText(draft.trim()); setDraft(''); await sync(client);
          })}/>
          <Action label="Sync" disabled={busy} onPress={() => void perform(() => sync(client))}/>
        </View>
      </>}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><Quietline/></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: colors.paper},
  header: {paddingHorizontal: 24, paddingVertical: 16, borderBottomWidth: 1, borderColor: colors.green},
  title: {fontSize: 26, fontWeight: '800', color: colors.ink},
  heading: {fontSize: 22, fontWeight: '700', color: colors.ink},
  body: {fontSize: 16, color: colors.ink, lineHeight: 23},
  label: {fontSize: 14, color: colors.muted},
  content: {padding: 20, gap: 12},
  field: {gap: 5},
  input: {minHeight: 46, borderWidth: 1, borderColor: '#aab9ac', borderRadius: 12, paddingHorizontal: 12, color: colors.ink, backgroundColor: colors.panel},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12},
  button: {alignSelf: 'flex-start', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: colors.ink},
  buttonText: {color: colors.panel, fontWeight: '700'},
  disabled: {opacity: 0.45},
  bubble: {alignSelf: 'flex-start', padding: 12, borderRadius: 14, maxWidth: '86%', gap: 5, backgroundColor: colors.panel},
  outgoing: {alignSelf: 'flex-end', backgroundColor: colors.green},
  bundle: {backgroundColor: colors.panel, padding: 12, color: colors.ink},
  notice: {paddingHorizontal: 20, paddingVertical: 8, color: colors.ink},
  composer: {flexDirection: 'row', alignItems: 'center', gap: 6, padding: 10},
  grow: {flex: 1, minWidth: 0},
});
