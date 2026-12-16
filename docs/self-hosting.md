# Self-hosting

The stack ships as two images — `openkb-drupal` (Drupal on FrankenPHP, with drush; the `cron` service runs the same image with supercronic, `drush cron` every five minutes) and `openkb-frontend` (the built Nuxt server with the embedded collaboration server) — next to the official `mariadb:11.4`, `opensearchproject/opensearch:3` and `valkey/valkey:9` images. `docker-compose.yml` is that stack; every setting is an environment variable, listed in [`.env.example`](../.env.example). The `drupal` and `cron` containers get every variable of `.env` (`env_file`), so a provider key or other secret added there reaches Drupal without a compose entry; the `environment:` entries in `docker-compose.yml` set defaults and derived values on top. That includes the compose-only variables (`OPENKB_TAG`, ports, `MARIADB_ROOT_PASSWORD`): keep `.env` to what the stack's containers may see.

Both images are published to GHCR per release. `.env.example` sets `OPENKB_TAG=latest`, the newest release; [`release.md`](release.md) covers the other tags and pinning a version.

## Evaluating on a laptop

Everything below describes a real host. To just look at OpenKB, run the evaluation stack instead and skip the rest of this page: one file, no hostnames, no secrets, described in [`quickstart/README.md`](../quickstart/README.md).

## Prerequisites

- Docker with the compose plugin, 2.24 or newer (`docker compose version`).
- Two DNS names under one parent domain, both pointing at the host: one for the frontend (`kb.example.com`), one for Drupal (`admin.kb.example.com`). Drupal under a path of the frontend host is not supported.
- `vm.max_map_count=262144` on the host, for OpenSearch: `sysctl -w vm.max_map_count=262144`, and the same line in `/etc/sysctl.conf` to keep it. Keep memory mapping on for a real index; `OPENSEARCH_ALLOW_MMAP=false` drops the requirement at the cost of read performance, which is a trade for evaluation, not for production.
- A reverse proxy that terminates TLS; Caddy and Traefik examples below.

## Bring-up

```sh
cp .env.example .env              # the two URLs, the cookie domain, the secrets
docker compose pull && docker compose up -d
```

To run images built from this checkout instead, set `OPENKB_TAG=dev` and run `docker compose build` before `up`.

The `drupal` container installs the site on its first boot: the install state the image carries, the collaboration server's OAuth client from `OKB_COLLAB_CLIENT_ID` / `OKB_COLLAB_CLIENT_SECRET`, and the `admin` password from `ADMIN_PASSWORD` — or a generated one, printed to the container log. Both services answer with a "setting up" page (`503`, `Retry-After`) until the install is through, and `docker compose logs -f drupal` carries it. A restart of an installed site reinstalls nothing; a restart after a failed install installs again. A database that holds tables but no finished OpenKB install is left alone: the setup page stays up and the log names the ways out, each followed by a restart of the `drupal` service: `openkb-update` for a working site that lacks the marker, `openkb-install`, which destroys what the database holds, or an empty database.

`docker compose exec drupal openkb-install` is the manual re-install; it destroys the site it finds.

An `openkb-install` that fails while Drupal installs leaves the setup page up. After any failed install, a restart of the `drupal` service installs again; in a development checkout, rerun `phapp install`.

## Updating

```sh
docker compose pull && docker compose up -d
```

With `OPENKB_TAG=latest` this brings the newest release; a pinned version stays where it is until `OPENKB_TAG` names another.

Site managers and administrators see whether an update is waiting: under Reports › OpenKB updates in the Drupal backend (the installed build, e.g. `1.2.3-r2`, the newest build, the running MariaDB, OpenSearch and Valkey versions, and what to do), and as a banner in the app when a security fix is missing. The site reads the release feed on GitHub once a day; a site that cannot reach it says so on the report and shows no banner. A security fix in MariaDB, OpenSearch or Valkey comes as new pins in the release's `docker-compose.yml`: take that file, then `docker compose pull && docker compose up -d`. The banner goes away within five minutes of the fixed images running.

MariaDB, OpenSearch and Valkey run at the versions `docker-compose.yml` names, which each release updates. `OPENKB_MARIADB_IMAGE`, `OPENKB_OPENSEARCH_IMAGE` and `OPENKB_VALKEY_IMAGE` run another image, e.g. a newer patch release before OpenKB ships it. A release can add a service, as with `valkey`: take the release's `docker-compose.yml` before `docker compose pull && docker compose up -d`; the new images do not run without it.

A newer OpenSearch upgrades the index in `opensearch-data` in place, and an older OpenSearch refuses to start on it, which keeps the whole site down. To go back to an older release, delete that volume and rebuild the index (see [Volumes and backup](#volumes-and-backup)); rebuilding calls the embeddings provider again.

Every new `openkb-drupal` image holds the site until an administrator has run `update.php` once, also when it brings no database updates: `update.php` ends with a full cache rebuild, and the site serves again once it ran through. The site compares the image's build (`OPENKB_BUILD`) with the one `update.php` last ran on; a site with no build recorded yet holds once. While held: maintenance mode with a message naming `update.php`, cron paused, and the "setting up" page on the frontend. The Drupal host keeps serving the routes maintenance mode leaves open — `/` and `/user/login` answer 200, and `/update.php` answers an account that may run it — which is what the two steps below use. Updates are never run unattended — back up first (below), then:

1. sign in at `https://admin.kb.example.com/user/login` as an account with *Administer software updates*,
2. open `https://admin.kb.example.com/update.php` and run what it lists, or confirm "No pending updates".

From a shell instead, `docker compose exec drupal drush updatedb` runs the same updates; back up first either way.

Both ways end in a cache rebuild, and that is what lifts the hold once nothing is pending. A failed run leaves the hold standing; a plain `drush cache:rebuild` does not lift it.

If your site imports its own `config/sync` after `updatedb`, export the config again right after `updatedb` and before the import: updates add config (such as the prompt safety guardrail sets, `docs/ai-chat.md`) that an older export would delete.

The `drupal` service executes two PHP files: the front controller `web/index.php`, and `web/update.php` with its path info (`/update.php/selection`, …), which runs the updates on core's update kernel. Existing files other than `*.php` files are served as they are, except dot files, Drupal's protected file types (`.yml`, `.twig`, `composer.json`, …) and the code's `.txt` and `.md` files (`/robots.txt`, `/.well-known/` and `/files/` excepted), which answer 403. Every other request goes to the front controller, and Drupal answers it — any other `*.php` path (`install.php`, `core/rebuild.php`, `core/authorize.php` among them) and directory requests included, so no other script runs. Install runs with drush in the container.

Both services listen on plain HTTP, bound to `127.0.0.1`: `drupal` on `DRUPAL_HTTP_PORT` (8080), `frontend` on `FRONTEND_HTTP_PORT` (3000). `DRUPAL_LISTEN_IP` / `FRONTEND_LISTEN_IP` open them to other hosts; then narrow `REVERSE_PROXY_ADDRESSES` to the proxy's address, or any host that reaches the port sets the client IP and the scheme Drupal sees. Keep the frontend's address in it too: the frontend relays agent registrations with the client IP, and Drupal limits them per client IP — without it, all clients share one limit. Open the frontend port to the proxy only: the frontend passes on the `X-Forwarded-For` it receives, so a client reaching it directly sets the address Drupal's login and registration floods key on.

Drupal calls the frontend server-to-server: the comark routes that index and convert page bodies, and the session tools' `/mcp`. `DRUPAL_FRONTEND_BASE_URL_INTERNAL` names the URL for those calls; `docker-compose.yml` sets it to `http://openkb-frontend:3000`, an alias only the stack's own network carries, so a proxy network shared with other stacks cannot route the calls to another stack's frontend. A CDN or WAF in front of the public name (Cloudflare's Bot Fight Mode, for one) then never sees them. Set it empty to send them to `DRUPAL_FRONTEND_BASE_URL`. Links people open — invite links, mails — always use the public URL.

## Outgoing mail

Drupal sends account mails — invites, a new account's login link, password resets — as HTML mails with a plain-text part ([email.md](email.md)). The image has no mail server, so nothing leaves the site until `MAILER_DSN` names a transport:

```sh
MAILER_DSN=smtp://user:pass@smtp.example.com:587   # URL-encode the user and password
MAIL_FROM=kb@example.com                           # the sender address
```

`MAILER_DSN` becomes the default transport of the site's mailer, symfony_mailer_lite; STARTTLS is used where the server offers it. Use `smtp` or `smtps`: the other [built-in transports](https://symfony.com/doc/current/mailer.html#using-built-in-transports), `sendmail` and `native`, need a local mail server the image lacks. A DSN without scheme or host is ignored, and mail stays off.

Set `MAIL_FROM` to an address the relay may send as. Unset, the sender is the installed site mail, `admin@example.com`, which relays reject.

Check it with a password reset from `https://admin.kb.example.com/user/password`; `/admin/reports/dblog` names the error when a mail fails.

Many hosts block outgoing SMTP on ports 25, 465 and 587 — netcup's default firewall policy does. Relays also listen on 2525, which passes such a firewall unchanged, e.g. Brevo:

```sh
MAILER_DSN=smtp://LOGIN%40smtp-brevo.com:SMTP_KEY@smtp-relay.brevo.com:2525
```

Brevo's SMTP login carries an `@`; it is written `%40` in the DSN.

## Languages

The site's languages are Drupal's language list (`/admin/config/regional/language`): which languages the UI offers, in which order, and the default language. Site managers keep it (`configure site languages`); language detection and content language settings stay with administrators.

- The UI language is the person's choice in the account menu, else the browser language, else the default language — among the languages the site offers that the frontend ships (English, German). The frontend keeps it in the `okb_locale` cookie on `SESSION_COOKIE_DOMAIN`, and Drupal answers in it: its forms, messages and mails.
- A mail goes out in the UI language of the person whose action sends it; a mail sent from cron in the default language. An account records the language its person last used; an account made by an invite starts with the inviter's.
- A new site offers English and German. Adding a language imports Drupal's translations for it from localize.drupal.org, so the site needs to reach it. openKB's own texts for German, its mail templates included, come with the install and with every `openkb-update`.

Make German the default language, e.g. at install:

```sh
docker compose exec drupal drush config:set system.site default_langcode de -y
```

A site that has no German yet adds it first: `drush language:add de`.

## The reverse proxy

Whatever proxy sits in front has to:

- forward each hostname to its port, and set `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` — Drupal trusts these three, and no other forwarded header, from the addresses in `REVERSE_PROXY_ADDRESSES`;
- keep the `X-Forwarded-For` the frontend container sends and append to it, rather than replace it: the frontend relays the sign-in and password-reset forms to Drupal through the proxy, passing on the `X-Forwarded-For` it received, and Drupal's login flood keys on the client address that header carries. Drupal locks a client address after 50 failed attempts per hour, and an account after 5 failed attempts from the same address per 6 hours. A proxy that replaces the header puts every sign-in behind one address — 50 failed attempts from anyone lock the sign-in for everyone for an hour, and 5 on one account lock that account for everyone for 6 hours. Caddy and Traefik replace it unless the frontend's address is a trusted proxy (below); nginx's `$proxy_add_x_forwarded_for` appends;
- trust only the addresses the frontend and the proxy really use: a client on a trusted address can set its own `X-Forwarded-For` and rotate past the flood. The private ranges below suit a host whose only private-address clients are its containers; where clients reach the proxy from private addresses (intranet, VPN), narrow `REVERSE_PROXY_ADDRESSES` and `trusted_proxies` / `trustedIPs` to the docker network;
- upgrade WebSocket connections on `/collaboration` of the frontend host;
- allow at least 300 s idle on the frontend host: the collaboration server pings every 60 s;
- not cache the frontend's HTML, or cache it with `Vary: Cookie, Accept-Language`: the UI language of a page follows the `okb_locale` cookie and the browser language, and the frontend sends no `Vary` header.

Both services call each other under their public URLs, so the two names must also resolve from inside the containers — true for public DNS, and the Caddy overlay adds the in-network aliases itself.

**Caddy** (a complete configuration; Caddy sets the forwarded headers and passes WebSockets through by itself; `trusted_proxies` makes it keep the frontend's `X-Forwarded-For`):

```caddyfile
{
	servers {
		trusted_proxies static private_ranges
	}
}

kb.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}

admin.kb.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

`encode` compresses the frontend's HTML and API answers on the fly; its static assets come precompressed (br/gz) from Nitro and pass through. Drupal compresses its own responses.

**Traefik** (labels on a `docker-compose.override.yml`; `websecure` and `le` are your entrypoint and resolver):

```yaml
services:
  frontend:
    labels:
      - traefik.enable=true
      - traefik.http.routers.okb-frontend.rule=Host(`kb.example.com`)
      - traefik.http.routers.okb-frontend.entrypoints=websecure
      - traefik.http.routers.okb-frontend.tls.certresolver=le
      - traefik.http.services.okb-frontend.loadbalancer.server.port=3000
  drupal:
    labels:
      - traefik.enable=true
      - traefik.http.routers.okb-drupal.rule=Host(`admin.kb.example.com`)
      - traefik.http.routers.okb-drupal.entrypoints=websecure
      - traefik.http.routers.okb-drupal.tls.certresolver=le
      - traefik.http.services.okb-drupal.loadbalancer.server.port=8080
```

Traefik upgrades WebSockets on its own; raise `--entrypoints.websecure.transport.respondingTimeouts.idleTimeout` to `300s`. To keep the frontend's `X-Forwarded-For`, trust the docker networks on the entrypoint: `--entrypoints.websecure.forwardedHeaders.trustedIPs=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`.

**nginx** (one `server` block per hostname; shown for the frontend, Drupal is the same without the `/collaboration` location and with port 8080):

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
location /collaboration {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 300s;
}
```

**Cloudflare Tunnel** (`config.yml` of `cloudflared`; WebSockets pass through, the idle timeout is Cloudflare's 100 s, above the 60 s ping):

```yaml
ingress:
  - hostname: kb.example.com
    service: http://localhost:3000
  - hostname: admin.kb.example.com
    service: http://localhost:8080
  - service: http_status:404
```

## Volumes and backup

| Volume | Holds |
|---|---|
| `mariadb-data` | the database |
| `drupal-files` | `/app/files`: public and private files, the config sync directory, the OAuth keys, the `.openkb-installed`, `.openkb-installing` and `.openkb-holding` markers |
| `collab-store` | the collaboration server's snapshot store: edits not yet saved to Drupal |
| `opensearch-data` | the search index — rebuildable: `drush search-api:reset-tracker kb_chunks && drush search-api:index kb_chunks` |

`valkey` has no volume: it holds caches only, and a restart starts it empty.

Back up the database, `drupal-files` and `collab-store` together, and restore them together: the snapshot store is coupled to the database. `docker compose down && docker compose up -d` keeps all four; `docker compose down -v` deletes them.

A backup, from the checkout that holds the stack's `.env`. The frontend is stopped while its store is copied, so no edit lands in between:

```sh
mkdir -p backup
docker compose stop frontend
docker compose exec -T mariadb sh -c 'mariadb-dump --single-transaction -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' > backup/db.sql
docker compose exec -T drupal tar cz -C /app/files . > backup/drupal-files.tgz
docker compose run --rm --no-deps -T --entrypoint tar frontend cz -C /app/frontend/var . > backup/collab-store.tgz
docker compose start frontend
```

Restore is the reverse, into a stack whose `frontend` is stopped: the dump through `mariadb` (`mariadb -u root -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" < db.sql`), each archive with `tar xz` into the same directory of the same service. Then `docker compose start frontend` and `docker compose exec drupal drush cr`.

## Files

Page files (attachments and images) live in the `drupal-files` volume, under `/app/files/private`: `attachments/<year>-<month>/` and `images/<year>-<month>/`. The volume grows with every upload and every replaced file a revision still holds; back it up with the rest ([Volumes and backup](#volumes-and-backup)). Per-file limits and cleanup are in [attachments.md](attachments.md).

### Trusted hosts

Images on a page load only from the frontend, Drupal and the hosts listed as **Trusted Domains** (`ai.settings:allowed_hosts`, one per line, `*.example.com` for every subdomain). The field is at `/admin/config/ai/settings` › Advanced Settings › Generated Content External Link Security › Trusted Domains. The radio below it says how chat answers and search summaries show links to other hosts; OpenKB's frontend applies it. drupal/ai's own filter stays off for OpenKB's assistants (their `bypass_hostname_filter` setting), so a page or comment the chat writes keeps its links as written.

- An image from any other host shows as a link to it, and the frontend's `img-src` CSP allows the same hosts.
- Links to other hosts are marked external.
- Chat answers and search summaries load no image from an absolute URL, trusted host or not: an injected answer could put data into the URL. Their links to other hosts follow the radio:
  - **Replace Links & Delete Images**, the default: the link's words and its URL, as text.
  - **Delete Images & Links**: the link's words only.
  - **Full Trust Mode**, set in `settings.php` with `$settings['ai_output']['full_trust_mode'] = TRUE;`: they render as page content does, links marked external and images from trusted hosts loading. Clear the cache after changing it.
- Page files or user pictures served from another host (a CDN as the file base URL) need that host on the list.
- List only hosts the site controls. A shared, multi-tenant domain (`*.cloudfront.net`, `*.s3.amazonaws.com`, `*.github.io`) trusts every tenant on it.

### Upload quota

`openkb_files.settings:upload_quota` caps the bytes of files the site stores, all accounts together. The default is `5 GB`; unset or empty (`null`, `''`) is unlimited.

A site that already stores more than the quota refuses every upload, also right after the update that sets the default. Check the files volume before updating and raise the quota where needed.

```sh
docker compose exec drupal drush cset -y openkb_files.settings upload_quota "20 GB"
docker compose exec drupal drush cset -y openkb_files.settings upload_quota ''   # unlimited
```

- Every file in `file_managed` counts, temporary uploads included. Administrators are not exempt.
- It holds for every upload: the editor's (upload, paste, drag and drop) and an agent's `tool_api__upload_attachment`.
- A refused upload is a 422 with "This file would exceed the upload quota of 5 GB (4.98 GB used)." in the editor; the tool answers `"<name>" was refused: …` with the same text.
- What frees space: a temporary upload no page took, once cron deletes it (`system.file:temporary_maximum_age`, 6 hours by default); a file no revision holds any more, which turns temporary and is deleted the same way. A file an old revision still holds keeps counting.
- Uploads running at the same time are each checked against the usage before them, so together they can overshoot the quota.
- `0` refuses every upload with content. A value that is no number of bytes (`unlimited`, `MB`) refuses every upload with "The upload quota is misconfigured." and logs an error on the `openkb_files` channel.

### Virus scanning

Every upload passes core's file validation (`FileValidationEvent`), and the contrib [clamav](https://www.drupal.org/project/clamav) module scans there. OpenKB ships no scanner: to scan uploads, run a `clamd` container next to the stack, `composer require drupal/clamav`, enable `clamav` and point it at `clamd` (daemon mode, TCP, host and port) at `/admin/config/media/clamav`.

## Attachment text

The text of page attachments is searchable and readable by agents ([attachments.md](attachments.md#search-and-agents)). Drupal reads it in PHP, with [Document Loader](https://www.drupal.org/project/document_loader) and [AI File to Text](https://www.drupal.org/project/ai_file_to_text) as its loader: PDF, Word, Excel, OpenDocument, CSV, text, Markdown and HTML files.

- Limits, in `openkb_search.settings`: `attachment.max_bytes` (50 MB, larger files are not read; the upload limit of `field_kb_attachments`, so every uploaded file is read. A site raising the upload limit raises this one with it), `attachment.max_chars` (100,000 characters kept per file) and `attachment.max_chunks` (20 chunks indexed per file).
- Word and Excel files that declare more than 64 MB unpacked are not read (`$settings['ai_file_to_text_max_archive_uncompressed']` in `web/sites/all/base.settings.php`). This limits their inflation; parsing can still need several times the unpacked size, and a file that ends PHP falls back to the retry rule below.
- PDFs: the `openkb-drupal` image carries poppler, and AI File to Text reads with its `pdftotext`. Measured on text-heavy PDFs, the read alone: 20 MB takes 41 MB of PHP memory and 11 s, 50 MB 96 MB and 29 s, 100 MB 187 MB and 66 s; the `pdftotext` process stays under 40 MB. Memory grows with the text, not the file: a compressed PDF holds more text per MB. Pages index on save and on cron, so 50 MB fits the image's `memory_limit = 256M` and `max_execution_time = 90`; 100 MB does not leave room for Drupal.
- Files are read per file after the save answers; when several large files on one page outrun `max_execution_time`, the rest are read on the next cron run, and the page is found by them from then on.
- A file whose read ends the PHP process (memory, time) is tried twice, then kept as having no text; it is read again once it changes.
- PowerPoint is not read by the default loader. A host that runs an [Apache Tika](https://tika.apache.org/) server can read it, and every other type, with [Document Loader Tika](https://www.drupal.org/project/document_loader_tika): `composer require drupal/document_loader_tika`, enable it, point it at the server and select it as the default loader for the document types at `/admin/config/media/document-loader`. OpenKB ships no Tika service; it does not fit the 4 GB host. Document Loader Tika is not covered by the drupal.org security advisory policy.

## Resources and logs

Host sizing and image sizes are in the [README](../README.md#requirements): 4 GB of RAM free for the stack. `OPENSEARCH_JAVA_OPTS` sets the OpenSearch heap; the default, 512 MB, fits in it.

### Valkey

Drupal's cache bins and cache tag checksums live in the `valkey` service, through the [redis](https://www.drupal.org/project/redis) module's backend; MariaDB holds no cache but Drupal's container cache.

- Capped at 128 MB (`maxmemory`); a site uses a few tens of MB. When full, it evicts the least recently used cache items (`volatile-lru`) and keeps the cache tag counters.
- No persistence: a restart starts with empty caches, which refill on the next requests.
- Keys carry the site's database name as prefix, so several sites can share one instance.
- Memory use and eviction policy, keys per cache bin, the most invalidated cache tags: `/admin/reports/redis`.
- No fallback: while `valkey` is down, Drupal answers every request with an error, and the frontend with it; drush and cron fail too. Once it is back, the site recovers on its own; nothing to run. `drupal` and `cron` start only once `valkey` is healthy.

All services log to stdout: `docker compose logs -f drupal` (Caddy's access and error log as JSON lines, PHP errors among them), `frontend`, `cron` (supercronic's start and result line per run, plus whatever drush printed), `mariadb`, `opensearch`, `valkey`. Drupal's own log is at `/admin/reports/dblog`.

The cron job reads `/app/files/.openkb-installed`, which `openkb-install` and `openkb-update` write. Without the marker it exits quietly, so the service can run before the site exists. With it, a site that does not bootstrap fails the run and supercronic logs it — a broken site is visible in `docker compose logs cron` rather than passing as a successful tick.

## Hosting the collaboration server

The Hocuspocus server is embedded in the Nitro process. Constraints for any hosted / containerized deploy:

- **Exactly 1 replica of `frontend`.** Y.Doc state is held in-process — a second replica split-brains every open document. Never scale the frontend horizontally, never enable Nitro's `node-cluster` preset (WS is unsupported there, nitro#2171), and don't set a Nitro `baseURL` on node-server (breaks WS upgrades, nitro#2347).
- **Persistent volume for the SQLite snapshot.** `frontend/var/` (or wherever `HOCUSPOCUS_SQLITE` points) is the only crash-safe copy of uncommitted edits and must live on a persistent volume — the `collab-store` volume in `docker-compose.yml`.
- **`OKB_COLLAB_CLIENT_ID` / `OKB_COLLAB_CLIENT_SECRET` on both `frontend` and `drupal`.** The collaboration server's own OAuth client: `frontend` presents it at `/oauth/token` and carries the Bearer token on every checkpoint, seed, conversation statement and client registration it relays, and on its read of the MCP tool manifest; the PHP side provisions the consumer from the same pair (`scripts/setup-collab-oauth.sh`). They have no committed default — set them in `.env` — and without them the server has no identity: checkpoints report `no-credentials`, registration answers `temporarily_unavailable`, and the frontend's `/mcp` fails. Holding them means being able to write as the collaboration server, so treat them as secrets. Drupal's calls to the frontend's internal comark routes (`/api/comark/render`, `/api/comark/indexable`) carry a key derived from the secret: without the same secret on both, the frontend answers 401 (503 when it has none), pages wait unindexed and the body conversion stops.
- **Proxy idle timeouts above 60s.** Hocuspocus pings every 60s, which is borderline against a proxy that cuts idle connections at 60s — allow well above that, e.g. 300s, on the frontend host. If a CDN sits in front, check its idle timeout too (typically 90s) or bypass it for `/collaboration`.
- **Liveness probe**: `GET /api/collab/health` returns `{status, documents, connections, uptime}` from the embedded server — unauthenticated, aggregate counts only. It is the `openkb-frontend` image's healthcheck; reuse it for any hosted probe.
- **Shutdown flush**: pending debounced document stores are flushed to SQLite before the process dies. Production (`node .output/server/index.mjs`) gets this via nitro's graceful shutdown → `close` hook; dev containers wrap the server in `frontend/scripts/dev-server.sh` (see `docker-compose.development.yml`), because `nuxt dev` runs nitro in a worker thread that never sees SIGTERM.
