<!-- Generated from plugins/accoclix-booking-engine/skills/accoclix-booking-engine/SKILL.md; edit that file, not this one. -->

# Accoclix booking engine on a hotel's own website

Accoclix is a hotel PMS. Each hotel has a booking site with a **slug**. Its public API lets the hotel's own website
search, price and book rooms. The PMS works out every price, holds the room, sends the guest to the payment page when
they pay online (Stripe, or the hotel's own Paysera: the same calls and the same way back), and emails the guest.
There is no API key: the hotel lists the websites allowed to call it.

- `plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/api.md` is the full API reference. Read the section you need before writing code against an endpoint,
  and never guess a field.
- `plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/room-pages.md` covers room pages and rate rows: facts, beds, amenities, photos, what the hotel chose to
  show.

## 1. Before writing code

Find out, from the project or by asking the user:

1. **The slug** and the PMS address (`https://new.accoclix.com` unless the hotel says otherwise). Every endpoint hangs off
   `https://new.accoclix.com/api/v1/public/sites/<slug>`.
2. **Which way in.**
   - **Link to or embed the hosted page** (`https://new.accoclix.com/book/<slug>`). No booking code at all. Deep links fill in the
     search (`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/api.md` §8), and `plugins/accoclix-booking-engine/skills/accoclix-booking-engine/examples/hosted-page/search-box.html` is a search box for the site's own
     pages. The hosted page also works in an `<iframe>`: it leaves the frame by itself before payment. Recommend this
     when the site doesn't need its own booking design.
   - **An own booking flow on the API.** The rest of this file.
   - Often as well: room pages from `/room-types`, review scores, the hotel's own reviews, visit statistics, a
     webhook receiver.
3. **The website's origins**, including the dev server (`http://localhost:4321`). The hotel adds them in the PMS under
   *Settings → Reservations & guests → Booking engine → Website embed & API → Your websites (custom pages)*. A developer can't do this. Ask the hotel. A
   CORS error in the browser nearly always means the origin isn't on that list.
4. **Browser or server calls.**
   - Browser calls need the origin listed.
   - Server calls (a static build, SSR, a serverless function) need no CORS entry. But the rate limits are per IP
     address, so a server calling for every visitor must cache: the configuration and `/room-types` for 5 minutes.

Then run the check script. It says what is wrong before you write a line:

```
node plugins/accoclix-booking-engine/skills/accoclix-booking-engine/scripts/check-site.mjs --slug <slug> --origin https://www.hotel.lv
```

It needs Node 18 or newer and no packages. It reads the site, checks CORS for the origin, finds a free date, searches,
quotes and makes a **dry-run** booking. Nothing is booked, charged or emailed.

No slug yet, or the hotel hasn't listed the origins? Build against the **sandbox hotel**: slug `sandbox` on
`https://new.accoclix.com` (section 6). It takes every origin.

## 2. The flow

```
GET  /{slug}?lang=                       configuration: hotel, form fields, extras, policies, options, languages
GET  /{slug}/room-types?lang=            room types and rate plans (no prices), photos, beds, amenities
GET  /{slug}/calendar?from=&to=&adults=  per day: available, from price, minimum stay, closed to arrival (≤ 62 days)
GET  /{slug}/availability?check_in=&check_out=&adults=&children=&lang=   the offers for a stay
POST /{slug}/quote                       the price with extras, promo code, gift card and city tax
POST /{slug}/bookings                    books; paid online: status awaiting_payment and pay_url
POST /{slug}/bookings/{code}/paid        back from Stripe: ?code=…&session_id=…
POST /{slug}/bookings/{code}/hold        back without paying: ?code=…&hold=…&cancelled=1
POST /{slug}/bookings/{code}/hold/cancel the guest cancels the unpaid booking; the room is free again at once
```

`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/examples/booking-flow/` does all of this with no framework. Take its logic into the site's own stack.

1. **The configuration**, `GET /{slug}?lang=`. Cache it for a few minutes. It gives you:
   - `languages` and `default_language`: send the page's language as `lang`; an unknown one falls back;
   - `options.today`, the hotel's today: the date picker starts there, never at the browser's date. Also
     `allow_same_day_check_in`, `max_nights` and `booking_window_days`;
   - `fields`, the guest form in order (`key` is the property in `guest`), and `questions`, the hotel's extra
     questions (`label` holds every language);
   - `extras`, `policies` (sanitised HTML), `has_promo_codes`, `takes_gift_cards`, `max_rooms`, `group` and
     `currency`.
2. **Search**, `GET /availability`.
   - There is one offer per room type and rate plan. Group them by `room_type_id`: show each room once, with its plans
     as rows underneath, the cheapest first.
   - `offers: []` with status 200 means nothing fits or nothing is free. Say so and suggest other dates; the calendar
     helps.
   - An offer with `bookable: false` has `restriction_details` (minimum stay 3 nights, no arrival that day …). Show
     the reason instead of the button.
   - Each offer's `payment`, `cancellation` and `inclusions` are ready to show as chips (`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/api.md`, *Rate
     plan terms*).
3. **The details step**, when the guest picks an offer.
   - Make the `idempotency_key` **now**, for example `crypto.randomUUID().replaceAll('-', '')`, and keep it for every
     retry of this attempt.
   - Offer only the extras that go with the offer: `room_type_ids` is `null` or holds the offer's room type, and no
     key in `not_with` is among the offer's `inclusions[].key`. Send `per_person: true` extras with quantity 1.
   - Build the form from `fields` and `questions`. When the room type has `bed_choice: true` (in `/room-types`),
     offer its `bed_setups` and send the chosen index as `bed_preference`. Send nothing for "No preference".
   - Show `policies` and a checkbox for `accept_policies`.
4. **The quote**, `POST /quote`, with the same choices, again whenever they change. Debounce it. Show its lines and
   its `total`. Never add up a total yourself.
   - The pay button follows `payment`: `at_hotel` "Book", `now` "Pay {amount_now}", `deposit` "Pay {amount_now} now,
     the rest at the hotel".
   - `payment.card_required: true` means the guest leaves a card as a guarantee and nothing is charged now. Say so
     before they go to the card page.
5. **The booking**, `POST /bookings`. Send the guest, `answers`, `accept_policies: true`, the `idempotency_key`,
   `expected_total` (the quote's `total`), `lang`, `return_url` and `attribution`.
   - `return_url` is a page on one of the allowed origins, with no `#fragment`.
   - `attribution` holds the utm tags, `gclid` and `fbclid`, the landing page and the referrer. Read them on the
     guest's first page and keep them in `sessionStorage` until the booking.
   - `confirmed` or `pending`: show the confirmation. `pending` means the hotel confirms by hand. Show the
     `confirmation_code`, and `manage_url` when there is one ("See, change or cancel your booking").
   - `awaiting_payment`: keep `{code, hold_token}` in `sessionStorage`, then `location.href = pay_url`. Pass `pay_url`
     and `session_id` on as they are; don't read anything into their form.
6. **The return page** (`return_url`) handles three cases when it loads:
   - `?code=…&session_id=…`: `POST /bookings/{code}/paid {session_id}`, then the confirmation. Repeating it is
     harmless.
   - `?code=…&hold=…&cancelled=1`: `POST /bookings/{code}/hold {token}`.
     - `awaiting_payment`: offer "Continue to payment" (`pay_url`) and "Cancel booking"
       (`POST …/hold/cancel {token}`), and say until when the room is held (`hold_until`, UTC).
     - `confirmed` or `pending`: it was paid meanwhile, in another tab say. Show the confirmation.
     - `expired` or `cancelled`: let the guest search again.
   - No query, but a hold kept in `sessionStorage`: the guest used the browser's back button on Stripe's page. Handle
     it as the previous case, with the kept token.

   Once handled, take the query off the address (`history.replaceState`), so a reload doesn't repeat the step.

## 3. Errors

Every error is JSON with a `code` (switch on it), `field`, `params` and an English `detail` for logs and as a
fallback. Problems with the guest's details come all at once in `errors[]`: show each one at its `field` (`email`,
`answers.parking`, `accept_policies` …).

| Code | Do |
|---|---|
| `price_changed` (409) | Show `params.total`, let the guest confirm it, and book again with it as `expected_total` (the same key). |
| `rate_unavailable`, `rate_restricted`, `rooms_unavailable`, `room_unavailable` (409) | Sold meanwhile. Search again. |
| `email_code_needed` (428) | Show a field for the 6-digit code and send **the same request** again (the same key) with `email_code`. A new code only after `params.resend_in` seconds. A site that can't do this sends the guest to `params.book_url`. |
| `booking_in_progress` (409) | The same key is still being booked. Wait a second and send it again. |
| `rate_limited` (429), `busy` (503) | Wait `Retry-After` seconds and try again. |
| `booking_failed` (424) | Nothing was booked. Let the guest try again. |
| `payment_start_failed` (424) | Stripe couldn't be reached and the held room is let go. Book again with a **new** key. |
| `payment_check_failed` (424) | Call `/paid` again. |
| `site_not_found` (404), `site_not_ready` (503) | A wrong slug, the site is switched off, or the hotel hasn't finished setting it up. |
| No answer at all (a network error) | The outcome is unknown. Send it again with the **same** key: if a booking was made, you get it back. |

The full list is in `plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/api.md` §5.

## 4. Rules that are easy to get wrong

- **Prices come only from the PMS.** Send dates, guests, the rate plan, extras and codes, never a price.
  `expected_total` is the total the guest saw, so a changed price stops the booking instead of charging something
  else.
- **No credentials.** No API key, no cookies, no `Authorization` header. A plain cross-origin `fetch` already leaves
  credentials out; never set `credentials: 'include'`.
- **Dates** are `YYYY-MM-DD` in the hotel's time zone. Start from `options.today`. Count days on the date's parts
  (`Date.UTC`), never with `new Date().toISOString()`, which moves the date to UTC.
- **Money** is a number in `currency`, with two decimals. Format it with
  `Intl.NumberFormat(lang, { style: 'currency', currency })`.
- **HTML from the PMS** (room descriptions, policies) is HTML. Put it through an allowlist sanitiser (`p`, `br`,
  `strong`, `em`, `ul`, `ol`, `li`, `a` with an https `href`). Extra descriptions are plain text with line breaks.
- **Languages.** Send `lang`: in the query for GETs, in the body for the quote and the booking. The booking keeps it,
  and the guest's emails and Stripe's page follow it.
- **The idempotency key** belongs to one attempt: 8–64 characters of `A–Z a–z 0–9 _ -`. The same key returns the same
  booking, so double clicks and retries are safe.
- **Rate limits** are per IP address and per minute: `POST /bookings` 5 (dry runs count), `/availability` and `/quote`
  60, `/calendar` 30. Don't quote on every keystroke, and don't dry-run on every change.
- **The API only grows.** New fields and new keys appear without notice. Ignore unknown fields, and show an unknown
  inclusion or amenity key by its `name`.
- **Room facts** (guests, size, beds, amenities) come from the PMS, as `room_info` says. Never write them into the
  site (`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/room-pages.md`).
- **Review scores:** show only those with `on_website: true`. Booking.com's scores need the hotel's written consent.
- **Don't work around a gap.** If the site needs something the API doesn't give, tell the user to ask Accoclix.
  Don't scrape the hosted page or hard-code the hotel's data.

## 5. Webhooks (optional)

They are for the website's own records and for ad conversions. The hotel sets the https address in the PMS
(*Booking engine → Webhook*) and gives the developer the `whsec_…` secret. Events: `booking.created`, `booking.paid`,
`booking.confirmed`, `booking.cancelled`, `booking.expired` and `ping`.

- Verify `X-Accoclix-Signature` (`t=…,v1=…`): HMAC-SHA256 with the secret over `<t>.<raw body>`. Compare in constant
  time, and refuse timestamps more than 5 minutes off. Use the raw bytes as received, never re-serialised JSON.
- Answer with a 2xx within 10 seconds, then do the work. Events can repeat and arrive out of order: skip an `id` you
  have seen, and trust `booking.status`.
- The guest is never named. `email_sha256` and `phone_sha256` are for ad platforms' hashed conversions.

`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/examples/webhooks/` has a Node receiver (no packages) and a PHP one.

## 6. Testing

- **The sandbox hotel**, slug `sandbox` (`https://new.accoclix.com/api/v1/public/sites/sandbox`, hosted page
  `https://new.accoclix.com/book/sandbox`), is for building and for full test bookings. `GET /sandbox` answers `"sandbox": true`.
  - Any origin (`localhost`, `Origin: null`) and any http(s) `return_url`.
  - No email or SMS goes out. Card payments, when it takes them, are Stripe test payments (`4242 4242 4242 4242`).
  - The guest email decides: `…+code@…` answers `428 email_code_needed` and the code is always `123456`;
    `…+refuse@…` answers `403 booking_refused`; any other address books at once.
  - Bookings are deleted after 24 hours with the guests' details. Use made-up guests only.
  - Shared by everyone: 60 bookings an hour and 300 a day in all. Prefer `dry_run` for repeated tests.
  - Promo codes `TEST10` and `MINUS20`; up to 4 rooms, group terms from 3. Read everything else from `GET /sandbox`.
  - `node plugins/accoclix-booking-engine/skills/accoclix-booking-engine/scripts/check-site.mjs --slug sandbox --origin http://localhost:4321` passes there.
- `dry_run: true` on `POST /bookings` checks everything a booking would (dates, rate, extras, promo code,
  `expected_total`, the guest, answers, policies, `return_url`) and writes nothing: no booking, no Stripe session, no
  email. It answers `200` with `status: "test"` and a code starting with `TEST`.
- **Never make a real booking at a live hotel without the hotel's go-ahead.** Test full bookings in the sandbox. It is a real reservation: it closes the
  room on every booking channel and emails the guest. With the go-ahead, the cleanest full test is a rate plan paid
  online: book, reach Stripe's page, go back, and cancel with `/hold/cancel`. The room is free again at once and
  nothing is charged.
- For webhooks, the hotel presses "Send a test" in the PMS, which sends a `ping`.
- Check every page at 390 px wide.

## 7. Before going live

- The production origins are on the hotel's list, and the `return_url` is on one of them.
- The return page handles all three cases, and reloading it does no harm.
- Every error code the flow can meet has a message in every language of the site.
- `plugins/accoclix-booking-engine/skills/accoclix-booking-engine/scripts/check-site.mjs` passes for the production origin.
- One full booking with the hotel's agreement, then cancelled.
- Optional: when `website_stats.enabled` is true, send visit events (`plugins/accoclix-booking-engine/skills/accoclix-booking-engine/references/api.md`, *POST /{slug}/visits*).
