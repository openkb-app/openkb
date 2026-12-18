# syntax=docker/dockerfile:1
# openkb-drupal: FrankenPHP serving Drupal on :8080, plus drush and composer.

FROM dunglas/frankenphp:1.14.2-php8.4-alpine@sha256:29aa5c7bf7ec50428879719233e382ddacaaaa20fb68893e7350b265a7548987 AS base

# poppler-utils: AI File to Text reads PDFs with its pdftotext, in far less
# PHP memory than its PHP parser takes.
RUN install-php-extensions apcu gd intl opcache pdo_mysql redis-6.3.0 zip \
 && apk --no-cache upgrade \
 && apk add --no-cache bash curl git mariadb-client netcat-openbsd openssl patch poppler-utils supercronic

COPY --from=composer:2@sha256:7300b1d7254fa3d1db0d6b30f006f7898fc768f28db6720607cb66e59566032f /usr/bin/composer /usr/local/bin/composer

WORKDIR /app


FROM base AS build

ENV COMPOSER_ALLOW_SUPERUSER=1

COPY composer.json composer.lock ./
COPY patches patches/
# composer.json autoloads a class from here.
COPY scripts/composer scripts/composer/
RUN --mount=type=cache,target=/root/.composer/cache \
    composer install --no-dev --optimize-autoloader --no-interaction --no-progress \
 && rm -rf patches

COPY web web/
# Next to the composer-installed recipes they build on.
COPY recipes recipes/
# What openkb-install and openkb-update run.
COPY scripts/site-install.sh scripts/site-update.sh scripts/ensure-oauth-keys.sh scripts/setup-collab-oauth.sh \
     scripts/import-translations.sh scripts/
# openKB's own texts, which import-translations.sh imports.
COPY translations translations/

# - files/ holds everything that persists: public, private, config sync.
# - web/files and config/sync point into it.
# - Code is not writable for the site: composer extracts with BusyBox unzip,
#   which keeps the 777 directory mode of GitHub zipballs.
RUN mkdir -p files/public/translations files/private files/config/sync config \
 && ln -sfn ../files/public web/files \
 && ln -sfn ../files/config/sync config/sync \
 && chmod -R go-w /app \
 && chmod 444 web/sites/default/settings.php


FROM base

RUN cp "${PHP_INI_DIR}/php.ini-production" "${PHP_INI_DIR}/php.ini"
COPY docker/drupal/php.ini ${PHP_INI_DIR}/conf.d/zz-openkb.ini
COPY docker/drupal/Caddyfile /etc/frankenphp/Caddyfile
COPY --from=build /app /app
COPY --chmod=755 docker/drupal/openkb-install docker/drupal/openkb-update \
     docker/drupal/openkb-cron docker/drupal/openkb-boot \
     docker/drupal/openkb-entrypoint /usr/local/bin/
COPY docker/drupal/crontab /etc/crontabs/openkb
# What the Caddyfile serves while the site is being set up.
COPY docker/drupal/holding.html /usr/local/share/openkb/holding.html

# - www-data owns only what it writes: the files volume, Caddy's state and the
#   runtime directory the setup-page marker lives in.
# - :8080 needs no capability, so the binary carries none.
RUN mkdir -p /run/openkb \
 && chown -R www-data:www-data /app/files /data/caddy /config/caddy /run/openkb \
 && setcap -r /usr/local/bin/frankenphp

# vendor/bin comes from the image, or from a bind-mounted checkout in dev.
ENV PATH="/app/vendor/bin:${PATH}" \
    SERVER_NAME=":8080"

EXPOSE 8080
USER www-data

# Installs the site on a first boot; see openkb-entrypoint. An ENTRYPOINT
# clears the CMD the base image carries, so the server command is repeated.
ENTRYPOINT ["openkb-entrypoint"]
CMD ["--config", "/etc/frankenphp/Caddyfile", "--adapter", "caddyfile"]

# Healthy means the site answers; the setup page a held container serves is a
# 503 and does not. The start period covers a first boot's install, so the
# container reads as starting while that runs and not as unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10m --retries=3 \
  CMD curl -fsS -o /dev/null http://127.0.0.1:8080/user/login || exit 1

# Last, so a new revision rebuilds no layer above.
ARG VERSION=dev
ARG REVISION=unknown
# The build the site reports as installed, e.g. 1.2.3-r2: openkb_update_status.
ARG OPENKB_BUILD=dev
ENV OPENKB_BUILD=${OPENKB_BUILD}

LABEL org.opencontainers.image.title="openkb-drupal" \
      org.opencontainers.image.description="OpenKB backend: Drupal 11 on FrankenPHP, with drush." \
      org.opencontainers.image.source="https://github.com/openkb-app/openkb" \
      org.opencontainers.image.licenses="GPL-2.0-or-later" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
