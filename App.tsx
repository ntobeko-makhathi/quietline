import React, {useEffect, useRef, useState} from 'react';
import {
  AppState, FlatList, NativeModules, Pressable, ScrollView, StyleSheet, Switch,
  Text, TextInput, View,
} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {connectQuietline} from './src/native-bridge';
import {createPrekeyDirectory, type PublicBundle} from './src/prekeys';
import {RelayResponseError, type RelayRequest} from './src/relay-transport';
import {createForegroundSync, type SyncStatus} from './src/foreground-sync';
import {createTypingReporter} from './src/typing';

type ChatMessage = {id: string; outgoing: boolean; text: string; status: string};
type Messaging = ReturnType<typeof connectQuietline>;
type RelayProfile = {
  origin: string; local: string; peer: string; slot: 1 | 2;
  readReceipts: boolean; chatOpened: boolean;
};
const colors = {paper: '#f7f5eb', panel: '#fffdf5', ink: '#243d33', muted: '#52665a', green: '#dce8d6'};
const native = NativeModules.QuietlineSignal;
const https = NativeModules.QuietlineHttps;
const nativeRequest: RelayRequest = async (url, options) => {
  if (options.signal.aborted) throw new Error('Relay request expired');
  const result = await https.request(url, options.body ?? null);
  if (options.signal.aborted) throw new Error('Relay request expired');
  return result;
};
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
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeRequested, setCodeRequested] = useState(false);
  const [manualSetup, setManualSetup] = useState(false);
  const [local, setLocal] = useState('');
  const [peer, setPeer] = useState('');
  const [slot, setSlot] = useState<1 | 2>(1);
  const [receipt, setReceipt] = useState(false);
  const [client, setClient] = useState<Messaging>();
  const [setup, setSetup] = useState(true);
  const [restoring, setRestoring] = useState(true);
  const [directory, setDirectory] = useState<ReturnType<typeof createPrekeyDirectory>>();
  const [ownBundle, setOwnBundle] = useState<PublicBundle>();
  const [peerBundle, setPeerBundle] = useState<PublicBundle>();
  const [safetyNumber, setSafetyNumber] = useState('');
  const [peerVerified, setPeerVerified] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [notice, setNotice] = useState('');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>();
  const [syncDetail, setSyncDetail] = useState('');
  const [renewalNeeded, setRenewalNeeded] = useState(false);
  const [renewalOpen, setRenewalOpen] = useState(false);
  const [renewalEmail, setRenewalEmail] = useState('');
  const [renewalCode, setRenewalCode] = useState('');
  const [renewalRequested, setRenewalRequested] = useState(false);
  const [shareTyping, setShareTyping] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const typingReporter = useRef<ReturnType<typeof createTypingReporter> | null>(null);
  const syncController = useRef<ReturnType<typeof createForegroundSync> | null>(null);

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
    await native.configure(local.trim(), peer.trim(), slot, receipt);
    const profile: RelayProfile = await https.saveProfile(
      relay.trim(), deviceToken, local.trim(), peer.trim(), slot, receipt,
    );
    setToken('');
    applyProfile(profile, await native.messages(), await native.peerVerified());
  }

  async function requestEmailCode() {
    if (!email.trim()) throw new Error('Enter the email configured for this device.');
    await https.requestEnrollment(relay.trim(), email.trim());
    setCodeRequested(true);
    setNotice('If this email is enrolled, a code will arrive shortly.');
  }

  async function verifyEmailCode() {
    if (!/^\d{6}$/.test(code.trim())) throw new Error('Enter the six-digit code.');
    const profile: RelayProfile = await https.verifyEnrollment(relay.trim(), email.trim(), code.trim(), receipt);
    setCode('');
    setEmail('');
    await native.configure(profile.local, profile.peer, profile.slot, profile.readReceipts);
    applyProfile(profile, await native.messages(), await native.peerVerified());
  }

  function closeRenewal() {
    setRenewalOpen(false);
    setRenewalRequested(false);
    setRenewalEmail('');
    setRenewalCode('');
  }

  async function requestRenewal() {
    if (!renewalEmail.trim()) throw new Error('Enter the email configured for this device.');
    await https.requestRenewal(renewalEmail.trim());
    setRenewalRequested(true);
    setNotice('If the email matches this device, a code will arrive shortly.');
  }

  async function verifyRenewal() {
    if (!/^\d{6}$/.test(renewalCode.trim())) throw new Error('Enter the six-digit code.');
    await https.verifyRenewal(renewalEmail.trim(), renewalCode.trim());
    closeRenewal();
    setRenewalNeeded(false);
    setSyncStatus(undefined);
    setNotice('Relay access renewed. Syncing…');
    syncController.current?.request();
  }

  function applyProfile(profile: RelayProfile, history: ChatMessage[], verified: boolean) {
    setRelay(profile.origin);
    setLocal(profile.local);
    setPeer(profile.peer);
    setSlot(profile.slot);
    setReceipt(profile.readReceipts);
    setClient(connectQuietline(native, profile.origin, nativeRequest));
    setDirectory(createPrekeyDirectory(profile.origin, nativeRequest));
    setPeerVerified(verified);
    setSetup(!profile.chatOpened || !verified);
    setMessages(history);
  }

  useEffect(() => {
    if (!native || !https) return;
    let mounted = true;
    async function restore() {
      try {
        const profile: RelayProfile | null = await https.restoreProfile();
        if (!profile || !mounted) return;
        await native.configure(profile.local, profile.peer, profile.slot, profile.readReceipts);
        const history = await native.messages();
        const verified = await native.peerVerified();
        if (mounted) applyProfile(profile, history, verified);
      } catch {
        if (mounted) setNotice('Quietline could not restore the saved pairing on this device.');
      } finally {
        if (mounted) setRestoring(false);
      }
    }
    void restore();
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!client || setup) return;
    let mounted = true;
    let typingTimer: ReturnType<typeof setTimeout> | undefined;
    const reporter = createTypingReporter(value => client.reportTyping(value));
    typingReporter.current = reporter;
    function showTyping(remaining = 0) {
      clearTimeout(typingTimer);
      setPeerTyping(remaining > 0);
      if (remaining > 0) typingTimer = setTimeout(() => setPeerTyping(false), remaining);
    }
    const controller = createForegroundSync(async () => {
      try {
        const page = await client.sync();
        if (mounted && (AppState.currentState ?? 'active') === 'active' && page.typingMs !== undefined) {
          showTyping(page.typingMs);
        }
        return page;
      } finally {
        const refreshed = await native.messages();
        if (mounted) setMessages(refreshed);
      }
    }, (status, error) => {
      setSyncStatus(status);
      setRenewalNeeded(status === 'blocked' && error instanceof RelayResponseError && error.status === 401);
      if (status === 'synced') setNotice(previous => previous === 'Relay access renewed. Syncing…' ? '' : previous);
      setSyncDetail(error instanceof Error ? error.message : '');
    }, error => error instanceof RelayResponseError
      && error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status));
    syncController.current = controller;
    controller.setActive((AppState.currentState ?? 'active') === 'active');
    const observer = AppState.addEventListener('change', state => {
      controller.setActive(state === 'active');
      if (state !== 'active') {
        reporter.clear();
        showTyping();
      }
    });
    return () => {
      mounted = false;
      syncController.current = null;
      typingReporter.current = null;
      reporter.clear();
      clearTimeout(typingTimer);
      observer.remove();
      controller.close();
    };
  }, [client, setup]);

  return <SafeAreaView style={styles.screen}>
    <View style={styles.header}><Text style={styles.title}>Quietline</Text><Text style={styles.label}>Android test build</Text></View>
    {!native || !https ? <Text style={styles.notice}>The native modules are unavailable in this build.</Text> :
      restoring ? <Text style={styles.notice}>Restoring this device…</Text> :
      setup ? <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.heading}>Connect two test devices</Text>
        {client && directory ? <>
          <Text style={styles.body}>On both phones, publish your public key and fetch the peer key. Compare the safety number in person or through a trusted channel. Slot A sends the first message.</Text>
          <Action label={ownBundle ? "Retry publishing my key" : "Publish my public key"} disabled={busy}
            onPress={() => void perform(async () => {
              const bundle = ownBundle ?? await native.createPublicBundle() as PublicBundle;
              setOwnBundle(bundle);
              await directory.publish(local.trim().toLowerCase(), bundle);
              setNotice('Public key published.');
            })}/>

          <Action label="Fetch peer key" disabled={busy} onPress={() => void perform(async () => {
            setPeerBundle(undefined);
            setSafetyNumber('');
            const bundle = await directory.lookup(peer.trim().toLowerCase());
            const number = await native.safetyNumber(bundle.identity);
            setPeerBundle(bundle);
            setSafetyNumber(number);
          })}/>
          {!!peerBundle && !!safetyNumber && <>
            <Text style={styles.label}>Compare this safety number on both phones</Text>
            <Text selectable style={styles.bundle}>{safetyNumber.match(/.{1,5}/g)?.join(' ')}</Text>
            <Action label="Safety numbers match" disabled={busy} onPress={() => void perform(async () => {
              await native.confirmPeer(peerBundle, safetyNumber);
              setPeerVerified(true);
              setPeerBundle(undefined);
              setNotice('Peer identity verified.');
            })}/>
          </>}
          <Action label="Open chat" disabled={busy || !peerVerified} onPress={() => void perform(async () => {await https.markChatOpened(); setSetup(false);})}/>
        </> : <>
          <Field label="HTTPS relay URL" value={relay} setValue={setRelay}/>
          {manualSetup ? <>
            <Field label="This device UUID" value={local} setValue={setLocal}/>
            <Field label="Peer device UUID" value={peer} setValue={setPeer}/>
            <Field label="Relay token" value={token} setValue={setToken} secret/>
            <View style={styles.row}>
              <Action label={slot === 1 ? 'Slot A selected' : 'Slot A'} onPress={() => setSlot(1)}/>
              <Action label={slot === 2 ? 'Slot B selected' : 'Slot B'} onPress={() => setSlot(2)}/>
            </View>
          </> : <>
            <Field label="Enrollment email" value={email} setValue={setEmail}/>
            <Action label={codeRequested ? 'Request another code' : 'Email me a code'} disabled={busy}
              onPress={() => void perform(requestEmailCode)}/>
            {codeRequested && <Field label="Six-digit code" value={code} setValue={setCode} secret/>}
          </>}
          <View style={styles.row}><Text style={styles.label}>Send read receipts</Text><Switch value={receipt} onValueChange={setReceipt}/></View>
          {manualSetup
            ? <Action label="Connect device" disabled={busy} onPress={() => void perform(configure)}/>
            : codeRequested && <Action label="Verify code" disabled={busy} onPress={() => void perform(verifyEmailCode)}/>}
          <Action label={manualSetup ? 'Use email enrollment' : 'Use a preconfigured token'} disabled={busy}
            onPress={() => setManualSetup(!manualSetup)}/>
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
              onPress={() => void perform(async () => {await client.markRead(item.id); setMessages(await native.messages()); syncController.current?.request();})}/>}
          </View>}/>
        {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
        {syncStatus === 'retrying' && <Text accessibilityLiveRegion="polite" style={styles.notice}>Sync will retry. Queued messages stay on this device.</Text>}
        {syncStatus === 'blocked' && <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {renewalNeeded ? 'The relay rejected this device’s credential.' : syncDetail}
        </Text>}
        {renewalNeeded && !renewalOpen && <View style={styles.renewalPanel}>
          <Action label="Renew relay access" onPress={() => {setNotice(''); setRenewalOpen(true);}}/>
        </View>}
        {renewalOpen && <ScrollView keyboardShouldPersistTaps="handled" style={styles.renewalPanel}
          contentContainerStyle={styles.renewalFields}>
          <Field label="Paired device email" value={renewalEmail} setValue={setRenewalEmail}/>
          <Action label={renewalRequested ? 'Request another code' : 'Email me a renewal code'} disabled={busy}
            onPress={() => void perform(requestRenewal)}/>
          {renewalRequested && <>
            <Field label="Renewal code" value={renewalCode} setValue={setRenewalCode} secret/>
            <Action label="Verify and reconnect" disabled={busy} onPress={() => void perform(verifyRenewal)}/>
          </>}
          <Action label="Cancel renewal" disabled={busy} onPress={closeRenewal}/>
        </ScrollView>}
        <View style={styles.typingRow}>
          <Text accessibilityLiveRegion="polite" style={styles.label}>{peerTyping ? 'Peer is typing…' : ''}</Text>
          <View style={styles.row}>
            <Text style={styles.label}>Share typing status</Text>
            <Switch accessibilityLabel="Share typing status" value={shareTyping} onValueChange={value => {
              setShareTyping(value);
              typingReporter.current?.enable(value);
            }}/>
          </View>
        </View>
        <View style={styles.composer}>
          <TextInput accessibilityLabel="Message" placeholder="Write a test message…" value={draft}
            maxLength={1000} onChangeText={value => {
              setDraft(value);
              if ((AppState.currentState ?? 'active') === 'active') typingReporter.current?.edited(Boolean(value.trim()));
            }} style={[styles.input, styles.grow]}/>
          <Action label="Send" disabled={!draft.trim() || busy} onPress={() => void perform(async () => {
            await client.sendText(draft.trim()); typingReporter.current?.clear(); setDraft(''); setMessages(await native.messages()); syncController.current?.request();
          })}/>
          <Action label="Sync" disabled={busy} onPress={() => syncController.current?.request()}/>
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
  renewalPanel: {maxHeight: 285, paddingHorizontal: 12},
  renewalFields: {gap: 8},
  typingRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12},
  composer: {flexDirection: 'row', alignItems: 'center', gap: 6, padding: 10},
  grow: {flex: 1, minWidth: 0},
});
