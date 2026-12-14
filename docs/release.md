# Releases

A release is the `1.x` branch tagged `vX.Y.Z`. The Drupal module it installs
is released on [drupal.org/project/openkb](https://www.drupal.org/project/openkb)
as `X.Y.Z` — Drupal spells a pre-release without the `v` and without a dot
before the counter, so `v1.2.3-alpha1` here is `1.2.3-alpha1` there.

## Cutting one

Actions → `release` → **Run workflow**, `version` = `1.2.3`, without the `v`.
The module release `1.2.3` has to exist on drupal.org first — the workflow
checks for the tag and stops before it writes anything when it is missing.

It prepends the version's section to `CHANGELOG.md` with git-cliff and
`cliff.toml`, covering the commits since the previous tag; pins `drupal/openkb`
to `1.2.3` in `composer.json` and `composer.lock`, where `1.x` carries
`1.x-dev`; commits `release: v1.2.3.`, tags `v1.2.3` and pushes both to
`1.x`. The tag is what starts everything below. The quickstart names no
version: `quickstart/docker-compose.yml` defaults to `OPENKB_TAG=latest`, and
both READMEs fetch it from the newest release.

Only the new section is written, so the sections below it are yours to correct
by hand between releases.

After the release, update the Features page on openkb.app
(https://openkb.app/docs/features).

## What a version tag publishes

The `images` workflow builds the stack, installs the site on it and checks it
answers, exports the user guide space as an OKF bundle and checks it with the
official OKF validator (`scripts/okf-validate.sh`, which pins the validator's
commit), then verifies the FrankenPHP base image's SLSA provenance against
`php/frankenphp` and pushes `ghcr.io/openkb-app/openkb-drupal` and
`ghcr.io/openkb-app/openkb-frontend` for `linux/amd64` and `linux/arm64` as
`1.2.3`, `1.2` and `1`, each with a build-provenance attestation in the
registry. A version with a `-` (`v1.2.3-beta1`) publishes that exact tag only —
no `1.2` or `1`.

Any OKF validator error or warning fails the workflow, and then nothing is
published: fix the user guide or the export, then release a new version.

`latest` moves to the version when it is the newest release:

- an alpha never is;
- once a stable version (`vX.Y.Z`, no `-`) exists, the newest stable version
  is;
- until then, the newest beta or release candidate is.

Re-publishing or revising an older version leaves `latest` where it is.
To retry a failed run, re-run all jobs, not only the failed ones: a re-run of
failed jobs reuses the run's earlier `latest` answer.

It then opens the GitHub release: the version's `CHANGELOG.md` section as the
notes, followed by how to run that version, and the quickstart's
`docker-compose.yml` as an asset. An alpha (`v1.2.3-alpha1`) is
marked pre-release; a beta, a release candidate and a stable version are
regular releases, their image revisions included. The release `latest` points
at is GitHub's "Latest", so
`https://github.com/openkb-app/openkb/releases/latest/download/docker-compose.yml`
serves the file of the release `OPENKB_TAG=latest` runs. A
tag whose version has no section in `CHANGELOG.md` fails the job — the images
are published, the release entry is not.

Check what arrived:

```sh
gh attestation verify oci://ghcr.io/openkb-app/openkb-drupal:1.2.3 --owner openkb-app
```

## Publishing a tag again

Actions → `images` → **Run workflow**, `version` = the existing tag
(`v1.2.3`). It builds that tagged tree again under the same tags, with the
base-image digests the tree pins, and rewrites the release entry's notes from
that tree's `CHANGELOG.md`. Once a version has image revisions, name the newest
one (`v1.2.3+r2`); the workflow refuses the plain version tag.

## Image revisions

A base-image patch (FrankenPHP, Node) reaches a released version as an image
revision: the same version, rebuilt on the base images `1.x` pins. The app, both
images and the drupal.org module keep their version.

What calls for one: the daily `Image scan` workflow on openkb-app/openkb. Its
Trivy jobs scan the published images for fixed HIGH and CRITICAL
vulnerabilities in OS packages and app dependencies. Each publish builds
without a layer cache and runs `apk upgrade`, so every rebuild, both images of
an image revision included, picks up Alpine's current fixes. Trivy never sees
FrankenPHP's own advisories: they are repository advisories on php/frankenphp,
and the binary carries no FrankenPHP module version to match. Its
`base images` job covers them: it fails when php/frankenphp has an advisory
patched after the FrankenPHP pin, or Node has a security release of the
pinned major newer than the Node pin. Dependabot opens the bump PR, with no
cooldown for base images.

1. Merge the base-image bump into `1.x` and sync it.
2. Actions → `revision` → **Run workflow**, `version` = `1.2.3`.

The workflow:

- makes `release/1.2.3` from `v1.2.3`, or continues it for a later revision
- sets each `image:tag@sha256:…` in `docker/*/Dockerfile` to the tag and
  digest `1.x` pins for the same image and major (Node 22, FrankenPHP 1 on
  PHP 8.4), and each stack image of `quickstart/docker-compose.yml` to the tag
  `1.x` pins for the same image and major (MariaDB 11, OpenSearch 3, Valkey 9)
- stops when that changes nothing
- adds an `Image revision rN` part to the version's `CHANGELOG.md` section
- commits `release: v1.2.3+rN.`, then tags and pushes `v1.2.3+rN`

`+rN` is semver build metadata: the same version, another build. `images`
publishes it as `1.2.3-rN` (Docker tags carry no `+`). It moves `1.2.3`, `1.2`
and `1` onto it, and `latest` when `1.2.3` is the newest release, as the
`v1.2.3` tag would, and updates the `v1.2.3` release entry and its assets. A
site on `OPENKB_TAG=1.2.3` gets the patch with `docker compose pull`; `OPENKB_TAG=1.2.3-rN` pins that build.

A stable version gets revisions only while it is the newest stable one,
because its floating tags move; any version with a `-` can get one. The
revision note lives on `release/1.2.3` and in the release entry, not in the
`CHANGELOG.md` of `1.x`.

## Security releases and the update feed

`release` and `revision` take a `security` box and an `advisory` text (the
SA or CVE ids). A security release or revision:

- carries `**Security release.**` and the advisory in its `CHANGELOG.md`
  section, so in its release notes;
- carries `Security: yes` and `Advisory: …` in its tag message.

One box for every kind of fix: a fix in the module, frontend or dependencies is
a release; a fix in a base image (FrankenPHP, Node, Alpine) or in a stack image
the quickstart pins (MariaDB, OpenSearch, Valkey) is a revision. `revision`
takes `1.x`'s pins of `quickstart/docker-compose.yml` as it takes the
Dockerfile pins, for the same image and major, so a stack fix needs no new
version: bump the pin on `1.x`, sync, run `revision` with `security` ticked.

Every release run of `images` builds `updates.json` from all `v*` tags with
`.github/scripts/updates-feed.sh` and uploads it to GitHub's "Latest" release.
One entry per tag, newest first:

```json
{"builds": [{"build": "1.2.3-r2", "version": "1.2.3", "date": "2026-12-11",
  "security": true, "advisory": "CVE-2026-1234",
  "notes": "https://github.com/openkb-app/openkb/releases/tag/v1.2.3",
  "stack": {"mariadb": "11.4.15", "opensearch": "3.10.1", "valkey": "9.2.1"}}]}
```

Sites read it from
`https://github.com/openkb-app/openkb/releases/latest/download/updates.json`.
The drupal image carries its own build as `OPENKB_BUILD` (`1.2.3-r2`, or
`1.x@<commit>` for the development image); `openkb_update_status` compares the
two.

## Development image

Every push to `1.x` publishes the branch head as
`ghcr.io/openkb-app/openkb-drupal:1.x` and
`ghcr.io/openkb-app/openkb-frontend:1.x`, for `linux/amd64` only, after the
same smoke run and base-image check a release goes through. Each build also
carries `sha-<short>`; neither `latest` nor a semver tag moves.

```sh
OPENKB_TAG=1.x            # follows the branch
OPENKB_TAG=sha-1a2b3c4    # one build of it, pinned
```

The `drupal/openkb` inside a development image is the commit `composer.lock`
pins, not what `1.x-dev` resolves to at build time: the image installs from the
lock.

## Pinning a version

`quickstart/docker-compose.yml` and `.env.example` carry `OPENKB_TAG=latest`, so
`docker compose pull && docker compose up -d` updates to the newest release. A
self-hoster pins one in `.env` instead:

```sh
OPENKB_TAG=1.2.3
```

```sh
docker compose pull && docker compose up -d
```

Updating a site to the new images, database updates included:
[`docs/self-hosting.md`](self-hosting.md#updating). `OPENKB_IMAGE_PREFIX` points
the same stack at another registry; unset, `OPENKB_TAG` is `dev`, the name
`docker compose build` writes locally.
