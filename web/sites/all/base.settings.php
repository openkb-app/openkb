<?php

/**
 * @file
 * Generic project-wide settings.php file.
 *
 * Included from the site-specific settings.php with these vars set:
 *  - $env = getenv('PHAPP_ENV')
 *  - $env_type = getenv('PHAPP_ENV_TYPE')
 *  - $env_mode = getenv('PHAPP_ENV_MODE')
 */

$settings['config_sync_directory'] = '../config/sync';

// Hash salt: prefer env var, fall back to a per-site file outside the docroot.
if ($hash_salt = getenv('DRUPAL_HASH_SALT')) {
  $settings['hash_salt'] = $hash_salt;
}
elseif (file_exists(DRUPAL_ROOT . '/../hash_salt.txt')) {
  $settings['hash_salt'] = trim(file_get_contents(DRUPAL_ROOT . '/../hash_salt.txt'));
}

$settings['allow_authorize_operations'] = FALSE;

$settings['file_scan_ignore_directories'] = [
  'node_modules',
  'bower_components',
];

// Customize file directories. PERSISTENT_FILES_DIR is optional; defaults to
// the 'files' tree next to the docroot.
$settings['file_public_path'] = 'files';
$persistent_files_dir = getenv('PERSISTENT_FILES_DIR') ?: 'files';
// Anchored to DRUPAL_ROOT, so it holds whatever the working directory is.
$settings['file_private_path'] = DRUPAL_ROOT . '/../' . $persistent_files_dir . '/private';
$config['locale.settings']['translation']['path'] = '../' . $persistent_files_dir . '/public/translations';

// Make file URLs absolute, pointed at the Drupal base URL.
if ($drupal_base_url = getenv('DRUPAL_BASE_URL')) {
  $settings['file_public_base_url'] = $drupal_base_url . '/files';
}

// Auto-configure trusted-hosts-pattern from the Drupal base URL. Each env's
// own settings file can append more entries.
if ($drupal_base_url) {
  // Drop schema and port (trusted-host patterns match the host only), escape
  // dots, comma -> regex alternation.
  $trusted_host = preg_replace(['@https?://@', '@:\d+@'], '', $drupal_base_url);
  $settings['trusted_host_patterns'][] = '^' . str_replace(['.', ','], ['\.', '|'], $trusted_host) . '$';
}

$settings['container_yamls'] = [__DIR__ . '/../default/services.yml'];

// Make sure drush has the proper host when generating sitemap xml.
if (php_sapi_name() == 'cli' && $drupal_base_url) {
  $config['simple_sitemap.settings']['base_url'] = $drupal_base_url;
}

// State cache: see https://www.drupal.org/node/3177901.
$settings['state_cache'] = TRUE;

// Drupal's server-to-server calls to the frontend: an internal URL, if set,
// keeps a CDN or WAF in front of the public name out of the way.
$frontend_internal_url = getenv('DRUPAL_FRONTEND_BASE_URL_INTERNAL') ?: getenv('DRUPAL_FRONTEND_BASE_URL');
if ($frontend_internal_url) {
  $config['comark.settings']['sidecar_url'] = $frontend_internal_url;
}
if (getenv('DRUPAL_FRONTEND_BASE_URL_INTERNAL')) {
  $config['openkb_tools.settings']['session_endpoint'] = getenv('DRUPAL_FRONTEND_BASE_URL_INTERNAL') . '/mcp';
}

// AI output keeps every URL, so a chat-written comment or page keeps its
// links. The frontend's tree pass and CSP decide what a browser loads.
$settings['ai_output']['full_trust_mode'] = TRUE;

// OpenAI and Mistral call their default endpoints only. Site managers can
// save a host (AI setup wizard, provider forms), and the provider sends the
// API key to it. A provider added later with a host setting (Ollama,
// LM Studio, Azure) needs the same pin.
$config['ai_provider_openai.settings']['host'] = '';
$config['ai_provider_mistral.settings']['host'] = '';

// Attachment text: limits Word and Excel inflation.
// - A file declaring more unpacked bytes is not read and counts as no text.
// - A file that still ends PHP is given up by AttachmentText's read counter.
$settings['ai_file_to_text_max_archive_uncompressed'] = 64 * 1024 * 1024;
