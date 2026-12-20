# Accoclix booking engine: a skill for AI coding assistants

Put an [Accoclix](https://www.accoclix.com) hotel's booking engine on the hotel's own website: search, prices,
extras, booking, online payment and the way back from it, room pages, webhooks. This repository teaches an AI coding
assistant (Claude Code, Claude, Cursor, Codex and others) the Accoclix public booking API and its rules, with working
examples and a script that checks a hotel's setup.

- The API documentation: <https://www.accoclix.com/developers/>
- The same as one Markdown file, for any AI assistant: <https://www.accoclix.com/developers/booking-api.md>

## What you need from the hotel

1. **The booking site's slug**, from the PMS: *Settings → Reservations & guests → Booking engine*.
2. **Your website's origins on its list** (*Website embed & API → Your websites (custom pages)*, on the same page): `https://www.hotel.lv`, and while you build,
   `http://localhost:4321` or whatever your dev server uses. Without this the browser blocks the calls.
3. For webhooks: the hotel enters your https address under *Webhook* and gives you the secret.

There is no API key.

## Install

**Claude Code**

```
/plugin marketplace add Accoclix/accoclix-booking-engine
/plugin install accoclix-booking-engine@accoclix
```

Or copy `plugins/accoclix-booking-engine/skills/accoclix-booking-engine` into your project's `.claude/skills/`.

**Claude (claude.ai and the desktop app):** download
[accoclix-booking-engine.zip](https://github.com/Accoclix/accoclix-booking-engine/raw/main/accoclix-booking-engine.zip) and upload it under
*Settings → Capabilities → Skills*.

**Other assistants** (Cursor, Codex, Copilot, Windsurf, Gemini …): copy [`AGENTS.md`](AGENTS.md) into your project
(or into the file your tool reads, such as `.cursor/rules/accoclix.md`), together with the skill folder it points to.

Then ask, for example: *"Add a booking page for the hotel `my-hotel` to this site, using Accoclix."*

## Check the hotel's setup first

```
node plugins/accoclix-booking-engine/skills/accoclix-booking-engine/scripts/check-site.mjs --slug my-hotel --origin http://localhost:4321
```

Node 18 or newer, no packages. It reads the site's configuration, checks CORS for your origin, finds a free date,
searches, quotes and makes a **dry-run** booking. Nothing is booked, charged or emailed.

## What's inside

```
plugins/accoclix-booking-engine/skills/accoclix-booking-engine/
  SKILL.md                    the flow, the rules and the traps, for the assistant
  references/api.md           the full API reference (the same as the website's)
  references/room-pages.md    room pages and rate rows from the PMS
  scripts/check-site.mjs      checks a hotel's booking site from start to finish
  examples/booking-flow/      a whole booking flow in plain JavaScript (search to payment and back)
  examples/hosted-page/       a search box and an iframe for the hosted booking page (no API code)
  examples/webhooks/          webhook receivers in Node and PHP
```

The examples are plain on purpose: take their logic into your own stack. The booking flow starts in dry-run mode
(`data-dry-run="true"`), so it books nothing until you remove that.

## Good to know

- Prices only ever come from the PMS. Send the total the guest saw as `expected_total`; a changed price stops the
  booking instead of charging something else.
- A booking at a live hotel is a real reservation: it closes the room on every channel and emails the guest. Test
  with `dry_run: true` or on the sandbox hotel (slug `sandbox`: any origin, nobody emailed, bookings deleted after a
  day), and make a real test booking only with the hotel's agreement (and cancel it).
- The API only grows: new fields appear without notice. Ignore what you don't know.

Questions, or something the API should do: [info@accoclix.com](mailto:info@accoclix.com).

## License

[MIT](LICENSE)
