#!/usr/bin/env bash
#
# Imports openKB's own texts: translations/<langcode>.po for each language the
# site has. Invoked by site-install.sh and site-update.sh.
#
#  - openKB's texts always win: imported as customized, over every existing
#    translation. locale's updates from localize.drupal.org keep customized
#    strings, and a site's own changes in the UI are not kept.
#  - locale writes the strings of config texts (mail templates) as config
#    translations.
#  - A language without a file, and a site without locale, get nothing.
set -e -o pipefail
cd "$(dirname "$0")/.."

DRUSH="php -d memory_limit=512M ./vendor/drush/drush/drush.php --uri=${DRUPAL_BASE_URL:-http://localhost}"

# Prints the langcodes of the site's languages, one per line; none without
# locale.
print_site_langcodes() {
  $DRUSH php:eval '
    if (\Drupal::moduleHandler()->moduleExists("locale")) {
      echo implode("\n", array_keys(\Drupal::languageManager()->getLanguages())), "\n";
    }
  '
}

site_langcodes=$(print_site_langcodes)
for file in translations/*.po; do
  langcode=$(basename "$file" .po)
  if ! grep -qxF "$langcode" <<< "$site_langcodes"; then
    continue
  fi
  echo "Importing $file..."
  $DRUSH locale:import "$langcode" "$PWD/$file" --type=customized --override=all
done
