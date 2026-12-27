# Export your Slack workspace as static HTML

Alright, so you want to export all your messages on Slack. You want them in a format that you
can still enjoy in 20 years. This tool will help you do that.

- **Completely static**: The generated files are pure HTML and will still work in 50 years.
- **Everything you care about**: This tool downloads messages, files, and avatars.
- **Nothing you do not care about**: Choose exactly which channels and DMs to download.
- **All types of conversations**: We'll fetch public channels, private channels, DMs, and multi-person DMs.
- **Incremental backups**: If you already have local data, we'll extend it - no need to download existing stuff again.
- **JSON included**: All data is also stored as JSON, so you can consume it with other tools later.
- **No cloud, free**: Do all of this for free, without giving anyone your information.
- **Advanced search**: Features a fast, browser-based search with keyword highlighting, result count summary, thread reply badges, deep-linkable URLs, keyboard shortcuts (`/`), channel/user/date filters, and exact phrase matching - thread replies included.
- **A media browser**: The search page's other tab is every attachment the archive holds, as a grid rather than a list - filterable by channel, sender and date, with a Random button that picks one out of whatever is currently filtered for rather than out of the whole archive.
- **Searchable from Slack**: the index is a plain SQLite file, so a bot can read it directly.
- **It remembers what Slack forgets**: names people used to go by, and the profile pictures they used to have. Slack keeps no history of either.
- **Readable by an assistant, and from a terminal**: a read-only [MCP server](#asking-an-assistant) and a [search command](#searching-from-the-command-line) over the finished archive.
- **Statistics**: a page for the workspace, one per channel and one per person, with a year -> month -> day -> hour drill-down.
- **Publishable**: render an archive without the direct messages in it, and serve the attachments from somewhere other than the pages.

<img width="1151" alt="Screen Shot 2021-09-09 at 6 43 55 PM" src="https://user-images.githubusercontent.com/1426799/132776566-0f75a1b4-4b9a-4b53-8a39-e44e8a747a68.png">

## Using it

1. Do you already have a user token for your workspace? If not, read on below on how to get a token.
2. Make sure you have [`node` and `npm`](https://nodejs.org/en/) installed (Node v20.19.0 or newer is recommended). No compiler needed - there are no native modules, so a brand-new Node release works the day it ships.
3. Run `slack-archive`, which will interactively guide you through the options.

To run this forked version (with advanced search and bot features):

```sh
npx github:ollisulopuisto/slack-archive
```

Or you can install it globally:

```sh
npm install -g github:ollisulopuisto/slack-archive
slack-archive --bot
```

### Parameters

```
--automatic:                Don't prompt and automatically fetch all messages from all channels.
--use-previous-channel-config: Fetch messages from channels selected in previous run instead of prompting.
--channel-types             Comma-separated list of channel types to fetch messages from.
                            (public_channel, private_channel, mpim, im)
--exclude-channels          Comma-separated list of channels to exclude, in automatic mode
--no-backup:                Don't create backups. Not recommended.
--keep-backups <n>          How many data_backup_* directories to keep. Default 2.
--no-search:                Don't create a search file, saving disk space.
--search-exclude-kinds      Channel kinds the search index must never hold,
                            e.g. im,mpim (public, private, mpim, im).
--search-include-bots       Keep bots in the search index. Off by default.
--search-exclude-users      Users whose messages the index must never hold,
                            by handle, display name or id. e.g. historia,backlog
--no-file-download:         Don't download files.
--files-base-url            Serve attachments from here instead of from beside
                            the HTML, e.g. https://host/media/. For archives
                            whose pages and media live in different places.
--no-slack-connect:         Don't connect to Slack, just generate HTML from local data.
--force-html-generation:    Force regeneration of HTML files. Useful after slack-archive upgrades.
--backfill:                 Force a full-history sweep (oldest: 0) on every channel even if
                            slack-archive.json already records backfilledAt for it.
--refresh-days <n>          How many days back every run reads again, for the replies,
                            reactions and edits that came after a message was
                            archived. Default 30; 0 only asks for new messages.
--html-exclude-kinds        Channel kinds to leave out of the HTML entirely,
                            e.g. im,mpim,private. Filters the pages and the
                            statistics behind them, not just the pages.
--render-workers <n>        Render the channel pages on n cores. 0 (the
                            default) picks one per core, less one, up to eight;
                            1 renders in this process the way it always did.
--start-channel <name>      What the front page offers to open, by name or id.
                            Unset, it offers the busiest channel.
```

Rendering is the slow half of a run, and almost all of it is one loop: on a
ten-year archive, the channel pages were 2m32s of a 3m11s run and everything
else was seconds. They are rendered by a pool of workers now, balanced by
message count rather than by channel count - one channel in that archive holds
65% of its messages, so an even split of the list would leave one worker
working while the rest sat idle. Every run prints where its time went:

```
Rendered in 1m01s: reading and counting 10s, channel pages 51s
```

That line is worth reading on a schedule: a nightly render that quietly doubles
in length should say why.

## What it generates

Beyond a page per channel:

| Page                     | What is on it                                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`             | the front page: the archive in numbers, and the way in                                                                                                     |
| `html/stats.html`        | the whole workspace: messages per month, per year, hour of day, day of week, who talks, busiest channels, reactions                                        |
| `html/channel-<id>.html` | the same questions asked of one channel                                                                                                                    |
| `html/user-<id>.html`    | one person: their decade in numbers, when they post, a dated timeline of renames and joins, the channels they use, every name they have had, and the faces |
| `html/names.html`        | everyone, and everything they have ever been called                                                                                                        |
| `html/bots.html`         | what the bots did, kept off the pages about people                                                                                                         |

Every page carries the channel list, and every page has its own URL - so a
message can be linked to, shared into Slack, and opened with the conversation
around it. The timestamp on a message is that link. Older links of the form
`index.html?c=<channel>&ts=<ts>` still work: the front page resolves them to
the page that holds the message.

Getting around a channel with ten years in it is a **calendar**: Newer/Older,
where you are, and a "Jump to a month" grid of years and months, each landing
on the page where that month begins. Months are what people remember; page 694
is not. A month with no messages is drawn struck through rather than left out,
so a quiet channel and a stretch the archive never got are not the same
silence - hovering says which.

The pages follow the **system colour scheme**. Every colour in the stylesheet
is a token and the dark scheme redefines the tokens rather than restating the
rules, so the two cannot drift; tests hold that line. On a phone the sidebar
becomes a drawer behind a button - a checkbox, not a script, so it still works
in a copy opened off a disk in ten years - and the channel header folds down to
the name and the pager.

The statistics pages carry a **drill-down**: click a year for its months, a month
for its days, a day for its hours. Only one number per day and hour is stored -
every level above is summed in the browser, so the levels cannot disagree with
each other, and a decade fits in a few hundred kilobytes instead of 87,600
numbers.

Charts are inline SVG and the interaction is plain, non-module JavaScript,
because these pages get opened straight off a disk over `file://` where a CDN
script tag renders an empty box and a module script is blocked outright. Every
chart also carries its numbers as a table.

### Searching pictures

The search page has a **Search media** toggle. With it on, only messages that
carry a saved picture or file are returned, each with its first file shown
under the text. The words are matched against the caption, the file's name and
title, and the text read out of the picture itself.

Reading the pictures is a separate step, because it is slow and the search
database is rebuilt from nothing every time:

```bash
apt install tesseract-ocr tesseract-ocr-fin   # Finnish and English models
npm run ocr                                    # read what has not been read
npm run build-db                               # index the readings
```

The readings are kept in `slack-archive/data/ocr.jsonl`, one line per file id,
and a picture is never read twice. The file can be copied between machines, so
the first pass over a large archive can run on a fast one and the nightly top-up
on a slow one. A picture with nothing legible is remembered too, and a failure
is not, so it is tried again next time.

Only public and private channels are read. A picture in a direct message, or in
a channel whose kind is unknown, is never opened, and the index refuses its text
a second time even if a reading for it exists. Words Tesseract was not sure of
are dropped, and a reading shorter than twelve characters counts as nothing, so
a photograph does not match queries it has nothing to do with.

The text read from a picture sits in its own column of the full-text index.
A result shows the message as it was written, never a filename or a page of
screenshot text as though somebody had typed it.

### Reactions and replies on results

Under each result the reactions are drawn the way Slack draws them: a pill for
each emoji with its count, the most reacted first. A custom emoji is its picture
where the archive has one, and its shortcode where it does not. The number of
replies in the thread is in the line above the message. The counts are Slack's
own; a reply is counted only if it is in the archive, so a thread whose replies
were withheld or excluded shows fewer than Slack did.

### Reading the pictures on another machine

`npm run ocr` reads one picture at a time and takes hours for a large archive,
which is the one thing a NAS has least of. `OCR_CONCURRENCY=2 npm run ocr` reads
two at once, each Tesseract held to one thread, and is safe to stop and start
again: every reading is kept as it is made.

To do the reading somewhere else and have the NAS use it, three scripts do the
carrying and nothing in the archive changes:

- `scripts/nas-archive.sh` sends `channels.json` and the message files of the
  public and private channels - never the direct messages - to the other
  machine, and fetches `ocr.jsonl` back before it builds the indexes. It does
  both only if `OCR_HOST` is set in `nas.conf`; see `nas-archive.conf.example`.
  It will not replace its readings with a shorter file.
- `scripts/vps-ocr.sh` runs on the other machine, from cron or a timer. It
  mounts the storage box the pictures are on, read only, builds a copy of the
  release image with Tesseract added (once per version), and reads what has not
  been read. It needs `podman`, `sshfs` and `fuse3`; see `vps-ocr.conf.example`.
- `scripts/publish.sh` copies `ocr.jsonl` into the render, so the website's
  index has the picture text too.

Set it up in this order: make the directory the NAS sends to
(`mkdir -p ~/slack-archive-ocr/data` on the other machine), give the NAS a key
for that machine, give the other machine a read-only key for the storage box,
fill in both config files, and run `vps-ocr.sh` once by hand after the NAS has
sent. Name a version in `IMAGE`, not `:latest`: the other machine may be ARM,
and only a tagged release is certain to carry an image for it.

The message files of private channels end up on the machine that reads. They
are the same files the NAS holds, and the same channels the search index for
the bot already contains, but it is a second place they live.

### What is missing, said out loud

An archive is only as complete as its runs, and a run that never happened is
indistinguishable from a day nobody spoke. `findGaps` looks for stretches the
archive holds nothing for, in the middle of days it does, and every page that
counts something says so: how many days, when, and that the numbers below are
counts of what was archived rather than of what was said. A channel's message
pages print the gap where it falls, between the last message before it and the
first after.

In the archive this was built for that is 521 days in five stretches - and the
messages are not recoverable, because the workspace keeps about ninety days of
history, so what was not archived at the time is gone. The wording on the pages
says that plainly rather than implying a fetch is pending.

## What it recovers that Slack does not keep

Slack has no history for display names or profile pictures. `users.info`
answers with whoever somebody is today, and yesterday is gone. In a workspace
where renaming yourself is a running joke, that makes ten-year-old messages
unreadable.

Two sources put it back, and neither needs an API that exists:

- **Old mentions carry the name.** Slack used to encode a mention as
  `<@U2H06BCQZ|jaricurry>` - the handle as it was the day that message was
  posted.
- **Shared messages carry the display name and the avatar.** Quoting a message
  as an attachment keeps `author_id` beside `author_name` and `author_icon`,
  and an avatar URL has its upload date in its own path.

**Statuses have no retroactive source at all** - a status is never quoted in a
message - so they are snapshotted on every run instead. The first run that has
this is the first day that will ever be recorded; everything before it is gone.
The same is true of **channel membership**: `conversations.members` answers for
today, and nothing in an archive says who was in a channel last year, so it is
recorded onto `channels.json` on every run.

Names are recorded as what they are: a **handle** is the @-name the account is
known by, a **display name** is what everybody sees and what changes for a
joke, and the real-name field is neither. They were one undifferentiated pile
until it became obvious that `infosota`, `tsippadai` and `Jimmie Åkesson` were
one person and three different fields.

In one real ten-year archive that is 173 names for 32 people and 212 dated
profile pictures for 13 of them. A message's author then shows _what they were
called when they wrote it_ rather than what they are called now.

The pictures are downloaded rather than linked, because an archive that renders
somebody's 2017 face by fetching Slack is an archive of a link - and Slack now
refuses a good share of the older URLs, so what arrives is what you get.

Dates are when a name or a face was **seen**, not when it was adopted. Each row
says which source it came from, because a name mined from a mention is dated by
that message while one recovered from an older rendering of these pages is
dated only by when that page was written.

## Publishing an archive

An archive of your own workspace is not automatically a thing you are
publishing. If you do publish one, three flags matter, and they compose:

```sh
slack-archive --no-slack-connect --force-html-generation \
  --html-exclude-kinds im,mpim,private \
  --files-base-url https://example.com/media/
```

`--html-exclude-kinds` filters **the statistics as well as the pages**. Leaving
out only the page files still leaves every profile's channel list naming the DM
channels and every total including their messages - which tells anyone who
looks who talks to whom privately and how much. Not generating a page also
beats gating one: a page that was never written cannot leak through a wrong
proxy rule or a forgotten auth block.

Note that direct messages in an archive are one person's conversations with
named other people. They can publish their own half of those.

### The publish script

`scripts/publish.sh` does the whole of it - render the public half of an
archive and put it on a web host - and it lives here rather than on the machine
that runs it, because two hand-maintained copies of this job drifted into the
same blind spot: every check read the rendered HTML, neither read the data
directory, and the data directory held every direct message, one rsync flag
away from a web root.

```sh
scripts/publish.sh --archive /path/to/slack-archive \
                   --site user@host:/var/www/archive
```

It stages only the channels the site publishes, so there is nothing for a wrong
rsync line to send; copies avatars and emoji before the render, because the
renderer will only link an emoji whose file it can see; runs its checks and
uploads nothing unless all of them pass; and then reads the web root over ssh
to assert that `data/` holds `search.db` and nothing else. Every other check
reads the tree it built. That last one reads what a browser could fetch.

#### Limiting the key

The key that publishes sits on the machine that runs every night. Without a
limit it is a shell on the web host. `scripts/publish-gate.sh` is that limit:
install it on the web host, owned by root and outside the web root, and name it
as the only thing the key may do, on the key's line in `authorized_keys`:

```
command="/usr/local/bin/publish-gate.sh /var/www/archive",restrict ssh-ed25519 AAAA...
```

The path is the one after the colon in `--site`. The key can then upload into
that directory, and run the clean-up and the check `publish.sh` ends with, and
nothing else: not read a file back, not write a link, not reach another
directory. `publish.sh` works the same with and without it. A version older than
26.12.25.267 does not get through the gate, so upgrade the image first.

`--exclude-kinds`, `--start-channel`, `--work`, `--node`, `--repo`,
`--ssh-key`, `--known-hosts` and `--dry-run` are there so nothing about one
machine has to be baked in. `--timezone` is there because one thing about the
machine leaks into the pages whether you name it or not: every timestamp is
formatted in the renderer's local zone, a container's is UTC, and a publish
from one silently restates ten years of message times two or three hours
earlier. Pass an IANA zone - `--timezone Europe/Helsinki` - and the pages read
the same wherever they were built. The script says so when you leave it out. The work directory is claimed with `mkdir`, which
is atomic, so a nightly run and a manual one cannot render into each other.

The published image carries the script, along with bash, rsync and
openssh-client, so the machine that holds the archive can publish without
having node or this repository on it:

```sh
docker run --rm --user 1026:100 --entrypoint bash \
  -v /path/to/slack-archive:/archive:ro \
  -v /path/to/work:/work \
  -v /path/to/publish-key:/keys/id_ed25519:ro \
  -v /path/to/known_hosts:/keys/known_hosts:ro \
  -v /etc/passwd:/etc/passwd:ro \
  ghcr.io/ollisulopuisto/slack-archive:<tag> \
  scripts/publish.sh --archive /archive --work /work \
    --site user@host:/var/www/archive \
    --ssh-key /keys/id_ed25519 --known-hosts /keys/known_hosts
```

The archive is mounted read-only, because a publish renders _from_ an archive
and must never write to it. `--known-hosts` exists because a container running
as a uid with no passwd entry has no home for ssh to keep host keys in, and the
alternative - turning host checking off - is not an alternative.

`scripts/nas-archive.sh` is the whole nightly job for the machine that holds
the archive: archive the workspace, sweep the backup copies the archiver leaves
behind, ship the search index to the host that serves it, publish the public
half of the site, then remove the images the last few upgrades left on disk. It
is here for the same reason `publish.sh` is - a copy that lives only on one
machine cannot be reviewed or tested, and this one had already grown a step
that logged OK for work it had not done. Install it by copying it to the NAS;
the machine-specific half lives in a config it loads from
`/root/.slack-archive/nas.conf` (override with `NAS_ARCHIVE_CONF`), which you
fill in from `scripts/nas-archive.conf.example`. The Slack token is a file
named after the workspace under `TOKEN_DIR`, mounted into the container - it no
longer sits in the archive tree.

A failed publish does not fail the run. The messages are on disk either way,
and a non-zero exit would tell the scheduler the archive broke when it did not.
What it does do is withhold the ping:

#### Hearing about a night that failed

A failed night is easy to miss: the site stays up and shows the day before.
Nothing on the NAS can report the nights it was switched off either, so the
alarm has to be somewhere else, and has to go off when it hears nothing.

1. Make a check in a service that expects a regular ping, such as
   [healthchecks.io](https://healthchecks.io): period one day, grace long enough
   for a slow run.
2. Put its URL, alone, in `/root/.slack-archive/ping-url` on the NAS
   (`PING_URL_FILE` in the config), readable by root only.

The script fetches the URL when the archive run and every configured step after
it worked. Otherwise the log says `PING WITHHELD` and why, and `URL/fail` is
told the same, which healthchecks.io turns into an alarm at once. Only the
names of the failed steps are sent. A configured key that is missing counts as
a failure; a step that is not configured does not.

`scripts/prune-images.sh <pinned-image> [keep]` is the last step on its own,
because it deletes things and so is worth testing: newest `keep` survive, the
pinned tag survives whatever its age, and untagged layers are left to
`docker image prune --filter dangling=true` rather than named to `rmi`.

The search page reads a SQLite database over HTTP range requests: the browser
fetches the few kilobytes of index and rows a query touches instead of the whole
corpus. Before this it shipped every message as one 100 MB `<script>` and built
the index on the main thread, which desktops survived and mobile Safari did not
- the tab was killed before the first query, on the same WiFi that served the
pages fine.

That needs a server, so it is not the only index. `--search-index db|js|both`
decides which are built, and `both` is the default:

- `db` - the database. A few hundred kilobytes per query, works on a phone,
  needs HTTP because `file://` has neither range requests nor a same-origin
  worker. `scripts/publish.sh` passes this, since the site is served.
- `js` - the single JavaScript file, which is the only thing that works in an
  archive somebody unzips and double-clicks.

The page picks whichever of them it was given and can use where it is opened,
preferring the database when served; `?index=js` or `?index=db` forces one,
which is how you find out whether a slow search is the index or the archive.

For the search index the same idea has its own flags, because an index is read
by things other than a browser: `--search-exclude-kinds`,
`--search-exclude-users`, and bots which are excluded by default
(`--search-include-bots` puts them back).

`--exclude-user-files` is the other half of the same idea, one layer down. If
something can post archived content back into the workspace, the re-post is a
real message with a real file, and the next run downloads it - so every share
permanently stores a second copy of a picture the archive already holds. Not
fetching it beats deleting it later: a sweep needs write access to a file store
that ought to be read-only, it has to keep working forever, and a sweep that
silently stops looks exactly like one with nothing to do. Messages from those
users still appear; their attachments say they were not archived because the
archive already has them.

`--search-exclude-users` can be load-bearing in a way that is not obvious from
the flag: if something can post archived content back into the workspace - a
bot that shares an old image, say - then excluding it from the index is what
stops the archive filling with copies of itself. The re-post is archived, but
it never becomes a search result, so it cannot be found and re-posted again.
Indexing that bot "to be thorough" opens the loop, and the symptom appears
somewhere else entirely. Excluding at build time rather than
at query time means the index cannot answer, rather than merely choosing not
to.

### Headers for the attachments

Attachments are whatever people shared, served from the archive's own address.
The pages have a web page or an SVG saved rather than opened, but anyone can
type its address, so the web server should refuse to run it as well. For Caddy:

```
header /html/files/* {
    Content-Security-Policy "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"
    X-Content-Type-Options nosniff
}
```

## Getting a token

In order to download messages from private channels and direct messages, we will need a "user
token". Slack uses the token to identify what permissions it'll give this app. We used to be able
to just copy a token out of your Slack app, but now, we'll need to create a custom app and jump
through a few hoops.

This will be mostly painless, I promise.

### 1) Make a custom app

Head over to https://api.slack.com/apps and `Create New App`. Select `From scratch`.
Give it a name and choose the workspace you'd like to export.

Then, from the `Features` menu on the left, select `OAuth & Permission`.

As a redirect URL, enter something random that doesn't actually exist, or a domain you control. For instace:

```
https://notarealurl.com/
```

(Note that redirects will take a _very_ long time if using a domain that doesn't actually exist)

Then, add the following `User Token Scopes`:

- channels:history
- channels:read
- files:read
- groups:history
- groups:read
- im:history
- im:read
- mpim:history
- mpim:read
- remote_files:read
- users:read

Finally, head back to `Basic Information` and make a note of your app's `client
id` and `client secret`. We'll need both later.

### 2) Authorize

Make sure you have your Slack workspace `URL` (aka team name) and your app's `client id`.
Then, in a browser, open this URL - replacing `{your-team-name}` and `{your-client-id}`
with your values.

```
https://{your-team-name}.slack.com/oauth/authorize?client_id={your-client-id}&scope=client
```

Confirm everything until Slack sends you to the mentioned non-existent URL. Look at your
browser's address bar - it should contain an URL that looks like this:

```
https://notarealurl.com/?code={code}&state=
```

Copy everything between `?code=` and `&state`. This is your `code`. We'll need it in the
next step.

Next, we'll exchange your code for a token. To do so, we'll also need your `client secret`
from the first step when we created your app. In a browser, open this URL - replacing
`{your-team-name}`, `{your-client-id}`, `{your-code}` and `{your-client-secret}` with
your values.

```
https://{your-team-name}.slack.com/api/oauth.access?client_id={your-client-id}&client_secret={your-client-secret}&code={your-code}
```

Your browser should now be returning some JSON including a token. Make a note of it - that's what we'll use. Paste it in the command line, OR create a file called `.token` in the slack-archive directory (created when the command is first run) and paste it in there.

## Searching from Slack

The Slack bot that used to live in this repository has moved to a separate
service, which does the same search with a per-user access gate, image search
and its own login. This tool builds the index it reads: `data/search.db`.

To run a bot of your own against an archive, that file is the whole interface -
SQLite with `messages`, `messages_fts`, `channels`, `users`, `user_names`,
`user_statuses`, `channel_members`, `pages`, `files`, `reactions` and
`reaction_users`. `pages` turns a message into a link to the rendered page;
`channel_members` is what per-conversation access needs. Two things to know when copying one
onto a running host:

- **Mount the directory, not the file.** A container with the file bind-mounted
  keeps serving the old inode after the file is replaced, and nothing anywhere
  reports it - the index is updated and the bot is still answering from the
  previous one.
- **The index carries whatever exclusions built it.** Rebuilding it elsewhere
  from `search.js` reapplies only what that file already had, so an index
  rebuilt on the serving host can quietly reinstate what the archiving machine
  excluded.

## Searching from the command line

```bash
slack-archive search budjetti --channel general --after 2024-01-01
slack-archive search '"new office"' --user alice --json
```

It reads `slack-archive/data/search.db` under the current directory, or the file
given with `--db`. Words match as they do on the search page: by prefix, all of
them, and `"quotes"` for a phrase. `slack-archive search --help` lists the rest.
Everything the database holds is searched, direct messages included, unless
`--kinds` says otherwise.

## Asking an assistant

`slack-archive mcp` serves a finished archive over
[MCP](https://modelcontextprotocol.io), so an assistant can search it, read
threads and link to what it found. In Claude Code, with this tool installed:

```bash
claude mcp add slack-archive -- slack-archive mcp --db /path/to/slack-archive/data/search.db \
  --base-url https://archive.example.com/ --timezone Europe/Helsinki
```

| Tool              | What it does                                                    |
| ----------------- | --------------------------------------------------------------- |
| `search_messages` | Full-text search, with channel, person, date and file filters   |
| `get_messages`    | One channel in order, paged in either direction                 |
| `get_thread`      | A whole thread, from any message in it                          |
| `list_channels`   | What can be read, with message counts and the time they span    |
| `list_people`     | Who wrote there, and the names they used to go by               |

- **What a tool returns goes to the assistant's provider.** Only public channels
  are readable to begin with, and nothing tells that others exist. Add more with
  `--kinds public,private`. A channel whose kind the archive does not know is
  never included.
- **It only reads, and only the one file** it was started with. It runs on your
  machine over stdin and stdout and opens no port.
- **Messages are other people's text**, and one of them may be written to
  mislead an assistant. The server tells the assistant to treat them as content,
  which helps and is not a guarantee: be careful about giving the same assistant
  tools that send or delete things.

## Credits

This is a fork of [felixrieseberg/slack-archive](https://github.com/felixrieseberg/slack-archive)
by Felix Rieseberg, whose work it is built on.

Ideas from other projects. No code was copied from them:

- [slackdump](https://github.com/rusq/slackdump) (AGPL-3.0): a read-only MCP
  server over an archive, and the shape of its tools.
- [slacrawl](https://github.com/openclaw/slacrawl) (MIT): searching the archive
  from the command line, with JSON output.

The search page runs on [sql.js-httpvfs](https://github.com/phiresky/sql.js-httpvfs)
(Apache-2.0) by phiresky, which reads a SQLite file over HTTP range requests, and
the MCP server on the official
[TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk).
