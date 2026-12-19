// A webhook receiver for Accoclix booking events. Node 18 or newer, no packages.
//
//   ACCOCLIX_WEBHOOK_SECRET=whsec_... PORT=3000 node server.mjs
//
// The hotel enters the https address of this receiver in the PMS (Settings → Reservations & guests → Booking engine →
// Advanced → Webhook) and gives you the secret it shows. "Send a test" there sends a ping.
import crypto from 'node:crypto';
import http from 'node:http';

const SECRET = process.env.ACCOCLIX_WEBHOOK_SECRET;
const PORT = Number(process.env.PORT || 3000);
const PATH = process.env.WEBHOOK_PATH || '/accoclix/webhook';
if (!SECRET) {
  console.error('Set ACCOCLIX_WEBHOOK_SECRET to the whsec_… secret from the PMS.');
  process.exit(1);
}

// Event ids already handled. Keep them in your database in production: events can arrive more than once.
const seen = new Set();

function verify(rawBody, header, secret, toleranceSeconds = 300, now = Date.now() / 1000) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.trim().split('=', 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(now - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  const given = Buffer.from(parts.v1 || '', 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function handle(event) {
  const b = event.booking;
  switch (event.type) {
    case 'ping':
      console.log('ping from the PMS: the webhook works');
      break;
    case 'booking.created': // status confirmed, pending or awaiting_payment
    case 'booking.paid':
    case 'booking.confirmed':
    case 'booking.cancelled':
    case 'booking.expired':
      // Trust b.status for the current state: events can come out of order.
      console.log(`${event.type}: ${b.confirmation_code} is ${b.status}, ${b.total} ${b.currency}, ${b.check_in} → ${b.check_out}`);
      // For an ad conversion on booking.confirmed: b.total, b.currency, b.attribution, and the hashed
      // b.email_sha256 / b.phone_sha256 (the guest is never named).
      break;
    default:
      console.log(`${event.type}: not handled`); // new event types may come; answer 2xx anyway
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== PATH) {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > 1_000_000) req.destroy(); // events are small
    else chunks.push(c);
  });
  req.on('end', () => {
    const raw = Buffer.concat(chunks); // the bytes as received: never re-serialised JSON
    if (!verify(raw, req.headers['x-accoclix-signature'], SECRET)) {
      res.writeHead(400).end('bad signature');
      return;
    }
    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }
    // Answer within 10 seconds, then do the work. A failed answer is sent again later.
    res.writeHead(204).end();
    if (seen.has(event.id)) return;
    seen.add(event.id);
    handle(event).catch((err) => console.error(`event ${event.id}:`, err));
  });
});

server.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}${PATH}`));
