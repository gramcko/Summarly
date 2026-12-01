# Regenerating the README screenshots

The images in `docs/assets/` are real screenshots of the real dashboard. They
are **not** a mock UI: the dashboard talks to a running backend, which reads a
**disposable demo database** filled by `scripts/seed-demo-data.mjs`. Every
group, member, message, run, and summary in them is invented.

Nothing here changes application code, and no real WhatsApp account is needed:
the demo data already contains a `connected` connection row and completed
summaries, so the `bot-worker` and `summary-worker` are **not** started.

## What you need

- The dev containers from `docker-compose.dev.yml` (PostgreSQL + Redis).
- A repository-root `.env` (the backend and the migration CLI load it; shell
  variables take precedence).
- Node.js 20+, and `ffmpeg`/`ffprobe` on `PATH` for the GIF.
- A Chromium-based browser. The captures below were made with the Chrome
  DevTools MCP server (`take_screenshot`, `screencast_start/stop`), but any
  browser works.

## 1. Create and migrate the demo database (once)

The demo database name must **end** in `_demo`. The seed script re-checks the
name of the database it actually connected to and refuses anything else.

```bash
docker compose -f docker-compose.dev.yml exec postgres \
  createdb -U "${POSTGRES_USER:-summarly}" summarly_demo

# Use the credentials from your .env, only the database name changes.
DATABASE_URL="postgres://<user>:<password>@127.0.0.1:5432/summarly_demo" \
  npm run migrate -w @summarly/backend up
```

## 2. Seed fabricated data

Re-runnable, but destructive: it is **not** a row-scoped cleanup. Inside one
transaction it deletes **every row of 11 application tables** (`summaries`,
`summary_runs`, `messages`, `group_members`, `contact_overrides`, `groups`,
`whatsapp_connections`, `ai_provider_configs`, `admin_credentials`,
`admin_sessions`, `app_settings`), then inserts the fresh demo rows. That is
safe only because the database is disposable: the name must **end** in
`_demo` and the run requires `SUMMARLY_SEED_CONFIRM=yes`. All timestamps are
relative to the moment it runs, so re-run it if the data is older than a day
and you want "today" to look current.

```bash
DATABASE_URL="postgres://<user>:<password>@127.0.0.1:5432/summarly_demo" \
  SUMMARLY_SEED_CONFIRM=yes npm run seed:demo
```

PowerShell:

```powershell
$env:DATABASE_URL = "<your .env DATABASE_URL with the database name replaced by summarly_demo>"
$env:SUMMARLY_SEED_CONFIRM = "yes"
npm run seed:demo
```

It prints the counts, the provider/model, and the demo login — never message
content. The demo login is `demo-summarly-2026` (single admin).

Seeded state: 3 groups (`Acme Launch` and `Soporte Interno` monitored,
`Equipo Ventas` not), 12 members (monitored groups only; the unmonitored group
has no roster rows), 52 messages over the last three days, 2 completed runs
with source references, 1 failed run, AI provider `mock` / `mock-1`, time zone
`America/Caracas`, date format `DD/MM/YYYY`, WhatsApp connection `connected`.

## 3. Run the demo instance (isolated from the developer's stack)

Do not reuse ports 3000/3001 and do not start either worker: the mock provider
means no AI calls, and the seeded summaries are already stored.

Backend on port 4100:

```powershell
# From the repository root, in a dedicated shell.
$env:DATABASE_URL = "<your .env DATABASE_URL with the database name replaced by summarly_demo>"
$env:PORT = "4100"
$env:HOST = "127.0.0.1"
$env:COOKIE_SECURE = "false"      # local HTTP: the session cookie must be stored
$env:SUMMARY_QUEUE_PREFIX = "demo"
$env:SUPERVISE_WORKERS = "false"
$env:SCHEDULER_ENABLED = "false"
$env:MESSAGE_RETENTION_DAYS = "0"
npm run dev -w @summarly/backend
```

Keep `ENCRYPTION_KEY` and `REDIS_URL` from `.env` (the backend loads the file
itself; values already in the environment win).

Dashboard on port 3100, with `BACKEND_URL` set **before** the Next.js config
loads:

```powershell
$env:BACKEND_URL = "http://127.0.0.1:4100"
npm run dev -w @summarly/dashboard -- -p 3100
```

Open **`http://localhost:3100/login`** and sign in with
`demo-summarly-2026`. Use `localhost` rather than `127.0.0.1`: Next.js's dev
server can refuse client scripts for origins it does not know, which leaves the
login form un-hydrated. The form declares `method="post"`, so that fallback
submit posts the password to the page itself: it re-renders the login form with
no session and leaves nothing in the URL or history, but you cannot sign in.

## 4. Capture the stills

Viewport 1440×900. Leave the desktop sidebar in its default icon-rail state
(don't hover it) so every image looks the same.

| File | Page | Wait for | Framing |
| --- | --- | --- | --- |
| `demo-overview.png` | `/` | "Acme Launch" | viewport, top |
| `demo-messages.png` | `/groups/0a000000-0000-4000-8000-000000000001?tab=messages` | a seeded message body | scroll the chat pane so yesterday's date heading is at the top of the pane (it read `THU, 26/11/2026` when this image was captured), then capture **full page** (the page is 1044 px tall; a 900 px viewport would cut the last bubbles), then apply the main-column crop in [§4b](#4b-crop-to-the-main-column) |
| `demo-summary.png` | `/runs/0c000000-0000-4000-8000-000000000001` | "Confirmed decisions" | leave every source disclosure collapsed (the shipped image has none open), then scroll to ~549 px so the AI notice, overview, key discussions, and the confirmed decisions are all visible without clipping text |
| `demo-members.png` | `/groups/0a000000-0000-4000-8000-000000000001?tab=members` | "Refresh members" | viewport, top |
| `demo-assistant.png` | `/assistant` | "Suggested prompts" | click the data-derived contact chip `Which groups does Ana Demo (PM) participate in?` and wait for the "Sources" list; the page then fits 1440×900 exactly. The chips are built from the monitored groups and the contact roster, so an empty install shows none |
| `demo-settings.png` | `/settings` | "Default time zone" | capture **full page** (1400 px) so the provider, time zone, and date format cards are all complete |

Notes:

- The seeded group and run IDs are fixed, so the URLs above stay valid across
  re-seeds.
- Wait for real seeded text before shooting; never capture a skeleton, an
  empty pane, or an error banner.
- If a still looks clipped, fix the scroll position or the wait and retake it —
  do not crop text. The only crop allowed is the main-column crop in §4b, and
  it must never cut a character or a card border.

## 4b. Crop to the main column

GitHub renders README content at about **880 px** wide, and a two-column table
halves that to roughly 430 px per cell, so a 1440 px capture would display at
~30% scale and be unreadable. The README now stacks these stills full width, so
each one is cropped to the main column: drop the 72 px icon sidebar (everything
left of x = 196), the empty right margin, and the dead space under shorter
content. Keep the page header and tabs where they give context, and never cut
text or a half-visible card border.

Capture first, then crop. `ffmpeg` refuses to read and write the same path, so
write a temp file and replace it:

```bash
# demo-messages.png: keeps the Acme Launch header, tabs, range form, chat history
ffmpeg -y -i docs/assets/demo-messages.png -vf "crop=1120:990:196:30" demo-messages.tmp.png
mv demo-messages.tmp.png docs/assets/demo-messages.png

# demo-summary.png: already scrolled, keeps the whole summary column
ffmpeg -y -i docs/assets/demo-summary.png -vf "crop=1120:900:196:0" demo-summary.tmp.png
mv demo-summary.tmp.png docs/assets/demo-summary.png

# demo-members.png: keeps the page header and the whole list card
ffmpeg -y -i docs/assets/demo-members.png -vf "crop=1120:670:196:30" demo-members.tmp.png
mv demo-members.tmp.png docs/assets/demo-members.png

# demo-assistant.png: keeps the title, chips, transcript and composer
ffmpeg -y -i docs/assets/demo-assistant.png -vf "crop=1120:800:196:30" demo-assistant.tmp.png
mv demo-assistant.tmp.png docs/assets/demo-assistant.png
```

Resulting images:

| File | Source | Crop (w:h:x:y) | Result |
| --- | --- | --- | --- |
| `demo-messages.png` | 1440×1044 | `1120:990:196:30` | 1120×990 |
| `demo-summary.png` | 1440×900 | `1120:900:196:0` | 1120×900 |
| `demo-members.png` | 1440×900 | `1120:670:196:30` | 1120×670 |
| `demo-assistant.png` | 1440×900 | `1120:800:196:30` | 1120×800 |

Do **not** crop `demo-overview.png` (already 1440×900, full width) or
`demo-settings.png` (already a full-page 1440×1400 capture), and never touch the
GIF. Open every cropped file and check the edges: no clipped character, no
half-visible card border, no sidebar sliver.

## 5. Record the source-link GIF

On the completed run page (`/runs/0c000000-0000-4000-8000-000000000001`):

1. Expand the first "1 source message" disclosure and scroll to ~562 px so the
   decision and its reference are in view.
2. Start a screencast to a temp file (Chrome DevTools MCP: `screencast_start`,
   `filePath` = e.g. `%TEMP%/reveal.mp4`).
3. Pause ~2 s, click the source reference (`0e000000-0000-4000-8000-000000000010`).
   The run switches to **Messages used**, loads the period, and highlights the
   cited message in amber for ~4 s.
4. Hold ~4 s after the highlight appears, then stop the recording (~6.8 s
   total).

Convert to a looping, palette-based GIF at ~1100 px wide:

```bash
ffmpeg -y -i reveal.mp4 \
  -vf "fps=10,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" \
  -loop 0 docs/assets/demo-source-link.gif
```

Add `-ss` / `-t` if the clip starts early or runs long; keep it 5–9 s and under
5 MB. Verify:

```bash
ffprobe -v error -select_streams v:0 -count_frames \
  -show_entries stream=width,height,nb_read_frames,avg_frame_rate \
  -show_entries format=duration,size -of default=noprint_wrappers=1 \
  docs/assets/demo-source-link.gif
```

Reference values: `1100x688`, 10 fps, 68 frames, 6.8 s, ~1.4 MB.

## 6. Check the results

Open every PNG and the GIF's first/middle/last frames. Reject anything with a
loading skeleton, an error banner, `Invalid Date`, `undefined`, clipped text, an
empty pane, or a toast covering content.

## 7. Clean up

Stop the demo backend and dashboard (Ctrl+C). Leave the dev containers running,
and do not delete the demo database or run `docker compose down -v`.
