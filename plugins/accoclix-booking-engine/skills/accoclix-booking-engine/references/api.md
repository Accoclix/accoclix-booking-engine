# Accoclix public booking API

For developers of a hotel's own website. The website sells rooms itself: it searches, prices, takes the booking and,
when the hotel takes payment online, sends the guest to the payment page (Stripe, or the hotel's own Paysera). All of
this goes through the API below. Nothing in it is specific to one hotel; every hotel's PMS serves it at its own address
with its own booking site **slug**.

- No login, no cookies, no API key. Nothing secret is ever returned.
- Prices are always computed by the PMS. The website sends dates, guests, the rate plan and extras, never a price.
- Every price in the answers is the booking site's price: the PMS price with the hotel's own booking-site rule
  applied, if it set one (for example 5 % less than on the booking sites). Promo codes come off that price, and the
  booking is made at it.
- Every change is additive. Fields may be added to answers; nothing is removed or renamed without a new version.
- To try it out, book the [sandbox hotel](#12-the-sandbox-a-test-hotel): the bookings are real, but nobody is
  emailed, nothing is charged, and they are deleted after a day.
- Working with an AI coding assistant? The [Accoclix booking engine skill](https://github.com/Accoclix/accoclix-booking-engine) gives
  Claude this reference, worked examples and a script that checks a hotel's site. Other assistants can read this page
  as Markdown: [https://www.accoclix.com/developers/booking-api.md](https://www.accoclix.com/developers/booking-api.md).

## Contents

1. [Base address and CORS](#1-base-address-and-cors)
2. [The flow](#2-the-flow)
3. [Endpoints](#3-endpoints)
4. [Languages](#4-languages)
5. [Errors](#5-errors)
6. [Booking rules](#6-booking-rules): idempotency, expected_total, payment and deposits, card as guarantee, holds,
   group terms, dry_run, attribution
7. [Rate limits](#7-rate-limits)
8. [Deep links to the hosted booking page](#8-deep-links-to-the-hosted-booking-page)
9. [Webhooks](#9-webhooks)
10. [What the hotel sets in the PMS](#10-what-the-hotel-sets-in-the-pms)
11. [Group sites, own domains and statistics](#11-group-sites-own-domains-and-statistics)
12. [The sandbox: a test hotel](#12-the-sandbox-a-test-hotel)
13. [Amenity keys](#13-amenity-keys)

---

## 1. Base address and CORS

```
https://<PMS address>/api/v1/public/sites/<slug>
```

For example `https://new.accoclix.com/api/v1/public/sites/my-hotel`. The slug is set in the PMS under **Settings →
Reservations & guests → Booking engine → Page address**. The same site also has a hosted booking page at
`https://<PMS address>/book/<slug>`.

**CORS.** Browsers may call the API only from the origins the hotel lists under **Settings → Reservations & guests →
Booking engine → Website embed & API → Your websites (custom pages)**:

- exact origins, such as `https://www.hotel.lv`;
- or a wildcard over the hotel's own domain, such as `https://*.hotel.lv`. A wildcard matches every sub-domain
  (`www.hotel.lv`, `book.hotel.lv`) but not `hotel.lv` itself. It must use https and have at least two labels after
  `*.`. It can't be a public suffix (`*.co.uk`) or a shared host (`*.netlify.app`, `*.pages.dev`). The hotel's own
  project on a shared host is fine: `https://*.myhotel-preview.pages.dev` covers every preview upload, such as
  `https://9d82015a.myhotel-preview.pages.dev`.

The [sandbox hotel](#12-the-sandbox-a-test-hotel) takes every origin, `http://localhost` and pages opened from a file
(`Origin: null`) included, so it can be tried before the hotel lists anything.

Credentials are never allowed. Send no cookies and no `Authorization` header, so `fetch(url, { credentials: 'omit' })`,
which is the default for cross-origin requests. Answers expose the `Retry-After` header. Server-side calls, such as
from a static-site build or a serverless function, need no CORS entry.

All bodies are JSON (`Content-Type: application/json`). Dates are `YYYY-MM-DD`, in the hotel's own time zone.
Money is a number in the hotel's currency, with 2 decimals. A request body may be at most 64 KB
(`413 request_too_large`).

## 2. The flow

```
GET  /{slug}?lang=de                     hotel, form fields, extras, policies, languages, options
GET  /{slug}/room-types?lang=de          room types, rate plans (no prices), size, amenities and beds, cacheable: for room pages
GET  /{slug}/calendar?from=&to=&adults=  per date: available, from price, min stay, closed to arrival / departure
GET  /{slug}/availability?check_in=&check_out=&adults=&children=&lang=   offers for the stay
POST /{slug}/quote                       the price with extras, promo code and city tax
POST /{slug}/bookings  {dry_run: true}   optional: checks the guest's details without booking
POST /{slug}/bookings                    books (and, paying online, returns pay_url)
  → Stripe → back to return_url?code=…&session_id=…
           or, the guest went back without paying: return_url?code=…&hold=…&cancelled=1
POST /{slug}/bookings/{code}/paid        confirms the payment with Stripe
POST /{slug}/bookings/{code}/hold        back without paying: the booking, still held (go on to pay_url, or cancel)
POST /{slug}/bookings/{code}/hold/cancel the guest cancels the unpaid booking; the room is free again at once
GET  /{slug}/bookings/{code}?email=      the booking again (confirmation page, "my booking")
```

## 3. Endpoints

### GET /{slug}

The booking site's configuration. Query: `lang` (optional, see [Languages](#4-languages)).

```json
{
  "slug": "my-hotel",
  "hotel": { "name": "My Hotel", "address": "…", "city": "Rīga", "postal_code": "LV-1010", "country": "Latvia",
             "country_code": "LV", "phone": "+371…", "email": "…", "website": "…",
             "check_in_time": "15:00", "check_out_time": "12:00", "time_zone": "Europe/Riga" },
  "theme": { "primary_color": "#1e293b", "accent_color": "#4f46e5" },
  "currency": "EUR",
  "policies": { "reservation": "<p>…</p>", "cancellation": "<p>…</p>" },
  "fields": [ { "id": -1, "key": "customer_name", "name": "Full Name", "required": true },
              { "id": -2, "key": "email", "name": "Email", "required": true },
              { "id": -7, "key": "country", "name": "Country", "required": true } ],
  "extras": [ { "id": 4, "name": "Breakfast", "price": 9.0, "scheme": "per_day", "per_person": true,
                "description": "Buffet in the restaurant, 7:00–10:30.", "photo": "https://new.accoclix.com/api/v1/public/site-photos/9f…",
                "room_type_ids": null, "not_with": ["breakfast", "half_board", "full_board", "all_inclusive"] },
              { "id": 7, "name": "Extra bed", "price": 25.0, "scheme": "per_night", "per_person": false,
                "description": "", "photo": null, "room_type_ids": [12, 14], "not_with": [] } ],
  "city_tax": { "name": "City tax", "amount": 1.5, "per": "person_night", "adults_only": true },
  "questions": [ { "key": "arrival", "label": { "en": "Arrival time", "lv": "Ierašanās laiks" }, "type": "choice",
                   "options": ["before 18:00", "after 18:00"], "required": false } ],
  "has_promo_codes": true,
  "takes_gift_cards": true, "sells_gift_cards": true, "books_facilities": true,
  "options": { "allow_same_day_check_in": true, "max_nights": 30, "booking_window_days": 500, "today": "2026-10-18",
               "show_prices_on_calendar": true, "pay_online_percent": 30 },
  "has_logo": true,
  "room_info": { "name": false, "description": false, "photos": false,
                 "guests": true, "size": true, "beds": true, "amenities": "all" },
  "reviews": [ { "ota": "BookingCom", "name": "Booking.com", "score": 9.1, "scale": 10, "count": 290,
                 "url": "https://www.booking.com/hotel/lv/my-hotel.html", "categories": { "clean": 9.4, "staff": 9.5 },
                 "on_booking_page": true, "on_website": false, "updated_at": "2026-12-12T06:00:00Z" },
               { "ota": "AirBNB", "name": "Airbnb", "score": 4.8, "scale": 5, "count": 22, "url": null, "categories": {},
                 "on_booking_page": true, "on_website": true, "updated_at": "2026-12-12T06:00:00Z" } ],
  "website_stats": { "enabled": true },
  "languages": ["en", "lv", "de", "ru", "et", "lt"], "default_language": "en", "lang": "de",
  "max_rooms": 9,
  "group": { "min_rooms": 5, "deposit_percent": 50, "balance_days": 14, "free_cancel_days": 30, "terms": "…" }
}
```

- `fields`: the booking form as the hotel set it. `key` is the property of `guest` in POST /bookings. The country is
  always asked and required.
- `extras[].scheme`: `per_stay` (once), `per_night` (each night) or `per_day` (each day including departure).
  `per_person: true` means one per guest: send quantity 1 and the price counts every guest.
- `extras[].description` is plain text in the asked language (keep its line breaks), `""` when there is none.
  `extras[].photo` is one absolute photo address or `null`; uploads are served from `/api/v1/public/site-photos/{key}`
  (the address never changes, so it may be cached for good, and any site may load it).
- Offer an extra only where it goes:
  - `extras[].room_type_ids`: only with these room types (an extra bed where one fits); `null` means every room type.
  - `extras[].not_with`: not with a rate plan whose offer has one of these keys in `inclusions[].key` (breakfast when
    the rate already includes it). The list already holds every key that covers one the hotel chose: breakfast also
    brings half board, full board and all inclusive, so compare the keys as they are.
  - Quote and booking answer `extra_unavailable` (422) for an extra sent where it doesn't go.
- `policies`: sanitised HTML, only those the hotel shows on the booking engine.
- `options.pay_online_percent`: 0 means paid at the hotel; otherwise the share of the total that is charged by card
  when booking (100 = the whole stay). A rate plan can have its own share; each offer's `payment` says what applies to
  it ([rate plan terms](#rate-plan-terms)).
- `options.today`: today in the hotel's time zone.
- `max_rooms`: how many rooms one booking may have ([several rooms](#several-rooms-in-one-booking)). `1` means one
  room per booking.
- `group`: from `min_rooms` rooms a booking is a group, on these terms instead of the rate plans' own
  ([group terms](#group-terms)). `null` when the hotel has group terms off, or `max_rooms` is below `min_rooms`.
  Show it next to the room choice ("Booking 5 rooms or more? Group terms apply: 50 % deposit …"). `terms` is the
  hotel's own text in the asked language, plain text, or `null`.
- `takes_gift_cards`: the hotel has gift cards switched on; show a gift card field at checkout
  ([paying with a gift card](#paying-with-a-gift-card)). `sells_gift_cards`: it also sells them online
  ([gift cards](#gift-cards)); link to `https://new.accoclix.com/book/{slug}/gift-cards` or build your own page.
- `books_facilities`: the hotel takes bookings of its sauna, spa and so on by the time
  ([facilities](#facilities-sauna-spa)); link to `https://new.accoclix.com/book/{slug}/facilities` or build your own
  page.
- `GET /{slug}/logo` returns the hotel's logo image.
- `room_info` tells the hotel's **own website** which room information to take from the PMS, so the rooms are
  described in one place (*Settings → Reservations & guests → Booking engine → Room information on your website*).
  Room pages read the values from [`/room-types`](#get-slugroom-types) and follow these switches:
  - `name`, `description`, `photos` (texts and photos): `true` means show the PMS's (`name`, `description`, `images`)
    in the guest's language. `false` means the website keeps its own, and uses the PMS's only where it has none.
  - `guests`, `size`, `beds` (facts): `true` means show them from the PMS (capacity, `size_m2`, `beds` /
    `bed_setups`). `false` means don't show them. Never fall back to facts written into the website, because they
    go out of date.
  - `amenities`: `all` (every amenity, under its group heading, with the highlights up front), `highlights` (only
    those with `highlight: true`) or `none`.
  - Accoclix's own booking page always shows everything. These switches are only for the hotel's website.
- `reviews`: the guest scores the hotel chose to show (*Communication → Reviews → Settings*), one per channel. The
  list is empty when the hotel shows none.
  - Each channel has two ticks there. `on_booking_page`: the booking page Accoclix hosts shows it.
    `on_website`: the hotel's **own website** may show it ("Show on our website", off by default). A website shows
    only the scores with `on_website: true`.
  - Some booking sites need their written permission before their scores appear elsewhere. Booking.com's terms
    forbid showing its scores without its written consent. The hotel ticks `on_website` only when it has that.
  - `score` is on the channel's own scale (`scale`): Booking.com out of 10, Airbnb out of 5. Show it as
    "9.1 / 10" or "4.8 ★", with `count` reviews and `name`.
  - `url`, when set, is the hotel's page on that channel. Link to it there.
  - `updated_at` is when the score was last fetched (UTC).
  - `categories` are out of 10 (cleanliness, staff …). Only scores are given, never guests' names or texts.
  - Scores older than 7 days are left out, so a stale score never shows.
  - The hotel's **own** reviews, with texts, come from [GET /{slug}/reviews](#get-slugreviews-the-hotels-own-reviews).
- `website_stats.enabled`: the hotel counts its website's visits; send the events to
  [POST /{slug}/visits](#post-slugvisits-website-statistics).

### GET /{slug}/room-types

Every room type with at least one rate plan sold online, with those plans. No prices, because prices depend on the
dates. Query: `lang`. Answer: `Cache-Control: public, max-age=300`.

```json
[ { "id": 51, "name": "Double room", "description": "<p>…</p>", "max_adults": 2, "max_children": 0, "max_occupancy": 2,
    "images": [],
    "rate_plans": [ { "id": 900, "name": "Best available", "description": null,
                      "inclusions": [ { "key": "breakfast", "name": "Frühstück", "group": "meals", "group_name": "Verpflegung" } ],
                      "payment": { "kind": "at_hotel", "percent": 0, "name": "Im Hotel bezahlen", "amount_now": null },
                      "cancellation": null } ],
    "size_m2": 20.0,
    "amenities": [ { "key": "private_bathroom", "name": "Eigenes Badezimmer", "group": "bathroom", "group_name": "Badezimmer", "highlight": true },
                   { "key": "hairdryer", "name": "Haartrockner", "group": "bathroom", "group_name": "Badezimmer", "highlight": false },
                   { "key": "city_view", "name": "Stadtblick", "group": "view", "group_name": "Aussicht", "highlight": true },
                   { "key": "free_wifi", "name": "Kostenloses WLAN", "group": "media", "group_name": "Medien und Technik", "highlight": true },
                   { "key": "own:4", "name": "Balkon mit Blick", "group": "other", "group_name": "Weitere Ausstattung", "highlight": false } ],
    "beds": "1 Doppelbett oder 2 Einzelbetten, nach Wunsch",
    "bed_choice": true,
    "bed_setups": [
      { "text": "1 Doppelbett", "sleeps": 2, "spaces": [
          { "kind": "bedroom", "name": "Schlafzimmer", "text": "1 Doppelbett",
            "beds": [ { "type": "double", "name": "Doppelbett", "count": 1, "text": "1 Doppelbett", "sleeps": 2 } ] } ] },
      { "text": "2 Einzelbetten", "sleeps": 2, "spaces": [
          { "kind": "bedroom", "name": "Schlafzimmer", "text": "2 Einzelbetten",
            "beds": [ { "type": "single", "name": "Einzelbett", "count": 2, "text": "2 Einzelbetten", "sleeps": 2 } ] } ] } ] } ]
```

- Ids are the ones availability, quote and bookings use, and they never change with the language.
- `description` is HTML.
- `images` are the room type's photos as absolute addresses, the cover first. The hotel adds them in *Settings →
  Rooms & rates → Room types → Photos*: uploads are served from `/api/v1/public/room-photos/{key}` (the address never changes, so it may be
  cached for good, and any site may load it), and links are the hotel's own `https://` addresses. The list is empty when the hotel has added none.
- The capacity values are what the hotel set in the PMS. `0` or `null` means not set. See
  [Which room types are offered](#which-room-types-are-offered) for what that means.
- `size_m2` is the room type's size in square metres, or `null` when the hotel hasn't set it.
- `rate_plans` carry their `inclusions`, `payment` and `cancellation` as the offers do
  ([rate plan terms](#rate-plan-terms)), without amounts or dates.
- `amenities` is what **every** room of the type has (the guest may get any of them), set in *Settings → Rooms & rates → Room
  types → Amenities*. It comes in display order: grouped, and within a group as the list orders it.
  - `key` is fixed in every language, so a website can pick its own icons. The keys are listed
    under [Amenity keys](#13-amenity-keys). `own:<id>` is an amenity the hotel added itself.
  - `group` is one of `bathroom`, `view`, `room`, `kitchen`, `media`, `outdoor`, `accessibility`, `smoking`, `other`
    (the hotel's own amenities), and `group_name` is its heading in the answer's language.
  - `highlight` marks the few that sell a room (a view, a balcony, air conditioning, free Wi-Fi …): show those up front,
    as badges, and the full list under the group headings.
  - `name` is in `lang` even when the hotel's site doesn't list that language (the list is translated by Accoclix into
    every app language; others get English). The hotel's own amenities come in the hotel's translation, else as written.
- `beds` is how the room type sleeps, as one ready line in `lang` ("1 double bed", "2 bedrooms, each with 1 double
  bed", "1 double bed or 2 single beds", "2 single beds or 1 double bed, as you prefer"), or `null` when the hotel
  hasn't set it (*Settings → Rooms & rates → Room types → Beds*). Show it as it comes; it is worded with the language's plural forms.
- `bed_setups` holds the same information in parts, for a site that draws its own layout: each way a guest's room may
  be made up, each once. There is more than one when the type's rooms differ (some rooms have a double bed, others two
  single beds), or when a room can be made up either way (two single beds pushed together as a double, or kept apart).
  Show them with "or". Only setups of rooms that are in use are listed.
- `bed_choice: true` means the guest picks: every room of the type can be made up each way in `bed_setups`. Say so
  ("as you prefer"; `beds` already does), and on the booking form offer the setups to choose from. Send the chosen
  setup's index as `bed_preference` in [POST /bookings](#post-slugbookings). With `false`, the setups are what the
  guest may get, not a choice, so don't ask.
  - `text` is the setup in one line and `sleeps` is how many the beds sleep (a cot counts 0). This is not the room's
    capacity; that is `max_occupancy`.
  - `spaces` are the bedrooms, living room and so on, in order. `kind` is `bedroom`, `living_room` or `other`. `name`
    is its heading in `lang`, numbered when the kind repeats ("Bedroom 1", "Bedroom 2"). `text` is its beds in one
    line.
  - `beds[].type` is fixed in every language, so a site can pick its own icons: `single`, `double`, `queen`, `king`,
    `bunk`, `sofa_bed`, `double_sofa_bed`, `fold_up`, `futon`, `cot`. `name` is the bed type in `lang`, `count` how
    many, `text` the counted words ("2 single beds") and `sleeps` how many they sleep together. Widths are a guide for
    staff (single 90–130 cm, double 131–150, queen 151–180, king 181–210); `queen` and `king` read "large double bed"
    and "extra-large double bed", because guests in Europe don't know the American names.
  - The words are written in English, Latvian, German, Russian, Estonian, Lithuanian, Spanish and Polish; other
    languages get English.
- The answer is cached for up to 5 minutes, so a change in the PMS can take that long to show.

- `rooms`: when guests may [choose the exact room](#choosing-the-exact-room) on the website, the rooms of the type
  they may choose, each with its own texts, photos, amenities and extra price. No dates are involved here:
  `/availability` says which of them are free for a stay. Empty when room choice is off.

### GET /{slug}/calendar

For a date picker. Query: `from`, `to` (at most 62 days, both inclusive), `adults` (default 2), `children` (default 0),
and optional `room_type_id`.

```json
{ "currency": "EUR",
  "days": [ { "date": "2026-11-03", "available": true, "from_nightly": 70.0, "min_stay": 1,
              "closed_to_arrival": false, "closed_to_departure": false },
            { "date": "2026-11-04", "available": false, "from_nightly": null, "min_stay": null,
              "closed_to_arrival": false, "closed_to_departure": false } ] }
```

- `available`: a stay can include that night. A room type that fits the guests has a free room, and one of its online
  rate plans sells the night: it has a price for the guests and online selling isn't switched off. Days in the past,
  today when the hotel doesn't take same-day check-ins, and days past the booking window are not available.
- `from_nightly`: the lowest nightly room price for the guests, before added taxes and promo codes. It is `null` when
  the day isn't available or the hotel hides prices on the calendar (`options.show_prices_on_calendar`).
- `min_stay`: the minimum stay of the least strict sellable rate plan for an arrival that night.
- `closed_to_arrival`: no sellable rate plan allows arriving that day.
- `closed_to_departure`: no rate plan allows leaving that day.
- The calendar is computed from the PMS's own rooms and rates and is kept for a few minutes. `/availability` stays
  the authority: it checks the whole stay and prices it.

### GET /{slug}/availability

Query: `check_in`, `check_out`, `adults` (1–20, default 2), `children` (0–20, default 0), `lang`.

```json
{ "check_in": "2026-11-03", "check_out": "2026-11-05", "adults": 2, "children": 0,
  "offers": [ {
    "rate_plan_id": 900, "rate_plan_name": "Best available", "description": null,
    "room_type_id": 51, "room_type_name": "Double room", "room_type_description": "<p>…</p>",
    "max_adults": 2, "max_children": 0, "max_occupancy": 2,
    "currency": "EUR", "nightly": 70.0, "nights": 2, "room_total": 140.0,
    "tax_included": 15.0, "tax_added": 0.0, "total": 140.0,
    "taxes": [ { "name": "VAT", "rate": 12.0, "inclusive": true, "amount": 15.0 } ],
    "images": [], "bookable": true, "restrictions": [], "restriction_details": [],
    "inclusions": [ { "key": "breakfast", "name": "Breakfast", "group": "meals", "group_name": "Meals" } ],
    "payment": { "kind": "now", "percent": 100, "name": "Pay now", "amount_now": 140.0 },
    "cancellation": { "kind": "free", "hours": 48, "name": "Free cancellation", "free_until": "2026-11-01T15:00:00" } } ] }
```

- **Which room types are offered.** Only those the guests fit; see [the rule](#which-room-types-are-offered).
  When none fits, `offers` is empty (`200`), never an error.
- **Sold-out room types are left out.** A room type is offered only while one of its rooms is free for the whole
  stay: sold online, with no booking or reservation, and not out of order. A guest who arrives on the check-out day
  doesn't block the room. A type also needs more such rooms than its bookings still waiting for a room on the
  busiest night. This is the rule the PMS uses to place the booking. The channel manager's close-out threshold is
  not applied, because it holds rooms back from booking sites, not from the hotel's own website.
- **Children** are priced by the hotel's rates: each child adds the rate plan's child price, as the PMS charges it.
- **Rates that can't be booked.** These are listed with `bookable: false`, and say why:
  - `restrictions`: the codes, for example `["min_stay"]`;
  - `restriction_details`: what each one means for this stay:
    - `{"code": "min_stay", "nights": 3}`: the strictest night's minimum;
    - `{"code": "max_stay", "nights": 7}`;
    - `{"code": "closed_to_arrival", "date": "<check_in>"}`;
    - `{"code": "closed_to_departure", "date": "<check_out>"}`.
- `description` is the rate plan's description.
- `nightly` is the average nightly room price; `total` is the room price with any added taxes.
- `inclusions`, `payment` and `cancellation`: see [rate plan terms](#rate-plan-terms). There is one offer per room
  type and rate plan; to show a room once with its plans underneath, group the offers by `room_type_id`.
- `room_choice` and `rooms`: when the hotel lets guests [choose the exact room](#choosing-the-exact-room) here,
  `room_choice` is `true` and `rooms` lists the rooms free for the stay, of the room types in `offers`.
  Otherwise `room_choice` is `false` and `rooms` is empty.
- `combos`: always empty on a website.

#### Rate plan terms

Each offer (and each of `/room-types`' `rate_plans`) says what the plan includes, how it is paid and how it can be
cancelled, in the asked language. That is enough to show rows like these under a room:

```
DOUBLE ROOM
  Non-refundable daily rate   [Pay now] [Non-refundable] [Breakfast] [Pool and sauna centre]   €103 / night   [Select]
  Daily rate                  [Pay at the hotel] [Free cancellation until 1 Nov, 15:00] [Breakfast]   €115   [Select]
  Season offer with spa       [Pay 30% now] [Breakfast] [Spa treatment] [Bathrobe] [Slippers]          €153   [Select]
```

```json
"inclusions": [
  { "key": "breakfast", "name": "Frühstück", "group": "meals", "group_name": "Verpflegung" },
  { "key": "pool_and_sauna", "name": "Pool- und Saunabereich", "group": "wellness", "group_name": "Wellness" },
  { "key": "own:3", "name": "Museumstickets", "group": "other", "group_name": "Außerdem inklusive" } ],
"payment": { "kind": "deposit", "percent": 30, "name": "30 % jetzt bezahlen", "amount_now": 42.0 },
"cancellation": { "kind": "free", "hours": 48, "name": "Kostenlose Stornierung", "free_until": "2026-11-01T15:00:00" }
```

- `inclusions`: what the price includes, in display order (grouped, the hotel's own last). Set in *Settings → Rooms & rates →
  Rate rules & inclusions → What's included*; empty when nothing is set.
  - `key` is the same in every language, so a website can pick its own icons. The keys:
    - meals: `breakfast`, `lunch`, `dinner`, `half_board`, `full_board`, `all_inclusive`;
    - wellness: `pool_and_sauna`, `pool`, `sauna`, `gym`, `spa_treatment`, `massage`;
    - room: `bathrobe`, `slippers`, `free_wifi`, `free_minibar`, `welcome_drink`, `sparkling_wine`, `fruit`,
      `flowers`;
    - stay: `early_check_in`, `late_check_out`, `room_upgrade`;
    - services: `parking`, `airport_transfer`, `bicycles`.
  - `own:<id>` is one the hotel added itself (`group` `other`). Its name is the hotel's translation, else its own text.
  - New keys may be added. Show an unknown key by its `name` with a generic icon.
- `payment`: how the guest pays for this plan. Always there.
  - `kind`: `now` (the whole stay by card when booking), `deposit` (`percent` of it now, the rest at the hotel) or
    `at_hotel`.
  - `name`: ready to show ("Pay now", "Pay 30% now", "Pay at the hotel").
  - `amount_now`: what is charged by card when booking, before a gift card. It is `null` in `/room-types`, which has
    no prices.
  - Without card payment set up (Stripe) every plan is `at_hotel`.
  - `card_required`: `true` when the guest leaves a card as the booking's guarantee: the plan is paid at the hotel and
    the hotel asks for card details (*Require card details*, with Stripe). `name` then says so ("Pay at the hotel, card
    as guarantee"). Nothing is charged when booking; see [Card as guarantee](#6-booking-rules).
  - `card_offered_at_checkin`: `true` when the hotel's online check-in will offer that card again for what is left to
    pay. Tell the guest before they give it, for example: "We'll offer this card again at check-in, so you don't have
    to type it."
- `cancellation`: `null` while the hotel's cancellation fee policy is off (nothing is enforced, so nothing is
  promised), and also when a free window has already passed for these dates. Otherwise:
  - `kind: "non_refundable"`: the plan is non-refundable;
  - `kind: "free"`: free cancellation until `hours` before arrival (`0`: up to arrival). `free_until` is that moment
    in the hotel's local time (no time zone); it is `null` in `/room-types`, which has no dates.

These are for showing. The booking itself takes the plan's payment share, and the hotel's fee policy decides what a
cancellation costs.

#### Which room types are offered

A room type is offered when:

- adults ≤ `max_adults`, and adults ≥ `min_occupancy`;
- adults + children ≤ `max_occupancy`;
- children ≤ `max_children`, **only when the hotel set `max_children`**. `0` (what the PMS stores when it was never
  set) is no separate limit: children then count toward `max_occupancy` only.

So a double room (`max_adults` 2, `max_occupancy` 2) is offered to 1 adult + 1 child, but not to 2 adults + 1 child.
A family room set to `max_adults` 2, `max_children` 2, `max_occupancy` 4 takes 2 + 2 but not 2 adults + 3 children.

A room type without `max_adults` or `max_occupancy` is never offered. The booking site's readiness checklist in the
PMS lists such room types before the hotel switches the site on. The calendar uses the same rule.

### POST /{slug}/quote

```json
{ "check_in": "2026-11-03", "check_out": "2026-11-05", "adults": 2, "children": 0, "rate_plan_id": 900,
  "extras": [ { "id": 4, "quantity": 1 } ], "promo_code": "AUTUMN10", "lang": "de" }
```

```json
{ "offer": { …as in availability… },
  "extras": [ { "id": 4, "name": "Frühstück", "quantity": 2, "units": 3, "unit_price": 9.0, "amount": 54.0,
                "scheme": "per_day", "per_person": true,
                "taxes": [ { "name": "VAT", "rate": 12.0, "inclusive": true, "amount": 5.79 } ] } ],
  "extras_total": 54.0, "extras_tax_added": 0.0,
  "city_tax": { "name": "Kurtaxe", "amount": 1.5, "per": "person_night", "adults_only": true, "units": 4,
                "total": 6.0, "tax_added": 0.0, "taxes": [] },
  "discount": { "code": "AUTUMN10", "percent": 10, "amount": 0, "off": 14.0, "nightly_before": 70.0, "room_total_before": 140.0 },
  "total": 186.0, "currency": "EUR",
  "payment": { "kind": "deposit", "percent": 30, "name": "30 % jetzt bezahlen", "amount_now": 55.8 } }
```

`total` is what the guest pays for the stay. Show it, and send it back as `expected_total` when booking. `payment` is
the plan's [payment](#rate-plan-terms) for this total: `amount_now` is what the card is charged when booking (before a
gift card).

#### Paying with a gift card

Send the hotel's gift card code as `gift_card_code` (in any letter case, with or without dashes) with the quote and
the booking. The quote then also has

```json
"gift_card": { "last4": "H80Y", "balance": 100.0, "applied": 100.0 }
```

`applied` is what the card pays of this booking: up to its `total`, never more than the card holds. `total` stays the
same: the card is a payment, not a discount, and the VAT of the stay doesn't change. When booking:

- **Paid at the hotel** (the offer's `payment.kind` is `at_hotel`): the card pays its part at once; `balance_due`
  is the rest.
- **Paid online**: Stripe is asked for the online share less what the card pays (`amount_to_pay`). The card pays its
  part when Stripe says paid; a hold that isn't paid uses nothing from the card. When the card covers the whole
  online share, there is no Stripe step: the booking is confirmed and the card pays at once.

The booking's answer has the same `gift_card` object. A card that can't be used gives a `gift_card_*` error (field
`gift_card_code`); remove the code or ask for another.

#### Spa & facilities with the room

When the hotel books facilities online (`books_facilities` on the site), the guest can add a facility time to a day
of the stay (check-in day to check-out day). Take the facilities, their lengths and the free times from
`GET /{slug}/facilities` and `GET /{slug}/facilities/{id}/slots`, then send them with the quote and the booking:

```json
"facilities": [ { "resource_id": 3, "day": "2026-11-04", "start": "20:00", "minutes": 60, "people": 2 } ]
```

At most 6. The quote prices each one and adds it to `total`:

```json
"facilities": [ { "resource_id": 3, "name": "Sauna", "day": "2026-11-04", "start": "20:00", "minutes": 60, "people": 2,
                  "amount": 40.0, "taxes": [ { "name": "VAT", "rate": 12.0, "inclusive": true, "amount": 4.29 } ] } ]
```

`amount` includes VAT. When booking, the times are held while the room is booked. Each one then goes on the new
booking's bill as its own line, on its day, with the facility's VAT. The booking's answer lists them too. If the room
booking is cancelled, or a booking paid online is never paid, its facility times are cancelled and free again. A time
that can't be had gives a `facility_*` error (field `facilities`), using the codes of the facilities table below
(`facility_taken`, `facility_closed`, …, and `facility_outside_stay` for a day outside the stay). Drop that time or
choose another.

#### Several rooms in one booking

A guest can book up to `max_rooms` rooms ([the configuration](#get-slug)) at once: the same dates, one guest, one
payment, one confirmation code and one email. Each room has its own rate plan, guests, extras and bed preference.
Send `rooms` instead of `rate_plan_id`, `adults`, `children` and `extras`:

```json
{ "check_in": "2026-11-03", "check_out": "2026-11-05", "promo_code": "AUTUMN10", "lang": "de",
  "rooms": [ { "rate_plan_id": 900, "adults": 2, "children": 0, "extras": [ { "id": 4, "quantity": 1 } ] },
             { "rate_plan_id": 900, "adults": 2, "children": 1, "extras": [] },
             { "rate_plan_id": 913, "adults": 1, "children": 0, "extras": [], "bed_preference": 0 } ] }
```

- Search availability once for each party size (`adults`, `children`) and take each room's `rate_plan_id` from the
  offers for its guests.
- A list of one room is the same as the fields without `rooms`.
- Sending `rooms` together with `rate_plan_id` or `extras` is a `validation_error`.

The quote then has every room priced on its own:

```json
{ "offer": { …the first room's… },
  "rooms": [ { "offer": { … }, "adults": 2, "children": 0, "extras": [ … ], "extras_total": 18.0,
               "extras_tax_added": 0.0, "total": 158.0, "city_tax": { … }, "discount": { … }, "amount_now": 79.0 },
             { "offer": { … }, "adults": 2, "children": 1, … },
             { "offer": { … }, "adults": 1, "children": 0, … } ],
  "extras": [ …every room's… ], "extras_total": 18.0, "city_tax": { …every room's… }, "discount": { …every room's… },
  "total": 452.0, "currency": "EUR",
  "payment": { "kind": "deposit", "percent": 50, "name": "…", "amount_now": 226.0 },
  "group": null }
```

- `total` is the whole booking. Send it as `expected_total`.
- `rooms[].total` is the room with its extras and city tax. The first room also carries `facilities`.
- `payment.amount_now` is what the card is charged when booking: each room's own rate plan share, added up
  (`rooms[].amount_now`). For a group it is at least the [group deposit](#group-terms).
- `group` holds the group terms when the booking has `min_rooms` rooms or more, else `null`.
- A promo code with a percent applies to every room. One with an amount is taken off once, from the first room.
- The hotel must have enough free rooms of each type for the whole booking. If it doesn't, you get
  `rooms_unavailable` with `room` (the index in `rooms`), `room_type_id` and `left` (how many there are). Show
  "Only 2 Double left" and let the guest change that room.
- Errors about one room have `field` `rooms.<index>.rate_plan_id` and `params.room`.
- Not with several rooms: gift cards (`gift_card_one_room`).

#### Choosing the exact room

A hotel can let guests choose the exact room under each room type: "the corner room with the balcony" instead of
"a Double room". It is switched on separately for the website (the hosted booking site and this API) and for the
PMS's own kiosk page. The room type stays what is sold. "Any room" (no `room_id`) stays the default and books as it
always has.

When it is on, `/availability` answers `"room_choice": true` and lists the free rooms:

```json
"rooms": [ { "id": 12, "room_type_id": 51, "number": "102", "name": "Corner room with balcony",
             "description": "<p>Two big windows over the old town…</p>",
             "images": [ "https://…/public/room-photos/…" ],
             "amenities": [ { "key": "balcony", "name": "Balcony", "group": "outdoor", "group_name": "Outdoors", "highlight": true } ],
             "floor": "2nd floor", "supplement": 15.0 } ]
```

- `name`, `description` and `images` are the room's own, in the asked language. When they are `null` or empty, show
  the room type's (`room_type_name`, `room_type_description`, the type's `images`) and "Room 102" from `number`.
- `amenities` are everything this room has: the hotel's, its room type's and its own.
- `supplement` is the extra price a night for choosing this room (0: none). It comes on top of the rate plan's
  price, whatever the plan, and is taxed like the room.
- Only rooms that are sold online, that the hotel lets guests choose, and that are free for the stay are listed.

Send the room's `id` as `room_id`, in the quote and in the booking: next to `rate_plan_id` for one room, or in each
entry of `rooms` for several (each room can be chosen once). The rate plan must be one of the room's type.

```json
{ "check_in": "2026-11-03", "check_out": "2026-11-05", "adults": 2, "children": 0, "rate_plan_id": 900, "room_id": 12 }
```

The quote (and each `rooms[]` entry) then has `room`, and its `amount` is inside `total`:

```json
"room": { "id": 12, "number": "102", "name": "Corner room with balcony", "supplement": 15.0, "nights": 2,
          "amount": 30.0, "tax_added": 0.0, "taxes": [ { "name": "VAT", "rate": 12.0, "inclusive": true, "amount": 3.21 } ] }
```

The booking's answer has the same `room` (with several rooms, in each `rooms[]` entry). In the PMS the booking goes
on that room. A supplement is its own line on the bill ("Chosen room 102"), and the booking's notes say which room
the guest chose.

If the room was taken a moment ago, the booking is undone before anything is paid, and you get `room_unavailable`.
Search again, and let the guest choose another room or any room.

### POST /{slug}/bookings

```json
{ "check_in": "2026-11-03", "check_out": "2026-11-05", "adults": 2, "children": 0, "rate_plan_id": 900,
  "extras": [ { "id": 4, "quantity": 1 } ], "promo_code": "AUTUMN10",
  "guest": { "customer_name": "Anna Bērziņa", "email": "anna@example.com", "phone": "+371 2000 0000", "country": "LV",
             "address": null, "city": null, "region": null, "postal_code": null, "special_requests": "Late arrival" },
  "answers": { "arrival": "after 18:00" },
  "bed_preference": 1,
  "accept_policies": true,
  "idempotency_key": "b1946ac92492d2347c6235b4d2611184",
  "expected_total": 186.0,
  "lang": "de",
  "return_url": "https://www.hotel.lv/de/booking/done/",
  "attribution": { "source": "google", "medium": "cpc", "campaign": "autumn" },
  "dry_run": false }
```

The answer is `201`:

```json
{ "confirmation_code": "K7M2Q9XP", "status": "awaiting_payment",
  "check_in": "2026-11-03", "check_out": "2026-11-05", "nights": 2, "adults": 2, "children": 0,
  "room_type_id": 51, "room_type_name": "Doppelzimmer", "guest_name": "Anna Bērziņa",
  "total": 186.0, "currency": "EUR", "extras": [ … ], "extras_attached": true, "discount": { … },
  "pay_url": "https://checkout.stripe.com/…", "amount_to_pay": 55.8, "paid": null, "balance_due": 186.0,
  "created_at": "2026-10-18T10:21:05" }
```

**`status`** is one of:

| Status | Meaning |
|---|---|
| `confirmed` | Booked and confirmed. |
| `pending` | Booked, and the hotel confirms online bookings by hand. |
| `awaiting_payment` | Send the guest to `pay_url`: the payment page, or the page that keeps a card when `card_guarantee` is `true`. Say before it that nothing is charged now. |
| `expired` | Not paid within the hold. |
| `cancelled` | The guest cancelled it before paying ([`/hold/cancel`](#back-without-paying-post-slugbookingscodehold)). The room was free again at once. |
| `test` | The answer to a dry run. |

**Other fields:**

- `hold_until`: `awaiting_payment` only. The room is held until then (UTC); after that it is let go (`expired`).
- `hold_token`: `awaiting_payment` only, in the answer to POST /bookings (and its replay). Keep it with the code,
  for the guest's browser only: it lets your page show the booking again and cancel it
  ([back without paying](#back-without-paying-post-slugbookingscodehold)). It is never in a lookup by email.
- `balance_due`: the total less what was paid online.
- `card_guarantee`: `true` when the guest leaves a card instead of paying (`amount_to_pay` is `0`).
- `card`: the card kept as the guarantee once it is saved, for showing ("Visa •••• 4242"); `null` otherwise.
- `created_at`: UTC.
- `manage_url`: the hotel's guest accounts, when it has them (`null` otherwise). Show it on the confirmation as
  "See, change or cancel your booking". The guest signs in there with their email (or phone) to see the booking,
  change its dates or guests, or cancel it, as the hotel's terms allow. See
  [Changes and cancellations](#changes-and-cancellations).
- `country`: an ISO code (`LV`) or a country name. When it is left out, the phone's dial code decides it; if neither
  works, you get `country_required`.
- `phone`: stored in E.164 form.
- `answers`: the hotel's extra questions (`questions` in the configuration), keyed by `key`. A `yes_no` answer is
  `yes` or `no`, and a `choice` answer is one of its `options`.
- `bed_preference`: optional. The index in `bed_setups` of the beds the guest prefers, when the room type has
  `bed_choice: true` ([room types](#get-slugroom-types)). The hotel sees it in the booking's notes ("Bed preference:
  1 double bed"). It is ignored when the room type has no choice or the index doesn't exist. Leave it out when the
  guest has no preference. With several rooms, send it in each room instead.
- `room_id`: optional. The exact room the guest chose; see [Choosing the exact room](#choosing-the-exact-room).
  The answer then has `room`.
- `rooms`: several rooms, as for the [quote](#several-rooms-in-one-booking). The answer then also has:
  - `rooms`: each room booked, with `room_type_id`, `room_type_name`, `rate_plan_id`, `rate_plan_name`, `adults`,
    `children`, `total` and `extras`;
  - `group`: the [group terms](#group-terms), or `null`.

  `room_type_name` names them all ("2 × Doppelzimmer, Einzelzimmer"), `adults` and `children` are added up, and
  `extras` lists every room's. In the PMS each room is a booking of its own, all linked as one group under the guest.
  The guest gets one confirmation email for all of them.

### Back from Stripe: POST /{slug}/bookings/{code}/paid

`pay_url` is Stripe's own page, or the booking engine's card page (`https://<booking site>/card/<slug>?…`), as the hotel
picked under *Where guests give their card*. A hotel that takes guests' payments in its own Paysera account sends them
to Paysera's page instead (a card guarantee always stays on Stripe). Your website does the same for all of them: send
the guest there, and they come back to the same addresses. Don't read anything into the form of `pay_url` or of
`session_id` (`cs_…`, `seti_…`, `pi_…` or `pz_…`): pass them on as they are. From the card page the guest may also move
to Stripe's page, with the same way back. Below, "Stripe" stands for whichever of them the hotel uses.

Stripe sends the guest to `return_url?code=<code>&session_id=<id>` after paying. When the guest goes back from
Stripe's page without paying, it sends them to `return_url?code=<code>&hold=<hold_token>&cancelled=1`; see
[back without paying](#back-without-paying-post-slugbookingscodehold). On success, call:

```json
POST /{slug}/bookings/K7M2Q9XP/paid
{ "session_id": "cs_live_…" }
```

The PMS asks Stripe itself and never trusts the address. If exactly the asked amount was paid, the payment is recorded
on the booking and the booking is confirmed. The answer is the booking, with `status` `confirmed` (or `pending`) and
`paid`. Calling it again is harmless.

A card guarantee comes back the same way and uses the same call. Once Stripe has saved the card, the booking is
confirmed and the answer has `card` ("Visa •••• 4242") and `paid: null`.

### Back without paying: POST /{slug}/bookings/{code}/hold

Going back from Stripe's page (its ← link, or the browser's back button) doesn't end the booking. The room stays
held for the guest until `hold_until`, and Stripe's page stays open until then. Show the booking again, with two
choices: go on to pay, or cancel it.

```json
POST /{slug}/bookings/K7M2Q9XP/hold
{ "token": "<hold_token>" }
```

The token is the `hold` in Stripe's back link, or the `hold_token` you kept from POST /bookings (the browser's back
button doesn't pass the address through Stripe, so keep it in the tab, e.g. `sessionStorage`). The answer is the
booking as it is now:

- `awaiting_payment`: `pay_url` is the same Stripe page; send the guest there to pay. `hold_until` says until when.
- `confirmed` or `pending`: it was paid meanwhile (in another tab, say). Show the confirmation.
- `expired` or `cancelled`: it was let go. The guest may book again.

A wrong code or token answers `404 booking_not_found`.

**POST /{slug}/bookings/{code}/hold/cancel** `{ "token": "<hold_token>" }`: the guest cancels the booking before
paying. Stripe's page is closed first, so nothing can be paid after this. If the guest paid meanwhile, the booking is
kept and the answer is `confirmed` (or `pending`). Otherwise the booking is cancelled in the PMS at once, with no fee:
the room is free again for everyone (the channels included) without waiting for the hold to run out. The answer has
`status: cancelled`, and the webhook sends `booking.cancelled`. Calling it again is harmless. When Stripe or the PMS
can't be reached, you get `424 cancel_failed` and the booking stays as it was (still held); try again.

The hosted page does all of this: it shows the booking with "Continue to payment" and "Cancel booking".

This is only for bookings made here and waiting for their payment. A payment through the online check-in link is for a
booking that already exists (from a channel, or booked earlier): nothing is held there and nothing is cancelled when
the guest leaves Stripe's page; they can come back and pay any time.

### GET /{slug}/bookings/{code}?email=

The booking again, for a confirmation page. `email` is the address it was booked with, in any letter case. A wrong
email answers `404 booking_not_found`, the same as a wrong code. The answer never holds the guest's door code or
check-in link: those go to the guest by email.

### Gift cards

Only when the hotel sells them online (`sells_gift_cards`). A gift card is money on a code: the guest uses it for
stays and the hotel's services, all at once or a bit at a time, until it expires (the hotel chooses, 3 years at most).
No refunds. The hosted page `/book/{slug}/gift-cards` does all of this; the endpoints are for a page of your own.

**GET /{slug}/gift-cards?lang=de**: what is sold.

```json
{ "currency": "EUR", "amounts": [25, 50, 100, 150], "custom_amount": true, "min_amount": 10, "max_amount": 1000,
  "validity_months": 12,
  "products": [ { "id": 3, "kind": "service", "name": "Sauna für zwei", "description": "…", "value": 60.0, "price": 60.0 } ],
  "terms": "…", "can_pay": true }
```

**POST /{slug}/gift-cards/orders**: an order, paid with Stripe.

```json
{ "amount": 100, "product_id": null,
  "buyer_name": "Jānis Bērziņš", "buyer_email": "janis@example.com",
  "recipient_name": "Anna", "recipient_email": "anna@example.com", "message": "Happy birthday!",
  "send_on": "2026-12-24", "lang": "de", "accept_terms": true }
```

Either an `amount` (one of `amounts`, or between `min_amount` and `max_amount` when `custom_amount`) or a
`product_id`. `send_on` (needs `recipient_email`): the card is emailed to the recipient that day; otherwise at once,
to the recipient or else the buyer. `accept_terms` is required when the hotel has `terms`. The answer is `201` with
`ref`, `status` `pending` and `pay_url`: send the buyer there. Stripe sends them back to the hotel's gift card page
with `?order=<ref>&session_id=<id>` (or `&cancelled=1`).

**POST /{slug}/gift-cards/orders/{ref}/paid** `{ "session_id": "cs_live_…" }`: the PMS asks Stripe.
`session_id` is required and must be the one Stripe sent back; without it the answer is 404, so the order number alone
never shows the card. Once paid:

```json
{ "ref": "GS1A2B3C4D5E6F7A8B", "status": "paid", "title": "Gift card", "value": 100.0, "amount": 100.0,
  "currency": "EUR", "number": "GC-2026-0042", "code": "KARV-0VN1-RTAJ-H80Y", "valid_until": "2027-10-19",
  "pdf_url": "/api/v1/public/sites/{slug}/gift-cards/orders/GS1A…/pdf?token=…", "sent_to": "anna@example.com",
  "send_on": null }
```

`status` can also be `pending` (not paid yet: ask again; a buyer who closed the page still gets the email),
`expired` or `cancelled`. `pdf_url` is the printable card.

**GET /{slug}/gift-cards/balance?code=KARV-0VN1-RTAJ-H80Y**: what is left on a card:
`{ "balance": 40.0, "currency": "EUR", "status": "active", "valid_until": "2027-10-19" }`. `status` is `active`,
`used`, `expired` or `void`. A code no card has answers `404` with the code `unknown`.

### Facilities (sauna, spa …)

Only when `books_facilities` is set. The hotel's sauna, spa, pool and so on are booked by the time. The hosted page
`/book/{slug}/facilities` does all of this; the endpoints are for a page of your own. Times are the hotel's local time.

**GET /{slug}/facilities?lang=de** returns what can be booked:

```json
{ "currency": "EUR", "payment": "required", "can_pay": true, "takes_gift_cards": true, "cancel_hours": 24, "terms": "…",
  "today": "2026-10-20",
  "facilities": [ { "id": 3, "kind": "sauna", "name": "Private Sauna", "description": "…", "photo": "https://…", "mode": "private", "capacity": 6,
                    "per_person": false, "options": [ { "minutes": 60, "price": 40.0 }, { "minutes": 120, "price": 70.0 } ],
                    "min_notice_minutes": 60, "max_days_ahead": 60 } ] }
```

- `photo`: one absolute photo address, or `null` (served like the extras' photos).
- `mode`: `private` means the whole facility per booking, up to `capacity` people. `shared` means places sold per
  person, `capacity` at once.
- `price`: per booking, or per person when `per_person` is set, with VAT.
- `payment`: `required` means paid by card when booked; `at_hotel` means paid at the hotel.

**GET /{slug}/facilities/{id}/slots?day=2026-10-21&minutes=60&people=2** returns the day's start times:
`[ { "start": "18:00", "left": 1, "free": true } … ]`. `left` is the places free (a private facility: 1 or 0); `free`
says whether the people fit. Times inside `min_notice_minutes` are left out.

**POST /{slug}/facilities/bookings**:

```json
{ "resource_id": 3, "day": "2026-10-21", "start": "18:00", "minutes": 60, "people": 2,
  "name": "Anna Bērziņa", "email": "anna@example.com", "phone": "+371 2000 0000", "lang": "de",
  "gift_card_code": null, "accept_terms": true }
```

The answer is `201`, a ticket:

```json
{ "ref": "R53D3E7D8A21F8823", "status": "pending", "pay_url": "https://checkout.stripe.com/…", "title": "Private Sauna",
  "starts_at": "2026-10-21T18:00:00", "ends_at": "2026-10-21T19:00:00", "people": 2, "price": 40.0, "currency": "EUR",
  "pay": "unpaid", "gift_amount": null, "receipt": null,
  "ticket_url": "/book/{slug}/facilities/ticket/R53D…?t=…", "pdf_url": "/api/v1/public/sites/{slug}/facilities/bookings/R53D…/ticket.pdf?t=…",
  "cancel_until": null }
```

- `status: pending`: send the guest to `pay_url`. The time is held while they pay (the hotel's `hold_minutes`, 30 by
  default).
  - Stripe sends them back to the hotel's facilities page with `?booking=<ref>&session_id=<id>` (or `&cancelled=1`).
  - Then call **POST /{slug}/facilities/bookings/{ref}/paid** `{ "session_id": "cs_live_…" }`. The answer is the
    ticket, `confirmed`, with its `receipt`. The ticket is emailed (PDF and calendar entry).
- `status: confirmed`: paid at the hotel (`pay: unpaid`), free, or covered in full by a gift card (`pay: paid`).
- A gift card pays its part at once. If the rest is never paid, that part goes back on the card. When the hotel's
  `payment` is `at_hotel`, a gift card works online only when it covers the whole booking.

**The ticket page** is the guest's own, signed by `t`:
- **GET /{slug}/facilities/bookings/{ref}?t=** returns the ticket.
- **GET …/ticket.pdf?t=** returns the printable ticket with its QR.
- **POST …/cancel?t=** cancels the booking until `cancel_until` (`cancel_hours` before the start). What was paid goes
  back the way it was paid: Stripe is refunded, a gift card's part goes back on the card.

The QR code is the `ref`. Staff scan it at the desk.

### GET /{slug}/reviews: the hotel's own reviews

The reviews the hotel's own guests wrote, for its website. The hotel switches them on under **Communication →
Reviews → Settings → Ask guests for a review after check-out** (off at first).

**How a review comes in.** The day after check-out (from 10:00 in the hotel's time zone), each guest of a real,
completed stay gets one email in their language with a personal link to `https://<PMS address>/review/<token>`. The
link works for 60 days. On that page the guest:
- gives a score from 1 to 10;
- may write a comment and say who they travelled with;
- ticks, if they agree, "The hotel may show my review on its website with my first name".

Who is asked:
- Stays from any channel, but never cancelled bookings, no-shows or deleted bookings.
- Only at the guest's **own** address: the one typed in the online check-in, or else the booking's address. A booking
  site's relay address (…@guest.booking.com, Expedia, Airbnb) is never used, because the channels allow messages
  through it only about the stay itself.
- An address that bounced or unsubscribed is skipped. One address is asked at most once in 30 days.

Staff see every review under **Communication → Reviews → Our reviews**, answer it, and approve the ones to show.
Only a review whose guest agreed can be approved. The guest can remove the review at any time from the same link.
Erasing the guest's data (GDPR) removes it too. Staff remove one only when the guest asks.

```
GET /api/v1/public/sites/my-hotel/reviews?lang=en&limit=12
```

```json
{
  "summary": { "score": 9.2, "scale": 10, "count": 41 },
  "reviews": [
    { "id": 812, "score": 10, "scale": 10, "text": "Quiet room, very kind staff.", "lang": "en", "name": "Anna",
      "country": "DE", "party": "couple", "stay_month": "2026-11", "created_at": "2026-12-03T09:14:00Z",
      "reply": "Thank you, Anna! See you again.", "replied_at": "2026-12-03T11:02:00Z" }
  ]
}
```

- `summary` counts **every** review the hotel received (not removed), shown on the website or not. `score` is the
  average, with one decimal, out of `scale` (always 10).
- `reviews` holds only reviews the guest agreed to show **and** the hotel approved. Reviews written in `lang` come
  first, then the rest, newest first within each. `limit` is 1–50 (12 by default).
- `text` is the guest's own words, never machine-translated. It is `null` for a score without a comment. `lang` is the
  language the guest wrote in.
- `name` is the first name only. `country` is ISO 3166-1 alpha-2 or `null`. `party` is `couple`, `family`,
  `friends`, `solo`, `business` or `null`. `stay_month` is the month the stay began. No email, surname, room or exact
  dates are ever given.
- `reply` and `replied_at` are the hotel's answer, or `null`.
- When the hotel has the feature off, or no reviews yet: `200 {"summary": null, "reviews": []}`. Show nothing then.
- Cached for 5 minutes (`Cache-Control: public, max-age=300`). CORS works as for the other GETs
  ([§1](#1-base-address-and-cors)).

The hosted review page uses `GET`, `POST` and `POST …/remove` on `/api/v1/public/review-links/{token}`. These are for
that page only. A website never needs them.

### POST /{slug}/visits: website statistics

The hotel's own website reports what its visitors do. The PMS shows it under **Marketing → Website**: visitors, the
sources and campaigns with the bookings they brought, the steps from visit to booking, and what guests searched for.
The hotel switches it on under **Settings → Reservations & guests → Booking engine → Count website visits** (off at first).
`GET /{slug}` says whether it is on: `"website_stats": { "enabled": true }`. Send nothing while it is off.

Send one event per request, as JSON. `navigator.sendBeacon(url, JSON.stringify(event))` sends it as `text/plain`,
with no CORS preflight. `fetch` with `Content-Type: application/json` and `keepalive: true` works too.

```json
{ "event": "page_view", "path": "/en/rooms/", "lang": "en", "device": "phone",
  "source": "google", "medium": "cpc", "campaign": "winter-2027" }
{ "event": "search", "path": "/en/book/", "lang": "en", "device": "phone",
  "data": { "check_in": "2027-02-03", "check_out": "2027-02-05", "adults": 2, "children": 1, "offers": 0 } }
{ "event": "select_room", "data": { "room_type_id": 14 } }
{ "event": "details" }
{ "event": "phone_click" }
```

- `event`: `page_view`, `search`, `select_room` (the guest chose a room type), `details` (the guest reached the
  booking form) or `phone_click` (the guest tapped the hotel's phone number). `type` is read when `event` is missing.
- On every event: `path`, `lang` (`en`, `pt-br` …), `device` (`phone`, `tablet` or `desktop`; when it is missing, the
  browser decides).
- On a visit's **first** `page_view` only: `source`, `medium`, `campaign`, from the `utm_` tags or the referrer. Send
  `"source": "direct"` when there is no referrer. The visit's later pages carry none.
- `search`: `check_in`, `check_out` (or `nights`), `adults`, `children`, and `offers`, which is how many offers the
  search found. `offers: 0` is a search with no free room. The event's data may sit under `data` or at the top
  level.
- At most 300 characters a field and 4 KB a body.
- The answer is always `204` with no body. Nothing is ever refused visibly. These are dropped: an event while the
  feature is off, from an origin not in **Your websites (custom pages)**, from a robot or a data centre (the hosting
  networks are refreshed weekly), a malformed body (logged without the address), and more than 300 events a minute from
  one address.

**Privacy.**
- No cookie is set, and the website sends no visitor ID.
- A visitor is a hash of the day's random salt, the property, the IP address and the browser string. The salt is
  deleted the next day, so a visitor can't be followed from one day to the next, and is counted once a day.
- The IP address and the browser string are used only for that hash, the data-centre check and the rate limit. They
  are never stored or logged. The country comes from the network edge's country header (Cloudflare), so no address
  is looked up or kept for it.
- Single events are kept 90 days. Only the daily totals are kept after that.

**Bookings in the report** are the website's own bookings through this API: those sent from a guest's browser whose
`Origin` is a website that isn't an Accoclix address or one of the hotel's Accoclix booking domains. Bookings from the
Accoclix booking page count under **Marketing → Booking site**; bookings from `localhost`, from a server (no
`Origin`), from the kiosk, or made by the hotel's staff while signed in, aren't counted on either page. They are
grouped by the `attribution.source` and `campaign` sent with `POST /bookings`, or by the referrer when no source was
sent.

- Bookings and revenue count kept bookings only.
- Cancelled and no-show bookings (every room cancelled, a no-show, or deleted) are shown apart, with their money.
- Bookings not paid online (the payment is still pending or expired) are shown apart and count nowhere else.
- Visits are counted from the first event the website sent (`counted_since`). Conversion and the "Booked" step count
  only kept bookings made since that day, so a period that began before counting can't show more bookings than
  visitors. With no visitor counted, conversion is `null`.
- Visitor figures are compared with the period before only when it was counted all through (`previous_complete`).

## 4. Languages

The hotel lists its booking site's languages and a default language. The PMS's own names are written in the default
language, and the hotel translates them in **Settings → Reservations & guests → Booking engine → Languages and translations**.

Send `lang` to these:

- the configuration, `/room-types` and `/availability`, as a query parameter;
- `/quote` and `/bookings`, in the body.

`de`, `de-DE` and `de_AT` all mean German. A language that isn't one of the site's gets the default language. The
configuration answers with `languages`, `default_language` and the `lang` it used.

What is translated:

- room type names and descriptions;
- rate plan names and descriptions;
- extra names;
- the policies (also editable in Settings → Reservations & guests → Guest policies; both pages edit the same translations, which guest
  emails use too);
- the form's field names;
- the city tax's name;
- what rate plans include and how they are paid ([rate plan terms](#rate-plan-terms)): the list is named in English,
  Latvian, German, Russian, Estonian, Lithuanian, Spanish and Polish (English for any other language), and the
  hotel translates its own.

When a text has no translation in the asked language, the English translation is used (unless the asked language is
the default one); otherwise the PMS's own text is used. The extra questions carry all their languages in `label`.

`lang` also sets Stripe's page language. The booking keeps the `lang` it was made with, and every email the guest gets
about it is written in that language: the confirmation, the guest-account link, the check-in invite and the
cancellation. Their links open the hotel's pages in that language too. The emails are written in English, Latvian,
German, Russian, Estonian and Lithuanian. For any other language the hotel's rule for the guest's country applies, and
otherwise English. Ids never change with the language.

## 5. Errors

Every error is JSON with a human `detail` (English) and machine-readable fields:

```json
{ "detail": "Online bookings are limited to 30 nights", "code": "stay_too_long", "field": "check_out",
  "params": { "max_nights": 30 } }
```

Switch on `code`. `detail` is for logs and as a fallback message. `field` is the request field the error is about
(`check_in`, `promo_code`, `email`, `answers.parking` …), or `null`. `params` holds the values in the message.

**Guest details** are checked all at once. The answer lists every problem in `errors`, and its own
`code`/`field`/`detail` are the first one's:

```json
{ "detail": "Please fill in: Phone", "code": "field_required", "field": "phone", "params": { "label": "Phone" },
  "errors": [
    { "code": "field_required", "field": "phone", "message": "Please fill in: Phone", "params": { "label": "Phone" } },
    { "code": "email_invalid", "field": "email", "message": "Please enter a valid email", "params": {} },
    { "code": "policies_not_accepted", "field": "accept_policies", "message": "Please accept the booking conditions", "params": {} } ] }
```

**Malformed requests** (a wrong type, a missing field) keep the list of problems in `detail` and add
`"code": "validation_error"` and the same `errors` list. `field` is a path such as `guest.email`.

| Code | HTTP | Field | Params | When |
|---|---|---|---|---|
| `validation_error` | 422 | first bad field | | The request doesn't match the schema. |
| `site_not_found` | 404 | | | No booking site at this slug, or it is switched off. |
| `site_not_ready` | 503 | | | The hotel hasn't finished setting up online booking. |
| `engine_unavailable` | 424 | | | The PMS couldn't be asked. Try again shortly. |
| `rate_limited` | 429 | | `retry_after` | Too many requests; see the `Retry-After` header (seconds). |
| `busy` | 503 | | `retry_after` | Too many availability searches at once on our side (search, quote, booking). Not your fault: retry after `Retry-After` seconds. |
| `checkin_past` | 422 | check_in | `today` | |
| `same_day_not_allowed` | 422 | check_in | `earliest` | The hotel takes no same-day check-ins. |
| `checkout_before_checkin` | 422 | check_out | | |
| `stay_too_long` | 422 | check_out | `max_nights` | |
| `beyond_booking_window` | 422 | check_in | `booking_window_days`, `last_check_in` | |
| `adults_out_of_range` | 422 | adults | `min`, `max` | |
| `promo_invalid` | 422 | promo_code | | Unknown, inactive or out of its dates. |
| `promo_used_up` | 422 | promo_code | | |
| `gift_card_unknown` | 404 | gift_card_code | | No card has this code (a typo is caught by its check character). |
| `gift_card_expired` | 409 | gift_card_code | | |
| `gift_card_used` | 409 | gift_card_code | | Nothing left on it. |
| `gift_card_void` | 409 | gift_card_code | | Cancelled by the hotel. |
| `gift_card_currency` | 409 | gift_card_code | | |
| `gift_card_off` | 409 | gift_card_code | | The hotel has gift cards switched off. |
| `amount` | 422 | | `min`, `max` | Gift card order: an amount the hotel doesn't sell. |
| `product` | 404 | | | Gift card order: that voucher isn't on sale. |
| `terms` | 422 | accept_terms | | Gift card order: accept the hotel's terms. |
| `unknown` | 404 | | | Gift card balance: no card has this code. |
| `taken` | 409 | | | Facilities: that time was just taken. |
| `closed` | 422 | | `hours` | Facilities: outside the opening hours. |
| `length` | 422 | | `options` | Facilities: not one of its lengths. |
| `people` | 422 | | `max` | Facilities: more people than it takes. |
| `too_soon` / `too_far` | 422 | | `minutes` / `days` | Facilities: inside the notice, or beyond the days ahead. |
| `facility_*` | as above | facilities | as above | Facilities booked with a room (quote, booking): the codes above with `facility_` before them, and `facility_outside_stay` (422). |
| `too_late` | 409 | | `hours` | Facilities: too late to cancel online. |
| `gift_card_partial` | 422 | gift_card_code | `balance` | Facilities paid at the hotel: the card must cover it all online. |
| `rate_unavailable` | 409 | rate_plan_id | | No longer available for the stay. Search again. With `rooms`: field `rooms.<i>.rate_plan_id`, params `room`. |
| `rate_restricted` | 409 | rate_plan_id | `restrictions`, `restriction_details` | See [availability](#get-slugavailability). With `rooms`: as above. |
| `too_many_rooms` | 422 | rooms | `max` | More rooms than `max_rooms`. For more, the guest contacts the hotel. |
| `rooms_unavailable` | 409 | `rooms.<i>.rate_plan_id` | `room`, `room_type_id`, `left` | Not enough rooms of that type for the whole booking. |
| `room_choice_off` | 422 | room_id | | The hotel doesn't let guests choose the exact room here (`room_choice: false`). Book without `room_id`. |
| `room_invalid` | 422 | room_id | `room_id` | Not a room guests may choose with this rate plan's room type. With `rooms`: field `rooms.<i>.room_id`, params `room`. |
| `room_unavailable` | 409 | room_id | `room_id` (quote), `room_ids` (booking) | The room is no longer free for the stay. Search again; choose another room or any room. With `rooms`: field `rooms.<i>.room_id` and params `room` in the quote, field `rooms` at booking. |
| `room_twice` | 422 | `rooms.<i>.room_id` | `room` | The same room chosen for two rooms of one booking. |
| `gift_card_one_room` | 409 | gift_card_code | | A gift card pays for a booking of one room only. |
| `extra_invalid` | 422 | extras | `extra_id` | |
| `extra_quantity` | 422 | extras | `extra_id`, `min`, `max` | |
| `extra_unavailable` | 422 | extras | `extra_id` | Not offered with this room type or rate plan (`room_type_ids`, `not_with` of [the extra](#get-slug)). |
| `price_changed` | 409 | expected_total | `total`, `currency` | Show the new total; book again with it. |
| `field_required` | 422 | the guest key | `label` | |
| `email_invalid` | 422 | email | | |
| `country_required` | 422 | country | | |
| `answer_required` | 422 | `answers.<key>` | `label` | |
| `answer_invalid` | 422 | `answers.<key>` | `options` | |
| `policies_not_accepted` | 422 | accept_policies | | |
| `return_url_not_allowed` | 422 | return_url | | Not on one of the site's allowed origins. |
| `email_code_needed` | 428 | | `email`, `resend_in`, `book_url` | This booking needs the guest's email confirmed: see [below](#a-code-from-the-guests-email). Nothing is booked yet. |
| `email_code_wrong` | 422 | email_code | `tries_left` | |
| `email_code_expired` | 422 | email_code | | Send the booking again without `email_code`: a new code goes out. |
| `email_code_limit` | 429 | | | Too many codes for this email. Try later. |
| `email_code_failed` | 422 | email | | The code couldn't be sent: check the address. |
| `email_needed` | 422 | email | | Your form doesn't ask for an email, but this booking needs one. |
| `booking_refused` | 403 | | | Not taken online. The guest contacts the hotel. |
| `address_blocked` | 403 | | | The internet address is blocked because bots used it. The guest contacts the hotel. |
| `booking_in_progress` | 409 | | | The same `idempotency_key` is being booked right now. |
| `idempotency_key_reused` | 409 | idempotency_key | | This key already made a booking for another guest, other dates or another rate plan. Make a new key for each booking attempt. |
| `request_too_large` | 413 | | `max_bytes` | The request body is over 64 KB. |
| `booking_failed` | 424 | | | The PMS couldn't book. Nothing was booked; try again. |
| `payment_start_failed` | 424 | | | Stripe couldn't be reached. The held room is let go within a minute; book again with a new `idempotency_key`. |
| `payment_check_failed` | 424 | | | Stripe couldn't be asked. Call `/paid` again. |
| `cancel_failed` | 424 | | | `/hold/cancel`: Stripe or the PMS couldn't be reached. The booking is still held; try again. |
| `payment_mismatch` | 409 | | | The payment doesn't match the booking. The guest should contact the hotel. |
| `booking_not_found` | 404 | | | |
| `range_invalid` | 422 | to | | Calendar: `to` before `from`. |
| `range_too_long` | 422 | to | `max_days` | Calendar: more than 62 days. |

### A code from the guest's email

Nearly every booking is made straight away. One that looks like a bot's (the same guest again and again, a temporary
email, far more bookings than the hotel usually gets) is made only after the guest types a 6-digit code we email them.
`POST /bookings` and the facility order then answer:

```json
{ "detail": "We have sent a code to an••@mail.com: enter it to continue", "code": "email_code_needed", "field": null,
  "params": { "email": "an••@mail.com", "resend_in": 60, "book_url": "https://new.accoclix.com/book/my-hotel" } }
```

- Show a field for the code and send **the same request again** (same `idempotency_key`) with `"email_code": "123456"`.
- For a new code, send it without `email_code` once `resend_in` seconds are over.
- A site that can't show the field sends the guest to `book_url`, the hotel's own booking page.
- The code lasts 15 minutes and 5 tries.

**424 instead of 502.** "Something outside failed" errors are sent as `424 Failed Dependency`, not `502`. Cloudflare
in front of the PMS replaces a 502's body with its own page, which would lose the `code`.

## 6. Booking rules

**Idempotency.** `idempotency_key` (8–64 characters of `A–Z a–z 0–9 _ -`) is required. Make a new one for each
booking attempt, for example when the guest reaches the details step. The same key again returns the same booking
instead of a second one: a double click, a reload, or a retry after a network error. The retry must be for the same
guest email (any letter case), dates and rate plan; otherwise it gets `409 idempotency_key_reused` and nothing of the
first booking. While the first request is still running, a second gets `booking_in_progress`. The key is checked before anything else, so a retry gets its booking
back even after the room it took is no longer free.

<a id="which-room-the-booking-gets"></a>**Which room the booking gets.** Unless the guest chose the exact room, the PMS picks the best free room of the type,
so the hotel's rooms fill up one by one instead of leaving single free nights between stays. Best first:

1. the room the same guest (the same guest record or the same name) has the night before or the night after;
2. for a stay that has begun or begins today at a hotel with self check-in and a locker, while nobody is at reception
   (a self month, or a hybrid month outside the reception hours): a ready room whose key is in the locker, so the
   guest can take the key;
3. a room where the stay closes a gap (a guest leaves on the arrival day and another arrives on the departure day),
   then a room where it touches one booking;
4. the hotel's fill order (Settings → Rooms & rates → Rooms → *Fill order*: 1 first); rooms without one follow in the *Sort* order,
   then by name.

**expected_total.** Send the `total` the guest saw. If the price is no longer the same, nothing is booked: you get
`409 price_changed` with the new `total`. Show it and book again with the new total.

**Payment and deposits.** When the offer is paid online (its `payment.percent` > 0: the rate plan's own share, else
`options.pay_online_percent`):

- The booking answers `status: awaiting_payment` with `pay_url` (Stripe Checkout) and `amount_to_pay`.
  `amount_to_pay` is that share of the total (the quote's `payment.amount_now`), less what a gift card pays.
- A plan paid at the hotel books at once, even when the site takes payment online for its other plans.
- The room is held for the time the hotel picked (Settings → Reservations & guests → Booking engine → *Time to pay*: 30 minutes by default, up
  to 24 hours). If it isn't paid by then, the hold is cancelled and the status becomes `expired`. A payment the guest
  made but never came back from still counts. A hold the hotel confirmed by hand meanwhile stays (`confirmed`).
- A guest who goes back from Stripe without paying keeps the hold: show the booking again, to pay or to cancel at
  once ([back without paying](#back-without-paying-post-slugbookingscodehold)).
- While the booking waits for its payment, the guest gets no online check-in link, no reminders and no PIN.
- Stripe sends the guest back to your `return_url`. It must be on one of the site's allowed origins and must not
  contain a `#fragment`. Without a `return_url`, Stripe sends the guest back to the hosted page.
- Card details never pass through the website or the PMS: on the booking engine's card page, too, the card fields are
  Stripe's own.

**Card as guarantee.** When the hotel asks for card details (*Require card details*) and has Stripe, a plan paid at
the hotel (its `payment.card_required` is `true`) still goes through Stripe, but nothing is charged:

- The booking answers `status: awaiting_payment` with `card_guarantee: true`, `amount_to_pay: 0` and `pay_url`
  (the page for saving a card).
- Tell the guest before they go there: the card is a guarantee, nothing is charged now, and what would be charged on a
  late cancellation or a no-show (the offer's `cancellation`). When `payment.card_offered_at_checkin` is `true`, say
  also that the card will be offered again at check-in. The hosted page does both.
- The guest saves a card there. Back on your `return_url`, call `/paid` as for a payment. The booking is confirmed, the
  confirmation email goes out, and the hotel sees the card on the booking, so reception can charge it later.
- The hold is the same *Time to pay*. A booking whose card isn't saved by then is cancelled (`expired`).
- A booking with nothing left to pay at the hotel (a gift card pays all of it) doesn't ask for a card. Neither does
  the lobby kiosk.

**dry_run.** `"dry_run": true` on POST /bookings checks and prices everything exactly as a booking would: dates,
rate, extras, promo code, `expected_total`, the guest's details, answers, policies, `return_url`. Then it writes
nothing:

- no booking;
- no Stripe session;
- no email.

The answer is `200` with the booking as it would be, with `status: "test"`, a `confirmation_code` starting with
`TEST`, `pay_url: null`, and `amount_to_pay` as it would be charged. A dry run doesn't count toward a promo code's uses
or use up the `idempotency_key`. It is rate-limited like real bookings.

### Group terms

When the hotel has group terms on, a booking of `min_rooms` rooms or more (5 by default) is a group. The group terms
replace the rate plans' own payment and cancellation terms. The quote and the booking show them in `group`:

```json
"group": { "rooms": 6, "min_rooms": 5, "deposit_percent": 50, "pay_now": true, "amount_now": 540.0,
           "balance_due": "2026-11-20", "free_until": "2026-11-04", "terms": "…" }
```

- **Deposit.** `deposit_percent` of the whole stay secures the booking. With Stripe (`pay_now: true`), the card
  is charged `amount_now` when booking, and the booking goes through Stripe like any other online payment (above).
  A room whose rate plan asks for more online (a non-refundable rate paid in full) still pays its own share.
- **Without Stripe** (`pay_now: false`, `amount_now: null`), nothing is charged. The booking comes in `pending`, and
  the hotel asks the guest for the deposit and confirms the booking.
- **Balance.** The rest is due `balance_days` before arrival, by `balance_due`. The hotel collects it (a payment link
  or at the desk). When that date has already passed at booking, the whole stay is paid now and `balance_due` is
  `null`. It is also `null` when every room is paid in full now anyway.
- **Cancellation.** Free up to and including `free_until` (`free_cancel_days` before arrival). Later, the deposit
  is kept. `free_until` is `null` when that date has already passed: the deposit is then non-refundable.
- **Changes.** The guest can't change or cancel a group online. They ask the hotel.
- `terms`: the hotel's own words (plain text, in the asked language), or `null`. Show them with the terms above.
- The hotel sees the terms in each room's notes ("Group terms: deposit 50% paid online, the rest due by 2026-11-20,
  free cancellation until 2026-11-04").

A booking of 2 to `min_rooms − 1` rooms is not a group. Each room keeps its rate plan's own payment and cancellation
terms.

### Changes and cancellations

Guests change and cancel their own bookings in the hotel's guest accounts (`manage_url`), not through this API.
When the hotel switches this on (Marketing → Guest accounts):

- The guest gets an email with a sign-in link right after booking.
- A direct booking's dates and guest count can be changed when a room is free. The price follows the hotel's rates.
- A direct booking can be cancelled. The hotel's cancellation fee rules apply. A booking with a payment on it becomes
  a request to the hotel, which refunds as its terms say and cancels.
- All of this is possible up to a set time before arrival (48 hours by default).
- The guest gets a confirmation of each change or cancellation (by email, or by SMS when there is no email). The
  hotel sees it in the booking's history, marked as done by the guest in their guest account.
- A booking made through Booking.com or another channel is changed there.
- A booking of several rooms is changed or cancelled by the hotel, not in the guest account.
- Until they leave, any guest (a channel's too) can add the hotel's booking-engine extras to the stay, those that go
  with the booking's room type and rate plan. Each extra goes on the PMS booking and its invoice at once. Guests can also write to the hotel; the message is added to the
  booking's notes. The hotel can switch either off.

The webhook tells the website about a cancellation (`booking.cancelled`).

**Attribution.** Optional, and stored with the booking. The hotel sees it on the booking and in **Reports → Business
mix** (by website source and website campaign):

```json
"attribution": { "source": "google", "medium": "cpc", "campaign": "autumn", "term": "riga hotel", "content": "ad1",
                 "gclid": "…", "fbclid": "…", "landing_page": "https://www.hotel.lv/de/?utm_source=google…",
                 "referrer": "https://www.google.com/" }
```

Every value is a string of at most 300 characters; longer values are cut, and other keys are ignored. The request's
`Origin` header is stored with it, so the hotel sees which website sent the booking.

## 7. Rate limits

The limits are per IP address and per minute. An IPv6 address counts together with its /64 network (one home or
phone connection).

| Endpoint | Limit |
|---|---|
| `GET /{slug}` (the configuration) | 120 |
| `/logo` | 120 |
| `/availability` | 60 |
| `/quote` | 60 |
| `/room-types` | 60 |
| `/calendar` | 30 |
| `POST /bookings` (dry runs included) | 5 |
| `/bookings/{code}` lookup | 20 |
| `/bookings/{code}/paid` | 20 |
| `/bookings/{code}/hold` (and cancel) | 30 (10) |
| `POST /gift-cards/orders` | 10 |
| `/gift-cards/balance` | 10 |
| `/facilities/{id}/slots` | 60 |
| `POST /facilities/bookings` | 10 |
| `/facilities/bookings/{ref}` (and cancel) | 30 (10) |
| `POST /track` (sites and groups) | 120 |
| `/reviews` | 60 |
| `POST /visits` (over the limit: dropped, still `204`) | 300 |
| `/public/groups/{slug}` | 60 |
| `/public/groups/{slug}/search`, `/calendar` | 30 each |
| `/public/site-host` | 60 |

Over the limit you get `429 rate_limited` with `Retry-After`. The limits are meant for guests' browsers. A website
that calls from one server for all its visitors should cache: `/room-types` for 5 minutes, the configuration for a few
minutes. The [sandbox hotel](#12-the-sandbox-a-test-hotel) also limits bookings for everyone together.

## 8. Deep links to the hosted booking page

A website without its own booking flow can link straight into the hosted page with a search already filled in:

```
https://<PMS address>/book/<slug>?checkin=2026-11-03&checkout=2026-11-05&adults=2&children=1&lang=de&room=51
```

- `checkin`, `checkout`: dates. `nights=2` works instead of `checkout`.
- `adults`, `children`: guest counts.
- `lang`: the page language.
- `room`: a room type id, shown first and highlighted.
- `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, `fbclid`: recorded as the booking's
  attribution, with the referrer.
- `via=group:<group slug>`: the guest came from the hotel's group site. The page shows a link back to it, and the
  booking counts for the group's statistics ([§11](#11-group-sites-own-domains-and-statistics)).

With dates, the page searches at once. Unknown parameters are ignored.

## 9. Webhooks

The hotel sets one https address under **Settings → Reservations & guests → Booking engine → Advanced → Webhook**. The PMS makes a
signing secret (`whsec_…`) and shows it once, so copy it into the website's configuration; the hotel can make a new
one at any time. Events are sent for bookings made through the site after the webhook was set up:

| Event | When |
|---|---|
| `booking.created` | A booking was made. Its `status` is `confirmed`, `pending` or `awaiting_payment`. |
| `booking.paid` | The online payment went through. |
| `booking.confirmed` | The booking is confirmed: at once, after payment, or when the hotel confirms it in the PMS. |
| `booking.cancelled` | The booking was cancelled in the PMS (at the desk, or by a channel), or by the guest before paying (`/hold/cancel`). |
| `booking.expired` | It wasn't paid within the hold and was let go. |
| `ping` | The hotel pressed "Send a test" in the PMS. `booking` is `null`. |

Each event is one POST:

```
POST <your webhook address>
Content-Type: application/json
User-Agent: Accoclix-Webhooks/1
X-Accoclix-Event: booking.created
X-Accoclix-Delivery: evt_3f9a1c0d2b7e4a5f6c8d9e0a
X-Accoclix-Signature: t=1792318679,v1=5d2f…e91a
```

```json
{ "id": "evt_3f9a1c0d2b7e4a5f6c8d9e0a", "type": "booking.created", "created_at": "2026-10-18T10:21:05Z",
  "site": "my-hotel",
  "booking": { "confirmation_code": "K7M2Q9XP", "status": "awaiting_payment",
               "check_in": "2026-11-03", "check_out": "2026-11-05", "nights": 2,
               "room_type_id": 51, "room_type_name": "Doppelzimmer", "rooms": 1, "adults": 2, "children": 0,
               "total": 186.0, "paid": 0.0, "currency": "EUR", "lang": "de", "promo_code": "AUTUMN10",
               "origin": "https://www.hotel.lv", "attribution": { "source": "google", "campaign": "autumn" },
               "email_sha256": "…", "phone_sha256": "…" } }
```

`rooms` is how many rooms the booking has. With several, `room_type_name` names them all, and `adults`, `children`,
`total` and `paid` are the whole booking's.

The guest is never named. `email_sha256` is SHA-256 of the email, trimmed and lower-cased, and `phone_sha256` is
SHA-256 of the phone in E.164 form (`+37120000000`). These match the hashed user data that ad platforms take for
conversions.

**Answering.** Answer with any `2xx` within 10 seconds; redirects aren't followed. If the answer is anything else, or
there is no answer, the event is sent again after 1, 5, 15 and 30 minutes, then after 1, 2, 4, 8 and 8 hours: about a
day in all. After that it is marked failed. The hotel sees the last 50 deliveries in the PMS. Events can arrive more
than once and out of order, so use `id` to skip duplicates and `booking.status` for the current state.

**Verifying the signature.** Compute HMAC-SHA256 with the secret over `<t>.<raw body>` and compare it with `v1`. Use
the raw bytes as received, not re-serialised JSON, and refuse old timestamps:

```js
// Node.js (Express: app.post(path, express.raw({ type: 'application/json' }), handler))
import crypto from 'node:crypto';

function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === 32 && crypto.timingSafeEqual(given, Buffer.from(expected, 'hex'));
}
```

```php
// PHP
function accoclix_verify(string $raw, string $header, string $secret, int $tolerance = 300): bool {
    parse_str(str_replace(',', '&', $header), $p);
    if (empty($p['t']) || abs(time() - (int) $p['t']) > $tolerance) return false;
    $expected = hash_hmac('sha256', $p['t'] . '.' . $raw, $secret);
    return hash_equals($expected, $p['v1'] ?? '');
}
$raw = file_get_contents('php://input');
if (!accoclix_verify($raw, $_SERVER['HTTP_X_ACCOCLIX_SIGNATURE'] ?? '', getenv('ACCOCLIX_WEBHOOK_SECRET'))) {
    http_response_code(400); exit;
}
```

## 10. What the hotel sets in the PMS

All of it is under **Settings → Reservations & guests → Booking engine**:

- **Booking site**: switch it on, set the address (slug) and colours, and add, under **Website embed & API → Your websites (custom pages)**, the
  website's origins, for example `https://www.hotel.lv`, or `https://*.hotel.lv` for all its sub-domains.
- **Languages and translations**: the default language and the site's languages, then the translations of room types,
  rate plans, extras (names and descriptions), the form's fields, the policies and the city tax.
- **Webhook**: the website's https address. Copy the signing secret into the website's configuration, then press
  "Send a test".
- The rest of that page: extras (each with a description, a photo, the room types it goes with and the inclusions
  it is not sold with), city tax, questions, promo codes, payment online and deposit, maximum nights,
  booking window, same-day check-in, and prices on the calendar.
- **Several rooms in one booking**: how many rooms one booking may have (`max_rooms`, 9 by default, up to 30), and the
  **group terms**: on or off, from how many rooms (5), the deposit (50 %), when the rest is due (14 days before
  arrival), free cancellation (until 30 days before arrival) and the hotel's own text (translated under
  *Languages*). See [Group terms](#group-terms).
- **Room choice**: on or off for the website and, separately, for the kiosk. See
  [Choosing the exact room](#choosing-the-exact-room). Each room's own name, description, photos, extra price a
  night, and whether guests may choose it are under **Settings → Rooms & rates → Rooms → Room pages**.
- **Settings → Rooms & rates → Rooms → Fill order** (not under Booking engine): which rooms of each type new bookings fill first.
  See [Which room the booking gets](#which-room-the-booking-gets).
- **Room information on your website**: what the hotel's own website takes from the PMS (`room_info` in
  [the configuration](#get-slug)).
- **Communication → Reviews** (not under Booking engine): which channels' guest scores the booking page shows and
  which the hotel's own website may show (`reviews`), and an optional link to the hotel's page on each. There, too:
  **Ask guests for a review after check-out**, the hotel's own reviews ([GET /{slug}/reviews](#get-slugreviews-the-hotels-own-reviews)).
- **Count website visits** (*Booking site*): the hotel's own website sends its visitors' events
  ([POST /{slug}/visits](#post-slugvisits-website-statistics)); the report is under **Marketing → Website**.
- **Where guests give their card** (*Booking site*, when guests pay online or leave a card through Stripe): Stripe's page,
  or the booking engine's own card page, where the guest's name, email and phone are filled in already and only the card is
  asked for (`pay_url` points there). Bookings under way stay on the page they started on.
- **Settings → Rooms & rates → Rate rules & inclusions → What's included**: for each rate plan, what it includes (from the list, or the hotel's own,
  translated into the site's languages) and how it is paid: as the booking site, at the hotel, in full now, or a
  share now. Paying by card needs Stripe. With **Require card details** on (*Booking site*), guests who pay at the
  hotel leave a card as the guarantee. Cancellation terms come from **Billing → Cancellation and no-show fees**, and
  guests see them only while that policy is on.
- Rooms are described under **Settings → Rooms & rates → Room types**, each type in three tabs: size and capacity in *Basics*, then
  *Amenities* and *Beds*. In
  *Beds*, a setup can have more than one way of making up its rooms ("Add another way to make up these rooms"), which
  gives guests the choice.
- Room types' capacity (**Settings → Rooms & rates → Room types**): `max_adults` and `max_occupancy` are needed for a
  room type to be offered at all. The readiness checklist names the ones missing them. `max_children` is optional
  and limits children only when set. See [Which room types are offered](#which-room-types-are-offered).

## 11. Group sites, own domains and statistics

The hosted pages use these. They are documented so a website can use them too.

### A property group's site: /public/groups/{slug}

One page for several properties of an owner. The guest searches once and books on the chosen property's own booking
site (`/public/sites/<its slug>`, or `/book/<its slug>?checkin=…&checkout=…&adults=…&children=…&via=group:<group
slug>`). These endpoints answer only from the PMS's own address and own domains: no other website origins yet.

- `GET /public/groups/{slug}?lang=`: the site's name, `theme`, `headline`, `intro`, `hero` and `logo` addresses,
  `contact`, `languages`, `default_language`, `lang`, and `properties`. Each property has its booking-site `slug`,
  `company_id`, `name`, `city`, `country`, `address`, `photo`, the group's `blurb` about it, `currency` and `reviews`.
  `options` are the date picker's limits: `today`, `booking_window_days`, `max_nights`, `allow_same_day_check_in`,
  the widest any listed property sells. Cached for 60 seconds.
- `GET /public/groups/{slug}/search?check_in=&check_out=&adults=2&children=0`: `available` (how many properties have a
  room) and `results`, one per listed property:
  - `slug`, `available`;
  - `total` for the stay and `nightly`, for the cheapest room that fits, with taxes added on top included (city tax
    is added when booking);
  - `currency`, and `room_types` (how many fit);
  - when `available` is false, a `reason`: `sold_out`, `min_stay` (with `nights_needed`), `max_stay`,
    `closed_to_arrival`, `closed_to_departure`, `not_open`, `too_long`, `too_many_guests`, `no_rates`.

  At most 90 nights. The property's own `/availability` is the authority when the guest gets there.
- `GET /public/groups/{slug}/calendar?from=&to=&adults=&children=`: per date, `available` (a stay at some listed
  property can include that night), `from_nightly` (when all listed properties sell in one `currency`), `min_stay`,
  `closed_to_arrival`, `closed_to_departure` and `properties` (how many sell it). The same day limit as `/calendar`.
- `POST /public/groups/{slug}/track`: see *Statistics* below. `kind: "click"` with `company_id` is a property chosen.

Errors are the same shape as in [§5](#5-errors). `site_not_found` (404) is returned for an unknown or switched-off
site.

### Own domains: /public/site-host

`GET /public/site-host?host=book.myhotel.com` → `{"kind": "property" | "group", "slug": "…"}`: which switched-on booking
site or group site an own domain shows, or `404 site_not_found`. Cached for 5 minutes. The hotel points the
subdomain at Accoclix with a CNAME under its Booking site settings; HTTPS is automatic. A group's free address
(`riga-stays.accoclix.com`) answers the same way; one of the app's own addresses, or a
name under accoclix.com that can't be a group's, answers `404 app_host` (the page shows the app there). A hotel's own
address for online check-in links answers `{"kind": "checkin", "slug": "", "checkin": {"name", "phone", "email",
"booking_url"}}` (what isn't set is left out), its own address for payment links `{"kind": "pay", "slug": "",
"pay": {"name", "phone", "email"}}`.

### Statistics: POST /track

`POST /public/sites/{slug}/track` and `POST /public/groups/{slug}/track` count one page event for the booking-site
statistics (Marketing → Booking site). Each answers `204` with no body. No cookie is set and no IP address is kept.

```json
{
  "kind": "view",
  "via": "domain",
  "lang": "de",
  "referrer": "https://www.google.com/",
  "attribution": {"source": "newsletter", "medium": "email", "campaign": "winter"},
  "check_in": "2027-02-03",
  "check_out": "2027-02-05",
  "adults": 2,
  "children": 0
}
```

- `kind`: `view` (the page opened), `checkout` (the guest reached the booking form), `click` (a group site only: a
  property was chosen, with `company_id`).
- `via`: how the guest reached the page: `page` (the PMS's address), `domain` (an own domain), `website` (the hotel's
  own website), `group` (from the group site).
- Everything else is optional. `attribution` keys: `source`, `medium`, `campaign`, `gclid`, `fbclid`.

A website with its own booking flow on this API may send `view` and `checkout` from the guest's browser with
`via: "website"`, so the hotel's statistics include it. Searches (`/availability`) and bookings are counted by the PMS
itself. Robots and browsers signed in to Accoclix are not counted.

## 12. The sandbox: a test hotel

Accoclix runs a test hotel for building and testing a website, so nothing has to be tried on a real hotel:

```
https://new.accoclix.com/api/v1/public/sites/sandbox
```

Its hosted booking page is `https://new.accoclix.com/book/sandbox`. It answers like any hotel, with `"sandbox": true`
in [`GET /{slug}`](#get-slug), and it is kept out of search engines.

**What is in it.** Four room types (Double, Twin, Family Suite, Single), a standard rate with
higher weekend prices, a non-refundable rate (10 % less) and a bed & breakfast rate, four
extras (breakfast, parking, late check-out, airport transfer), two questions, the promo codes `TEST10` (10 % off) and
`MINUS20` (€20 off), up to 4 rooms in one booking with group terms from 3 rooms, stays of up to 14 nights and up to
365 days ahead, and guests may choose the exact room. Prices are in euros.

**What is different.**

- **Any origin.** The API takes calls from every origin, `http://localhost` and `Origin: null` included, and any
  http(s) `return_url`.
- **Nobody is contacted.** No confirmation email, no SMS, no message of any kind leaves the sandbox.
- **Payments are test payments.** When the sandbox takes card payments, they go through Stripe's test mode: pay
  with the card `4242 4242 4242 4242`, any future date and any CVC. Nothing is charged. Otherwise every booking is
  paid at the hotel.
- **Try the email code and a refused booking on purpose.** The guest's email decides:
  - an address ending `+code` before the `@` (`anna+code@example.com`) answers
    [`428 email_code_needed`](#a-code-from-the-guests-email); the code is always `123456`, anything else answers
    `422 email_code_wrong`;
  - an address ending `+refuse` (`anna+refuse@example.com`) answers `403 booking_refused`;
  - any other address books straight away.
- **Bookings are deleted after 24 hours,** and the guests' details are wiped with them. Use made-up names and
  addresses, never a real person's.
- **Shared limits.** Everyone shares the sandbox: at most 60 bookings an hour and 300 a day for all developers
  together, on top of the [per-address limits](#7-rate-limits). Over that, `429 rate_limited` with `Retry-After`.
  Use `"dry_run": true` for tests that need no booking.
- The hotel's settings may change as the sandbox grows. Read them from `GET /{slug}` instead of writing them into
  your code.

## 13. Amenity keys

The `key` of each amenity in [`/room-types`](#get-slugroom-types) and in the rooms guests may choose, with its English name and group. The keys never change. New ones may be added, so show an unknown key by its `name` with a generic icon. `own:<id>` is an amenity the hotel added itself (group `other`). Highlights are the few that sell a room: show them up front.

| Key | English name | Group | Highlight |
|---|---|---|---|
| `private_bathroom` | Private bathroom | Bathroom (`bathroom`) | yes |
| `shared_bathroom` | Shared bathroom | Bathroom (`bathroom`) |  |
| `shower` | Shower | Bathroom (`bathroom`) |  |
| `bathtub` | Bathtub | Bathroom (`bathroom`) |  |
| `bath_or_shower` | Bath or shower | Bathroom (`bathroom`) |  |
| `toilet` | Toilet | Bathroom (`bathroom`) |  |
| `bidet` | Bidet | Bathroom (`bathroom`) |  |
| `free_toiletries` | Free toiletries | Bathroom (`bathroom`) |  |
| `towels` | Towels | Bathroom (`bathroom`) |  |
| `hairdryer` | Hairdryer | Bathroom (`bathroom`) |  |
| `bathrobe` | Bathrobe | Bathroom (`bathroom`) |  |
| `slippers` | Slippers | Bathroom (`bathroom`) |  |
| `toilet_paper` | Toilet paper | Bathroom (`bathroom`) |  |
| `spa_bath` | Spa bath | Bathroom (`bathroom`) | yes |
| `city_view` | City view | View (`view`) | yes |
| `sea_view` | Sea view | View (`view`) | yes |
| `lake_view` | Lake view | View (`view`) | yes |
| `river_view` | River view | View (`view`) | yes |
| `mountain_view` | Mountain view | View (`view`) | yes |
| `garden_view` | Garden view | View (`view`) | yes |
| `park_view` | Park view | View (`view`) | yes |
| `pool_view` | Pool view | View (`view`) | yes |
| `courtyard_view` | Courtyard view | View (`view`) | yes |
| `landmark_view` | Landmark view | View (`view`) | yes |
| `quiet_street_view` | Quiet street view | View (`view`) | yes |
| `air_conditioning` | Air conditioning | Room facilities (`room`) | yes |
| `heating` | Heating | Room facilities (`room`) |  |
| `fan` | Fan | Room facilities (`room`) |  |
| `soundproofing` | Soundproofing | Room facilities (`room`) | yes |
| `safe` | Safe | Room facilities (`room`) |  |
| `linen` | Bed linen | Room facilities (`room`) |  |
| `wardrobe` | Wardrobe | Room facilities (`room`) |  |
| `clothes_rack` | Clothes rack | Room facilities (`room`) |  |
| `desk` | Desk | Room facilities (`room`) |  |
| `seating_area` | Seating area | Room facilities (`room`) |  |
| `sofa` | Sofa | Room facilities (`room`) |  |
| `sofa_bed` | Sofa bed | Room facilities (`room`) |  |
| `fold_up_bed` | Fold-up bed | Room facilities (`room`) |  |
| `cot` | Cot | Room facilities (`room`) |  |
| `extra_long_beds` | Extra-long beds (over 2 m) | Room facilities (`room`) |  |
| `socket_near_bed` | Socket near the bed | Room facilities (`room`) |  |
| `carpeted` | Carpeted floor | Room facilities (`room`) |  |
| `wooden_floor` | Wooden or parquet floor | Room facilities (`room`) |  |
| `blackout_curtains` | Blackout curtains | Room facilities (`room`) |  |
| `ironing_facilities` | Ironing facilities | Room facilities (`room`) |  |
| `iron` | Iron | Room facilities (`room`) |  |
| `wake_up_service` | Wake-up service | Room facilities (`room`) |  |
| `alarm_clock` | Alarm clock | Room facilities (`room`) |  |
| `minibar` | Minibar | Room facilities (`room`) | yes |
| `electric_kettle` | Electric kettle | Room facilities (`room`) |  |
| `tea_coffee_maker` | Tea and coffee facilities | Room facilities (`room`) |  |
| `coffee_machine` | Coffee machine | Room facilities (`room`) | yes |
| `hypoallergenic` | Hypoallergenic room | Room facilities (`room`) |  |
| `private_entrance` | Private entrance | Room facilities (`room`) |  |
| `interconnecting_rooms` | Interconnecting rooms | Room facilities (`room`) |  |
| `fireplace` | Fireplace | Room facilities (`room`) |  |
| `washing_machine` | Washing machine | Room facilities (`room`) | yes |
| `private_sauna` | Private sauna | Room facilities (`room`) | yes |
| `kitchen` | Kitchen | Kitchen (`kitchen`) | yes |
| `kitchenette` | Kitchenette | Kitchen (`kitchen`) | yes |
| `refrigerator` | Refrigerator | Kitchen (`kitchen`) |  |
| `microwave` | Microwave | Kitchen (`kitchen`) |  |
| `stovetop` | Stovetop | Kitchen (`kitchen`) |  |
| `oven` | Oven | Kitchen (`kitchen`) |  |
| `dishwasher` | Dishwasher | Kitchen (`kitchen`) |  |
| `kitchenware` | Kitchenware | Kitchen (`kitchen`) |  |
| `toaster` | Toaster | Kitchen (`kitchen`) |  |
| `dining_area` | Dining area | Kitchen (`kitchen`) |  |
| `free_wifi` | Free Wi-Fi | Media and technology (`media`) | yes |
| `flat_screen_tv` | Flat-screen TV | Media and technology (`media`) | yes |
| `tv` | TV | Media and technology (`media`) |  |
| `satellite_channels` | Satellite channels | Media and technology (`media`) |  |
| `cable_channels` | Cable channels | Media and technology (`media`) |  |
| `streaming_service` | Streaming service (like Netflix) | Media and technology (`media`) |  |
| `pay_per_view` | Pay-per-view channels | Media and technology (`media`) |  |
| `telephone` | Telephone | Media and technology (`media`) |  |
| `radio` | Radio | Media and technology (`media`) |  |
| `usb_charging` | USB charging ports | Media and technology (`media`) |  |
| `balcony` | Balcony | Outdoors (`outdoor`) | yes |
| `terrace` | Terrace | Outdoors (`outdoor`) | yes |
| `patio` | Patio | Outdoors (`outdoor`) | yes |
| `garden` | Garden | Outdoors (`outdoor`) | yes |
| `outdoor_furniture` | Outdoor furniture | Outdoors (`outdoor`) |  |
| `outdoor_dining_area` | Outdoor dining area | Outdoors (`outdoor`) |  |
| `private_pool` | Private pool | Outdoors (`outdoor`) | yes |
| `hot_tub` | Hot tub | Outdoors (`outdoor`) | yes |
| `bbq` | Barbecue | Outdoors (`outdoor`) |  |
| `wheelchair_accessible` | Wheelchair accessible | Accessibility (`accessibility`) | yes |
| `ground_floor` | On the ground floor | Accessibility (`accessibility`) |  |
| `elevator` | Upper floors reachable by lift | Accessibility (`accessibility`) |  |
| `walk_in_shower` | Walk-in shower | Accessibility (`accessibility`) |  |
| `raised_toilet` | Raised toilet | Accessibility (`accessibility`) |  |
| `grab_rails` | Toilet with grab rails | Accessibility (`accessibility`) |  |
| `lowered_sink` | Lowered sink | Accessibility (`accessibility`) |  |
| `emergency_cord` | Emergency cord in the bathroom | Accessibility (`accessibility`) |  |
| `shower_chair` | Shower chair | Accessibility (`accessibility`) |  |
| `non_smoking` | Non-smoking | Smoking (`smoking`) |  |
| `smoking_allowed` | Smoking allowed | Smoking (`smoking`) |  |
