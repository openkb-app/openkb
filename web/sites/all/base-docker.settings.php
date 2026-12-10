<?php

/**
 * @file
 * Settings for the docker stack, all read from the environment.
 *
 * Loaded when PHAPP_ENV_TYPE=docker, which is also the default.
 */

$databases['default']['default'] = [
  'driver' => 'mysql',
  'database' => getenv('MARIADB_DATABASE') ?: 'drupal',
  'username' => getenv('MARIADB_USER') ?: 'drupal',
  'password' => getenv('MARIADB_PASSWORD') ?: 'drupal',
  'host' => getenv('MARIADB_HOST') ?: 'mariadb',
  'port' => getenv('MARIADB_PORT') ?: 3306,
  'prefix' => '',
  'collation' => 'utf8mb4_general_ci',
];

require __DIR__ . '/reverse-proxy.settings.php';

// Cache bins and cache tag checksums on the stack's Valkey. Wired here: the
// cache is needed before any module loads. The prefix keeps sites sharing it
// apart, e.g. scripts/install-side-site.sh's. The container cache stays in
// MariaDB: the bootstrap container has no Redis service.
$settings['redis.connection']['interface'] = 'PhpRedis';
$settings['redis.connection']['host'] = 'valkey';
$settings['cache_prefix'] = $databases['default']['default']['database'];
$settings['cache']['default'] = 'cache.backend.redis';
$settings['container_yamls'][] = __DIR__ . '/../../modules/contrib/redis/redis.services.yml';
$settings['container_yamls'][] = __DIR__ . '/redis.services.yml';

// Drupal and the frontend are two hosts, and the frontend hands Drupal's
// session cookie to the browser. SESSION_COOKIE_DOMAIN scopes it to their
// common parent domain; services_env_parameter applies it to the container.
if ($cookie_domain = getenv('SESSION_COOKIE_DOMAIN')) {
  $_SERVER['DRUPAL_SERVICE_session__storage__options___cookie_domain'] ??= $cookie_domain;
}

// The image's healthcheck asks the server on the loopback address.
$settings['trusted_host_patterns'][] = '^127\.0\.0\.1$';

// The cluster behind the vector store.
if ($opensearch_url = getenv('OPENSEARCH_URL')) {
  $config['ai_vdb_provider_opensearch.settings']['connector_config']['url'] = $opensearch_url;
}
// A site that must not write to the cluster it shares with another, like
// scripts/update-path-test.sh's: the chunk index neither indexes nor deletes.
if (getenv('OKB_SEARCH_READ_ONLY')) {
  $config['search_api.index.kb_chunks']['read_only'] = TRUE;
}

// Outgoing mail goes through symfony_mailer_lite. Its default transport needs
// an MTA, which the image lacks. MAILER_DSN switches to its `mailer_dsn`
// transport with that DSN, e.g. smtp://user:pass@smtp.example.com:587. A DSN
// without scheme or host is ignored.
if ($mailer_dsn = getenv('MAILER_DSN')) {
  $dsn = parse_url($mailer_dsn);
  if (!empty($dsn['scheme']) && !empty($dsn['host'])) {
    $config['symfony_mailer_lite.settings']['default_transport'] = 'mailer_dsn';
    $config['symfony_mailer_lite.symfony_mailer_lite_transport.mailer_dsn']['status'] = TRUE;
    $config['symfony_mailer_lite.symfony_mailer_lite_transport.mailer_dsn']['configuration']['dsn'] = $mailer_dsn;
  }
}

// The sender of every mail the site sends.
if ($mail_from = getenv('MAIL_FROM')) {
  $config['system.site']['mail'] = $mail_from;
}
