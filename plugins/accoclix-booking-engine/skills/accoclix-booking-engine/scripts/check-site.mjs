#!/usr/bin/env node
// Checks an Accoclix booking site from start to finish before you build on it:
// the configuration, CORS for your website, room types, a free date, a search, a quote and a dry-run booking.
// Nothing is booked, charged or emailed. Node 18 or newer, no packages.
//
//   node check-site.mjs --slug my-hotel --origin https://www.hotel.lv
//
// Options:
//   --slug <slug>        the hotel's booking site (required)
//   --origin <origin>    your website, e.g. https://www.hotel.lv or http://localhost:4321 (checks CORS and return_url)
//   --base <url>         the PMS address (default https://new.accoclix.com)
//   --date <YYYY-MM-DD>  the check-in to try (default: the first free date the calendar finds)
//   --nights <n>         default 2
//   --adults <n>         default 2
//   --children <n>       default 0
//   --lang <code>        default: the site's default language
//   --no-booking         skip the dry-run booking (it counts toward the limit of 5 bookings a minute)

const args = parseArgs(process.argv.slice(2));
if (!args.slug || args.help) {
  console.log('Usage: node check-site.mjs --slug <slug> [--origin https://www.hotel.lv] [--base https://new.accoclix.com]\n' +
    '       [--date YYYY-MM-DD] [--nights 2] [--adults 2] [--children 0] [--lang en] [--no-booking]');
  process.exit(args.help ? 0 : 2);
}

const BASE = String(args.base || 'https://new.accoclix.com').replace(/\/+$/, '');
const API = `${BASE}/api/v1/public/sites/${encodeURIComponent(args.slug)}`;
const ORIGIN = args.origin ? String(args.origin).replace(/\/+$/, '') : null;
const NIGHTS = int(args.nights, 2);
const ADULTS = int(args.adults, 2);
const CHILDREN = int(args.children, 0);

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
let failed = 0;
let warned = 0;
const ok = (msg) => console.log(`${paint(32, '✔')} ${msg}`);
const bad = (msg, ...help) => { failed++; console.log(`${paint(31, '✖')} ${msg}`); help.forEach((h) => console.log(`    ${h}`)); };
const warn = (msg, ...help) => { warned++; console.log(`${paint(33, '!')} ${msg}`); help.forEach((h) => console.log(`    ${h}`)); };
const info = (msg) => console.log(`  ${paint(2, msg)}`);
const title = (msg) => console.log(`\n${paint(1, msg)}`);

main().catch((err) => {
  bad(`Stopped: ${err.message}`);
  finish();
});

async function main() {
  console.log(paint(1, `Accoclix booking site "${args.slug}" at ${BASE}`));

  // 1. The configuration
  title('1. Configuration');
  const lang0 = args.lang ? `?lang=${encodeURIComponent(args.lang)}` : '';
  const conf = await call('GET', lang0);
  if (!conf.ok) {
    if (conf.status === 404) return stop('No booking site at this slug, or it is switched off.',
      'Check the slug with the hotel. It is in the PMS under Settings → Reservations & guests → Booking engine.');
    if (conf.body?.code === 'site_not_ready') return stop('The hotel has not finished setting up online booking.',
      'The booking site page in the PMS lists what is missing.');
    return stop(`The configuration answered ${describe(conf)}.`);
  }
  const c = conf.body;
  const lang = args.lang || c.default_language || 'en';
  ok(`${c.hotel?.name || 'The hotel'}: ${c.currency ? `${c.currency}, ` : ''}languages ${(c.languages || []).join(', ')} (default ${c.default_language})`);
  info(`hotel's today ${c.options?.today} (${c.hotel?.time_zone || 'time zone not given'}), check-in ${c.hotel?.check_in_time || '?'}, ` +
    `check-out ${c.hotel?.check_out_time || '?'}`);
  info(`same-day check-in ${c.options?.allow_same_day_check_in ? 'yes' : 'no'}, at most ${c.options?.max_nights} nights, ` +
    `${c.options?.booking_window_days} days ahead, up to ${c.max_rooms} room(s) per booking`);
  const pay = Number(c.options?.pay_online_percent || 0);
  info(pay > 0 ? `paid online: ${pay} % when booking (a rate plan may have its own share)` : 'paid at the hotel (no online payment set for the site)');
  info(`form: ${(c.fields || []).map((f) => f.key + (f.required ? '*' : '')).join(', ')}` +
    (c.questions?.length ? `; questions: ${c.questions.map((q) => q.key + (q.required ? '*' : '')).join(', ')}` : ''));
  info(`extras ${c.extras?.length || 0}, promo codes ${c.has_promo_codes ? 'yes' : 'no'}, gift cards ${c.takes_gift_cards ? 'yes' : 'no'}, ` +
    `website visit counting ${c.website_stats?.enabled ? 'on' : 'off'}`);
  if (c.languages && args.lang && !c.languages.includes(args.lang)) {
    warn(`"${args.lang}" is not one of the site's languages; the API answers in ${c.lang || c.default_language}.`);
  }
  if (!c.policies || !Object.values(c.policies).some(Boolean)) {
    warn('The hotel shows no booking policies. The guest still has to accept_policies; show a short line instead.');
  }

  // 2. CORS
  title('2. Your website (CORS)');
  if (!ORIGIN) {
    warn('No --origin given, so CORS is not checked.',
      'Browser calls only work from origins the hotel allowed. Run again with --origin https://your-site');
  } else if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(ORIGIN)) {
    bad(`"${ORIGIN}" is not an origin. Give the scheme and host only, e.g. https://www.hotel.lv or http://localhost:4321`);
  } else {
    const get = await call('GET', lang0, undefined, { Origin: ORIGIN });
    const acao = get.headers.get('access-control-allow-origin');
    const pre = await raw('OPTIONS', '/quote', undefined, {
      Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
    });
    const preOk = pre.status < 300 && pre.headers.get('access-control-allow-origin') === ORIGIN;
    if (acao === ORIGIN && preOk) {
      ok(`${ORIGIN} may call the API from a browser (GET and POST).`);
    } else {
      bad(`${ORIGIN} is not on the hotel's list of allowed website origins.`,
        'The hotel adds it in the PMS: Settings → Reservations & guests → Booking engine → Website embed & API → Your websites (custom pages).',
        'Give the exact origin (scheme, host and port; no path). A change can take a minute to apply.',
        'Calls from your own server need no CORS entry.');
    }
  }

  // 3. Room types
  title('3. Room types');
  const rt = await call('GET', `/room-types?lang=${lang}`);
  if (!rt.ok) return stop(`Room types answered ${describe(rt)}.`);
  const types = rt.body || [];
  if (!types.length) {
    bad('No room type has a rate plan sold online.', 'The hotel ticks the rate plans to sell online in the PMS.');
  } else {
    ok(`${types.length} room type(s): ${types.map((t) => `${t.name} (#${t.id})`).join(', ')}`);
    const noCap = types.filter((t) => !t.max_adults || !t.max_occupancy);
    if (noCap.length) {
      warn(`Never offered, because the guests a room takes are not set: ${noCap.map((t) => t.name).join(', ')}.`,
        'The hotel sets them in the PMS under Settings → Rooms & rates → Room types.');
    }
    const noPhotos = types.filter((t) => !(t.images || []).length);
    if (noPhotos.length) info(`no photos yet: ${noPhotos.map((t) => t.name).join(', ')}`);
    const bedChoice = types.filter((t) => t.bed_choice);
    if (bedChoice.length) info(`the guest picks the beds (bed_preference): ${bedChoice.map((t) => t.name).join(', ')}`);
    info(`room information the hotel wants on its website: ${JSON.stringify(c.room_info || {})}`);
  }

  // 4. A free date
  title('4. A free date');
  const today = c.options?.today;
  let checkIn = args.date;
  if (checkIn && !/^\d{4}-\d{2}-\d{2}$/.test(checkIn)) return stop('--date must be YYYY-MM-DD.');
  if (!checkIn) {
    const from = today;
    const to = addDays(from, 61);
    const cal = await call('GET', `/calendar?from=${from}&to=${to}&adults=${ADULTS}&children=${CHILDREN}`);
    if (!cal.ok) return stop(`The calendar answered ${describe(cal)}.`);
    const days = cal.body.days || [];
    const byDate = new Map(days.map((d) => [d.date, d]));
    for (const d of days) {
      if (!d.available || d.closed_to_arrival || (d.min_stay && d.min_stay > NIGHTS)) continue;
      let fits = true;
      for (let i = 1; i < NIGHTS; i++) {
        const n = byDate.get(addDays(d.date, i));
        if (!n || !n.available) { fits = false; break; }
      }
      const out = byDate.get(addDays(d.date, NIGHTS));
      if (fits && !(out && out.closed_to_departure)) { checkIn = d.date; break; }
    }
    if (!checkIn) {
      return stop(`The calendar has no ${NIGHTS}-night stay for ${ADULTS} adult(s) in the next 62 days.`,
        'Try --nights 1, other --adults, or a later --date. Also check that the hotel has prices and free rooms.');
    }
    const first = byDate.get(checkIn);
    ok(`First free ${NIGHTS}-night stay: ${checkIn}` +
      (first.from_nightly != null ? `, from ${money(first.from_nightly, cal.body.currency || c.currency, lang)} a night` : ''));
  } else {
    info(`using --date ${checkIn}`);
  }
  const checkOut = addDays(checkIn, NIGHTS);

  // 5. Search
  title(`5. Search ${checkIn} → ${checkOut}, ${ADULTS} adult(s)${CHILDREN ? `, ${CHILDREN} child(ren)` : ''}`);
  const av = await call('GET', `/availability?check_in=${checkIn}&check_out=${checkOut}&adults=${ADULTS}&children=${CHILDREN}&lang=${lang}`);
  if (!av.ok) return stop(`The search answered ${describe(av)}.`);
  const offers = av.body.offers || [];
  const bookable = offers.filter((o) => o.bookable).sort((a, b) => a.total - b.total);
  if (!offers.length) return stop('No offers for these dates and guests.', 'Try another --date or fewer --adults.');
  ok(`${offers.length} offer(s), ${bookable.length} bookable`);
  for (const o of offers.slice(0, 8)) {
    const why = o.bookable ? '' : `  not bookable: ${(o.restriction_details || []).map((r) => r.code + (r.nights ? ` ${r.nights}` : '')).join(', ')}`;
    info(`${o.room_type_name} · ${o.rate_plan_name} (#${o.rate_plan_id}): ${money(o.total, o.currency, lang)} · ` +
      `${o.payment?.name || ''}${o.cancellation ? ` · ${o.cancellation.name}` : ''}${why}`);
  }
  if (!bookable.length) return stop('None of the offers can be booked for these dates.');
  const offer = bookable[0];

  // 6. Quote
  title('6. Quote');
  const qBody = { check_in: checkIn, check_out: checkOut, adults: ADULTS, children: CHILDREN, rate_plan_id: offer.rate_plan_id, extras: [], lang };
  const quote = await call('POST', '/quote', qBody);
  if (!quote.ok) return stop(`The quote answered ${describe(quote)}.`);
  const q = quote.body;
  ok(`${offer.room_type_name} · ${offer.rate_plan_name}: total ${money(q.total, q.currency, lang)}` +
    (q.city_tax?.total ? ` (city tax ${money(q.city_tax.total, q.currency, lang)})` : ''));
  info(`payment: ${q.payment?.kind}${q.payment?.amount_now != null ? `, ${money(q.payment.amount_now, q.currency, lang)} when booking` : ''}` +
    `${q.payment?.card_required ? ', card as guarantee (nothing charged)' : ''}`);

  // 7. Dry-run booking
  title('7. Dry-run booking (nothing is booked)');
  if (args['no-booking']) {
    warn('Skipped (--no-booking).');
    return finish();
  }
  const guest = testGuest(c);
  const answers = testAnswers(c.questions || []);
  const body = {
    ...qBody, guest, answers, accept_policies: true, expected_total: q.total, dry_run: true,
    idempotency_key: `check${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
    ...(ORIGIN ? { return_url: `${ORIGIN}/booking/done/` } : {}),
  };
  const bk = await call('POST', '/bookings', body, ORIGIN ? { Origin: ORIGIN } : {});
  if (bk.ok && bk.body.status === 'test') {
    ok(`The booking would go through: ${bk.body.confirmation_code}, total ${money(bk.body.total, bk.body.currency, lang)}` +
      (bk.body.amount_to_pay ? `, ${money(bk.body.amount_to_pay, bk.body.currency, lang)} paid online when booking` : '') +
      (bk.body.card_guarantee ? ', the guest leaves a card as a guarantee' : ''));
    if (bk.body.amount_to_pay || bk.body.card_guarantee) {
      info('A real booking answers awaiting_payment with pay_url: your return page must handle ?code&session_id and ?code&hold&cancelled=1.');
    }
    if (ORIGIN) ok(`return_url ${ORIGIN}/booking/done/ is accepted.`);
  } else if (bk.body?.code === 'email_code_needed') {
    warn('This booking would need a code from the guest\'s email first (email_code_needed).',
      'Nothing is wrong with the site; the test guest looked unusual. Your flow must handle this code (see SKILL.md, Errors).');
  } else if (bk.body?.code === 'return_url_not_allowed') {
    bad(`return_url ${ORIGIN}/booking/done/ is not on an allowed origin.`, 'The hotel adds the origin under Your websites (custom pages).');
  } else if (bk.status === 429) {
    warn(`Rate limited: wait ${bk.headers.get('retry-after') || 60} seconds and run again, or use --no-booking.`);
  } else {
    bad(`The dry-run booking answered ${describe(bk)}.`,
      ...(bk.body?.errors || []).map((e) => `${e.field}: ${e.code} (${e.message || ''})`));
  }
  finish();
}

function finish() {
  console.log('');
  if (failed) {
    console.log(paint(31, `${failed} problem(s) to fix${warned ? `, ${warned} note(s)` : ''}.`));
  } else {
    console.log(paint(32, `All good${warned ? `, with ${warned} note(s)` : ''}.`) +
      ' Next: build the flow ("The flow" in SKILL.md) and test it with dry_run: true.');
  }
  process.exit(failed ? 1 : 0);
}

function stop(msg, ...help) {
  bad(msg, ...help);
  finish();
}

async function call(method, path, body, headers = {}) {
  const res = await raw(method, path, body, headers);
  let parsed = null;
  try { parsed = res.text ? JSON.parse(res.text) : null; } catch { parsed = null; }
  return { ...res, body: parsed };
}

async function raw(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new Error(`${method} ${API + path}: ${err.cause?.message || err.message}`);
  }
  const text = await res.text();
  return { ok: res.ok, status: res.status, headers: res.headers, text };
}

function describe(res) {
  const b = res.body;
  if (b && typeof b === 'object' && b.code) return `${res.status} ${b.code}${b.field ? ` (${b.field})` : ''}: ${typeof b.detail === 'string' ? b.detail : ''}`;
  return `${res.status} ${String(res.text || '').slice(0, 200)}`;
}

function testGuest(conf) {
  const guest = {};
  for (const f of conf.fields || []) {
    const k = f.key;
    if (k === 'customer_name') guest[k] = 'Test Guest';
    else if (k === 'email') guest[k] = 'test.guest@example.com';
    else if (k === 'phone') guest[k] = '+371 2000 0000';
    else if (k === 'country') guest[k] = conf.hotel?.country_code || 'LV';
    else if (k === 'special_requests') guest[k] = '';
    else guest[k] = 'Test';
  }
  guest.customer_name ||= 'Test Guest';
  guest.country ||= conf.hotel?.country_code || 'LV';
  return guest;
}

function testAnswers(questions) {
  const answers = {};
  for (const q of questions) {
    if (!q.required) continue;
    if (q.type === 'yes_no') answers[q.key] = 'no';
    else if (q.type === 'choice') answers[q.key] = (q.options || [])[0];
    else answers[q.key] = 'Test';
  }
  return answers;
}

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function money(amount, currency, lang) {
  try { return new Intl.NumberFormat(lang, { style: 'currency', currency: currency || 'EUR' }).format(amount); } catch { return `${amount} ${currency || ''}`.trim(); }
}

function int(v, d) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
}

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith('--')) continue;
    const [k, v] = a.slice(2).split('=', 2);
    if (v !== undefined) out[k] = v;
    else if (list[i + 1] && !list[i + 1].startsWith('--')) out[k] = list[++i];
    else out[k] = true;
  }
  return out;
}
