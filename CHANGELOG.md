# Changelog

All notable changes to this project will be documented in this file.

## [v26.12.27.271] - 2026-12-31

### Changed
- **One dependency record, and a newer `rimraf`.** `yarn.lock` was left over from before the move to npm: CI installs with `npm ci`, the Dockerfile uses npm, and the only thing that still read the Yarn file was `scripts/vite-lockfile.test.mjs`. The file is gone, and that test now checks the npm lockfile alone. `rimraf` moves to 6.1.7, which brings `glob` 15 with it and closes the Dependabot alerts against `glob` 14.

## [v26.12.27.270] - 2026-12-27

### Added
- **`nas-archive.sh` can tell somebody that a night failed, or never started.** It pings an address when everything worked, and the service behind it raises the alarm when no ping comes. See "Hearing about a night that failed" in the README. Copy the script to the NAS again to get it.

### Fixed
- An index that could not be shipped ended the nightly script before the attachments and the site were sent.

## [v26.12.27.269] - 2026-12-27

### Changed
- The log no longer warns every night that the conversation with Slackbot cannot be read. Slack lists it and never opens it. What is archived of it stays.

## [v26.12.25.268] - 2026-12-25

### Fixed
- **A run that crashed while building the search database stopped every run after it** with "database is locked", and nothing was published again. The next run clears what the crashed one left.
- The notes on 26.12.25.267 said that late replies older than 90 days are gone. That is so on Slack's free plan. A workspace on a paid plan gets them all with one run of `--backfill`.

## [v26.12.25.267] - 2026-12-25

### Security
- **A failed request to Slack printed the token into the run's log**: the error carried the whole request, `Authorization` header included, and nothing caught it. It no longer does, and whatever ends a run has any token in it made unusable before it is printed. **Look for `xoxp-` in old logs, and replace the token if it is there.**
- **`scripts/publish-gate.sh` limits the publish key** to uploading into the web root and the two operations `publish.sh` ends with. Until it is installed, the key is a shell on the web host. See "Limiting the key" in the README.
- **One message could stop the archive for good.** `:constructor:` in a message, or a few thousand asterisks in a row, ended the render, and every later one, since the message stays. The first is text now, and the second is shown as it was typed.

### Fixed
- **Replies, reactions and edits that came after a message was archived were never archived.** Each run asked only for what was newer than the newest message it had, so a thread that went on the next day stopped at the first night. Every run now reads the last 30 days again (`--refresh-days`), and the first one 90, which is as far back as Slack's free plan shows. What is older than that is gone.
- A message its author has since deleted keeps its text when its thread goes on, instead of turning into "This message was deleted."
- **An upload that dropped halfway left half a search database on the site**, under its real name. It is kept aside now and resumed.
- The check of the web root passed when it could not read it, and did not know the pages the infinite scroll added.
- One message from somebody Slack no longer knows ended the whole run.
- A request to Slack that stalls is given up on after a minute. It held the run, and the lock every later night waits for.

### Changed
- `create-html.tsx` is split by page, and code nothing called is gone. The pages come out the same.

## [v26.12.24.266] - 2026-12-24

### Added
- **`slack-archive mcp`: an assistant can search and read the archive** over MCP. Read only, public channels only unless `--kinds` adds others, and nothing tells the assistant that others exist. The idea is from [slackdump](https://github.com/rusq/slackdump).
- **`slack-archive search`: the search page's search from a terminal**, as text or as JSON. The idea is from [slacrawl](https://github.com/openclaw/slacrawl).
- Credits in the README, for the project this is a fork of and those it borrows ideas from.

### Fixed
- **A channel page could open short of the newest message, or with the linked one out of place**, when its font arrived after the messages and made every row taller. It lands again when the font is in, unless the reader has already moved.

## [v26.12.24.265] - 2026-12-24

### Security
- **The website named people who appear only in direct messages**: the search page's `search-indexes.js` carried the whole workspace directory, and `publish.sh` uploaded everybody's profile pictures, past ones included, under their user ids. Both now hold only the people the published pages show. The next publish removes the rest from the web root.
- **An attached web page or SVG opened as part of the archive**, and could run script there. The pages have such files saved instead of opened. The web server should refuse to run them too: see "Headers for the attachments" in the README.
- **The Slack token is sent over https only**: a redirect to plain `http` on Slack's own host would have taken it along.
- The OCR container has no network and no capabilities.
- `axios` 1.22.0 and `semver` 7.8.6, for their published advisories. Every action in the pipeline is pinned to a commit, and jobs get read-only access unless they ask for more.

### Fixed
- **A channel whose newest chunk is short stopped loading older messages**: the next chunk was asked for only when the edge came into reach, and after a short chunk it had never left. It keeps asking until there is enough.
- **The "Loading…" note moved the message being read**, by its own height, twice for every chunk, and showed at both ends. It has its place now, and shows at the end that is loading.
- **A chunk asked for twice while on its way was added twice.**
- `npm test` also runs the lockfile test in `scripts/`, which nothing ran.

## [v26.12.23.264] - 2026-12-23

### Changed
- **The tests run what ships instead of reading its source**: a small archive is rendered with the real command line and checked as a site, searched in a real browser over HTTP, and published through the real `publish.sh`; `nas-archive.sh` is run from start to finish against stand-ins. They replace tests that looked for a line of code and passed whether or not it was ever reached.
- **The browser tests start wherever there is a Chromium**, not only the exact version CI installs, and fail rather than skip when there is none. `lib/` is compiled before the tests when it is older than `src/`.
- `nas-archive.sh` takes `DOCKER` from the environment, as `prune-images.sh` does. Nothing changes when it is not set.

## [v26.12.22.263] - 2026-12-22

### Fixed
- **A killed OCR run cost the next one a reading**: the half line it left in `ocr.jsonl` had no newline, so the first new reading was written onto the end of it and thrown away with it. The line is now ended before anything is added.
- **A killed `vps-ocr.sh` could block every run after it**: `sshfs` inherited the lock and kept it for as long as the mount lived, so later runs logged "a previous run is still going" and stopped. Nothing the script starts holds the lock now.
- **A dead mount stopped `vps-ocr.sh` before it logged anything**: a mount whose `sshfs` has died is now cleared and made again.

The script is copied to the machine by hand, so the last two take effect once it is copied again.

## [v26.12.09.262] - 2026-12-09

### Added
- **Automatic one-time full-history backfill per channel**: channels without `backfilledAt` in `data/slack-archive.json` (or when `--backfill` is passed) are swept once from `oldest: 0` even if previously marked `fullyDownloaded`, filling unarchived historical stretches and partial boundary days. Progress is checkpointed to `slack-archive.json` after each channel finishes without transient file or thread errors, so an interrupted backfill resumes from the next channel and subsequent nightly runs revert to fast incremental fetches.
- **Recovery of `hidden_by_limit` attachments**: merging backfilled message and thread-reply payloads replaces free-plan `mode: "hidden_by_limit"` file stubs with unlocked `url_private` metadata so missing attachments are downloaded and pages re-rendered, while preserving existing thread replies on disk and refusing to overwrite already-archived file URLs back to `hidden_by_limit` after a trial expires.

### Fixed
- **Dormant or inaccessible channels no longer abort the run**: per-channel `conversations.history` and per-thread `conversations.replies` catch Slack access/not-found errors such as `channel_not_found` (e.g. dormant `USLACKBOT` DMs), logging a warning and keeping archived messages on disk instead of exiting non-zero before HTML, search index, media sync, and site publish can run.
- **Paginated thread-reply merging**: `downloadReplies` now paginates `conversations.replies` across all pages and merges new replies with existing replies in chronological order instead of truncating at one page or discarding earlier replies on partial fetches.

## [v26.10.23.261] - 2026-10-23

### Added
- **Reading the pictures on another machine**: `scripts/vps-ocr.sh` runs on a machine that is not the NAS, mounts the storage box the pictures are on (read only), adds Tesseract to a local copy of the release image, and reads what has not been read. `scripts/nas-archive.sh` sends it `channels.json` and the message files of public and private channels - never direct messages - and fetches `ocr.jsonl` back before it builds the indexes, but only if `OCR_HOST` is set in `nas.conf`. The NAS will not replace its readings with a shorter file. See the README and the two `.conf.example` files.
- **`OCR_CONCURRENCY`**: `npm run ocr` can read several pictures at once, each Tesseract held to one thread, with the readings written one at a time. The default is still one.

### Fixed
- **The website's search index never had the text of pictures**: `publish.sh` builds the index from a staged directory and did not copy `ocr.jsonl` into it, so however many pictures had been read, only the NAS's own index used them. It is copied now. Takes effect once there are readings and the site is next published.

## [v26.10.23.260] - 2026-10-23

### Changed
- **Reactions on search results are drawn as reactions**: under a result, each emoji is a pill with its own count, the way Slack shows them, instead of a single total in the header line. A custom emoji is its picture where the archive has one, and its shortcode where it does not. The number of replies stays in the header line. Takes effect with the next render; the database itself is unchanged.

## [v26.10.22.259] - 2026-10-22

### Added
- **Reactions and replies on each search result**: a result shows how many people reacted to its message and how many replied in its thread, next to the timestamp. The database gains an index on replies (`messages_thread`) so the counts stay cheap to read over range requests. Takes effect once `search.db` is rebuilt.

## [v26.10.12.258] - 2026-10-12

### Added
- **"Search media" toggle on the search page**: limits a search to messages that carry a saved picture or file, and shows the first file under each result with a count of the rest. It can also list media with no text at all. The state is kept in the address as `withmedia=1`, and the toggle is hidden when the page has fallen back to the in-browser index, which holds messages only.
- **Searching what a picture says**: `npm run ocr` reads the text out of pictures with Tesseract (`fin+eng`) and remembers each reading in `data/ocr.jsonl`; `npm run build-db` indexes them. Only public and private channels are read, and the index refuses the text of anything else.

### Changed
- **Search results show the message as written**: the names and titles of attached files used to be appended to the message text in the full-text index, and a result displayed that appended text. They are now in a column of their own, so a result no longer ends with a filename nobody typed. Takes effect once `search.db` is rebuilt.

## [v26.10.05.257] - 2026-10-05

### Fixed
- **A link to a thread reply opened with another message's address**: the page found the reply by loading chunks until the one holding its parent arrived, and each chunk inserted above the view scrolled the page, which wrote some other message into the address bar. The scroll that finally landed on the reply fell inside the handler's throttle, so the wrong address stayed. The address is now set to the linked message when it is found. A Chromium test opens a reply whose parent is a chunk older.

## [v26.10.05.256] - 2026-10-05

### Fixed
- **`SQLite: disk I/O error` when sorting a text search by oldest or newest first**: the sort read the timestamp of every match, which for a common word is more than the page may fetch. The full-text indexes are now filled oldest first, so their row order is the age order and the page query stops after the first 50 matches. Takes effect once `search.db` is rebuilt.

## [v26.10.03.255] - 2026-10-03

### Fixed
- **The search box at the top of the sidebar did nothing**: typing a word and pressing Enter on any archive page went nowhere, so search only worked through the "Search every message" link. The pages' security policy forbade all form submissions, including the box's own request to the search page. Forms may now submit to the archive's own address, and nowhere else.

## [v26.09.29.254] - 2026-09-29

### Fixed
- **Search results and permalinks open on the wrong message**: opening a `#timestamp` link on a channel page rewrote the address to an earlier message (one earlier on desktop, two on mobile). A search hit therefore opened on a different message from the one found, and a copied link moved further back each time it was opened. The page now keeps the linked message in the URL, and linked messages land just below the sticky header instead of partly hidden under it. This applies to the static fallback pages too.

## [v26.09.17.253] - 2026-09-17

### Added
- **Attached message text in media browser**:
  - Attached message captions/text are now queried via `LEFT JOIN messages m ON f.message_id = m.id` in `buildMediaSql` (`src/search-sql.ts`) and rendered directly below media items in both grid and zoom modal views.
- **Tiled grid view with modal zoom for media browser**:
  - Replaced the previous single-column layout with a responsive 220px tiled grid (`.MediaGrid`) where thumbnails are fully contained (`object-fit: contain`) without cropping desktop images.
  - Clicking any thumbnail opens an interactive full-screen zoom modal (`MediaZoomModal`) with keyboard navigation (`Escape`, `ArrowLeft`, `ArrowRight`, `Z` to zoom), zoom toggle between fit-to-screen and natural resolution, and direct download links.
- **Archive context links and copy buttons**:
  - Added "In archive" context links (`.MediaArchiveLink`) next to each media item and in the zoom modal, jumping directly to the message in the channel archive (`channel.html#<timestamp>`).
  - Added a one-click "Copy link" button (`.MediaCopyButton`) with feedback tooltip to easily share links to media in context.

## [v26.09.16.252] - 2026-09-16

### Added
- **Direct media browser navigation links**:
  - Added a "Browse media" link (`search.html?mode=media`) under "The archive itself" in the sidebar navigation across all rendered HTML archive pages (`src/create-html.tsx`).
  - Added a "Browse media" link to the front page's quick links on `index.html`.

## [v26.09.16.251] - 2026-09-16

### Added
- **Media browser tab on the search page**:
  - Downloaded attachments now have their own grid view on the search page (`mode=media`), filterable by channel, sender, and date range.
  - Added a **Random** button to fetch a single attachment at random while honoring all active filters.
  - Enriched the `files` table in SQLite (`src/search-db.ts`) with `user_id`, `timestamp`, and `filename` (the local saved filename) alongside new indexes (`files_channel_ts`, `files_user_ts`, `files_ts`), enabling direct filtered queries via `buildMediaSql` without joins back to `messages`.
  - Exposed `filesBaseUrl` in `window.SEARCH_METADATA` so media items link directly to local attachment assets or the remote proxy URL.

### Fixed
- **Unbounded NAS archive log growth on failed runs**:
  - Moved the 5000-line log truncation in `scripts/nas-archive.sh` into the `on_exit` trap so the log file is trimmed on every exit rather than only after successful runs.

## [v26.09.12.250] - 2026-09-12

### Fixed
- **Off-by-one active message in infinite scroll URL sync and permalinks**:
  - **Replaced `bottom <= line` check with `gutters[i + 1].top <= line`**: The URL scroll listener in `static/channel.js` required the current message's bottom to completely pass the reading line before advancing, and retreated if the next message's top was below the reading line. This kept the previous message active while reading the next message, causing copied links to point to the previous message. The boundary now advances as soon as the next message reaches the reading line, and retreats when the current message falls below it.
  - **Reading line threshold aligned with scroll margin**: Raised reading line threshold from `headerBottom + 15` (which could fall above the 64px `scroll-margin-top` on headers without topics) to `Math.max(Math.ceil(headerBottom + 25), 80)` so landing on an anchored message via permalink never misclassifies the target message as below the line.
  - **Instant `syncIdx` update on permalink navigation**: In `static/channel.js`, `scrollPermalink` now immediately synchronizes `syncIdx` to the target element's index in `gutters` before triggering `scrollIntoView`, preventing the scroll handler from starting the boundary walk from index 0.

## [v26.09.12.249] - 2026-09-12

### Fixed
- **Fixed `SQLite: disk I/O error` caused by runaway joins and accumulated session bytes**:
  - **Eliminated `messages` table join in FTS queries**: Stored `user_id`, `timestamp`, and `parent_timestamp` as `UNINDEXED` columns directly inside the FTS virtual tables in `src/search-db.ts`. Queries now select directly from FTS without performing random B-tree seeks into `messages`, reducing touched pages by over 98%.
  - **Added `messages_recent_fts` virtual table**: Dedicated FTS index holding only recent messages (~73k messages) populated automatically in `src/search-db.ts`. Recent 12-month searches query `messages_recent_fts` without touching the older 95% of the archive.
  - **FTS segment optimization & VACUUM**: Ran `INSERT INTO ftstable(ftstable) VALUES ('optimize')` on both FTS tables during database build to merge fragmented B-tree segments into a single contiguous tree, and ran `VACUUM` to compact page layouts.
  - **Per-query byte counter resets**: Reset `worker.worker.bytesRead = 0` before each query in `src/search-app.tsx` so `MAX_BYTES` enforces a per-query safety limit instead of bricking the search page after a few queries in a session.
  - **Removed automatic background escalation**: Disabled background all-time search escalation in `src/search-app.tsx` that was saturating the worker thread and inflating byte counts.

## [v26.09.12.248] - 2026-09-12

### Fixed
- **Blank search page caused by undeclared `timeRange` in `App.render()`**: In `src/search-app.tsx`, `timeRange` was accessed in `render()` to evaluate `isRecentOnly` and configure time range UI controls without being destructured from `this.state`, causing an unhandled `ReferenceError` that crashed React at mount time. Added `timeRange` to state destructuring and added regression tests in `src/search-page.test.ts` executing the compiled search app across multiple render states.

## [v26.09.12.247] - 2026-09-12

### Changed
- **Search progressive escalation and query gating**:
  - **FTS channel filtering**: Updated `buildSearchSql` in `src/search-sql.ts` to filter `f.channel_id = ?` directly inside FTS5 when a text query is present.
  - **Automatic background escalation**: If a recent-window search returns fewer than 5 matches, automatically queries the full archive in the background to populate older results seamlessly.
  - **Minimum query length gate**: Unfiltered text searches require at least 3 characters before querying, avoiding expensive 1-2 character wildcard scans across the entire corpus.
  - **Progressive client-side MiniSearch**: In `src/search-app.tsx`, `loadJsIndex` now indexes recent messages first for instant startup and indexes older messages in background idle chunks without blocking the UI.
  - **Rebuilt production search database**: Regenerated `search.db` (552 MB) with FTS5 prefix index, unindexed `channel_id`, and `pages_channel_ts` index.

## [v26.09.12.246] - 2026-09-12

### Changed
- **Search performance optimizations**:
  - **32 KB HTTP range requests**: Bumped `CHUNK` from 4 KB to 32 KB in `src/search-app.tsx` to dramatically cut round-trips over `sql.js-httpvfs`.
  - **Eliminated correlated page subquery**: Removed the unindexed `PAGE_OF_MESSAGE` subquery from `src/search-sql.ts` as `messageLink` resolves message locations using client chunk indices, and added index on `pages(channel_id, oldest_ts)` in `src/search-db.ts`.
  - **Preloaded metadata**: Preloaded searchable channel and user directories directly into `search-indexes.js` (`window.SEARCH_METADATA`), removing startup SQLite database queries on page load.
  - **FTS5 prefix index and channel scoping**: Added `prefix='2 3'` and unindexed `channel_id` to `messages_fts` in `src/search-db.ts` to accelerate wildcard queries and channel-scoped searches.
  - **Default 12-month time range**: Added a "Past 12 months" default search scope with a 1-click "Search all time" expansion and quick dropdown filter, avoiding scanning the entire multi-year archive on initial queries.
  - **Debounce & input tuning**: Increased search input debounce from 250ms to 350ms in `src/search-app.tsx`.

## [v26.09.08.245] - 2026-09-08

### Fixed
- **Uploaded media unreadable on the storage box**: `sync_media` in `nas-archive.sh` rsynced attachments to the Hetzner storage box with no explicit permissions. Run by hand at a terminal (the original 41 GB backfill) that came out `0775`; run from `nas-archive.sh`'s cron-launched shell it came out `0000` - every attachment archived since incremental sync went live (v26.09.05.243) uploaded unreadable, a 404 on the public proxy indistinguishable from a file that was never downloaded at all.
  - Added `--chmod=Da+rx,Fa+r` to the `sync_media` rsync so the mode no longer depends on whichever umask happened to be in effect when it ran.
  - Also missed an entire night: the 2026-09-06 scheduled run never started (no `START` line in the NAS log between 09-05 04:20 and 09-07 04:00), so that day's attachments were only archived - and uploaded unreadable - on the 09-07 run. Cause not identified; flagging in case it recurs.

## [v26.09.05.244] - 2026-09-05

### Fixed
- **Support skin tone modifiers on standard emojis**: Standard emojis with skin tone modifiers (such as `:male-police-officer::skin-tone-4:` or `:+1::skin-tone-2:`) were failing to display in reactions and message text because `getUnicodeEmoji` only indexed base `short_name` keys and omitted `skin_variations` from `emoji-datasource`.
  - Indexed all skin tone modifier variations in `getUnicodeEmoji` using Slack's `::skin-tone-N` syntax (including combined modifiers).
  - Added `cleanEmojiName` helper to normalize shortcode names by trimming colons, whitespace, and lowercasing.
  - Indexed aliases from `emoji.short_names` (e.g. `thumbsup` alongside `+1`).
  - Updated `SHORTCODE_SOURCE` regex in `emoji-render.ts` to recognize shortcodes with skin-tone modifiers (`(?:::skin-tone-[2-6])*`) and properly match back-to-back emoji shortcodes (`:tada::tada:`) in message text and search results.

## [v26.09.05.243] - 2026-09-05

### Fixed
- **Incremental media upload in `nas-archive.sh`**: Added `sync_media` step to sync downloaded attachments from `$ARCHIVE/html/files` to the remote storage box (Hetzner Storage Box) before site publishing. Previously, the initial 41 GB seeding in `upload-media.sh` had not been wired into the nightly automated archiver run, causing newly archived attachments to 404 on the public proxy.
- **Uploaded missing media files**: Pushed 246 attachments archived since 2026-08-25 to the storage box, resolving 404s on recent messages.

## [v26.09.04.242] - 2026-09-04

### Changed
- **Redesigned compact channel header**: Streamlined the sticky channel header from a ~140px, 5-row stacked column into a tight ~50px, 2-row CSS grid layout, saving over 60% vertical space while retaining all functionality:
  - Row 1 combines the channel name, stats link badge ("Ten years of this channel"), and pagination/calendar controls on a single baseline.
  - Row 2 displays the channel topic on the left (truncated with ellipsis, expandable on hover) and creator metadata on the right.
  - Channels without topics collapse cleanly to a single-row header.
  - The "Jump to a month" calendar dropdown now opens as an overlay popover with a custom caret rather than expanding the sticky header and reflowing messages. Clicking outside or clicking a month link automatically dismisses the calendar.
  - Adjusted `scroll-padding-top` on `html` and `scroll-margin-top` on `.message-gutter` from 120px to 64px (96px on mobile), and made the reading line in `static/channel.js` dynamically measure the sticky header's bottom edge.

## [v26.09.04.241] - 2026-09-04

### Fixed
- **Off-by-one active message in infinite scroll URL sync**: Corrected boundary calculation in `static/channel.js` where the scroll listener checked whether the next message's top had reached 30% of the viewport instead of checking whether the current message's bottom had scrolled past the reading line (140px, aligned with `.message-gutter`'s `scroll-margin-top`). This caused the address bar to prematurely advance to the next message's timestamp when reading or clicking a message.

## [v26.09.04.240] - 2026-09-04

### Added
- **Auto-pull image in `nas-archive.sh`**: Explicitly pull `$IMAGE` before launching containers so `:latest` tags update automatically on the NAS without manual intervention.

## [v26.09.04.239] - 2026-09-04

### Fixed
- **Infinite scroll chunk loading direction**: Corrected inverted chunk indexing logic in `static/channel.js` where `olderSentinel` attempted to load out-of-bounds negative indices and `newerSentinel` continuously appended older chunks below newer messages, hanging the "Loading…" sentinel state indefinitely.

## [v26.09.04.238] - 2026-09-04

### Fixed
- **Vendored MiniSearch file path in search page builder**: Corrected vendored file source from `minisearch/dist/umd/index.min.js` to `minisearch/dist/umd/index.js`, fixing a runtime crash when generating search HTML without `--search-index db`.
- **NAS script config location**: `nas-archive.sh` now checks for `nas.conf` in the script directory if `/root/.slack-archive/nas.conf` is not found.

## [v26.09.03.237] - 2026-09-03

### Added
- **Infinite scroll and lazy-loaded channel chunks (`channel.html`)**: Channels now feature a single entry page (`html/<channelId>.html`) that loads message history dynamically using a zero-dependency vanilla script (`static/channel.js`).
  - Messages are partitioned into pre-rendered HTML chunks (`html/<channelId>/chunk-N.json`) containing server-rendered markup, preserving emoji, link rewriting, user avatars, name history, and gap dividers without client rendering duplication.
  - Dual `IntersectionObserver` sentinels dynamically fetch and prepend/append chunks as the reader scrolls in either direction, displaying a loading indicator at the sentinel edge.
  - Channels retain full backward compatibility: static paginated HTML files (`html/<channelId>-N.html`) continue to be generated for `file://` offline browsing, search engines, and noscript environments.
- **Persistent permalink resolution**: Timestamp permalinks (`html/<channelId>.html#<timestamp>`) resolve the target chunk index from `pages.js` (`window.ARCHIVE_CHUNKS`) using raw Slack timestamp boundaries, fetch the appropriate chunk, and smoothly scroll the message into view.
- **History API synchronization & scroll restoration**: As messages scroll through the viewport, the URL hash updates seamlessly with `history.replaceState`. Back/forward browser navigation (`popstate`) re-resolves the position using `history.scrollRestoration = "manual"`.
- **Keyboard navigation**: Channel pages support Vim-style navigation: `j` / `k` step down/up by 200px, while `g` / `G` jump directly to the top or bottom of the channel.
- **Entry point routing & search deep links**: Search results now link directly to `html/<channelId>.html#<timestamp>`. Sidebar links, the front page "Start reading" link, person-page drilldowns, channel stats, `static/self-heal.js`, and `static/scroll.js` all seamlessly route to the new channel entry page.

## [v26.09.02.202] - 2026-09-02

### Fixed
- **Stored XSS in message pages**: Message HTML now escapes Slack mrkdwn and display names. A Content-Security-Policy forbids inline script.
- **Slack token logged in full**: Logs print `xoxp-…last4`. `--no-merge` no longer deletes `.token`.
- **Private Slack file URLs on published pages**: Non-image attachments link to the archived copy, not `url_private` (which can carry `?t=` tokens).
- **Bearer token sent to arbitrary download URLs**: The Slack token is sent only to Slack's file hosts, and not followed off them on redirect.
- **Published names and search users included DM-only people**: The names page and the search index name only people who appear in indexed channels.
- **Emoji filenames kept the query string**: `party.gif?cache=1` is stored as `party.gif`.
- **`--no-slack-connect` rewrote `user-avatars.json`**: Past-avatar fetching is skipped when nothing was fetched from Slack.
- **Search page compiled JSX in the browser from a CDN**: React, MiniSearch and the app are vendored files. No babel-standalone.
- **NAS job kept the Slack token and deploy internals in the public script**: Config and the token live outside the archive tree.
- **Anchor scroll padding**: Archive links with timestamps (e.g. `#1783581635.429659`) no longer hide the top of the linked message under the sticky channel header. Added `scroll-padding-top: 120px` on `html` to reserve space for the header during anchor navigation.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Calendar Versioning](https://calver.org/).

## [v26.08.30.201] - 2026-08-30

### Added
- **Thread type filter dropdown**: Filter search results by *All Messages*, *Channel Topics Only* (excludes thread replies), or *Thread Replies Only*, supported in both the SQLite database engine and the client-side JavaScript index.
- **Reset all filters button**: Quickly clear search input, channel, user, thread, and date range filters with a single click.
- **Enhanced thread badging**: Distinguish thread replies from channel topic messages with clean visual badges.
- **Search phrase & word highlight deduplication and sorting**: Highlights multi-word quoted phrases alongside individual keywords while safely preserving custom emoji images.

## [v26.08.29.200] - 2026-08-29

### Added
- **Search keyword highlighting, result count summary, thread reply badges, URL synchronization, and keyboard shortcuts.**
  - Matched search terms and quoted phrases are highlighted in message results with `<mark>` tags without breaking custom emoji rendering.
  - Result count feedback summary is displayed above search results ("Found X messages" / "Showing top 50 messages" / "No matches found.").
  - Search filters and query parameters (`q`, `channel`, `user`, `from`, `to`, `sort`) synchronize with the browser address bar via `history.replaceState` and are parsed on initial load for shareable, bookmarkable deep links with browser history support.
  - Thread replies carry a visible `↳ Thread reply` badge so readers immediately see context.
  - Added `/` keyboard shortcut to quickly focus the search input, and `Escape` to blur.

## [v26.08.28.199] - 2026-08-28

### Fixed
- **Custom emoji in search results were shortcodes.** Searching for `:nuclear`
  returned a wall of `:nuclear-huutonaurut: :nuclear-huutonaurut:` where the
  channel pages show the picture - the same message rendered two different ways
  by the same archive, and the search page's version reads as though something
  had failed to load. It had not: the file was on disk all along. Results are
  raw message text out of the index, and the page printed it verbatim, which is
  all it had ever known how to do. Standard shortcodes were literal there too,
  so `:tada:` never became a party popper either.

  The rendered pages do this work when they are built, with the emoji
  directory and the emoji datasource at hand; the search page runs in somebody
  else's browser and has neither. So it is now handed both as data - `src/emoji-render.ts`
  splits a line into text and the emoji in it and is shared by both sides, and
  `html/emoji.js` says which shortcodes this archive can draw: every standard
  one as the character it means, every custom one this archive actually
  downloaded as the file it lives in. A shortcode with nothing behind it is
  still left exactly as typed, which is what the pages do and better than an
  empty box. A clock is still a clock: `12:30:45` contains `:30:` and stays a
  time.

## [v26.08.27.198] - 2026-08-27

### Fixed
- **`scripts/nas-archive.sh` would have taken private channels out of the
  BOT's search index.** The copy that runs on the NAS excludes `im,mpim` from
  the archive run and `im,mpim,private` from the publish, deliberately and with
  a comment saying so: no private channels on the website at all, but private
  channels ARE searchable through the Slack bot by people who are members. The
  version brought into this repo had `private` in both, which would have
  emptied the bot's index of them silently - search would simply have stopped
  finding things that were still archived. The mismatch and the reason for it
  are now in this file too.
- **And it would have lost three things the box's copy had grown**: the
  heartbeat that stops the NAS sleeping through a forty-minute render, the
  docker lookup that makes a manual `sudo sh nas-archive.sh` work at all when a
  nightly run has failed, and the exit traps that put one line in the log
  however the script dies - written after a run that produced no output at all
  and looked exactly like a machine that never woke up. Ported, with the
  incidents they record.

### Added
- **Search by date range, beside the channel and person filters.** Two pickers,
  either end optional, and a range on its own is a search: "what was said that
  week" was not a question the page could ask before. The dates are read in the
  reader's own timezone - the same clock the timestamps beside the results are
  printed on - because `new Date("2025-01-01")` is midnight UTC, which is the
  previous evening here, and a message sent at 01:30 would fall outside a range
  that visibly includes its day.
- The bounds are compared as TEXT, which is what lets the index answer them. A
  Slack timestamp is ten digits, a dot and six more, so string order and
  numeric order are the same thing - while `cast(timestamp as real) >= ?` reads
  correctly and then scans the whole table, which over range requests means
  downloading the corpus to answer one question. There is a third index for the
  case with neither channel nor person in it.
- Both search engines take the dates: the database applies them in SQL, and the
  JavaScript index filters after the search, since MiniSearch holds no
  timestamps to filter on. Verified in a browser to return identical results.
