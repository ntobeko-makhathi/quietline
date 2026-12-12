import { spawn } from 'node:child_process';
import { createRelay } from './relay.mjs';

const tokens = [process.env.QUIETLINE_DEVICE_A, process.env.QUIETLINE_DEVICE_B];
const ids = [process.env.QUIETLINE_DEVICE_A_UUID, process.env.QUIETLINE_DEVICE_B_UUID];
const secret = process.env.QUIETLINE_OTP_SECRET;
const sender = process.env.QUIETLINE_MAIL_FROM;
const mailer = process.env.QUIETLINE_SENDMAIL ?? '/usr/sbin/sendmail';

function deliver(email, code) {
  return new Promise((resolve, reject) => {
    const child = spawn(mailer, ['-t', '-oi'], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 8000 });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('exit', status => status === 0 ? resolve() : reject(new Error('Mail delivery failed')));
    child.stdin.end([
      'From: ' + sender, 'To: ' + email, 'Subject: Quietline enrollment code',
      'Content-Type: text/plain; charset=UTF-8', '',
      'Your Quietline enrollment code is ' + code + '. It expires in 10 minutes.',
    ].join('\r\n') + '\r\n');
  });
}

if (secret && (!sender || !/^[^\s<>@]+@[^\s<>@]+$/.test(sender))) {
  throw new Error('Set a valid QUIETLINE_MAIL_FROM address for enrollment mode.');
}

const enrollment = secret ? {
  secret,
  emails: [process.env.QUIETLINE_DEVICE_A_EMAIL ?? '', process.env.QUIETLINE_DEVICE_B_EMAIL ?? ''],
  deliver,
} : undefined;

const connectionString = process.env.QUIETLINE_PG_URL;
const conversationId = process.env.QUIETLINE_PG_CONVERSATION;
if (Boolean(connectionString) !== Boolean(conversationId)) {
  throw new Error('Set both QUIETLINE_PG_URL and QUIETLINE_PG_CONVERSATION to enable PostgreSQL delivery.');
}

let postgres;
try {
  if (connectionString) {
    const { openPostgresDelivery } = await import('./postgres/node-pg.mjs');
    postgres = openPostgresDelivery({connectionString, connectionTimeoutMillis: 5000, statement_timeout: 10000});
    await postgres.delivery.createConversation(conversationId, ...ids);
  }
  const server = createRelay(process.env.QUIETLINE_DB ?? 'quietline.sqlite', tokens,
    ids.some(Boolean) ? ids : undefined, enrollment, Date.now,
    postgres && {conversationId, delivery: postgres.delivery});
  server.on('close', () => { void postgres?.close(); });
  server.listen(8787, '127.0.0.1', () => console.log('Quietline relay listening on http://127.0.0.1:8787'));
  process.once('SIGTERM', () => server.close());
  process.once('SIGINT', () => server.close());
} catch (error) {
  await postgres?.close();
  throw error;
}
