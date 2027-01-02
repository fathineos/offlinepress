# OfflinePress

Pick news sites, sync their articles to your phone, and read them later with no network.

<p>
  <img src="docs/home.webp" width="24%" alt="Home: unread articles and podcasts, with an icon for each source">
  <img src="docs/search.webp" width="24%" alt="Search: the word harbour finds a source and three articles">
  <img src="docs/sources.webp" width="24%" alt="Edit sources: a search box, chips by type and country, and a switch for each source">
  <img src="docs/settings.webp" width="24%" alt="Settings: signing in, how many sources sync and what is on the device">
</p>

*The sources and articles in the pictures are made up.*

You install it as a **PWA** (an installable website). On Android, open it in Chrome and use
*Add to Home screen*. It needs a small **server** because the browser can't fetch
news sites directly (CORS blocks it).

There is also an **Android app**: its APK is on the [releases page](https://github.com/fathineos/offlinepress/releases)
(see [*Native app*](#native-app-android-in-progress)). It works with a server of your own too.

```
 news sites ──RSS + HTML──▶  server  ──clean JSON + images──▶  PWA on your phone
                             (Node)                            (IndexedDB + Cache Storage)
```

## How it works

**Server** (`server/`)
- Every `FETCH_INTERVAL_MIN` minutes it reads each news source's feed (see *Adding a site*), downloads
  new articles, and extracts the readable text with Mozilla Readability.
- News sites are fetched several at a time (`FETCH_SITES`), but never more than
  `FETCH_CONCURRENCY` requests at once to the same website. Extraction runs in worker threads, so
  the server keeps answering phones during a big fetch. Feeds are asked only for changes
  (ETag / Last-Modified), and most answer "not modified" at once.
- Podcasts and video channels are a separate run each night, between `MEDIA_HOURS` in Greek time
  (`server/night.js`; once a night, across restarts, and again each hour while the download
  limits hold some back, see [*Rate limits*](#rate-limits)). It never holds up news. Downloads and ffmpeg encodes are
  limited (`MEDIA_DOWNLOADS`, `ENCODE_CONCURRENCY`), and encodes run at low CPU priority.
- It sanitises the HTML with DOMPurify, strips related-article and promo blocks, and stores the
  result in SQLite (`data/offlinepress.db`). This uses Node's built-in `node:sqlite`, so there is
  no native module to build.
- It rewrites article images to `/img/<hash>`, and downloads and converts each image as soon as
  its article is stored, so a phone syncing only reads files from disk. An image the site won't
  serve isn't asked for again for 6 hours. When the main picture is also in the text at another
  size (photo.jpg / photo-980x642.jpg), the text's copy is used, so the reader shows it once;
  theme images (`/wp-content/themes/…` buttons) are dropped from the text. Only image URLs found in articles can be fetched, so the proxy can't reach
  arbitrary hosts.
- Phones never get the original image. With [sharp](https://sharp.pixelplumbing.com/) the
  server makes three WebP versions of each image, then deletes the
  original: **high** (at most 1080 px wide, quality 70, about 85% smaller than the original
  and no visible difference on a phone), **medium** (720 px, quality 55) and **low** (480 px,
  quality 40, about 96% smaller). The app's *Download quality* setting picks one, medium unless changed
  (`/img/<hash>?q=medium`). Animated images, and ones that wouldn't get smaller, are kept as
  they are.
- News articles sync to phones for `RETENTION_DAYS`, or the site's own `"keepDays"` if it has
  one. After that they go to the **archive** for `ARCHIVE_DAYS` (5 years): the text is stored
  brotli-compressed (about 2.3 KB instead of 7.8 KB), syncs leave them out, and their pictures
  keep only the low version (480 px), which is served whatever quality is asked for. Search,
  share links and opening a search result unpack the text. Archiving runs with the housekeeping
  after every news run (every 30 minutes) and media run. A picture's versions are kept as long
  as an article still syncing uses it; the rest go. Podcasts and video channels keep their
  newest `EPISODES_PER_SHOW` episodes instead, however old, so a monthly show always has some.
  On the phone, *Keep podcast episodes* and *Keep videos* choose how many of those to keep (default 2 each).
  *Delete finished episodes* (on by default) deletes an episode's file once it was played to the end and its page is left; the episode itself stays listed, starred ones keep their file, and later syncs don't bring it again.
  *Sync automatically* (off by default: a phone syncs only when asked) syncs every 1, 4, 12 or 24 hours, quietly, once there was a
  first sync by hand. The web app does it while it's open or when it's opened; with it closed, only an installed app in browsers with
  Periodic Background Sync (Chrome, Edge) can, at moments the browser picks. The Android app does it closed too, at about the time asked.
  One that fails is tried again an hour later, and *Only on Wi-Fi* holds for its episodes.
  Starred (★) items are never removed from the phone, whatever these settings say.

**PWA** (`public/`)
- *All episodes ›* (on a podcast in settings, or under an episode) lists every episode the feed
  has; *All videos ›* does the same for a YouTube channel or playlist. Pick some or *Download all*: the server fetches older ones on request, one at a time
  (`POST /api/episodes/prepare`), and keeps them 30 days. Picked episodes stay on the phone
  until removed, whatever the retention settings.
- One device syncs at a time. Others wait in line (`POST /api/sync` join/beat/done/leave) and
  show their place and an estimated start, from the median of recent sync times. A device that
  goes quiet for 2 minutes loses its turn (a download still streaming to it keeps it).
- *Admin area → Overview* (admin only) shows how many devices are syncing now (a sync request in the last
  90 s), how many synced today / in the last 7 and 30 days (whole calendar days in Greek time, today included), and how many people downloaded from each
  source (and from all Articles / Podcasts / Video, each once): an account counts once however
  many devices it's on, a device not signed in counts as one. The app sends a random device id (`x-op-device`) with sync requests and
  reports the items it saved to `POST /api/downloads`. Of those the server keeps only the last day each device
  saved something from each source (`source_downloads`). `GET /api/stats` returns the numbers
  (to the admin, or with `Authorization: Bearer <ADMIN_TOKEN>`, as the deploy check does; 403 otherwise).
- **Home:** chips for Unread, Starred, Recommended, Articles, Podcasts and Video, and under them a row
  with a round icon per source (two letters of its name without one), each with its unread count (*Stress-free* in *Settings* hides these numbers). The list shows unread items. On a type or site chip, *Include read* shows read ones too, dimmed.
  Starred ones are also under *Starred*. Swipe a row right to star it and left to mark it read
  (it leaves the list, with Undo, unless read items are included).
  On a keyboard, `s` and `r` do the same on the focused row. Opening an item marks it read;
  the reader's ✓ marks it unread again.
- **Pages** slide in over the last one, and away again going back, as in the Android app (at once in browsers without View
  Transitions, with the system's *reduce motion* on, or when a page takes over 0.3 s to draw).
- **In an article,** swipe left (or ›) marks it read and opens the next unread one; swipe right stars it. An animated
  arrow shows the swipe once. A line under the top bar fills as you read, up to the end of the text (not when it all fits on
  the screen, nor for episodes). The row of buttons (back, text size, star, share, …) is at the top and again at the end.
- **Sources** (`#/sources`) lists every source, to search by name or description (accents and either alphabet don't matter) and narrow by type,
  country and topic; a switch turns one on, and *Enabled* lists only those that are on. Signed in, *Yours* has the link box for adding one of your own, those you added, and the links waiting for approval. It opens by itself the first time there is nothing to read, and from *Edit sources* in *Settings*.
  *Settings* lists no sources: its *Sources* part says how many sync, when a sync last succeeded (every source answered), how many articles,
  podcast episodes and videos are on the device (episodes with their file), and the space they take. On the sources page, each shows how many articles, episodes or videos it has on the device and the space they take, or, off, about how much storage it needs with the current settings
  (`POST /api/storage`: what its first sync brings, articles with their pictures or the newest episodes). Turning one on downloads it at once. The ⟳ above its switch syncs only that source. Each sync pulls only what's new for each site
  (using a per-site cursor) into IndexedDB, then downloads every image those articles use into
  Cache Storage.
- The service worker serves the app shell and images from the cache, so it all works in
  airplane mode.
- **Sync timing:** only when you press a sync button or pull the list down (all your sources), or add a
  source (only that one, with no clean-up; "last synced" stays); nothing else downloads on its own. The browser's pull-to-refresh is off, so a pull never reloads the page mid-sync. With
  *Only on Wi-Fi* on, videos and podcasts wait for Wi-Fi even then. Only Chrome on Android
  can tell Wi-Fi from mobile data.
- **Sync speed:** one request brings every site's new articles (`POST /api/articles/batch`),
  then images download 16 at a time over HTTP/2. Responses are brotli-compressed. *Pictures
  inside articles* (default: last 2 days) limits which articles get all their pictures with a
  sync; older ones keep their main picture, and the rest load when opened online. *Lower image
  quality on mobile data* (on by default) roughly halves the image download there.
  With *Download images* off, a sync brings none: lists and articles show only the images already on the
  device, and an article with more has a *Load images* link under its title.
- **Time left:** before syncing, the app asks the server what it would bring
  (`POST /api/sync/plan`: articles, images with their real sizes at the quality they'll come
  in, episodes), and estimates from the download speeds it saw in earlier syncs. During the
  sync it shows the time left from what remains and the speed so far. In the queue, a waiting
  device sends its estimate and the syncing one how long it still needs, so the wait shown
  comes from the real work, not from an average sync.
- **Search** (magnifier in the top bar, or Ctrl+K / ⌘K): article titles on the server and source
  names, as you type. Before that it lists every source: one of yours opens its articles, another
  can be added; ↓ ↑ and Enter work too. The text is kept while you read a result, and cleared on
  going to another page. Greek matches with or without accents and capitals, and in Latin letters too
  (`limnes` finds "Λίμνες"); each word also matches longer words it starts. Podcast episodes
  count too: every episode a show's feed lists, downloaded on the server or not. A result from
  a source you haven't added has an *Add* button; opening one brings that article to the
  device. It starts at 3 letters. A podcast episode or video opens on its own page, where it plays online and
  *Download for offline* keeps it on the device (the server fetches it first if needed).
  Offline, it searches the articles on the device.
- **👍 / 👎** at the end of each article: should more people read it? The vote is kept
  on the phone and sent when online (`POST /api/votes`); tapping it again takes it back. The
  **👍 Recommended** chip lists the articles on the device that anyone gave a 👍 in the last
  week (`GET /api/recommended`), most 👍 first, then newest; at most two weeks after an
  article's first 👍, it leaves the list. They stay on the device while listed. The admin area counts the reactions
  (today, 7 days, 30 days, ever).
  Signed in, votes are the account's: one per article, kept on the server and shared by its devices
  (sent and fetched on opening the app, on voting and at each sync; the latest wins).
- **Read on one device, read on all**: signed in, what you read or mark unread is sent to the server and fetched by your
  other devices at the same moments (the latest wins), and an article read elsewhere arrives as read. What was read on a device before signing in goes too.
  Not signed in, it's sent as well, under the device's random id, only to be counted; signing in makes it the account's. The records (`reads`) are kept 30 days,
  the longest *Keep articles for*. The admin area counts them (today, 7 days, 30 days), the people, an account once, and how many of each source by day.
- **Stars** go the same way when signed in (`POST /api/stars`, table `stars`), and are kept until unstarred; the archive keeps
  starred articles past `ARCHIVE_DAYS`. Without an account they stay on the device, and go to the account on signing in.
- **Restore sources** (*Settings*, under the account): each signed-in device tells the server which sources it has on (`device_sources`, one
  list per device, deleted a year after the device was last used; an empty list replaces nothing). On another device of the account:
  - It shows only when there is something to restore: a list that differs from this device's, or starred articles missing here. Not offline.
  - Each list shows when it last changed and all its sources, grouped: *Will be turned on*, *Already on*, *Turned off by Overwrite*. With several devices, one is chosen.
  - *Merge* turns on its sources and keeps the ones here. *Overwrite* leaves only its sources, after asking: what the others downloaded here is deleted, except starred articles.
  - Both bring back the missing starred articles too; *Sync missing stars* brings only those. They come as read, with their pictures; episodes without their file, until you download it. No star is ever removed.
  - If the connection drops, what came stays, and *Try again* brings the rest.
  - A device signed in with no sources is offered it in the pop-up bar, until closed.
- **Sources with nothing on the server** (no articles, and for a podcast no listed episodes)
  are left out of the source list and search, unless turned on here.
- **Language:** the app's own text is in Greek on a device set to Greek, English otherwise;
  Settings › *Language* picks one by hand (kept on the device). Articles stay in their own
  language. See *Languages* below.
- **What's new:** when a new version is out, a short prompt offers *Reload*; after reloading, a
  note "Updated to version X · What's new" offers every change since the version the device ran
  before, once. Settings ›
  *What's new* keeps the whole history. Notes live in `public/changelog.json`, newest first
  (see *Releases*).
- **Share:** the reader's share button opens the phone's share sheet (or copies the link) with
  `a/<id>/<slug>` on the server, the slug being the title in Latin letters
  (`a/9f2c…/the-title-…`); in the app the article is at the same
  `#/a/<id>/<slug>`: the article alone, readable by anyone who can reach the server, with
  no list, stars or read state, and nothing stored on their device. Opened offline where the
  app is installed, the link opens the app's own copy instead. A link stops working once the
  server deletes the article (see retention).
  Sharing a podcast episode the server hasn't downloaded shows "Preparing to share…" with a
  progress bar while the server downloads it (and makes its smaller versions), then the share
  sheet: the link plays from your server. Episodes found in search play online before that,
  from the podcast's own host.
- Text size and dark mode, in the reader and in *Settings*.
- **Notices** (the first articles are ready, a source was synced, an episode is loading) come in a bar at the
  bottom of the screen and never change the page. Once there are articles, a card suggests installing the app, until
  it's dismissed; on iPhone and iPad, where the browser has no install dialog, it shows the steps.
- It asks the browser for persistent storage, so Android won't clear your offline articles
  when space runs low.

## Run it

Requires Node 22.13 or later (Node 24 recommended).

```sh
npm install
npm start                 # http://localhost:8080 , fetches immediately and then every 30 min
```

To run a single fetch (for cron or CI), use `npm run fetch`.

### Use it on your phone

A service worker only runs on **HTTPS** (or `localhost`), so the server must have HTTPS before
the app can install and work offline. Easy options:

- a small VPS with [Caddy](https://caddyserver.com) in front (`reverse_proxy localhost:8080`),
  which gets a certificate automatically
- a home server exposed with Cloudflare Tunnel or Tailscale Funnel

```sh
docker build -t offlinepress .
docker run -d -p 8080:8080 -v offlinepress-data:/data --name offlinepress offlinepress
```

The image has all it needs (ffmpeg, yt-dlp, a windowless Chromium). Add your settings with `--env-file .env`
(see below), and `--restart unless-stopped` to keep it running. To serve it under a sub-path, set `BASE_PATH`.

Open the HTTPS URL in Chrome on Android, choose ⋮ → *Install app* (on iPhone, Safari's *Share → Add to Home
Screen*), and turn on some sources. A new server has none: see [*Adding a site*](#adding-a-site).

## Configuration (environment variables)

| Variable | Default | |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | |
| `BASE_PATH` | unset | a sub-path the app is served under too, e.g. `/news` behind a proxy that keeps the prefix |
| `DATA_DIR` | `./data` | the database, pictures, audio and video, sources' icons and the accounts' key |
| `FETCH_INTERVAL_MIN` | `30` | news; `0` turns off the built-in scheduler (use `npm run fetch` from cron instead) |
| `MEDIA_HOURS` | `2-7` | podcasts and video channels: fetched overnight between these hours, Greek time; `0` turns it off |
| `RETENTION_DAYS` | `7` | how long news articles sync to phones (then they are archived) |
| `ARCHIVE_DAYS` | `1826` | how long archived news is kept (text compressed, low pictures) |
| `EPISODES_PER_SHOW` | `5` | newest episodes the server keeps per podcast/video channel (the most a phone can ask for) |
| `MAX_ITEMS_PER_FEED` | `30` | newest feed items checked on each run |
| `FETCH_SITES` | `6` | news sites fetched at once |
| `FETCH_CONCURRENCY` | `4` | parallel article downloads per website |
| `EXTRACT_WORKERS` | `0` | worker threads for article extraction; `0`: from the CPU count (1–4) |
| `MEDIA_DOWNLOADS` | `2` | podcast/video shows downloading at once |
| `ENCODE_CONCURRENCY` | `2` | ffmpeg encodes (smaller versions) at once |
| `NO_EXTERNAL` | unset | `1`: never contact another server (staging): no scheduled runs, no yt-dlp, `fetch()` only to this machine, `POST /api/fetch` refused |
| `SMTP_URL` | unset | the mail server for sign-in emails (see *Accounts*): `smtps://user:password@host:465` or `smtp://…:587`; `log`: to the server log. Unset: no signing in |
| `MAIL_FROM` | unset | the sender of sign-in emails, e.g. `OfflinePress <news@example.org>` |
| `PUBLIC_URL` | from the request | the address people open the app at, without the sub-path (`https://example.org`), for the links in emails |
| `REPORT_HOUR` | `8` | the hour (Greek time) of the daily email to `ADMIN_EMAILS`; `-1`: none |
| `ADMIN_EMAILS` | unset | sign-in addresses (comma-separated) that may open the admin area; compared as HMACs, like every address |
| `ADMIN_TOKEN` | unset | if set, `POST /api/fetch` (start a fetch now) requires `Authorization: Bearer <token>`; it also reads `GET /api/stats` and `GET /api/admin/activity` (else admin only) |
| `SIGNIN_NO_CODE` | unset | `1`: signing in takes only an address, **the admin's too**. For staging, never for a server others can use |
| `OWN_SOURCES_ONLINE` | unset | `1`, with `NO_EXTERNAL`: adding a source, and the work for added sources, may still go online |
| `REQUEST_TIMEOUT_MS` | `20000` | how long to wait for another server |
| `MAX_IMAGE_BYTES` | `4194304` | the biggest picture downloaded (4 MB) |
| `USER_AGENT` | a Chrome one ending in `OfflinePress/0.1` | what the server calls itself to other sites |
| `YTDLP` / `CHROMIUM` | set in the image | where yt-dlp and Chromium are |

How often other sites are asked has settings of its own: see [*Rate limits*](#rate-limits) and
[*Circuit breaker*](#circuit-breaker).

## Accounts

Without an account the app works as before: anyone reads every source the server offers.
*Account*, at the top of Settings, is where people sign in with their email address; once
signed in, it shows the address and its first letter (also offline).

- No passwords. The server emails a 6-digit code and a link (`/auth/email?t=…`); either
  signs in. The code is for the installed app (the email may open in another browser); the
  link opens a page with a *Sign in* button rather than signing in at once, since mail
  scanners open links. Both work for 2 hours and once; 5 wrong codes and it stops working.
  At most one email a minute and 10 an hour to an address, 10 an hour from one IP.
- The server doesn't keep the address: it sends the email at once, and `users` and `logins`
  have only an HMAC of it (and of the IP, for the limits). The key is `account-key` in the
  data folder, apart from the database; losing it means nobody finds their account again.
  The device that signed in shows the address. Sessions are one per browser (`sessions`:
  only a hash of the cookie's token); the cookie is `HttpOnly`, `SameSite=Lax`, `Secure` over
  https, limited to the app's path, and lasts a year from its last use. Codes are hashed and
  kept a day. Votes, stars and what was read are shared
  between the account's devices, and each can restore another's sources.
- To turn it on, set `SMTP_URL` and `MAIL_FROM` in `.env` (and `PUBLIC_URL` if the link's
  address comes out wrong). Unset: no signing in. `SMTP_URL=log` writes the emails to the
  server log instead, for trying it locally. `NO_EXTERNAL` stops `fetch()`, not mail; staging
  signs in without a code (`SIGNIN_NO_CODE`), so it sends none.

### Admin area

For the addresses in `ADMIN_EMAILS`, signed in: *Settings → Admin area* (`#/admin`). Anyone
else gets 403 from `/api/admin/*`. Four tabs:

- *Overview*: usage (devices syncing now and waiting, a graph of the people who synced by day, signed in or not (`people_days`),
  a graph of the people per source by day (`download_days`: only the number, 90 days), what is read and by how many people, with a
  graph of it per source by day (`reads`), 👍👎 reactions). *Server is
  working on* lists each download or conversion now (title, source, why: scheduled run, first
  import or asked for by a device, and its step: MB so far of the size yt-dlp expects, or
  smaller version 1 of 2), what waits in line, and whether a news or media run is going
  (`GET /api/admin/activity`, also with `ADMIN_TOKEN`).
- *Sources*, from top to bottom: requested sources, *Add a source*, every source, and the answered requests.

  Requested sources are links people pasted that the server couldn't add by itself (see below). Each shows only its
  address; press it for the rest: why, the server's detail, their last tries. *Add* takes the pasted link or another one (the
  feed you found) and adds it for them through the same checks; or picks *A source already here*, for one you added as
  a default, perhaps from another link. For a link, *Add* asks who it's for: only that person, or everyone (it becomes a default). *Decline* refuses it. A message is optional with each, and they see it.
  The same icon picker is there; without an icon, a source shows two letters of its name.
  Each may have a suggested feed, filled in for you (see [*Suggested feeds*](#suggested-feeds)).
  At the end of the tab, *Answered requests* and *Other failed tries*: the last 30 days' refused links that aren't requests (robots.txt,
  limits, typos), with the reason (`source_imports`).

  For every source the server fetches: its last good sync, the last failure (if the
  last run failed) and when it last worked, articles or episodes stored now, articles ever
  added (`site_status.added_total`, counted per run, started from what's on record), and
  people who downloaded from it in 7 and 30 days (the server doesn't know which sources a
  phone has on); for sources people added, the accounts that have it. A source being worked on
  says what and at which step. The pencil on each changes its name, short name, description, topics and icon; a line says how many sources have no topic. *Add a source*, at the top, takes any link people may
  add (the same checks, robots.txt's *Add anyway* too) and asks who it's for. *For me*: one of your own, within the usual
  limits, turned on (in the Android app, turn it on under its Edit sources). *For everyone*: a default, with no
  limits. Neither makes a request when it fails; a link someone already added becomes the default. A picture chosen
  there, or made with *Generate icon* from the publisher's own (a show's cover, a channel's picture, the site's icon; remove it and press
  again for the next; `POST /api/admin/icon`), becomes the source's round icon (for one that's a default already, paste its link again with the picture).
  A site that is resting (see [*Circuit breaker*](#circuit-breaker)) says until when.
  A source people added has *Make default*: offered to everyone
  from then on under the same id (phones keep what they have), out of everyone's own list and
  limit (`custom_sources.shared`). One whose feed `sources.json` brings too is folded into that
  entry: its row and data go, and `api/sites` lists the move (`moved`, old id → new)
  so phones switch their choice over. *Logs* opens its last 200 lines (`source_log`, 60 days): runs
  that brought something, every download with its size and time, and every failure, each with
  why (`GET /api/admin/sources/<id>/log`).

- *Suggestions*: what people would like the app to do (see [*Suggestions*](#suggestions)).
- *Backup*: when the last backup was and whether it failed, *Back up now*, *Restore* and *Delete old backups* (see [*Backup*](#backup)).

The same for requests from the server's command line, for you or your Claude:
`docker exec -w /app offlinepress node server/admin-cli.js requests [--all] | add <id> [<link or default source's id> [<message>]] | decline <id> [<message>]`.

### Suggested feeds

For a link that waits in the admin area's *Sources*, `server/suggest.js` keeps one suggestion
(`source_suggestions`). It only fills in the form: you still press *Add*, and the same checks run.

- **Apple's podcast directory**, by itself when the request comes in: it looks for the show's name as
  the link has it (`…/the-money-show/`), and takes only a show whose name has all of it. Apple gets
  those words, nothing else.
- **Add with Claude**, on each request, and under *Add a source* (`server/chat.js`): the button opens a
  conversation and has Claude check the link; you can then go on writing. The container has no Claude sign-in, so a
  small helper runs outside it, on a computer signed in to [Claude Code](https://code.claude.com/docs): `npm run claude-helper`
  (add server addresses to serve others than `127.0.0.1:8080`). It waits for a message (`POST /api/helper/next`, with
  `ADMIN_TOKEN`), runs `claude -p` once for each and sends the answer back; it uses that account's allowance. Claude gets
  the conversation so far, the link and the server's error, never who asked. The link and its pages come from strangers, so
  Claude has web search and page reading only: no commands, files or settings. Without the helper there is no button.
  A feed it finds goes in the form; you add it. If that fails, the reason is noted in the conversation, and Claude
  has it with your next message. Conversations are deleted after 30 days without a message, when you next send
  one, or with *New conversation*.

To keep the helper running, a systemd user service (`~/.config/systemd/user/offlinepress-claude.service`),
then `systemctl --user enable --now offlinepress-claude`:

```ini
[Unit]
Description=OfflinePress: Add with Claude

[Service]
WorkingDirectory=/path/to/offlinepress
Environment=PATH=/path/to/claude's/folder:/usr/bin:/bin
ExecStart=/path/to/node scripts/claude-helper.mjs
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
```

### Backup

`scripts/backup.sh` backs up the database (a clean copy, made while the server runs), account key, icons, pictures
and `.env` with [restic](https://restic.net): encrypted, only what changed, older versions kept (all of
the last 3 days, then 7 daily, 4 weekly, 6 monthly). Videos and podcasts are left out: the server downloads the
newest again. It runs outside the container. In `~/.config/offlinepress-backup/`:

- `config`: `NAS_USER`, `NAS_HOST`, `NAS_PATH` and `SSH_KEY` for SFTP (`NAS_PORT` if not 22), or `RESTIC_REPOSITORY` for
  [anything else restic takes](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html); `CONTAINER` if not `offlinepress`;
  `EXTRA=(…)` for more files.
- `password`: encrypts the backup. **Keep a copy elsewhere: without it nothing can be restored.**
- `known_hosts`: `ssh-keyscan <host> > known_hosts`, for SFTP.

Then `scripts/backup.sh init` once, `scripts/backup.sh run` from a nightly timer, and `npm run backup-helper` as a
service (as for [*Add with Claude*](#suggested-feeds)) for the admin area's buttons. The server can't reach the backups
itself: the helper waits for a press (`POST /api/helper/backup/next`, with `ADMIN_TOKEN`) and only ever hears "back up",
"list", "restore this one" or "delete those older than a week, a month or 3 months". *Delete old backups* never touches
those of the last 7 days: `scripts/backup.sh` sees to that itself.

When a backup fails, the admin gets a warning with the reason as they open the app, and *Backup* shows it until one works.
`scripts/backup.sh run` writes how it ended to `~/.cache/offlinepress-backup/last`, the helper passes it on, and the server
remembers it (`DATA_DIR/backups.json`). It also warns when none has worked for two days, so a timer or helper that stopped is noticed.

*Restore* first backs up what is there now, then brings the chosen backup to `DATA_DIR/restore` (with the pictures the server
no longer has) and checks the database. Once nobody is syncing, the server stops, and Docker's `--restart` starts it again; before opening
the database it puts the files in place (`server/restore.js`), the old ones going to `DATA_DIR/before-restore`. If it can't
start with them, the next start puts the old ones back. `.env` isn't changed.

On a new computer: install restic, put back `config`, `password` and the key, start the server once, then restore from the admin
area, or with `scripts/backup.sh restore latest --target <folder>` (`.env` is there as `env`).

### Sources of your own

Signed in, *Edit sources* › *Yours* has a box to paste a link: a website, an RSS/Atom feed, a podcast (its
feed, or its Apple Podcasts page) or a YouTube channel or playlist. `server/sources.js` finds
the feed: the link itself, the page's `<link rel="alternate">` feeds, then `/feed`, `/rss`,
`/feed.xml`, `/rss.xml`, `/atom.xml`, `/index.xml`, … on its site (one after another), also when the page itself is blocked or down: a site whose
home page is behind a challenge may still have an open feed. Then:

- It refuses what blocks us: HTTP 401/403/429/451 (robots.txt itself included), "checking your
  browser" pages. Never got around. robots.txt rules (for the feed and the articles) are a
  request: the app warns, and the person may *Add anyway* (`ignoreRobots`; the log says
  "robots.txt ignored"). YouTube's channel feeds, which its robots.txt rules out, are read
  without asking, as for the default channels.
  Spotify has no feeds; one video isn't a channel.
- News must have readable articles (two of the newest are tried). If the feed is open but the
  article pages block us, it's added with *limited access* (`"limited": "blocked"`): the fetcher
  stores what the feed gives (title, picture, teaser) and never asks for the pages; the app
  marks it, says so in each article with a link to the rest, and the admin area shows it.
  When someone first opens one online, the server makes one plain try at the whole page
  (`POST /api/article/full?id=`, 3 s apart per site, never disguised; `full_tries` keeps the
  outcome): got, the app offers *Reload article*; blocked, the teaser stays (the app asks again
  after 6 hours). A site that agreed to be read by a real browser, as the admin notes with
  *Permit crawling* in the Sources tab (`browser_permits`, by domain; or `BROWSER_HOSTS`), is then loaded
  with Chromium after a blocked plain try (`server/browser.js`: the same user agent, no
  disguise, no pictures, media or other sites' requests). A slow background crawl does the same for
  those sites' newest articles nobody opened yet (of the last `CRAWL_DAYS`); its tries show in the
  source's *Logs* as *Background crawl*. How often: [*Rate limits*](#rate-limits).
- A feed whose items are mostly audio is a podcast. The server keeps the newest 3 episodes of podcasts
  and channels people add.
- A feed a default already has is that source (the app turns it on). A feed someone added
  before is shared: `custom_sources` has one entry per feed, `user_sources` who has it, and
  only they see it (in `/api/sites` and search). Removed by its last person, it goes at once with
  everything kept for it: articles (archived ones too), their pictures unless another source
  shows them, audio and video files, listed episodes, its votes, who read it and download stats
  (`purgeSite` in server/fetcher.js). Its lines in `source_imports` stay.
- Every try goes in `source_imports` (who, what was pasted, the source or the error and why),
  and failures in the log (`sources: could not add …`). Up to 10 sources a person, of them at most 1 video (YouTube) and 3 podcasts; 20 tries an hour.
- What a person might find a way to (no feed found, no page, unreachable, empty, unreadable,
  Spotify, a block, an error) becomes a request in `source_requests` for the admin, once per
  link and person, so who asked is known and hears when it's added. A block is never got
  around: the admin may find another feed or get the publisher's permission, or decline.
  robots.txt warnings, private addresses and typos don't become requests. The app says it
  needs a check by hand and lists it as *Waiting for approval* (they can cancel it); waiting
  ones count toward the 10. Added, the app turns it on and a notice says what they asked for, what was added and your message,
  with *Download*, until they close it; declined, it shows the
  note for 30 days, or until they press *Dismiss*.
- The first fetch runs at once; then it's fetched with the rest.
- Every `fetch()` the server makes (feeds, articles, pictures, episodes) goes to public
  addresses only: private, local and Tailscale ranges are refused, redirects included, so a
  feed can't lead the server into its own network. With `NO_EXTERNAL`, adding a source fails,
  unless `OWN_SOURCES_ONLINE=1`: then adding one, and the work for added sources, goes online,
  nothing else does. Staging has it off.

## Adding a site

The code comes with no sources: they live in the database (`custom_sources`; `shared` marks
the defaults, offered to everyone). A new server starts empty. Add defaults in the admin area
(*Add a source*), or many at once with a file, `sources.json`, in the data folder:

```json
[
  { "id": "mysite", "name": "My Site", "short": "MS", "description": "Τι καλύπτει",
    "url": "https://example.com", "feed": "https://example.com/rss", "lang": "el" }
]
```

It's read into the database at the next start, then renamed `sources.json.imported`. An entry
whose `id` is there already updates it; none is removed. Ids are for good: phones' choices,
share links, stored articles and stats go by them. A server that has articles but no sources
doesn't start (it would delete them all as dropped sites'): give it the file.

```sh
docker exec -w /app offlinepress node server/admin-cli.js defaults > sources.json   # the list now, to edit or keep
docker cp sources.json offlinepress:/data/ && docker restart offlinepress           # read it in
docker exec -w /app offlinepress node server/admin-cli.js remove-default <id>       # with all its data
```

`topics` is what it's about, up to three ids from the fixed list in `server/topics.js` (`["science", "long_reads"]`), usually
ticked in the admin area. They are a menu in *Edit sources* and hashtags in *Search*, where `#science` or `#επιστήμη` lists those
sources and their latest articles. The apps get the names from the server, so a topic added to that file needs no new app.

`description` is a one-line summary written in the source's own language (`lang`), as its
articles are. `country` (an ISO code such as `"GB"`) sets its flag; without it the flag follows
the language (`el` → 🇬🇷, `en` → 🇬🇧).

If the site splits its article body into several blocks and Readability keeps only one,
add a `"contentSelector"` (a CSS selector for the parts of the page that are the article). Some
sites block automated requests (HTTP 403): get the publisher's permission, or leave them out.

A site with no open feed, whose publisher agreed to be read, can be read from its front page
(`server/frontpage.js`), only through `sources.json`:

```json
{ "id": "mysite", "name": "My Site", "url": "https://example.com/", "feed": "https://example.com/", "lang": "en",
  "feedType": "page", "skip": ["/tag/", "/videos/"], "contentSelector": ".article-body" }
```

Each run reads the page in `feed` and the new articles it links to: those whose address ends in a title (three
hyphens or more), outside the paths in `skip`. It follows robots.txt and has a [rate limit](#rate-limits) of its own.

## YouTube channels (video/audio offline)

A site with `"type": "youtube"` is a YouTube channel. The server reads the channel's RSS feed,
downloads the newest episodes with [yt-dlp](https://github.com/yt-dlp/yt-dlp) (included in the
Docker image, along with ffmpeg; it updates itself daily), and serves them with Range support.
The app caches each file offline, plays it in the reader, and remembers where you stopped.

The feed gives only the newest 15 videos and no description, so each run also lists the whole
channel or playlist (its newest 200) with `yt-dlp --flat-playlist`, into the same episode list
podcasts use: the app's *All videos ›* shows them all, and an older one is downloaded on request.
When the feed fails (YouTube's feeds often answer 503), the list alone will do, for adding one too. A channel or
playlist someone added gets its description from there, and its page as its address.

Right after each download the server also makes two smaller versions with ffmpeg, for the
app's *Download quality* setting (`/media/<file>?q=medium` or `?q=low`). Per hour of a talk
show:

| Quality | Video | Podcast |
|---|---|---|
| high | as downloaded: 360p, ~100 MB | the original file |
| medium | 360p at 20 fps, mono 48 kbps, ~70 MB | AAC 64 kbps, ~30 MB |
| low | 240p at 15 fps, mono 32 kbps, ~35 MB | AAC 32 kbps mono, ~12 MB |

Encoding takes a few minutes per hour of video. Episodes missing a version get it on the next
fetch.

```json
{ "id": "mychannel", "name": "My Channel (YouTube)", "url": "https://www.youtube.com/@mychannel",
  "feed": "https://www.youtube.com/feeds/videos.xml?channel_id=UC…",
  "lang": "el", "type": "youtube", "media": "video" }
```

- `media`: `"video"` (H.264 360p, about 100 MB per hour) or `"audio"` (AAC, about 23 MB per hour)
- Works with a channel's or a playlist's feed (`?playlist_id=…`).
- Shorts (under 90 seconds) and live or upcoming streams are skipped.
- On the phone, *Download videos and podcasts* can be switched off, and with *Only on Wi-Fi* on, downloads
  wait for Wi-Fi even when you sync by hand.
- To get a channel's id, run `yt-dlp --print channel_id --playlist-items 1 https://www.youtube.com/@handle/videos`.

Downloading from YouTube goes against YouTube's terms of service, and the videos belong to their
creators. Keep this for personal use, and don't expose the server publicly (for example with
Tailscale Funnel) while it holds downloaded videos.

## Podcasts

A site with `"type": "podcast"` is a podcast's RSS feed. The server downloads each new
episode's audio file (mp3 or m4a, from the feed's `<enclosure>`) and makes medium and low
versions (see the table above). Episode notes become the article text.

```json
{ "id": "mypodcast", "name": "My Podcast (podcast)", "short": "My Podcast",
  "url": "https://example.com/podcast", "feed": "https://example.com/podcast/rss",
  "lang": "el", "type": "podcast" }
```

- `maxItems` (optional, podcasts and YouTube): keep fewer than `EPISODES_PER_SHOW` on the server.
- To find a show's feed, look it up in Apple's directory:
  `https://itunes.apple.com/search?media=podcast&term=<name>` (the `feedUrl` field).
- `"feedType": "wordpress"`: `feed` is a WordPress REST list of episodes.
- `"feedType": "nts"`: `feed` is an NTS Radio show's API URL
  (`https://www.nts.live/api/v2/shows/<show>`). The audio is on SoundCloud or Mixcloud,
  so yt-dlp downloads it; the tracklist is added under the episode notes.

### Suggestions

*Settings → About → Suggest a feature*, on the web and in the Android app: up to 500 characters, for anyone, signed in or not.
Shown only where `ADMIN_EMAILS` is set. What is written stays on the device until it's sent, and sent again after a lost answer it's
kept once (`server/ideas.js`). The server keeps the text, when, and the app's version, not who wrote it, so it can't be answered.
The admin reads them in *Admin area → Suggestions*, marks them done or deletes them, and gets an email. At most 5 a day from one
person, 20 from one address and 200 in all; who sent how many is held in memory only.

## Emails to the admin

With `SMTP_URL`, `MAIL_FROM` and `ADMIN_EMAILS` set, the server writes to those addresses, in Greek (`server/notices.js`):

- **Every morning** (`REPORT_HOUR`), the sources that failed to refresh in the last 24 hours: how many times, the last
  error, and whether each works again. No email when none failed.
- **When someone asks for a source** the server couldn't add by itself: the link and why. At once; more of them within
  10 minutes come together. It doesn't say who asked.
- **When someone suggests a feature:** what they wrote, in the same way.

Their links to the admin area need `PUBLIC_URL`. Staging (`NO_EXTERNAL`) never sends them.

## Rate limits

The server asks other sites for little at a time, and spreads it out. All limits are per site.

| What | Limit | Setting (default) |
|---|---|---|
| News: feeds and article pages | so many requests at once to one site; a feed is asked only for changes | `FETCH_CONCURRENCY` (4) |
| Sites read from their front page | pages an hour, one at a time, spread over the runs | `FRONTPAGE_PER_HOUR` (12) |
| The same | seconds between two pages | `FRONTPAGE_GAP_SECONDS` (20) |
| Limited-access articles: the one plain try | 3 seconds between two | fixed |
| The same with Chromium, when someone opens one | pages an hour | `BROWSER_PER_HOUR` (30) |
| Background crawl, by day | pages an hour, evenly spread; `0` turns the crawl off | `CRAWL_PER_HOUR` (6) |
| Background crawl, during `MEDIA_HOURS` | pages an hour, to catch up | `CRAWL_NIGHT_PER_HOUR` (30) |
| Chromium pages, opened and crawled together | seconds between two; one page at a time over all sites | `BROWSER_GAP_SECONDS` (20) |
| Podcast and video downloads by the nightly run (and a source's first import) | downloads an hour | `MEDIA_PER_HOUR` (6) |
| Podcast and video downloads devices ask for | downloads an hour, counted apart from the run's | `MEDIA_REQUEST_PER_HOUR` (30) |
| All podcast and video downloads | seconds from one's end to the next one's start | `MEDIA_GAP_SECONDS` (20) |

Chromium is only for sites that agreed to it: *Permit crawling* in the admin area, or `BROWSER_HOSTS`
(comma-separated hosts). The crawl looks at articles of the last `CRAWL_DAYS` (3).

For downloads, "site" is youtube.com for videos, and for podcasts the host of the audio files, so shows
on the same host share one limit (`server/throttle.js`). At the limit:

- the **nightly run** leaves the rest for its next go, an hour later the same night (*Logs* says "later");
- a **device's request** waits for its turn;
- an **article** someone opened stays a teaser for now and isn't counted as tried; the app asks again later.

The counts are kept in memory for an hour, so a restart starts them afresh.

People have limits too: 10 sign-in emails an hour to an address and from an IP, one a minute
(see *Accounts*); 10 sources each, and 20 tries an hour to add one (see *Sources of your own*). One device
syncs at a time.

**Requests to this server** aren't limited, only counted (`server/traffic.js`), to see whether limits are needed:
*Admin area → Overview → Requests* shows how many came, from syncs and from bots that say so, and how many a limit per
address would have refused (600 requests a minute, 60 searches, 60 requests that make the server fetch something, 4 media
downloads at once). Syncs are counted apart, as they would have no limits. The database keeps only daily totals, for 90 days
(`traffic`); addresses stay in memory. Every answer says `X-Robots-Tag: noindex`.

## Circuit breaker

When a site refuses us, asking again and again only makes it worse. So podcast and video downloads,
the background crawl and sites read from their front page have a circuit breaker per site (for the crawl, per source; `server/breaker.js`):

```
          BREAKER_TRIPS refusals in a row            the rest is over
 working ─────────────────────────────────▶ resting ─────────────────▶ one try
    ▲                                          ▲                        │    │
    │                                          └── refused: twice as long ───┘
    └───────────────────────── it worked ───────────────────────────────┘
```

- **Refusals** are HTTP 403 and 429, "not a bot", and "checking your browser" pages. For the crawl, any
  HTTP error or failed browser page counts. A private video or a broken file says nothing about the site, so it doesn't.
- **Resting,** the site isn't asked at all: scheduled downloads wait for a later run, a device's request fails with
  the time the rest ends, and the crawl skips the site.
- **The one try** after a rest decides: if it works, everything is back to normal; if it's refused, the next
  rest is twice as long, up to the maximum.
- The source's row in the admin area shows "resting until …", and the server log says when a rest starts and
  when the site works again.

| Setting | Default | |
|---|---|---|
| `BREAKER_TRIPS` | `2` | refusals in a row before a site rests |
| `MEDIA_PAUSE_HOURS` | `6` | the first rest, for downloads |
| `CRAWL_PAUSE_HOURS` | `6` | the first rest, for the background crawl |
| `BREAKER_MAX_HOURS` | `48` | the longest rest |

With the defaults the rests are 6, 12, 24 and then 48 hours. This too is kept in memory: after a restart
every site is tried again.

News feeds have no breaker: they're asked every `FETCH_INTERVAL_MIN`, and an article page that fails
3 times isn't asked for again while its failure is on record.

## Releases

The app has a semantic version (`0.55.0`), the same in four places: `APP_VERSION` in
`public/js/app.js`, `SHELL_CACHE` (`op-shell-v0.55.0`) in `public/sw.js`, `package.json`, and
the newest entry of `public/changelog.json`. The browser only notices an update when `sw.js`
changes, so the version is written out there too; activation deletes the older shell caches.

- **Minor** (`0.55.0` → `0.56.0`): new features, and anything that resets or invalidates what
  is stored on the phone. While on 0.x, breaking changes go here too.
- **Patch** (`0.55.0` → `0.55.1`): fixes and wording.
- **`1.0.0`**: when the app is declared stable.

Every release changes all four in the same commit, with a changelog entry listing what a user
would notice, in plain words (server internals and setup are left out). Versions before
0.55.0 were whole numbers; `N` became `0.N.0`. An entry can carry the same notes in another
language under its code (`"el": [...]`); the app shows those when it runs in that language.
Before deploying:

```sh
npm run check-version
npm run check-i18n
```

## Staging

A second container runs the working copy's code, for trying changes by hand before a
release, next to the live one:

```sh
npm run staging                  # build and (re)start it with the code as it is now
npm run staging -- --fresh-data  # also rebuild its data: a sample, one source per kind
npm run staging -- --full-data   # also rebuild its data: every source, no media files
npm run staging -- --stop        # stop it (its data volume stays)
```

Sources' round icons on the home page are the server's data (`logos/<source id>.webp` in the data
folder), not part of this repo; a source without one shows two letters of its name. `npm run logos -- <folder>
[container]` copies a folder of them to a server (the staging one, unless named).

It listens on `127.0.0.1:8081` under `/newsbeta`, with its own volume (`offlinepress-staging-data`) and the same
`.env`, and never contacts another server (`NO_EXTERNAL=1`): no news or media fetches, no
picture or episode downloads, no yt-dlp. It serves what the copy gave it; rebuild its data to
bring newer articles over. Its stats start empty. Signing in takes no code there (`SIGNIN_NO_CODE=1`), it keeps
one episode per show, and it has icons of its own (`public/icons/beta/`).

- **Sample** (the default, and what its first start builds): the live data cut down to
  `STAGING_SITES` (ids; default: the news site, podcast and video channel with the most
  articles), with their pictures and media files copied from the live server (about
  550 MB). Staging then lists only those sources.
- **Full**: every source, without downloaded episodes and videos (their files stay on the
  live server) or pictures (only those already copied show).

The app at a path ending in `beta/` keeps its storage apart from the live app's on the same
address (its database, caches and language setting get a `-beta` suffix; see `OP_NS` in
`public/js/db.js`), so both can be open, or installed, on one phone. It shows a BETA badge
next to the name, and installs as "OfflinePress beta" (home screen: "OfflinePress β"). With Tailscale, next to
`/news` (on an address with Funnel on, this is public too; use `funnel`, as `serve` on that
port turns Funnel off):

```sh
tailscale funnel --bg --set-path=/newsbeta http://127.0.0.1:8081/newsbeta
```

## App files

`public/` is plain JavaScript and CSS, served as it is by `npm run dev`. The Docker image gets the same
files without comments and spare spaces (`scripts/minify.mjs`, while it is built). `js/admin.js`, the admin
area's tabs, is downloaded only when an admin opens them.

## Tests

`npm test` tries the app in Chromium and Firefox, as it is in the working folder. A change nobody sees in
the app (server, database) needs only Chromium: `BROWSERS=chromium npm test`. It needs only
Docker: it builds the app, starts a throwaway server per browser with made-up sources
(`test/seed.mjs`) and no way out to the internet, and opens it from a test image that has both
browsers (`test/Dockerfile`). The live and staging servers aren't touched.

```sh
npm test                       # every feature, both browsers
npm test -- search home        # only these files of test/features/
BROWSERS=firefox npm test      # one browser
```

Screenshots go to `test-results/<browser>/` (a failed case's is `FAILED ….png`).

With `{ line: true }` the app is reached over a line that can be slowed, cut, silent or changed for another
network (`test/line.mjs`): `connection.test.mjs` tries syncs and downloads that way. Android has the same
in `ConnectionTest.kt`.

`npm run test-server` tries the server alone, without a browser (`test/server/<what>.test.mjs`): the same
image, with made-up sites on the same machine (`test/server/lib.mjs`) and no way out to the internet.

**Each new feature gets a test**, in `test/features/<feature>.test.mjs`:

```js
import { feature, assert } from '../lib.mjs';

feature('what it does', { sources: ['morning'] }, async ({ page, go, shot }) => {
  await go('#/search');
  assert.equal(await page.locator('.search-sources .row').count(), 5);
  await shot('search');
});
```

Every case starts as a new device with `sources` turned on and synced; a script error or
blocked content fails it. If a feature needs other content, add it to `test/seed.mjs`.

## Languages

The UI is written in English in the code, wrapped in `t()` (`t('Synced {when}', { when })`,
`t.n(n, '{n} episode', '{n} episodes')` for plurals). `public/js/i18n.js` holds a dictionary
per language, from the English text to its own with the same `{placeholders}`; anything
missing shows in English. The language is the one picked in Settings, or the first of the
browser's languages the app has; dates and numbers follow it.

To add a language: add its dictionary and its name (in that language) to `i18n.js`;
`npm run check-i18n` lists the strings it still lacks and placeholders that don't match
(`-- --keys` prints them all). New UI strings need an entry in every dictionary, or the check
fails.

## Native app (Android, in progress)

`apps/` holds a native app made with Kotlin Multiplatform and Compose. It uses the API below, like the web
app, and asks for the server's address when first opened.

- `apps/shared`: everything both phones share: storage (SQLite and files), sync, the texts and the screens.
- `apps/android`: Android's own part. Syncs and playback go on with the app closed or the screen off; *Sync automatically* is a `JobScheduler` job.
- iPhone: the shared code compiles for it; the player, the background work and the Xcode project aren't written yet.

It does what the web app does: sources (also your own) with the storage each needs, sync, reading, stars, 👍/👎 and
Recommended, what you read and starred on your other devices, *Restore sources*, search, podcasts and videos, picking episodes from a show's whole list, limited-access articles
tried whole when opened, and signing in. The admin area is the web one,
shown inside the app to the admin (*Settings → Admin area*), signed in only while it's open.

Once a day, when opened, it asks this repository's GitHub releases for a newer version (`android-v…`, with `offlinepress-<version>-<code>.apk`
and its checksum) and offers it in the pop-up bar; *Settings → About → Check for updates* asks at once. It downloads and installs only when *Update* is pressed.
Where it can't be installed from the app (not allowed, or Android refuses it), the bar says where to download it instead.
Not in debug builds, nor when a store installed it. A fork must change the address in `Platform.kt`.

Build it with Java 21 and the Android SDK (`ANDROID_HOME`): `cd apps && ./gradlew :android:assembleDebug`.
`apps/test.sh` runs its tests, without a phone, and draws every screen to `apps/shared/build/screens/`.

Its Greek texts come from the web app's dictionary, plus `apps/greek.json` for those only it has: after changing a
text, run `node apps/strings.mjs`.

Phones update on their own time, so the API must keep serving older apps: add to its answers, don't rename or remove.

## API

- `GET /api/sites`: the catalog, with article counts and the last fetch error
- `GET /api/articles?site=<id>&since=<fetchedAt ms>`: up to 200 articles fetched after
  `since`, plus `more` and `cursor` for paging
- `POST /api/articles/batch` `{"sites": {"<id>": <since>, ...}}`: the same for many sites in one
  request (at most 600 articles in all; a site cut short says `more`; signed in, `read` lists those read on another device)
- `POST /api/sync/plan` `{"sites": {...}, "quality", "inlineImageDays", "keep": {"<show>": n}}`:
  what a sync from those cursors would download (counts and bytes)
- `GET /api/search?topic=`: the sources about a topic, and their latest 50 articles.
- `GET /api/search?q=`: matching source ids, articles (by title, newest first, at most 50) and
  listed podcast episodes the server hasn't downloaded (`episodes`, at most 30)
- `POST /api/votes` `{votes: [{id, vote}]}` (vote 1, -1, or 0 to take it back; `x-op-device` header) and
  `GET /api/recommended`: articles with a 👍 in the last 7 days and their first 👍 at most 14 days ago, most 👍 first.
- `POST /api/stars` `{user, since, stars: [{id, starred: true|false, ago}]}`: as `/api/reads`, signed in only. `POST /api/stars/articles` `{ids}` (25 at most):
  the whole articles of the account's stars, `later: true` for an episode the server only lists, and `gone`.
- `POST /api/my-sources` `{user, sites, kind: 'web'|'android'}`: the sources this device has on. `GET /api/restore`: `{lists: [{kind, at, sites, gone}], stars: [ids]}`,
  the lists of the account's other devices and all it starred.
- `POST /api/reads` `{user, since, reads: [{id, read: true|false, ago}]}`: what was read or marked unread, at most 500, `ago` ms. Not signed in,
  `user` is null and the `x-op-device` header says whose it is, only to be counted (204). Signed in (`user`: the account's id; 401 if it isn't the one signed in), it takes over what the device of that header sent before and
  answers `{user, at, reads: {id: 1|0}}`, what changed on the account's devices since `since` (the last answer's `at`; 0: all read)
- `GET /api/episode?id=`: a podcast episode or video: the stored one, or a preview of a listed
  episode the server hasn't downloaded (its notes, and `media.streamUrl` to play it from the
  podcast's host)
- `GET /api/article?id=`: one whole article
- `POST /api/article/full?id=`: a limited-access article someone opened, tried whole: `{state}`: `full` (with `article`), `blocked`, `later` (a limit) or `no`
- `GET /api/episodes?site=<id>`: every episode a show lists, `stored` when the server has it; `listing: true` while the list is being fetched
- `POST /api/episodes/prepare` `{ids}`: episodes a device wants: the ready ones, and how far the others are
- `POST /api/sync` `{op}`: a device's place in line (`join`, `beat`, `done`, `leave`; `x-op-device` header)
- `POST /api/downloads` `{ids}`: what a device saved (`x-op-device` header)
- `POST /api/login {email, lang}` → `{id}` (an email with a code and a link is on its way) or `{error}`; `POST /api/login/verify {id, code}` → `{ok, id}` and the session cookie; `GET`/`POST /auth/email?t=` (the email's link)
- `POST /api/ideas` `{id, text, app}` (`x-op-device` header; the app makes the id): a suggestion. 400 when empty or over 500 characters, 429 over the day's limit.
  The admin's: `GET /api/admin/ideas`, `POST /api/admin/ideas/<id>` `{done}`, `DELETE /api/admin/ideas/<id>`
- `GET /api/me`: `{signIn, ideas, user: {id, since, admin?} or null, requests?}`; `POST /api/logout`
- `POST /api/sources {url}` (signed in) → `{source, name, builtin?}` or `{error}` (`url`, `private`, `unreachable`, `notfound`, `blocked`, `nofeed`, `empty`, `unreadable`, `spotify`, `ytvideo`, `limit`, `limit-video`, `limit-audio`, `wait`, `off`), with `request: <id>` when it waits for the admin; `DELETE /api/sources/<id>`, `DELETE /api/sources/requests/<id>`. `/api/sites` marks them `custom: true`
- Admin only: `GET /api/admin/requests[?all]`, `POST /api/admin/requests/<id> {action: 'add', url? or source?, everyone?, note?} | {action: 'decline', note?}`, `GET /api/admin/sources`, `POST /api/admin/sources {url}` (a new default), and for one source under `/api/admin/sources/<id>`: `GET …/log`, `POST …/default` (make it one), `POST …/browser {on}` (permit crawling), `PUT …/logo` (its icon, the picture as the body)
- Admin, or `ADMIN_TOKEN`: `GET /api/stats`, `GET /api/admin/activity`
- `GET /a/<id>/<slug>`: one article as a page of its own (the share link; `<slug>` is its title in words). `a/<id>`, a wrong slug and the older `s/<slug>` and `s/<id>` links redirect there. In the app an article is `#/a/<id>/<slug>`, and `#/a/<id>` works too.
- `GET /img/<hash>[?q=medium|low]`: a proxied, cached image (high quality unless asked otherwise)
- `GET /media/<file>[?q=medium|low]`: a downloaded video or audio file (supports Range requests)
- `GET /logo/<source id>.webp`: a source's icon
- `GET /api/health`: `{ok: true}`, for a monitor
- `POST /api/fetch`: starts a fetch run now; `?only=news` or `?only=media` for one of the two (`ADMIN_TOKEN`, if set)

## Later

- Full-text search across saved articles.
