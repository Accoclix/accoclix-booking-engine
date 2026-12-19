# Room pages and rate rows from Accoclix

How a hotel's website shows its rooms from the PMS: names, descriptions, photos, guests, size, beds and amenities,
and the rate rows under a room in the booking results. The fields are described in `api.md`: `GET /{slug}`
(`room_info`), `GET /{slug}/room-types`, and the rate plan terms in `GET /{slug}/availability`.

**The goal:** the PMS is the only place the rooms are described. The website shows what the hotel chose to show, in
the guest's language, and never keeps its own copy of a fact.

## 1. Who decides what

The hotel describes its rooms in Accoclix:

| What | Where in the PMS |
|---|---|
| Size (m²), adults, total guests | Settings → Rooms & rates → Room types → Basics |
| Amenities, and which are highlights | Settings → Rooms & rates → Room types → Amenities |
| Bedrooms, living room, beds (also "double **or** twin, as the guest prefers") | Settings → Rooms & rates → Room types → Beds |
| Photos, in order, the cover first | Settings → Rooms & rates → Room types → Photos |
| Names and descriptions per language | Room types, and Settings → Reservations & guests → Booking engine → Languages and translations |
| **What the website shows** | Settings → Reservations & guests → Booking engine → **Room information on your website** |

The last one reaches the website as `room_info` in `GET /{slug}`:

```json
"room_info": { "name": false, "description": false, "photos": false,
               "guests": true, "size": true, "beds": true, "amenities": "all" }
```

| Switch | `true` | `false` |
|---|---|---|
| `name` | The PMS's name in the page's language. The site's own name only when the PMS's is empty. | The site's own name. |
| `description` | The PMS's description (HTML: sanitise it, §5.4). The site's own text only when the PMS's is empty. | The site's own text. |
| `photos` | The PMS's `images`. The site's own photos when there are none. | The site's own photos. |
| `guests` | "Up to {`max_occupancy`} guests". Hidden when it is `null` or `0`. | **Not shown.** |
| `size` | "{`size_m2`} m²". Hidden when it is `null`. | **Not shown.** |
| `beds` | `beds`, `bed_setups` and `bed_choice`. Hidden when `beds` is `null`. | **Not shown.** |
| `amenities` | `all`: the highlights up front, then the full list under group headings. `highlights`: only those with `highlight: true`. | `none`: no amenities at all. |

The rule behind the table:

- **Texts and photos** have a website fallback. The site's own copy is good writing, not a fact.
- **Facts** (guests, size, beds, amenities) have **no** website fallback. A fact written into the website goes out of
  date the day the hotel changes it in the PMS. When the PMS has no value, or the switch is off, leave the fact out.

When `room_info` is missing, use the defaults above. When `bed_choice` is missing, treat it as `false`.

## 2. Remove the facts the website keeps itself

Find every place the site writes a room's beds, size, guests or amenities by hand (content files, data files, fixed
amenity lists, translation keys, structured data, the booking app's config) and replace each with the PMS value.
Rewrite descriptions that contain facts ("about 15 m², one double bed") without them ("A light room for two, with a
desk and its own shower room").

Keep the site's own copy and layout: its page slugs, its own names, texts and photos (they give way to the PMS only
when the hotel switches that on), and which PMS room type each page shows.

## 3. Where the data comes in

Join the PMS data in **one** place, so every component (room page, room cards, the booking app's config,
structured data, `llms.txt`) gets the same resolved room. Don't let components fetch or decide on their own.

1. **Fetch** `GET /{slug}?lang=X` and `GET /{slug}/room-types?lang=X` for each language of the site. On a static
   site, do it at build time, memoised for the build, with a timeout and a retry or two.
2. **A pure resolver**, easy to unit-test:
   ```ts
   resolveRoom(siteRoom, pmsRoomType | undefined, roomInfo) → {
     name, descriptionHtml | null, photos, guests | null, sizeM2 | null,
     beds | null, bedSetups[], bedChoice, highlights[], amenityGroups[{ name, items[] }] }
   ```
   - When one page covers several PMS room types, take the facts from the first, and warn at build time when the
     others' facts differ.
   - A page whose room type isn't in `/room-types` (not sold online) has no PMS facts: show none, and warn.
3. **When the API can't be reached at build time,** fail the production build rather than publish a site with facts
   missing (the host keeps the last good deploy live). Other builds may use a committed snapshot of the answers, with
   a warning.
4. **Keep it fresh.** The facts belong in the HTML for search engines and AI assistants, so rebuild the site on a
   schedule (daily, for example, with a deploy hook) and on demand. Don't render the facts in the browser only:
   crawlers would miss them.

## 4. The booking flow: the guest picks the beds

A room type with `bed_choice: true` can be made up either way, for example two single beds pushed together as a
double, or kept apart.

- On the guest details step, when the chosen offer's room type has `bed_choice: true`, show a select labelled
  "Beds": "No preference" first, then one option per `bed_setups[i].text`.
- Send the chosen index as `bed_preference` in `POST /bookings`, and nothing for "No preference". The hotel sees it
  in the booking's notes.
- Take the setups from a **live** `/room-types` call when the guest reaches that step (it may be cached for 5
  minutes). The index must match the server's list as it is now, not as it was at the last build.
- Without `bed_choice`, the setups are what the guest *may* get, not a choice. Don't ask.

## 5. Showing it

The `theme` colours in `GET /{slug}` are for Accoclix's own booking page. The website keeps its own design.

### 5.1 The room page

- **Facts:** guests; size, formatted with `Intl.NumberFormat` for the page's language (13.5 reads "13,5" in
  Latvian), without "about" (it is the hotel's own figure); and the `beds` line as it comes, already worded with the
  language's plural forms and with "as you prefer" when the guest chooses. Each fact only when its switch is on and
  the value exists.
- **Highlights:** when `amenities` is `all` or `highlights`, show the amenities with `highlight: true` as a short row
  of chips under the facts.
- **"In the room":**
  - `all`: every amenity under its `group_name` heading (Bathroom, Kitchen, Media …), in the order given;
  - `highlights`: only the highlights, without headings;
  - `none`: no section and no chips.
  - Keys starting with `own:` are the hotel's own: show them by `name`.
- **Beds,** only when `beds` is on and one line isn't enough (more than one setup, or a setup with more than one
  space): each setup as a small group of cards, one per space, with the space's `name` as the heading (only when
  there is more than one space) and one row per bed: an icon by `type`, then `text`. Put the word "or" between
  setups as text, not as a decorative divider alone. With `bed_choice`, add one line: "Made up as you prefer: choose
  when you book."

### 5.2 Bed icons

`type` is fixed in every language:

| `type` | Icon |
|---|---|
| `single`, `fold_up` | single bed |
| `double`, `queen`, `king` | double bed |
| `sofa_bed`, `double_sofa_bed` | sofa |
| `bunk`, `futon` | bed (generic) |
| `cot` | cot |
| anything else | bed (generic) |

Amenity icons are optional: map a few keys (`free_wifi`, `air_conditioning`, `balcony`, `kitchen`,
`private_bathroom`, `flat_screen_tv`) and use a tick for the rest. Icons are `aria-hidden`; the text says
everything. New keys can appear at any time, so an unknown key always gets the generic icon.

### 5.3 Room cards, structured data, llms.txt

- Room cards: one line (guests · beds · size) from the resolved room, following the switches, and up to three
  highlight chips when `amenities` isn't `none`.
- `HotelRoom` structured data and `llms.txt` use the same resolved values: `bed` (the `beds` text), `floorSize`
  (`size_m2`, unit `MTK`), `occupancy.maxValue` (`max_occupancy`), `amenityFeature` (the amenity names). Leave out
  whatever a switch hides.

### 5.4 Descriptions (only when `description` is on)

The description is HTML. Sanitise it with an allowlist: `p`, `br`, `strong`, `em`, `ul`, `ol`, `li`, and `a[href]`
with https links only and `rel="noopener"`. On a static site, sanitise at build time (a build dependency such as
`sanitize-html`), so nothing extra ships to the browser.

### 5.5 Photos (only when `photos` is on)

Use an `images` entry only when it is an absolute `https://` address. The PMS's own uploads
(`/api/v1/public/room-photos/{key}`) never change address, may be cached for good and load from any site. Download
them at build time when the site optimises its images, or show them as they are with `width`, `height` and
`loading="lazy"`. Use the room's name as the alt text. When none is usable, keep the site's own photos and warn.

### 5.6 Phones and accessibility

- At 390 px everything wraps: `min-width: 0` on flex and grid children, no fixed widths, no horizontal scroll.
- The beds select and every button are at least 44 px tall.
- Lists for lists, and headings in order (h2 "In the room", h3 for the group headings).
- Check the longest languages: Latvian, Lithuanian and Russian have long words.

## 6. Rate rows in the booking results (live)

The hotel sets in *Settings → Rooms & rates → Rate rules & inclusions → What's included* what each rate plan includes and how it is paid. The
cancellation terms come from its fee policy. Show them as chips under each price, the way Accoclix's own booking
page does.

- **Group the offers by `room_type_id`.** Show each room once (photo, name, the one-line facts) with its rate plans
  as rows underneath, the cheapest first. A row has the plan's name and description, the chips, the price per night
  and the total, and the select button (or the restriction's text when `bookable` is false).
- **The chips,** in this order:
  - `payment.name` (a card icon for `now` and `deposit`, a hotel icon for `at_hotel`);
  - `cancellation` when it isn't `null`: `non_refundable` as a warning; `free` with `free_until` in the site's date
    style ("Free cancellation until 1 Nov, 15:00"; it is the hotel's local time, with no time zone), or `name` alone
    when `free_until` is `null`;
  - each of `inclusions` by its `name`, with an icon by `key` (a generic tick for unknown keys and `own:<id>`).
- **They are live,** from `/availability`, never from the build: the terms and the free window change with the dates.
- **Checkout:** the pay button follows the quote's `payment`:
  - `at_hotel`: "Book" (with `card_required`: say that a card is kept as a guarantee and nothing is charged now);
  - `now`: "Pay {amount_now}";
  - `deposit`: "Pay {amount_now} now, the rest at the hotel".
  - Don't use `options.pay_online_percent` for this: it is only the site's default, and a plan may differ.
- **At 390 px:** the row stacks (name and chips, then price and button), the chips wrap, the button is at least
  44 px tall.

## 7. Tests

- Unit tests: the resolver against every switch on and off, PMS values present and missing, and pages covering
  several room types; the amenity filter for `all`, `highlights` and `none`; the bed icon map; sanitising.
- A mock of the API for end-to-end tests, with `room_info`, `size_m2`, `amenities`, `beds`, `bed_setups` and
  `bed_choice`; a room type with a bed choice and one without (the select appears only for the first, and the
  booking carries the index); and two offers of one room type with different `inclusions`, `payment` (`now` and
  `at_hotel`) and `cancellation` (`free` and `non_refundable`), shown as two rows of one room card, with the pay
  button following the chosen one.
- **Never make a real booking from a test.** A booking at a live hotel is a real reservation. Automated tests use
  the mock; a check against the live API uses `dry_run: true`, which writes nothing.
- Then the hotel changes one switch in the PMS, the site is rebuilt, and the page follows it.

## 8. When something is missing in the API

Don't work around a gap on the website, and don't hard-code what the PMS should say. Write down what is missing and
why, and ask Accoclix for it.
