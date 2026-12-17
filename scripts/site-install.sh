#!/usr/bin/env bash
#
# Site install for openkb. Invoked by `openkb-install` and `phapp install`;
# `phapp init` invokes it with --init.
#
# --init builds the site from dumps/init.sql.gz instead of installing it: loads
# the dump, sets passwords and keys from the environment (drush
# openkb:reset-secrets), then runs scripts/site-update.sh. It applies no recipe
# and no content: the dump holds them, the updates bring them up to date.
# dumps/README.md says what the dump holds.
#
# Runs where Drupal's code is: the `drupal` container, or `cli` in development.
#  - clear the stale config sync dir (a fresh drush si does not populate it
#    and stale exports cause cim/UI validation to fail later),
#  - wait for OpenSearch (search_api_opensearch pings during recipe import;
#    the cluster needs ~10-30s to start),
#  - drush site-install with one recipe: install-state, the applied result of
#    the source recipes the public image ships; or the one the environment
#    names in OPENKB_ENV_RECIPE (openkb_recipe_dev in development,
#    openkb_recipe_ci on CI), or openkb_recipe_main — the app itself — where
#    it names none. Each carries the whole site, so nothing is applied on top.
#    The `admin` password comes from ADMIN_PASSWORD, or is generated and
#    printed,
#  - openKB's own texts for the site's languages (scripts/import-translations.sh;
#    --init gets them from scripts/site-update.sh); the installer imports
#    Drupal's from localize.drupal.org,
#  - wire the frontend URL: the comark search processor resolves the Nuxt
#    sidecar from it at index time,
#  - install-content where the image ships it: the entities every site starts
#    with,
#  - the page trees the recipes ship as outline.json, once their pages exist,
#  - provision the collab server's OAuth client,
#  - on an install: the preview provider, services_env_parameter, the
#    test-editor passwords; the init dump holds them,
#  - wait for the sidecar, then re-feed the search indexes (the cron service
#    pauses until this is done, so it cannot hold the index lock),
#  - the install markers the cron service and the boot read: `.openkb-installing`
#    while the site is being rebuilt, `.openkb-installed` once it is done; and
#    `.openkb-holding`, on which Caddy holds the site while Drupal installs,
#
# The recipes are read from OPENKB_RECIPES_DIR (default: recipes/), next to the
# composer-installed lupus_decoupled_recipe they build on.
#
# The collab snapshot store is left alone here — it belongs to `frontend`, which
# this container cannot cycle. Reset it from the host with
# scripts/reset-collab-store.sh.
set -e -o pipefail
cd `dirname $0`/..

INIT=
if [ "${1:-}" = --init ]; then
  INIT=dumps/init.sql.gz
  if [ ! -f "$INIT" ]; then
    echo "--init needs $INIT." >&2
    exit 1
  fi
fi

DRUSH="php -d memory_limit=512M ./vendor/drush/drush/drush.php --uri=${DRUPAL_BASE_URL:-http://localhost}"
FRONTEND_URL=${DRUPAL_FRONTEND_BASE_URL:?DRUPAL_FRONTEND_BASE_URL must name the frontend URL}
# Where Drupal calls the frontend server-to-server.
SIDECAR_URL=${DRUPAL_FRONTEND_BASE_URL_INTERNAL:-$FRONTEND_URL}

RECIPES_DIR=${OPENKB_RECIPES_DIR:-recipes}
[ ! -d "$RECIPES_DIR" ] || RECIPES_DIR=$(cd "$RECIPES_DIR" && pwd)
# The public image ships the applied result of the source recipes as
# install-state and install-content; a checkout ships the source set.
if [ -f "$RECIPES_DIR/install-state/recipe.yml" ]; then
  RECIPE=${RECIPE:-$RECIPES_DIR/install-state}
  CONTENT_RECIPE=$RECIPES_DIR/install-content
elif [ -f "$RECIPES_DIR/openkb_recipe_main/recipe.yml" ]; then
  RECIPE=${RECIPE:-$RECIPES_DIR/${OPENKB_ENV_RECIPE:-openkb_recipe_main}}
  CONTENT_RECIPE=
else
  echo "No OpenKB recipes in $RECIPES_DIR. Mount them and name the directory in OPENKB_RECIPES_DIR." >&2
  exit 1
fi

# 0. Ensure the simple_oauth keypair before anything can fail: a partial
# install (e.g. a recipe apply aborting) must never leave the env without
# OAuth keys. Idempotent — existing keys survive redeploys.
./scripts/ensure-oauth-keys.sh

# 1. Wipe the config sync directory.
echo "Clearing stale config sync dir..."
find config/sync/ -mindepth 1 ! -name .gitkeep ! -name .htaccess -delete 2>/dev/null || true

# 2. Wait for OpenSearch to accept requests.
OPENSEARCH_URL=${OPENSEARCH_URL:-http://opensearch:9200}
echo "Waiting for OpenSearch at $OPENSEARCH_URL..."
for i in $(seq 1 60); do
  if curl -sf "$OPENSEARCH_URL/_cluster/health" >/dev/null 2>&1; then
    echo "  OpenSearch ready (after ${i}s)"
    break
  fi
  [ $i -eq 60 ] && { echo "  OpenSearch did not become ready in 60s" >&2; exit 1; }
  sleep 1
done

# 2b. The OpenSearch data volume outlives a site reinstall, and
# `default_kb_chunks` keeps rows keyed by entity ids the reinstalled site
# lacks; the chat cites them.
echo "Dropping the stale chunk collection..."
curl -sf -X DELETE "$OPENSEARCH_URL/default_kb_chunks" >/dev/null 2>&1 || true

# 3. Site install. One recipe carries the whole site: openkb_recipe_main is
# the app, and the environment recipes (openkb_recipe_dev, openkb_recipe_ci)
# carry it plus what they add. RECIPE overrides both, for installing a part of
# the app on its own.
echo "Installing Drupal..."
# Read-only, so the installer leaves the env-driven settings.php alone.
chmod a-w web/sites/default/settings.php 2>/dev/null || true
# From here the site is gone until step 8 swaps the markers back:
#  - no `.openkb-installed`: the cron service stays quiet instead of reporting
#    the install window as broken,
#  - `.openkb-installing`: a boot after a failed install installs over what it
#    left in the database,
#  - `.openkb-holding`, until Drupal is installed and its caches are rebuilt:
#    Caddy answers every request with the setup page. A request Drupal served
#    meanwhile would write the hook list of a half-installed module list over
#    the installer's, which then misses hooks of the modules it just installed.
touch "${PERSISTENT_FILES_DIR:-files}/.openkb-holding"
touch "${PERSISTENT_FILES_DIR:-files}/.openkb-installing"
rm -f "${PERSISTENT_FILES_DIR:-files}/.openkb-installed"
$DRUSH sql-create -y
# The admin password is handed to the installer, so drush keeps the one it
# would otherwise generate and print out of the log.
if [ -z "${ADMIN_PASSWORD:-}" ]; then
  ADMIN_PASSWORD=$(head -c 18 /dev/urandom | base64 | tr -d '/+=')
  echo "  ADMIN_PASSWORD is unset. Generated password for admin: $ADMIN_PASSWORD"
fi
# The seeded test accounts of the environment recipes. Their password defaults
# to the shared dev secret every development stack has in `dotenv/app.env`.
TEST_ACCOUNTS=
case "$RECIPE" in
  *openkb_recipe_dev*|*openkb_recipe_ci*)
    TEST_USER_PASSWORD=${TEST_USER_PASSWORD:-${APP_SECRET:-yKCE5gSqOk2z7WmLO7__gAqv}}
    TEST_ACCOUNTS="editor1 editor2 siteadmin"
    ;;
esac
if [ -n "$INIT" ]; then
  echo "  dump: $INIT"
  zcat "$INIT" | $($DRUSH sql:connect)
  # The dump holds no password hash, private key or cron key.
  accounts=admin=ADMIN_PASSWORD
  for account in $TEST_ACCOUNTS; do
    accounts=$accounts,$account=TEST_USER_PASSWORD
  done
  ADMIN_PASSWORD=$ADMIN_PASSWORD TEST_USER_PASSWORD=$TEST_USER_PASSWORD \
    $DRUSH openkb:reset-secrets --accounts="$accounts"
  ./scripts/site-update.sh
  # site-update.sh marks the site installed; the steps below still run.
  rm -f "${PERSISTENT_FILES_DIR:-files}/.openkb-installed"
  # Step 2b dropped the chunk collection; an install creates it with the
  # server, the dump's server exists already.
  $DRUSH php:eval '
    $config = \Drupal\search_api\Entity\Server::load("ai_chunks")->getBackendConfig();
    $vdb = \Drupal::service("ai.vdb_provider");
    if (!$vdb->ensureCollectionExists($vdb->createInstance($config["database"]), $config)) {
      throw new \RuntimeException("Could not create the chunk collection.");
    }
  '
else
  echo "  recipe: $RECIPE"
  $DRUSH si -y --site-name='OpenKB' --account-pass="$ADMIN_PASSWORD" "$RECIPE"
  ./scripts/import-translations.sh
fi

# Rebuilds the container and caches from the installed module list before the
# hold lifts.
$DRUSH cache:rebuild
rm -f "${PERSISTENT_FILES_DIR:-files}/.openkb-holding"

# The cron service skips its runs while this is set: cron indexes kb_chunks,
# which would hold the index lock against the re-index in step 6.
$DRUSH state:set openkb.cron_paused 1

# 4. Wire the frontend URLs: the public one, and the sidecar's, which the
# comark search processor calls. The seed content the install imported is
# indexed without its body until step 6 re-feeds the index.
echo "Configuring frontend URL..."
$DRUSH config:set lupus_decoupled_ce_api.settings frontend_base_url "$FRONTEND_URL" -y
$DRUSH config:set comark.settings sidecar_url "$SIDECAR_URL" -y

# The init dump holds the preview provider, the content and the page trees
# already.
if [ -z "$INIT" ]; then
  $DRUSH config:set lupus_decoupled_ce_api.settings preview_provider "nuxt" -y

  # 5. The content every site starts with, where the image ships it as a
  # recipe of its own. After the frontend URL, which the import reads.
  if [ -n "$CONTENT_RECIPE" ] && [ -f "$CONTENT_RECIPE/recipe.yml" ]; then
    echo "Applying $CONTENT_RECIPE..."
    $DRUSH recipe "$CONTENT_RECIPE" -y
  fi

  # 5a. Page trees. An outline names its pages by id, so it cannot ride the
  # content YAML the importer validates; a recipe carries it as outline.json
  # next to its content/, written here once the pages exist. A space or page
  # that is not there is logged and skipped.
  for outline in "$RECIPES_DIR"/*/outline.json; do
    [ -f "$outline" ] || continue
    echo "Applying $outline..."
    $DRUSH php:eval "\Drupal\openkb_space\Seed\SpaceOutline::applyFile('$outline');"
  done
fi

# 5b. The collaboration server's own OAuth client. After the install, which
# ships the scope and the role it is capped at.
./scripts/setup-collab-oauth.sh

# The init dump has services_env_parameter enabled already; --init set the
# passwords before the updates.
if [ -z "$INIT" ]; then
  echo "Enabling services_env_parameter..."
  $DRUSH en services_env_parameter -y

  # 5c. Passwords for the seeded test accounts. They come from
  # openkb_recipe_demo_pages' content, which cannot carry a password: content
  # YAML would hold a hash.
  for account in $TEST_ACCOUNTS; do
    echo "Setting $account password..."
    $DRUSH user:password "$account" "$TEST_USER_PASSWORD"
  done
fi

# 6. Re-feed the search index once the sidecar can actually enrich items.
#
# The sidecar cuts the chunks, and an item it cannot answer for stays queued,
# so the indexing batch would retry it until the time limit. Wait for the
# sidecar, then reset the tracker so every item is queued again and re-enriched.
# A failing search-api:list stops the install.
SEARCH_INDEXES=$($DRUSH search-api:list 2>/dev/null)
if grep -q kb_chunks <<< "$SEARCH_INDEXES"; then
  echo "Waiting for the Nuxt sidecar at $SIDECAR_URL..."
  # The key goes in a file, so it never shows in a process list.
  SIDECAR_HEADERS=$(mktemp)
  trap 'rm -f "$SIDECAR_HEADERS"' EXIT
  $DRUSH php:eval 'foreach (\Drupal\comark\SidecarSecret::headers() as $name => $value) { echo "$name: $value\n"; }' > "$SIDECAR_HEADERS"
  for i in $(seq 1 120); do
    if curl -sf -m 5 -o /dev/null -X POST -H 'Content-Type: application/json' \
        -H @"$SIDECAR_HEADERS" \
        -d '{"markdown":"# ping"}' "$SIDECAR_URL/api/comark/indexable"; then
      echo "  sidecar ready (after ${i}s)"
      break
    fi
    # Indexing without it produces a site whose pages hold no searchable text.
    [ $i -eq 120 ] && {
      echo "  POST $SIDECAR_URL/api/comark/indexable did not answer in 120s." >&2
      echo "  The page bodies cannot be indexed. Check that the frontend is" >&2
      echo "  running and that DRUPAL_FRONTEND_BASE_URL_INTERNAL, else" >&2
      echo "  DRUPAL_FRONTEND_BASE_URL (comark.settings sidecar_url) is reachable" >&2
      echo "  from this container, and that OKB_COLLAB_CLIENT_SECRET is set," >&2
      echo "  the same, on drupal and frontend: the route answers 401 to a" >&2
      echo "  wrong key and 503 when the frontend has none." >&2
      exit 1
    }
    sleep 1
  done

  # The fixture holds the vectors of the seed content only, so it is loaded on
  # the environments that install that content — as with the test editors
  # above. A keyed environment then indexes the seed pages without
  # paying for them again; a text the fixture does not hold reaches the engine.
  case "$RECIPE" in
    *openkb_recipe_dev*|*openkb_recipe_ci*)
      echo "Loading the embedding fixture..."
      $DRUSH openkb:embeddings-import
      ;;
  esac

  # An item the engine cannot embed stays queued, and the indexing batch keeps
  # retrying the queue: without a key the re-feed would never end and the
  # install would never finish. A keyless site is a supported install, so it
  # leaves the chunk index for cron and for the operator who adds the key.
  keyed=$($DRUSH php:eval '
    $engine = \Drupal\search_api\Entity\Server::load("ai_chunks")?->getBackendConfig()["embeddings_engine"] ?? "";
    $key_id = \Drupal::config("ai_provider_" . explode("__", $engine)[0] . ".settings")->get("api_key");
    print $key_id && !\Drupal::service("key.repository")->getKey($key_id)?->getKeyValue() ? "no-key" : "has-key";
  ' 2>/dev/null) || true
  case "$keyed" in
    *has-key*)
      echo "Embedding seed content into the chunk index..."
      $DRUSH search-api:reset-tracker kb_chunks -y
      # Bounded: a provider that answers nothing once the run has started would
      # otherwise hold the install for as long as the container lives.
      $DRUSH search-api:index kb_chunks --time-limit=300 -y
      ;;
    *)
      echo "The embeddings provider holds no key, so the seed content is left"
      echo "unembedded and the chunk index stays empty. Once the key is set:"
      echo "  drush search-api:reset-tracker kb_chunks -y"
      echo "  drush search-api:index kb_chunks -y"
      ;;
  esac
fi

# Cron runs again. It indexes what is still queued — nothing, where the re-feed
# above ran.
$DRUSH state:delete openkb.cron_paused

# 7. Rebuild caches. A recipe installs its modules with config sync active, and
# simple_oauth's access policy answers a permission calculation made in that
# window with an empty set. The processor stores it in the persistent
# access-policy cache and nothing invalidates the `access_policies` tag, so
# anonymous keeps no `access content` — and /openkb/schema, which the frontend
# fetches anonymously, answers 403.
echo "Rebuilding caches..."
$DRUSH cache:rebuild

# 8. The install markers, in the persistent files volume the cron service and
# the boot share. Without `.openkb-installed` the cron job stays quiet; with it
# a site that will not bootstrap makes the run fail instead of passing silently.
touch "${PERSISTENT_FILES_DIR:-files}/.openkb-installed"
rm -f "${PERSISTENT_FILES_DIR:-files}/.openkb-installing"

echo ""
echo "Site installation complete."
# The collab snapshot store belongs to the frontend and outlives this install,
# so a reinstall needs it dropped; how depends on the tree.
if [ -x scripts/reset-collab-store.sh ]; then
  echo "Reinstall: drop the collab snapshot store from the host with ./scripts/reset-collab-store.sh"
else
  echo "Reinstall over a running stack: the collab snapshot store still holds the old site's edits — 'docker compose down -v', then install again."
fi
echo ""
echo "  Site:  $FRONTEND_URL"
echo "  Admin: ${DRUPAL_BASE_URL:-}/admin"
echo "  Sign in as 'admin', with the ADMIN_PASSWORD from .env."
echo "  Next steps: $FRONTEND_URL/openkb-user-guide/initial-setup"
