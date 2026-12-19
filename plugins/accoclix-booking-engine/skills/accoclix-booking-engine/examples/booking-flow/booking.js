// An Accoclix booking flow with no framework: search → choose → details → quote → book → pay → back.
// Take the logic into your own stack. The API is described in references/api.md.
//
// The page is also the return_url, so it handles the guest's way back from the payment page when it loads.
// With data-dry-run="true" on the root element, bookings are only checked (dry_run): nothing is booked.

const root = document.getElementById('accoclix-booking');
const CONFIG = {
  base: (root.dataset.base || 'https://new.accoclix.com').replace(/\/+$/, ''),
  slug: root.dataset.slug,
  lang: root.dataset.lang || document.documentElement.lang || 'en',
  dryRun: root.dataset.dryRun === 'true',
};
const API = `${CONFIG.base}/api/v1/public/sites/${encodeURIComponent(CONFIG.slug)}`;
const HOLD_KEY = `accoclix.hold.${CONFIG.slug}`;
const ATTR_KEY = 'accoclix.attribution';
const VISIT_KEY = 'accoclix.visit';

// Every text the guest sees, in one place. Translate it for each language of the site.
const T = {
  checkIn: 'Check-in', checkOut: 'Check-out', adults: 'Adults', children: 'Children', search: 'Search',
  searching: 'Searching…', loading: 'Loading…',
  nothingFree: 'Nothing is free for these dates. Try other dates.',
  nights: (n) => (n === 1 ? '1 night' : `${n} nights`),
  guests: (a, c) => `${a} adult${a === 1 ? '' : 's'}${c ? `, ${c} child${c === 1 ? '' : 'ren'}` : ''}`,
  upTo: (n) => `up to ${n} guests`,
  perNight: (p) => `${p} / night`,
  select: 'Select', roomDetails: 'About the room', changeRoom: '← Change room',
  freeUntil: (d) => `Free cancellation until ${d}`,
  restriction: {
    min_stay: (r) => `Minimum stay ${r.nights} nights`,
    max_stay: (r) => `At most ${r.nights} nights`,
    closed_to_arrival: () => 'No arrival on this day',
    closed_to_departure: () => 'No departure on this day',
  },
  extras: 'Add to your stay', perScheme: { per_stay: 'per stay', per_night: 'per night', per_day: 'per day' },
  perGuest: 'per guest', beds: 'Beds', noPreference: 'No preference', choose: 'Choose…',
  yourDetails: 'Your details', yes: 'Yes', no: 'No',
  promo: 'Promo code', gift: 'Gift card', apply: 'Apply', remove: 'Remove',
  policies: 'Booking conditions', accept: 'I accept the booking conditions',
  room: 'Room', discount: (c) => `Discount (${c})`, giftPays: 'Paid with the gift card', total: 'Total',
  payNow: (p) => `Paid now by card: ${p}`, payDeposit: (p) => `Paid now by card: ${p}, the rest at the hotel`,
  payAtHotel: 'Paid at the hotel',
  guarantee: 'Nothing is charged now. You leave a card as a guarantee on the next page.',
  btnBook: 'Book', btnPay: (p) => `Pay ${p}`, btnCard: 'Continue to leave a card',
  sending: 'Please wait…',
  codeSent: (e) => `We have sent a code to ${e}. Enter it to finish the booking.`,
  code: 'Code from the email', confirmCode: 'Confirm', resend: 'Send a new code',
  network: 'No connection to the booking system. Check your connection and try again.',
  priceChanged: (p) => `The price has changed to ${p}. Check it and book again.`,
  soldOut: 'This room was booked meanwhile. Please search again.', searchAgain: 'Search again',
  failed: 'The booking could not be completed. Nothing was booked. Please try again.',
  wait: (s) => `Too many tries. Please wait ${s} seconds and try again.`,
  checkingPayment: 'Checking your payment…',
  confirmed: 'Your booking is confirmed', pending: 'Booking received: the hotel will confirm it',
  test: 'Test only: everything was checked, nothing was booked',
  bookingCode: 'Booking code', paid: 'Paid', due: 'To pay at the hotel', card: 'Card kept as a guarantee',
  manage: 'See, change or cancel your booking',
  held: (c, t) => `Your booking ${c} is waiting for payment. The room is held for you until ${t}.`,
  heldCard: (c, t) => `Your booking ${c} is waiting for a card as a guarantee. The room is held for you until ${t}.`,
  continuePay: 'Continue to payment', continueCard: 'Continue to the card page', cancelBooking: 'Cancel booking',
  cancelled: 'The booking is cancelled. Nothing was charged.',
  expired: 'This booking was not paid in time, so the room was let go.',
  cancelFailed: 'The booking could not be cancelled just now. Please try again.',
  unavailable: 'Online booking is not available right now.',
};

const state = {
  conf: null, roomTypes: new Map(), search: null, offers: [], offer: null,
  extras: new Map(), promo: '', gift: '', bed: '', key: null, quote: null, quoteSeq: 0, sending: false,
};
const fields = new Map(); // error target by API field name: email, answers.arrival, accept_policies, promo_code …

init();

async function init() {
  rememberAttribution();
  try {
    const [conf, types] = await Promise.all([
      withRetry(() => api('GET', `?lang=${CONFIG.lang}`)),
      withRetry(() => api('GET', `/room-types?lang=${CONFIG.lang}`)),
    ]);
    state.conf = conf;
    for (const t of types) state.roomTypes.set(t.id, t);
  } catch (err) {
    return show(h('p', { class: 'error' }, err instanceof ApiError ? T.unavailable : T.network));
  }
  track('page_view');
  if (await handleReturn()) return;
  renderSearch();
}

// ---------- the API ----------

class ApiError extends Error {
  constructor(status, body, retryAfter) {
    super(typeof body?.detail === 'string' ? body.detail : `HTTP ${status}`);
    this.status = status;
    this.body = body || {};
    this.code = body?.code;
    this.retryAfter = retryAfter;
  }
}

// No key, no cookies: the hotel's list of allowed website origins is what lets this page call the API.
async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data, Number(res.headers.get('Retry-After')) || 0);
  return data;
}

// Reads may wait out one rate limit (429) or busy moment (503). Bookings are never retried silently.
async function withRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && (err.status === 429 || err.status === 503) && err.retryAfter <= 10) {
      await sleep(err.retryAfter * 1000 || 1000);
      return fn();
    }
    throw err;
  }
}

// ---------- 1. search ----------

function renderSearch() {
  const o = state.conf.options || {};
  const today = o.today; // the hotel's today, never the browser's
  const first = o.allow_same_day_check_in ? today : addDays(today, 1);
  const s = state.search || { check_in: first, check_out: addDays(first, 2), adults: 2, children: 0 };
  const last = o.booking_window_days ? addDays(today, o.booking_window_days) : undefined;

  const checkIn = h('input', { type: 'date', name: 'check_in', required: true, min: first, max: last, value: s.check_in });
  const checkOut = h('input', { type: 'date', name: 'check_out', required: true, min: addDays(s.check_in, 1), value: s.check_out });
  checkIn.addEventListener('change', () => {
    checkOut.min = addDays(checkIn.value, 1);
    if (o.max_nights) checkOut.max = addDays(checkIn.value, o.max_nights);
    if (!checkOut.value || checkOut.value <= checkIn.value) checkOut.value = addDays(checkIn.value, 1);
  });
  const adults = numberSelect('adults', 1, 10, s.adults);
  const children = numberSelect('children', 0, 6, s.children);
  const message = h('p', { class: 'error', role: 'alert' });
  const results = h('div', { class: 'results' });

  const form = h('form', { class: 'search', onsubmit: (e) => {
    e.preventDefault();
    search({ check_in: checkIn.value, check_out: checkOut.value, adults: +adults.value, children: +children.value }, results, message);
  } },
  label(T.checkIn, checkIn), label(T.checkOut, checkOut), label(T.adults, adults), label(T.children, children),
  h('button', { type: 'submit', class: 'primary' }, T.search));

  show(form, message, results);
  if (state.search) search(state.search, results, message);
}

async function search(s, results, message) {
  state.search = s;
  message.textContent = '';
  results.replaceChildren(h('p', { class: 'muted' }, T.searching));
  try {
    const q = new URLSearchParams({ ...s, lang: CONFIG.lang });
    const data = await withRetry(() => api('GET', `/availability?${q}`));
    state.offers = data.offers || [];
    track('search', { data: { ...s, offers: state.offers.length } });
    renderOffers(results);
  } catch (err) {
    results.replaceChildren();
    message.textContent = errorText(err);
  }
}

// ---------- 2. offers: one card per room type, its rate plans as rows ----------

function renderOffers(results) {
  if (!state.offers.length) return results.replaceChildren(h('p', { class: 'muted' }, T.nothingFree));
  const groups = new Map();
  for (const o of state.offers) {
    if (!groups.has(o.room_type_id)) groups.set(o.room_type_id, []);
    groups.get(o.room_type_id).push(o);
  }
  const cheapest = (list) => Math.min(...list.map((o) => (o.bookable ? o.total : Infinity)));
  const sorted = [...groups.values()].sort((a, b) => cheapest(a) - cheapest(b));
  results.replaceChildren(...sorted.map((offers) => roomCard(offers.sort((a, b) => a.total - b.total))));
}

function roomCard(offers) {
  const first = offers[0];
  const room = state.roomTypes.get(first.room_type_id) || {};
  const info = state.conf.room_info || {};
  const photo = (room.images || first.images || [])[0];
  const facts = [
    info.guests !== false && room.max_occupancy ? T.upTo(room.max_occupancy) : null,
    info.size !== false && room.size_m2 ? `${room.size_m2} m²` : null,
    info.beds !== false && room.beds ? room.beds : null,
  ].filter(Boolean);
  const highlights = info.amenities === 'none' ? [] : (room.amenities || []).filter((a) => a.highlight);

  return h('article', { class: 'room' },
    photo ? h('img', { src: photo, alt: '', loading: 'lazy', class: 'room-photo' }) : null,
    h('div', { class: 'room-body' },
      h('h2', {}, first.room_type_name),
      facts.length ? h('p', { class: 'muted' }, facts.join(' · ')) : null,
      highlights.length ? h('ul', { class: 'chips' }, highlights.map((a) => h('li', {}, a.name))) : null,
      room.description ? h('details', {}, h('summary', {}, T.roomDetails), h('div', { class: 'rich' }, safeHtml(room.description))) : null,
      h('div', { class: 'plans' }, offers.map(planRow))));
}

function planRow(o) {
  const chips = [o.payment?.name, cancellationText(o.cancellation), ...(o.inclusions || []).map((i) => i.name)].filter(Boolean);
  const action = o.bookable
    ? h('button', { type: 'button', class: 'primary', onclick: () => selectOffer(o) }, T.select)
    : h('span', { class: 'restricted' }, (o.restriction_details || []).map((r) => T.restriction[r.code]?.(r) || r.code).join(', '));
  return h('div', { class: 'plan' },
    h('div', { class: 'plan-name' }, h('strong', {}, o.rate_plan_name), h('ul', { class: 'chips' }, chips.map((c) => h('li', {}, c)))),
    h('div', { class: 'plan-price' }, h('strong', {}, money(o.total, o.currency)), h('small', { class: 'muted' }, T.perNight(money(o.nightly, o.currency)))),
    action);
}

function cancellationText(c) {
  if (!c) return null;
  if (c.kind === 'free' && c.free_until) return T.freeUntil(formatLocal(c.free_until));
  return c.name;
}

// ---------- 3. the details step ----------

function selectOffer(offer) {
  state.offer = offer;
  state.key = newKey(); // one key per booking attempt: retries and double clicks get the same booking back
  state.extras = new Map();
  state.bed = '';
  state.quote = null;
  track('select_room', { data: { room_type_id: offer.room_type_id } });
  renderDetails();
  track('details');
}

function renderDetails() {
  const { conf, offer, search: s } = state;
  const room = state.roomTypes.get(offer.room_type_id) || {};
  fields.clear();

  const summary = h('div', { class: 'summary' },
    h('h2', {}, `${offer.room_type_name} · ${offer.rate_plan_name}`),
    h('p', { class: 'muted' }, `${formatDate(s.check_in)} – ${formatDate(s.check_out)} · ${T.nights(nightsOf(s))} · ${T.guests(s.adults, s.children)}`));

  // extras: only those that go with this room type and rate plan
  const extras = extrasFor(offer);
  const extrasBox = extras.length ? h('fieldset', {}, h('legend', {}, T.extras), extras.map(extraRow)) : null;

  // beds, when the guest may choose
  let bedBox = null;
  if (room.bed_choice && (room.bed_setups || []).length > 1) {
    const sel = h('select', { name: 'bed_preference', onchange: () => { state.bed = sel.value; } },
      h('option', { value: '' }, T.noPreference), room.bed_setups.map((b, i) => h('option', { value: String(i) }, b.text)));
    bedBox = label(T.beds, sel);
  }

  // the guest form as the hotel set it, then its questions
  const guestBox = h('fieldset', {}, h('legend', {}, T.yourDetails),
    (conf.fields || []).map(guestField), (conf.questions || []).map(questionField));

  // promo code and gift card
  const codes = [];
  if (conf.has_promo_codes) codes.push(codeField('promo_code', T.promo, 'promo'));
  if (conf.takes_gift_cards) codes.push(codeField('gift_card_code', T.gift, 'gift'));

  // the hotel's policies (sanitised HTML), and the guest accepts them
  const policies = Object.entries(conf.policies || {}).filter(([, v]) => v);
  const accept = h('input', { type: 'checkbox', name: 'accept_policies' });
  const acceptBox = errorTarget('accept_policies', h('label', { class: 'check' }, accept, ` ${T.accept}`));
  const policyBox = h('fieldset', {}, h('legend', {}, T.policies),
    policies.map(([, html]) => h('div', { class: 'rich policy' }, safeHtml(html))), acceptBox);

  const priceBox = h('div', { class: 'price', 'aria-live': 'polite' }, h('p', { class: 'muted' }, T.loading));
  const message = h('div', { class: 'error', role: 'alert' });
  const codeBox = h('div', { class: 'email-code', hidden: true });
  const button = h('button', { type: 'submit', class: 'primary big', disabled: true }, T.btnBook);

  const form = h('form', { class: 'details', novalidate: true, onsubmit: (e) => { e.preventDefault(); book(form); } },
    summary, extrasBox, bedBox, guestBox, codes.length ? h('fieldset', { class: 'codes' }, codes) : null,
    policyBox, priceBox, message, codeBox, button);
  state.ui = { form, priceBox, message, codeBox, button };

  show(h('button', { type: 'button', class: 'link', onclick: renderSearch }, T.changeRoom), form);
  requote();
}

function extrasFor(offer) {
  const included = new Set((offer.inclusions || []).map((i) => i.key));
  return (state.conf.extras || []).filter((x) =>
    (x.room_type_ids == null || x.room_type_ids.includes(offer.room_type_id)) &&
    !(x.not_with || []).some((k) => included.has(k)));
}

function extraRow(x) {
  const price = `${money(x.price)} ${x.per_person ? `${T.perGuest} ` : ''}${T.perScheme[x.scheme] || ''}`.trim();
  // one per guest: always quantity 1 (the price already counts every guest)
  const input = x.per_person
    ? h('input', { type: 'checkbox', onchange: () => setExtra(x.id, input.checked ? 1 : 0) })
    : numberSelect(`extra-${x.id}`, 0, 5, 0, () => setExtra(x.id, +input.value));
  return h('div', { class: 'extra' },
    x.photo ? h('img', { src: x.photo, alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'extra-text' }, h('strong', {}, x.name), h('span', { class: 'muted' }, price),
      x.description ? h('p', { class: 'plain muted' }, x.description) : null),
    input);
}

function setExtra(id, quantity) {
  if (quantity > 0) state.extras.set(id, quantity);
  else state.extras.delete(id);
  requote();
}

const AUTOCOMPLETE = {
  customer_name: 'name', email: 'email', phone: 'tel', address: 'street-address', city: 'address-level2',
  region: 'address-level1', postal_code: 'postal-code', country: 'country',
};

function guestField(f) {
  let input;
  if (f.key === 'country') {
    input = h('select', { name: f.key, required: f.required, autocomplete: 'country' },
      h('option', { value: '' }, T.choose), countries().map(([code, name]) => h('option', { value: code }, name)));
  } else if (f.key === 'special_requests') {
    input = h('textarea', { name: f.key, rows: 3 });
  } else {
    const type = f.key === 'email' ? 'email' : f.key === 'phone' ? 'tel' : 'text';
    input = h('input', { type, name: f.key, required: f.required, autocomplete: AUTOCOMPLETE[f.key] || 'off' });
  }
  input.dataset.guest = f.key;
  return errorTarget(f.key, label(f.name + (f.required ? ' *' : ''), input));
}

function questionField(q) {
  const text = q.label?.[CONFIG.lang] || q.label?.en || Object.values(q.label || {})[0] || q.key;
  let input;
  if (q.type === 'choice') {
    input = h('select', { name: q.key }, h('option', { value: '' }, T.choose), (q.options || []).map((o) => h('option', { value: o }, o)));
  } else if (q.type === 'yes_no') {
    input = h('select', { name: q.key }, h('option', { value: '' }, T.choose), h('option', { value: 'yes' }, T.yes), h('option', { value: 'no' }, T.no));
  } else {
    input = h('input', { type: 'text', name: q.key });
  }
  input.dataset.answer = q.key;
  return errorTarget(`answers.${q.key}`, label(text + (q.required ? ' *' : ''), input));
}

function codeField(field, text, key) {
  const input = h('input', { type: 'text', name: field, autocomplete: 'off', value: state[key] });
  const apply = h('button', { type: 'button', onclick: () => {
    state[key] = state[key] ? '' : input.value.trim();
    if (!state[key]) input.value = '';
    apply.textContent = state[key] ? T.remove : T.apply;
    requote();
  } }, state[key] ? T.remove : T.apply);
  return errorTarget(field, label(text, h('div', { class: 'inline' }, input, apply)));
}

// ---------- 4. the quote: every price comes from the PMS ----------

function quoteBody() {
  const { search: s, offer } = state;
  return {
    check_in: s.check_in, check_out: s.check_out, adults: s.adults, children: s.children,
    rate_plan_id: offer.rate_plan_id,
    extras: [...state.extras].map(([id, quantity]) => ({ id, quantity })),
    ...(state.promo ? { promo_code: state.promo } : {}),
    ...(state.gift ? { gift_card_code: state.gift } : {}),
    lang: CONFIG.lang,
  };
}

let quoteTimer;
function requote() {
  clearTimeout(quoteTimer);
  state.ui.button.disabled = true;
  return new Promise((resolve) => { quoteTimer = setTimeout(() => runQuote().then(resolve), 250); });
}

async function runQuote() {
  const seq = ++state.quoteSeq;
  try {
    const q = await withRetry(() => api('POST', '/quote', quoteBody()));
    if (seq !== state.quoteSeq) return; // a newer quote is on its way
    state.quote = q;
    clearError('promo_code');
    clearError('gift_card_code');
    renderPrice(q);
  } catch (err) {
    if (seq !== state.quoteSeq) return;
    if (err.code?.startsWith('promo_')) return dropCode('promo', 'promo_code', err);
    if (err.code?.startsWith('gift_card_')) return dropCode('gift', 'gift_card_code', err);
    if (err.code === 'extra_unavailable') { state.extras.delete(err.body.params?.extra_id); return runQuote(); }
    if (['rate_unavailable', 'rate_restricted'].includes(err.code)) return soldOut();
    state.ui.priceBox.replaceChildren(h('p', { class: 'error' }, errorText(err)));
  }
}

function dropCode(key, field, err) {
  state[key] = '';
  showError(field, errorText(err));
  const btn = fields.get(field)?.querySelector('button');
  if (btn) btn.textContent = T.apply;
  return runQuote();
}

function renderPrice(q) {
  const cur = q.currency;
  const off = q.discount?.off || 0;
  const rows = [[`${T.room}, ${T.nights(q.offer.nights)}`, q.offer.total + off]];
  for (const x of q.extras || []) rows.push([`${x.name}${x.quantity > 1 ? ` × ${x.quantity}` : ''}`, x.amount]);
  if (q.city_tax?.total) rows.push([q.city_tax.name, q.city_tax.total]);
  if (off) rows.push([T.discount(q.discount.code), -off]);

  const applied = q.gift_card?.applied || 0;
  const pay = q.payment || {};
  const now = Math.max(0, (pay.amount_now || 0) - applied);
  let payLine = T.payAtHotel;
  let button = T.btnBook;
  if (pay.card_required) { payLine = T.guarantee; button = T.btnCard; }
  else if (pay.kind === 'now' && now > 0) { payLine = T.payNow(money(now, cur)); button = T.btnPay(money(now, cur)); }
  else if (pay.kind === 'deposit' && now > 0) { payLine = T.payDeposit(money(now, cur)); button = T.btnPay(money(now, cur)); }

  state.ui.priceBox.replaceChildren(...[ // replaceChildren would write a null as the text "null"
    h('dl', {}, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, money(v, cur))])),
    h('dl', { class: 'total' }, h('dt', {}, T.total), h('dd', {}, money(q.total, cur))),
    applied ? h('p', { class: 'muted' }, `${T.giftPays}: ${money(applied, cur)}`) : null,
    h('p', { class: 'pay-line' }, payLine)].filter(Boolean));
  state.ui.button.textContent = button;
  state.ui.button.disabled = false;
}

// ---------- 5. the booking ----------

async function book(form, emailCode) {
  if (state.sending || !state.quote) return;
  const ui = state.ui;
  clearErrors();
  const guest = {};
  form.querySelectorAll('[data-guest]').forEach((el) => { if (el.value.trim()) guest[el.dataset.guest] = el.value.trim(); });
  const answers = {};
  form.querySelectorAll('[data-answer]').forEach((el) => { if (el.value.trim()) answers[el.dataset.answer] = el.value.trim(); });

  const body = {
    ...quoteBody(),
    guest,
    answers,
    accept_policies: form.elements.accept_policies.checked,
    idempotency_key: state.key,
    expected_total: state.quote.total, // the total the guest saw: a changed price stops the booking
    return_url: location.origin + location.pathname, // on an allowed origin, no #fragment
    attribution: readAttribution(),
    ...(state.bed !== '' ? { bed_preference: Number(state.bed) } : {}),
    ...(emailCode ? { email_code: emailCode } : {}),
    ...(CONFIG.dryRun ? { dry_run: true } : {}),
  };

  state.sending = true;
  ui.button.disabled = true;
  ui.button.textContent = T.sending;
  try {
    let booking;
    try {
      booking = await api('POST', '/bookings', body);
    } catch (err) {
      if (err.code !== 'booking_in_progress') throw err;
      await sleep(1500); // the same key is still being booked: ask again for its answer
      booking = await api('POST', '/bookings', body);
    }
    return booked(booking);
  } catch (err) {
    if (!(err instanceof ApiError)) {
      ui.message.textContent = T.network; // the outcome is unknown: the next try sends the same key
    } else if (err.code === 'price_changed') {
      ui.message.textContent = T.priceChanged(money(err.body.params.total, err.body.params.currency));
      await runQuote();
    } else if (err.code === 'email_code_needed') {
      askEmailCode(form, err.body.params || {});
    } else if (['rate_unavailable', 'rate_restricted', 'rooms_unavailable', 'room_unavailable'].includes(err.code)) {
      return soldOut();
    } else if (err.code === 'payment_start_failed') {
      state.key = newKey(); // nothing is held any more: a new attempt
      ui.message.textContent = T.failed;
    } else if (err.body.errors?.length) {
      err.body.errors.forEach((e) => showError(e.field, errorText({ code: e.code, body: { params: e.params, detail: e.message } }), true));
    } else if (err.body.field && fields.has(err.body.field)) {
      showError(err.body.field, errorText(err));
    } else {
      ui.message.textContent = errorText(err);
    }
  } finally {
    state.sending = false;
    if (state.ui === ui && document.contains(ui.button)) {
      ui.button.disabled = false;
      if (state.quote) renderPrice(state.quote);
    }
  }
}

function askEmailCode(form, params) {
  const box = state.ui.codeBox;
  const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, name: 'email_code' });
  const resend = h('button', { type: 'button', class: 'link', disabled: true, onclick: () => book(form) }, T.resend);
  setTimeout(() => { resend.disabled = false; }, (params.resend_in || 60) * 1000);
  box.replaceChildren(
    h('p', {}, T.codeSent(params.email || '')),
    errorTarget('email_code', label(T.code, h('div', { class: 'inline' }, input,
      h('button', { type: 'button', class: 'primary', onclick: () => book(form, input.value.trim()) }, T.confirmCode)))),
    resend);
  box.hidden = false;
  input.focus();
}

function booked(b) {
  if (b.status === 'awaiting_payment') {
    // keep the way back in this tab: the browser's back button on the payment page returns with no address
    sessionStorage.setItem(HOLD_KEY, JSON.stringify({ code: b.confirmation_code, token: b.hold_token }));
    location.href = b.pay_url; // pass it on as it is
    return;
  }
  renderConfirmation(b);
}

function soldOut() {
  show(h('p', { class: 'error' }, T.soldOut), h('button', { type: 'button', class: 'primary', onclick: renderSearch }, T.searchAgain));
}

// ---------- 6. back from the payment page ----------

async function handleReturn() {
  const q = new URLSearchParams(location.search);
  const code = q.get('code');
  const kept = readHold();
  try {
    if (code && q.get('session_id')) { // paid (or the card saved): the PMS asks Stripe itself
      show(h('p', { class: 'muted' }, T.checkingPayment));
      let booking;
      for (let i = 0; ; i++) {
        try {
          booking = await api('POST', `/bookings/${encodeURIComponent(code)}/paid`, { session_id: q.get('session_id') });
          break;
        } catch (err) {
          if (err.code !== 'payment_check_failed' || i >= 2) throw err;
          await sleep(2000);
        }
      }
      clearHold();
      clearQuery();
      renderConfirmation(booking);
      return true;
    }
    // back without paying: from the payment page's own link (?hold=…) or with the browser's back button (kept token)
    const holdCode = code || kept?.code;
    const token = q.get('hold') || (kept && kept.code === holdCode ? kept.token : null);
    if (holdCode && token) {
      const booking = await api('POST', `/bookings/${encodeURIComponent(holdCode)}/hold`, { token });
      clearQuery();
      renderHold(booking, holdCode, token);
      return true;
    }
  } catch (err) {
    if (err.code === 'booking_not_found') { clearHold(); clearQuery(); return false; }
    show(h('p', { class: 'error' }, errorText(err)), h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, T.searchAgain));
    return true;
  }
  return false;
}

function renderHold(b, code, token) {
  if (b.status === 'confirmed' || b.status === 'pending') { clearHold(); return renderConfirmation(b); } // paid meanwhile
  if (b.status !== 'awaiting_payment') { // expired or cancelled
    clearHold();
    return show(h('p', {}, b.status === 'cancelled' ? T.cancelled : T.expired),
      h('button', { type: 'button', class: 'primary', onclick: renderSearch }, T.searchAgain));
  }
  sessionStorage.setItem(HOLD_KEY, JSON.stringify({ code, token }));
  const until = formatUtc(b.hold_until);
  const message = h('p', { class: 'error', role: 'alert' });
  const cancel = h('button', { type: 'button', onclick: async () => {
    cancel.disabled = true;
    try {
      const after = await api('POST', `/bookings/${encodeURIComponent(code)}/hold/cancel`, { token });
      renderHold(after, code, token);
    } catch (err) {
      message.textContent = err.code === 'cancel_failed' ? T.cancelFailed : errorText(err);
      cancel.disabled = false;
    }
  } }, T.cancelBooking);
  show(
    h('p', {}, b.card_guarantee ? T.heldCard(code, until) : T.held(code, until)),
    b.card_guarantee ? h('p', { class: 'muted' }, T.guarantee) : null,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'primary', onclick: () => { location.href = b.pay_url; } },
        b.card_guarantee ? T.continueCard : T.continuePay),
      cancel),
    message);
}

function renderConfirmation(b) {
  const cur = b.currency;
  const rows = [
    [T.bookingCode, b.confirmation_code],
    [`${formatDate(b.check_in)} – ${formatDate(b.check_out)}`, T.nights(b.nights || nightsOf(b))],
    [b.room_type_name, T.guests(b.adults, b.children)],
    [T.total, money(b.total, cur)],
    b.paid ? [T.paid, money(b.paid, cur)] : null,
    b.balance_due && b.balance_due !== b.total ? [T.due, money(b.balance_due, cur)] : null,
    b.card ? [T.card, b.card] : null,
  ].filter(Boolean);
  show(h('div', { class: 'confirmation' },
    h('h2', {}, b.status === 'test' ? T.test : b.status === 'pending' ? T.pending : T.confirmed),
    h('dl', {}, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    b.manage_url ? h('p', {}, h('a', { href: b.manage_url, target: '_blank', rel: 'noopener' }, T.manage)) : null));
}

// ---------- errors ----------

// The API's own words are English. A site in other languages gives each code its own text, like these.
const ERRORS = {
  field_required: (p) => `Please fill in: ${p.label}`,
  answer_required: (p) => `Please answer: ${p.label}`,
  email_invalid: () => 'Please enter a valid email',
  country_required: () => 'Please choose your country',
  policies_not_accepted: () => 'Please accept the booking conditions',
  checkin_past: () => 'Check-in can\'t be in the past',
  same_day_not_allowed: () => 'Arrival today can\'t be booked online',
  checkout_before_checkin: () => 'Check-out must be after check-in',
  stay_too_long: (p) => `Online bookings are limited to ${p.max_nights} nights`,
  beyond_booking_window: () => 'These dates can\'t be booked online yet',
  promo_invalid: () => 'This promo code is not valid',
  promo_used_up: () => 'This promo code has been used up',
  gift_card_unknown: () => 'No gift card has this code',
  gift_card_used: () => 'Nothing is left on this gift card',
  gift_card_expired: () => 'This gift card has expired',
  email_code_wrong: () => 'That code is not right',
  email_code_expired: () => 'The code has expired: send a new one',
  rate_limited: (p, err) => T.wait(err.retryAfter || p.retry_after || 60),
  busy: (p, err) => T.wait(err.retryAfter || p.retry_after || 10),
  booking_failed: () => T.failed,
};

function errorText(err) {
  if (!(err instanceof ApiError) && !err.code) return T.network;
  const make = ERRORS[err.code];
  const params = err.body?.params || {};
  if (make) return make(params, err);
  return typeof err.body?.detail === 'string' ? err.body.detail : (err.message || T.failed);
}

function errorTarget(field, el) {
  el.classList.add('field');
  el.append(h('span', { class: 'field-error' }));
  fields.set(field, el);
  return el;
}

function showError(field, text, append) {
  const key = String(field || '').replace(/^guest\./, '');
  const el = fields.get(key);
  if (!el) {
    state.ui.message.textContent = append && state.ui.message.textContent ? `${state.ui.message.textContent} ${text}` : text;
    return;
  }
  el.classList.add('invalid');
  el.querySelector('.field-error').textContent = text;
  if (!document.querySelector('.invalid:focus-within')) el.querySelector('input, select, textarea')?.focus();
}

function clearError(field) {
  const el = fields.get(field);
  if (!el) return;
  el.classList.remove('invalid');
  el.querySelector('.field-error').textContent = '';
}

function clearErrors() {
  fields.forEach((_, k) => clearError(k));
  if (state.ui) state.ui.message.textContent = '';
}

// ---------- where the guest came from, and website statistics ----------

// Put this on every page of the site: it keeps the first page's campaign until the booking.
function rememberAttribution() {
  const q = new URLSearchParams(location.search);
  const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'];
  const tagged = keys.some((k) => q.has(k));
  if (q.has('code') || (!tagged && sessionStorage.getItem(ATTR_KEY))) return;
  const a = { landing_page: location.href.slice(0, 300) };
  for (const k of keys) if (q.get(k)) a[k.replace('utm_', '')] = q.get(k).slice(0, 300);
  try {
    const ref = document.referrer && new URL(document.referrer);
    if (ref && ref.host !== location.host) {
      a.referrer = ref.href.slice(0, 300);
      a.source ||= ref.hostname;
    }
  } catch { /* no referrer */ }
  sessionStorage.setItem(ATTR_KEY, JSON.stringify(a));
}

function readAttribution() {
  try { return JSON.parse(sessionStorage.getItem(ATTR_KEY)) || undefined; } catch { return undefined; }
}

// Only while the hotel counts its website's visits. No cookie and no visitor id: the PMS counts without them.
function track(event, extra = {}) {
  if (!state.conf?.website_stats?.enabled || !navigator.sendBeacon) return;
  const body = { event, path: location.pathname, lang: CONFIG.lang, ...extra };
  if (event === 'page_view' && !sessionStorage.getItem(VISIT_KEY)) { // the visit's first page names its source
    const a = readAttribution() || {};
    Object.assign(body, { source: a.source || 'direct', medium: a.medium, campaign: a.campaign });
    sessionStorage.setItem(VISIT_KEY, '1');
  }
  navigator.sendBeacon(`${API}/visits`, JSON.stringify(body));
}

// ---------- small helpers ----------

function readHold() {
  try { return JSON.parse(sessionStorage.getItem(HOLD_KEY)); } catch { return null; }
}
function clearHold() { sessionStorage.removeItem(HOLD_KEY); }
function clearQuery() { if (location.search) history.replaceState(null, '', location.pathname); }

function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID().replaceAll('-', '');
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Dates are YYYY-MM-DD in the hotel's time zone: count on the date's parts, never through the browser's clock.
function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function nightsOf(s) { return Math.round((Date.parse(s.check_out) - Date.parse(s.check_in)) / 86400000); }
function formatDate(iso) {
  return new Intl.DateTimeFormat(CONFIG.lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}
function formatLocal(iso) { // the hotel's local time, with no zone (free_until)
  return new Intl.DateTimeFormat(CONFIG.lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
    .format(new Date(`${iso.slice(0, 19)}Z`));
}
function formatUtc(iso) { // a moment in UTC (hold_until), shown in the guest's own time
  if (!iso) return '';
  return new Intl.DateTimeFormat(CONFIG.lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    .format(new Date(/Z|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`));
}
function money(amount, currency = state.conf.currency) {
  return new Intl.NumberFormat(CONFIG.lang, { style: 'currency', currency }).format(amount);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const COUNTRY_CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY ' +
  'BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA ' +
  'GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG ' +
  'KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW ' +
  'MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD ' +
  'SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA ' +
  'VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ');
let countryList;
function countries() {
  if (!countryList) {
    const names = new Intl.DisplayNames([CONFIG.lang], { type: 'region' });
    countryList = COUNTRY_CODES.map((c) => [c, names.of(c)]).sort((a, b) => a[1].localeCompare(b[1], CONFIG.lang));
  }
  return countryList;
}

// HTML from the PMS (room descriptions, policies) through an allowlist: these tags, https/mailto/tel links, no attributes.
const KEEP = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'UL', 'OL', 'LI', 'A', 'H3', 'H4']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'FORM',
  'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'IMG', 'VIDEO', 'AUDIO']);
function safeHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html'); // parsed inertly: nothing runs or loads
  const out = document.createDocumentFragment();
  const walk = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) to.append(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE || DROP.has(node.tagName)) continue;
      if (!KEEP.has(node.tagName)) { walk(node, to); continue; } // an unknown tag: keep its text
      const el = document.createElement(node.tagName.toLowerCase());
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') || '';
        if (/^(https:|mailto:|tel:)/i.test(href)) Object.assign(el, { href, target: '_blank', rel: 'noopener noreferrer' });
      }
      walk(node, el);
      to.append(el);
    }
  };
  walk(doc.body, out);
  return out;
}

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

function label(text, control) {
  return h('label', {}, h('span', { class: 'label' }, text), control);
}

function numberSelect(name, min, max, value, onchange) {
  const sel = h('select', { name, onchange },
    Array.from({ length: max - min + 1 }, (_, i) => h('option', { value: String(min + i) }, String(min + i))));
  sel.value = String(value);
  return sel;
}

function show(...nodes) {
  root.replaceChildren(...nodes.filter(Boolean));
  if (root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
