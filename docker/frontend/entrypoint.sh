#!/bin/sh
# Maps the stack's two URLs and the cookie domain onto the Nuxt runtime config.
# A NUXT_* variable set directly wins.
set -e

export NUXT_PUBLIC_DRUPAL_CE_DRUPAL_BASE_URL="${NUXT_PUBLIC_DRUPAL_CE_DRUPAL_BASE_URL:-$DRUPAL_BASE_URL}"
# Separate keys from nuxtjs-drupal-ce's: the server's own Drupal fetches, and
# the links the browser gets.
export NUXT_DRUPAL_BASE_URL="${NUXT_DRUPAL_BASE_URL:-$DRUPAL_BASE_URL}"
export NUXT_PUBLIC_DRUPAL_BASE_URL="${NUXT_PUBLIC_DRUPAL_BASE_URL:-$DRUPAL_BASE_URL}"
# The UI language cookie shares the session cookie's domain, so Drupal gets it.
export NUXT_PUBLIC_I18N_DETECT_BROWSER_LANGUAGE_COOKIE_DOMAIN="${NUXT_PUBLIC_I18N_DETECT_BROWSER_LANGUAGE_COOKIE_DOMAIN:-$SESSION_COOKIE_DOMAIN}"

exec "$@"
