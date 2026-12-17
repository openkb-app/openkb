#!/usr/bin/env bash
# Writes the update feed sites check for newer and security builds: one entry
# per version tag, newest first, as JSON on stdout.
#
# Usage: .github/scripts/updates-feed.sh <owner/repo>
#
# Run in a checkout that has every tag. A pre-release sorts below its release.
# Each entry is read from its tag:
# - build: the tag without the `v`, `+rN` written `-rN` as in the image tag;
# - security, advisory: the `Security:` and `Advisory:` lines of the tag
#   message, which `release` and `revision` write;
# - stack: the MariaDB, OpenSearch and Valkey versions the tag's
#   `quickstart/docker-compose.yml` pins.
set -euo pipefail

repo=${1:?usage: updates-feed.sh <owner/repo>}

# The version a compose file pins for <image>, e.g. `mariadb:11.4.14` → 11.4.14.
# Only `image:` lines count: `http://opensearch:9200` is a URL, not a pin.
pinned_version() {
  local compose=$1 image=$2
  grep -E '^[[:space:]]*image:' <<< "$compose" \
    | grep -oE "[-_./a-z]*${image}:[0-9][0-9.]*" | head -1 | sed 's/.*://' || true
}

entries=()
while read -r tag; do
  version=${tag#v}
  version=${version%%+*}
  revision=${tag#"v$version"}
  build=$version${revision:+-${revision#+}}
  message=$(git tag -l --format='%(contents)' "$tag")
  security=$(grep -qx 'Security: yes' <<< "$message" && echo true || echo false)
  advisory=$(sed -n 's/^Advisory: //p' <<< "$message" | head -1)
  date=$(git log -1 --format=%cs "$tag^{commit}")
  compose=$(git show "$tag:quickstart/docker-compose.yml" 2> /dev/null || true)
  entries+=("$(jq -n \
    --arg build "$build" \
    --arg version "$version" \
    --arg date "$date" \
    --argjson security "$security" \
    --arg advisory "$advisory" \
    --arg notes "https://github.com/$repo/releases/tag/v$version" \
    --arg mariadb "$(pinned_version "$compose" mariadb)" \
    --arg opensearch "$(pinned_version "$compose" opensearch)" \
    --arg valkey "$(pinned_version "$compose" valkey)" \
    '{build: $build, version: $version, date: $date, security: $security, advisory: $advisory, notes: $notes,
      stack: ({mariadb: $mariadb, opensearch: $opensearch, valkey: $valkey} | with_entries(select(.value != "")))}')")
done < <(git -c versionsort.suffix=- tag -l 'v[0-9]*' --sort=-v:refname)

printf '%s\n' "${entries[@]}" | jq -s '{builds: .}'
