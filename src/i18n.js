export const supportedLanguages = ["en", "ja"];
export const defaultLanguage = "en";

const localeLanguagePattern = /^([a-z]{2,3})(?:[-_][a-z0-9]{1,8})*(?:\.[a-z0-9._-]+)?(?:@[a-z0-9._-]+)?$/i;
const posixLocalePattern = /^(?:c|posix)(?:\.[a-z0-9._-]+)?$/i;
const safeCodePattern = /^[A-Z][A-Z0-9_]{1,40}$/;

const systemErrorCodeMap = {
  EACCES: "error_permission",
  EPERM: "error_permission",
  EROFS: "error_read_only",
  ENOSPC: "error_disk_full",
  ENOENT: "error_not_found",
  ENOTDIR: "error_invalid_path",
  EISDIR: "error_invalid_path",
};

const timeoutErrorCodes = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

export function isSupportedLanguage(value) {
  return value === "en" || value === "ja";
}

export function isTimeoutError(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError" ||
    timeoutErrorCodes.has(error?.code) || timeoutErrorCodes.has(error?.cause?.code);
}

export function safeErrorCode(error) {
  for (const candidate of [error?.cause?.code, error?.code]) {
    if (typeof candidate === "string" && safeCodePattern.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function parseFeedLanguage(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let canonical;
  try {
    [canonical] = Intl.getCanonicalLocales(trimmed);
  } catch {
    return null;
  }
  if (!canonical) return null;
  const primary = canonical.split("-")[0].toLowerCase();
  return /^[a-z]{2,3}$/.test(primary) ? primary : null;
}

export function resolveSiteLanguage(configLanguage, feedLanguage) {
  if (isSupportedLanguage(configLanguage)) return configLanguage;
  const primary = parseFeedLanguage(feedLanguage);
  return isSupportedLanguage(primary) ? primary : defaultLanguage;
}

export function parseLocaleLanguage(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || posixLocalePattern.test(trimmed)) return null;
  if (!localeLanguagePattern.test(trimmed)) return null;
  const normalized = trimmed.split("@")[0].split(".")[0].replaceAll("_", "-");
  const primary = parseFeedLanguage(normalized);
  return isSupportedLanguage(primary) ? primary : null;
}

export function resolveCliLanguage({ lang, env = {}, systemLocale } = {}) {
  if (isSupportedLanguage(lang)) return lang;
  const envLang = parseLocaleLanguage(env?.RSSSPOOL_LANG);
  if (envLang) return envLang;
  for (const key of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const raw = env?.[key];
    if (typeof raw === "string" && raw.trim()) {
      const trimmed = raw.trim();
      if (posixLocalePattern.test(trimmed)) return defaultLanguage;
      return parseLocaleLanguage(trimmed) ?? defaultLanguage;
    }
  }
  return parseLocaleLanguage(systemLocale) ?? defaultLanguage;
}

export const siteMessages = {
  en: {
    episodesHeading: "Episodes",
    listenToEpisode: "▶ Listen to episode",
    paginationLabel: "Pagination",
    firstPage: "First",
    previousPage: "Previous",
    nextPage: "Next",
    lastPage: "Last",
    backArrow: "← ",
    backToListSuffix: " / Episodes",
    noAudio: "No playable audio is available.",
  },
  ja: {
    episodesHeading: "エピソード",
    listenToEpisode: "▶　エピソードを聴く",
    paginationLabel: "ページ移動",
    firstPage: "先頭",
    previousPage: "前へ",
    nextPage: "次へ",
    lastPage: "末尾",
    backArrow: "←　",
    backToListSuffix: " / 一覧",
    noAudio: "再生できる音源がありません。",
  },
};

export const cliMessages = {
  en: {
    help_main: [
      "Usage: rssspool <command> [options]",
      "",
      "Commands:",
      "  init <directory> [--rss <url>]             Create a standalone podcast site project",
      "  preview [--rss <url>]                      Generate a local static preview in dist/",
      "  doctor [--domain <hostname>]               Check local config, cf CLI, and Cloudflare prerequisites",
      "  deploy [--domain <hostname>] [--yes]       Build and deploy the Worker to Cloudflare",
      "  sync [--domain <hostname>]                 Trigger manual publication on the deployed site",
      "",
      "Options:",
      "  --lang <en|ja>                             Set CLI language (overrides RSSSPOOL_LANG and OS locale)",
      "  -h, --help                                 Show help",
      "  -v, --version                              Show package version",
    ].join("\n"),
    help_init: [
      "Usage: rssspool init <directory> [--rss <url>]",
      "",
      "Create a standalone podcast site project with local preview and Cloudflare deploy scripts.",
      "",
      "Options:",
      "  --rss <url>     Public HTTP(S) podcast RSS feed URL (prompted if interactive)",
      "  --lang <en|ja>  Set CLI language",
      "  -h, --help      Show help",
    ].join("\n"),
    help_preview: [
      "Usage: rssspool preview [--rss <url>]",
      "",
      "Generate a local static site in dist/ using rssspool.json, custom.css, and rssspool.feed.json.",
      "",
      "Options:",
      "  --rss <url>     Override the RSS URL from rssspool.feed.json",
      "  --lang <en|ja>  Set CLI language",
      "  -h, --help      Show help",
    ].join("\n"),
    help_doctor: [
      "Usage: rssspool doctor [--domain <hostname>]",
      "",
      "Run read-only diagnostics on local configuration, local cf CLI, Cloudflare auth, zone, R2, and resource conflicts.",
      "",
      "Options:",
      "  --domain <hostname>  Target custom domain hostname to verify",
      "  --lang <en|ja>       Set CLI language",
      "  -h, --help           Show help",
    ].join("\n"),
    help_deploy: [
      "Usage: rssspool deploy [--domain <hostname>] [--yes] [--dry-run] [--rotate-publish-token]",
      "",
      "Build and deploy the podcast site to Cloudflare using the project-local cf CLI.",
      "",
      "Options:",
      "  --domain <hostname>       Target custom domain hostname (e.g. podcast.example.com)",
      "  --yes                     Confirm deployment plan without interactive prompt",
      "  --dry-run                 Validate config, build Worker bundle, and run cf dry-run without cloud writes",
      "  --rotate-publish-token    Register a new PUBLISH_TOKEN after verifying target ownership",
      "  --lang <en|ja>            Set CLI language",
      "  -h, --help                Show help",
    ].join("\n"),
    help_sync: [
      "Usage: rssspool sync [--domain <hostname>]",
      "",
      "Request authenticated manual publication on the deployed site without redeploying.",
      "",
      "Options:",
      "  --domain <hostname>  Confirm expected deployed hostname (required with RSSSPOOL_PUBLISH_TOKEN when no local trust record exists)",
      "  --lang <en|ja>       Set CLI language",
      "  -h, --help           Show help",
    ].join("\n"),

    cli_invalid_lang: "Invalid --lang value. Allowed values are: en, ja.",
    cli_unknown_command: "Unknown command.",
    cli_unknown_command_value: "Unknown command: {value}",
    cli_unknown_option: "Unknown option.",
    cli_unknown_option_value: "Unknown option: {value}",
    cli_unexpected_argument: "Unexpected argument.",
    cli_missing_directory: "Missing required <directory> argument.",
    cli_too_many_arguments: "Too many arguments.",
    cli_unexpected_positional: "Unexpected positional argument.",
    cli_parse_args_error: "Invalid command-line options.",

    init_prompt_rss: "Public RSS URL: ",
    init_created: "Created RssSpool project in {directory}",
    init_next_steps: "Next steps:",
    init_invalid_directory: "Target directory must be a valid path.",
    init_parent_not_dir: "Target path is invalid because a parent path is not a directory.",
    init_symlink_target: "Target path must not be a symbolic link.",
    init_target_not_dir: "Target path already exists and is not a directory.",
    init_target_not_empty: "Target directory is not empty.",
    init_rss_required_noninteractive: "RSS URL is required. Pass --rss <url> in non-interactive mode.",
    init_rss_required: "RSS URL is required.",
    init_cancelled: "Initialization cancelled.",

    preview_generated: "Generated {title} ({count} {unit})",
    preview_unit_one: "episode",
    preview_unit_other: "episodes",
    preview_output: "Output: dist/index.html",
    preview_csv: "Episode list CSV: {path} (current feed only, published URLs may differ due to prior assignments)",
    preview_open: "Open in browser: {url}",

    generate_invalid_rss_url: "Invalid RSS URL. Provide a public http:// or https:// URL.",
    generate_rss_credentials: "RSS URL must not include credentials.",
    generate_file_not_found: "{label}: File not found.",
    generate_invalid_json: "{label}: Invalid JSON format.",
    generate_dist_not_directory: "Existing dist is not a managed directory. Move or remove it before generating.",
    generate_dist_unmanaged: "Existing dist/ contains unmanaged files. Move or remove it before generating.",
    csv_not_directory: "Existing .rssspool is not a managed directory. Move or remove it before generating.",
    csv_unmanaged: "The .rssspool/ directory contains unmanaged files. Move or remove them before generating.",
    csv_symlink: "The .rssspool/episodes.csv entry is a symbolic link. Move or remove it before generating.",

    feed_invalid_xml: "RSS XML is invalid or contains an unsupported DOCTYPE declaration.",
    feed_missing_channel: "RSS feed is missing a show title or episodes.",
    feed_missing_episode_fields: "Each episode must have an identifier and title.",
    feed_duplicate_episode_id: "Duplicate episode identifier found in RSS feed.",
    feed_invalid_url: "Provide a public HTTP(S) RSS URL.",
    feed_http_error: "Failed to fetch RSS feed (HTTP {status}).",
    feed_network_error: "Failed to connect to the RSS feed URL. Check the URL, network connection, and server availability.",
    feed_network_error_code: "Failed to connect to the RSS feed URL ({code}). Check the URL, network connection, and server availability.",
    feed_timeout: "Timed out while fetching the RSS feed. Check the URL and server responsiveness, then try again.",
    feed_read_error: "Failed to read the RSS feed response body. Check the server response and try again.",
    feed_read_error_code: "Failed to read the RSS feed response body ({code}). Check the server response and try again.",

    config_not_object: "rssspool.json: Expected a JSON object.",
    config_unknown_key: "rssspool.json: Unknown property \"{field}\".",
    config_invalid_title: "rssspool.json: title must be a non-empty string.",
    config_invalid_accent_color: "rssspool.json: accentColor must be in #RRGGBB format.",
    config_invalid_hidden_episodes_type: "rssspool.json: hiddenEpisodes must be an array.",
    config_invalid_hidden_episode_path: "rssspool.json: hiddenEpisodes entries must be \"id:\" plus 32 lowercase hex chars, or episodes/<32 lowercase hex chars>.html.",
    config_invalid_episode_url_pattern: "rssspool.json: episodeUrlPattern must be a site-local .html path built from the variables id, year, month, day, episode, season, and slug, with no unknown variables, parent references, or reserved names.",
    config_redirects_format: "redirects.txt: each non-comment line must be \"/old-path -> /new-path\" using site-local absolute paths.",
    config_redirects_duplicate: "redirects.txt: duplicate redirect source {path}.",
    config_redirects_chain: "redirects.txt: redirect target {path} is also a redirect source.",
    config_redirects_admin_path: "redirects.txt: {path} is a reserved management path.",
    config_redirects_page_conflict: "redirects.txt: {path} collides with a generated page.",
    config_redirects_target: "redirects.txt: redirect target {path} must be \"/\" or a public .html page.",
    config_redirects_limit: "redirects.txt: exceeds the maximum of {max} redirect rules.",
    naming_invalid_path: "Generated episode path is invalid: {path}",
    naming_reserved_path: "Generated episode path uses a reserved name: {path}",
    naming_path_conflict: "Episode paths still collide after applying the short identifier suffix: {path}",
    naming_dir_conflict: "Generated episode paths conflict: {path} would need to be both a file and a directory.",
    naming_missing_identifier: "An episode is missing its identifier key.",
    config_invalid_site_url: "rssspool.json: siteUrl must be an https:// origin without path, query, fragment, or credentials.",
    config_invalid_podcast_label: "rssspool.json: podcastLabel must be a string.",
    config_invalid_episodes_per_page: "rssspool.json: episodesPerPage must be a positive safe integer.",
    config_invalid_language: "rssspool.json: language must be \"en\" or \"ja\".",

    project_feed_missing: "rssspool.feed.json: File not found. Run \"rssspool init <directory>\" first.",
    project_feed_invalid_json: "rssspool.feed.json: Invalid JSON format.",
    project_feed_not_object: "rssspool.feed.json: Expected a JSON object.",
    project_feed_unknown_key: "rssspool.feed.json: Unknown property \"{field}\".",
    project_feed_invalid_url: "rssspool.feed.json: rssUrl must be a public http:// or https:// URL.",

    cf_missing: "Local Cloudflare CLI (cf) was not found in node_modules. Run \"npm install\" in this project directory to install the required cf@{version} dependency (global cf on PATH is intentionally not used).",
    cf_unreadable: "Local Cloudflare CLI (cf) in node_modules could not be read. Reinstall project dependencies with \"npm install\".",
    cf_invalid_json: "Failed to parse JSON output from cf {command}.",
    cf_unexpected_response: "Unexpected JSON response from cf {command}.",
    cf_command_failed: "Cloudflare CLI command failed ({detail}).",

    deploy_invalid_domain: "Invalid domain name. Provide a hostname such as podcast.example.com without protocol or path.",
    deploy_domain_ip: "Domain name must be a valid DNS hostname, not an IP address.",
    deploy_domain_dns: "Invalid domain name. Provide a valid DNS hostname such as podcast.example.com.",
    deploy_invalid_project_id: "Invalid project identifier.",
    deploy_invalid_publish_token_length: "RSSSPOOL_PUBLISH_TOKEN must be at least 16 characters without whitespace.",
    deploy_publish_token_reuse: "RSSSPOOL_PUBLISH_TOKEN must be separate from CLOUDFLARE_API_TOKEN. Do not reuse your Cloudflare API token for publishing.",
    deploy_operation_cancelled: "Operation cancelled.",
    deploy_invalid_selection: "Invalid selection.",
    deploy_select_prompt: "Select [1-{max}]: ",
    deploy_state_invalid_json: "Invalid JSON in deployment state file.",
    deploy_state_missing_fields: "Deployment state file is missing required resource identifiers.",

    doctor_heading: "RssSpool Cloudflare Diagnostics",
    doctor_verified: "Verified checks:",
    doctor_warnings: "Warnings:",
    doctor_unverified: "Not verified by read-only check:",
    doctor_action_required: "Action required:",
    doctor_next_step: "Next step: {remediation}",
    doctor_unverified_write: "Write permissions for creating/updating R2 buckets, Workers, Durable Objects, Secrets, and Custom Domains (verified only when deploying).",
    doctor_unverified_quota: "Remaining Cloudflare Free plan quota and billing status (check in the Cloudflare Dashboard).",
    doctor_unverified_tls: "Live HTTPS reachability and TLS certificate issuance for the custom domain.",
    doctor_unverified_domain: "Target domain and DNS/Worker/bucket collision checks (pass --domain <hostname> or deploy first to verify).",

    check_config_ok: "Validated rssspool.feed.json, rssspool.json, and custom.css",
    check_config_rem: "Fix rssspool.feed.json, rssspool.json, or custom.css, then re-run.",
    check_cf_ok: "Local cf v{version} found in node_modules",
    check_cf_rem: "Run \"npm install\" in this project directory to install cf@{version}.",
    check_state_incomplete: "Existing deployment record ({path}) is incomplete: {reason}",
    check_state_incomplete_rem: "Inspect your Cloudflare account manually to confirm existing resources. RssSpool will not automatically adopt or delete resources without a complete record.",
    check_state_valid: "Recorded deployment for {hostname} (worker: {workerName}, bucket: {bucketName}, stage: {stage})",
    check_state_missing: "No prior deployment recorded (fresh setup)",
    check_trusted_mismatch: "Project deployment state does not match the out-of-project trusted target record.",
    check_trusted_mismatch_rem: "Inspect .rssspool-state/deploy.json for tampering or unexpected edits before proceeding.",
    check_domain_rem: "Pass a valid hostname such as --domain podcast.example.com.",
    check_domain_mismatch: "Target domain mismatch: project is recorded for \"{recorded}\", but \"{requested}\" was requested.",
    check_domain_mismatch_rem: "Use the recorded domain \"{recorded}\" or initialize a separate project directory for \"{requested}\".",
    check_publish_token_rem: "Set RSSSPOOL_PUBLISH_TOKEN to a dedicated random secret separate from CLOUDFLARE_API_TOKEN.",
    check_hygiene_secret_key: "rssspool.json contains a suspicious key \"{key}\". Never store secrets in rssspool.json.",

    auth_required: "Cloudflare authentication is required before deploying.",
    auth_login_prompt: "Open Cloudflare browser authentication (cf auth login)? [y/N]: ",
    auth_login_cancelled: "Cloudflare login was cancelled before making any changes.",
    auth_login_cancelled_rem: "Run `npm run deploy` again to authenticate, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
    auth_login_failed: "Cloudflare authentication failed ({detail}).",
    auth_login_failed_rem: "Retry `npm run deploy` or configure CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
    auth_expired: "Cloudflare credentials are disabled or expired.",
    auth_missing: "Not authenticated with Cloudflare.",
    auth_missing_rem: "Run `npm run deploy` interactively to sign in via browser, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for non-interactive use.",
    auth_ok: "Authenticated via {source}",
    auth_source_token: "CLOUDFLARE_API_TOKEN",
    auth_source_oauth: "cf OAuth profile",

    account_non_interactive_missing: "Non-interactive deploy requires {vars} in the environment.",
    account_non_interactive_missing_rem: "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, pass --domain <hostname> and --yes, then retry.",
    account_mismatch: "Account mismatch: project is recorded for account \"{recorded}\", but CLOUDFLARE_ACCOUNT_ID is \"{requested}\".",
    account_mismatch_rem: "Set CLOUDFLARE_ACCOUNT_ID={recorded} or use a separate project directory.",
    account_ok: "Account: {name} ({id})",
    account_ok_no_list: "Account: {id} (Account Settings:Read unavailable; continuing with explicit account ID)",
    account_ok_id: "Account: {id}",
    account_warn_no_list: "Account listing permission (Account Settings:Read) is unavailable; account name could not be verified.",
    account_not_found: "Account \"{id}\" is not accessible with the current credentials.",
    account_not_found_rem: "Verify CLOUDFLARE_ACCOUNT_ID and ensure your token or login has access to that account.",
    account_choose: "Available Cloudflare accounts:",
    account_ambiguous: "Multiple Cloudflare accounts are accessible ({count}). Specify CLOUDFLARE_ACCOUNT_ID.",
    account_ambiguous_rem: "Set CLOUDFLARE_ACCOUNT_ID to the target account ID.",
    account_list_failed: "Unable to list Cloudflare accounts ({detail}).",
    account_none: "No accessible Cloudflare accounts were found.",
    account_none_rem: "Set CLOUDFLARE_ACCOUNT_ID or grant Account Settings:Read permission to your credentials.",

    zones_ok: "Found {count} active zone(s) in account",
    zones_forbidden: "Missing permission to list zones (Zone:Read required).",
    zones_failed: "Failed to list zones ({detail}).",
    zones_rem: "Grant Zone:Read permission on the target zone (or re-authenticate with cf auth login).",
    zones_choose: "Available Cloudflare zones:",
    zones_prompt_subdomain: "Subdomain or hostname under {zone} (e.g. podcast): ",
    domain_required: "A target hostname is required.",
    domain_required_rem: "Enter a subdomain such as podcast or pass --domain podcast.example.com.",
    domain_invalid_zone_rem: "Provide a valid unused subdomain under {zone}.",
    domain_required_noninteractive: "Target domain is required. Pass --domain <hostname> in non-interactive mode.",
    domain_required_noninteractive_rem: "Pass --domain podcast.example.com (under an active zone in your Cloudflare account).",
    zone_inactive: "Zone \"{zone}\" is not active (status: {status}).",
    zone_out_of_scope: "Domain \"{hostname}\" does not belong to any active Cloudflare zone in account \"{accountId}\".",
    zone_out_of_scope_rem: "Choose a hostname under an active zone managed in this Cloudflare account.",
    zone_mismatch: "Zone mismatch: project is recorded for zone \"{recorded}\", but \"{hostname}\" resolved to zone \"{resolved}\".",
    zone_mismatch_rem: "Inspect the zone ownership manually before proceeding.",
    zone_match_ok: "Domain {hostname} matched active zone {zone} ({id})",
    warn_site_url_mismatch: "rssspool.json siteUrl is \"{siteUrl}\", which differs from \"https://{hostname}\".",

    r2_ok: "R2 is available ({count} bucket(s) visible)",
    r2_not_enabled: "Cloudflare R2 is not enabled on this account.",
    r2_not_enabled_rem: "Enable R2 manually in the Cloudflare Dashboard (R2 Object Storage) before deploying. RssSpool will not change billing or plans automatically.",
    r2_forbidden: "Missing permission to inspect R2 buckets (Workers R2 Storage:Read/Edit required).",
    r2_forbidden_rem: "Grant Workers R2 Storage:Edit (or Read for doctor) permission to your API token.",
    r2_failed: "Failed to check R2 availability ({detail}).",
    r2_failed_rem: "Verify network connectivity and R2 status in the Cloudflare Dashboard.",

    worker_domain_conflict: "Custom domain conflict: \"{hostname}\" is attached to another Worker \"{worker}\".",
    worker_domain_conflict_rem: "Choose an unused subdomain or detach the custom domain from the other Worker manually.",
    worker_conflict: "Worker conflict: \"{workerName}\" already exists in account \"{accountId}\" and its immutable ID cannot be verified against this project's deployment record.{hint}",
    worker_conflict_hint: " A previous deploy stopped at stage \"deploy_worker\" before the Worker ID could be verified.",
    worker_conflict_rem: "Inspect Worker \"{workerName}\" in the Cloudflare Dashboard. If it is a leftover from an interrupted first deploy, remove it manually (or choose a different subdomain) before retrying.",
    worker_domain_unverifiable: "Worker \"{workerName}\" response did not include verifiable custom domain references.",
    worker_domain_id_mismatch: "Custom domain \"{hostname}\" on Worker \"{workerName}\" has a different domain ID than recorded.",
    worker_domain_missing: "Worker \"{workerName}\" is not attached to custom domain \"{hostname}\" in zone \"{zoneId}\".",
    worker_domain_failed: "Custom domain verification failed: {reason}",
    worker_domain_failed_rem: "Inspect the Worker's custom domains in the Cloudflare Dashboard before redeploying.",
    worker_verified_ok: "Verified ownership of Worker \"{workerName}\" ({id}) and custom domain \"{hostname}\"",
    worker_recorded_missing: "Recorded Worker \"{workerName}\" was not found in account \"{accountId}\".",
    worker_recorded_missing_rem: "Inspect your Cloudflare account manually before recreating or moving resources to avoid losing episode history.",
    worker_available_ok: "Worker name \"{workerName}\" is available",
    worker_forbidden: "Missing permission to inspect Workers (Workers Scripts:Read/Edit required).",
    worker_failed: "Failed to inspect Worker \"{workerName}\" ({detail}).",
    worker_rem: "Grant Workers Scripts:Edit (or Read for doctor) permission and retry.",

    dns_conflict: "DNS conflict for \"{hostname}\": existing record(s) found ({summary}) that cannot be attributed to verified custom domain \"{domainId}\" on Worker \"{workerName}\".",
    dns_conflict_rem: "Choose an unused subdomain or inspect the existing DNS records manually. RssSpool will not overwrite unverified DNS records.",
    dns_verified_ok: "Existing DNS record(s) for {hostname} match verified custom domain ({domainId}) on Worker \"{workerName}\" ({workerId})",
    dns_available_ok: "No conflicting DNS records found for {hostname}",
    dns_forbidden: "Missing permission to inspect DNS records (DNS:Read required).",
    dns_failed: "Failed to inspect DNS records for {hostname} ({detail}).",
    dns_rem: "Grant DNS:Read permission for the target zone and retry.",

    r2_conflict: "R2 bucket conflict: \"{bucketName}\" already exists and its creation_date cannot be verified against this project's deployment record.",
    r2_conflict_rem: "Inspect the existing R2 bucket manually. RssSpool will not adopt an existing bucket by name alone or when creation_date is missing.",
    r2_public: "R2 bucket \"{bucketName}\" has public access enabled (r2.dev or custom domain). RssSpool requires a private R2 bucket.",
    r2_public_rem: "Disable public r2.dev and R2 custom domain access on the bucket in the Cloudflare Dashboard.",
    r2_verified_ok: "Verified private R2 bucket \"{bucketName}\"",
    r2_privacy_forbidden: "Cannot verify R2 bucket \"{bucketName}\" privacy due to missing permissions.",
    r2_privacy_failed: "Cannot verify R2 bucket \"{bucketName}\" privacy ({detail}).",
    r2_privacy_rem: "Grant Workers R2 Storage:Read/Edit permissions and confirm r2.dev and custom domains are disabled on the bucket before retrying.",
    r2_recorded_missing: "Recorded R2 bucket \"{bucketName}\" was not found in account \"{accountId}\".",
    r2_recorded_missing_rem: "Inspect your Cloudflare R2 buckets manually before redeploying.",
    r2_available_ok: "R2 bucket name \"{bucketName}\" is available",
    r2_inspect_failed: "Failed to inspect R2 bucket \"{bucketName}\" ({detail}).",
    r2_inspect_rem: "Verify R2 permissions and retry.",

    do_conflict: "Durable Object namespace conflict: namespace already exists for Worker \"{workerName}\" without verified Worker ownership.",
    do_conflict_rem: "Inspect existing Durable Object namespaces manually. RssSpool will not adopt legacy or external Durable Objects.",
    do_non_sqlite: "Durable Object \"{className}\" for \"{workerName}\" does not use SQLite storage.",
    do_non_sqlite_rem: "v1.0 requires a fresh SQLite-backed Publisher Durable Object. Migration from pre-v1.0 legacy DOs is not supported.",
    do_verified_ok: "Verified SQLite Durable Object \"{className}\" for \"{workerName}\"",
    do_available_ok: "No conflicting Durable Object namespaces found for \"{workerName}\"",
    do_warn_forbidden: "Durable Object namespace list permission unavailable; skipped pre-check.",
    do_warn_failed: "Could not list Durable Object namespaces ({detail}).",

    publish_token_env_ok: "Publish token available via RSSSPOOL_PUBLISH_TOKEN",
    publish_token_store_ok: "Publish token available in user-private secret store",
    publish_token_missing_check: "Publish token is missing locally for this deployed site.",
    publish_token_missing_warn: "Local PUBLISH_TOKEN is missing. Provide RSSSPOOL_PUBLISH_TOKEN or run \"npm run deploy -- --rotate-publish-token\" to register a new token.",
    publish_token_missing_rem: "Set RSSSPOOL_PUBLISH_TOKEN or re-run with \"npm run deploy -- --rotate-publish-token\" to register a new token.",

    state_drift_r2: "R2 bucket \"{bucketName}\" state changed between approval and deployment.",
    state_drift_worker: "Worker \"{workerName}\" state changed between approval and deployment.",
    state_drift_rem: "Re-run `npm run doctor` and inspect your Cloudflare account before retrying.",

    deploy_plan_heading: "Deployment plan:",
    deploy_plan_account: "  Account:        {name} ({id})",
    deploy_plan_domain: "  Domain:         https://{hostname} (zone: {zone})",
    deploy_plan_r2: "  R2 bucket:      {bucketName} ({action}, private)",
    deploy_plan_worker: "  Worker:         {workerName} ({action}; workers.dev and preview URLs disabled)",
    deploy_plan_do: "  Durable Object: {className} (SQLite, instance \"{instanceName}\")",
    deploy_plan_cron: "  Cron schedule:  {schedule}",
    deploy_plan_secret: "  Worker secret:  PUBLISH_TOKEN ({action})",
    deploy_cost_heading: "Cost and billing notice:",
    deploy_cost_body: "  RssSpool targets the Cloudflare Free plan, but R2 must be enabled in your Cloudflare account\n  and usage beyond Free tier allowances (Workers requests, Durable Objects duration/SQLite rows,\n  and R2 storage/operations) can incur charges. RssSpool will not modify your plan or billing.",
    deploy_cost_refs: "  Pricing references: {urls}",

    deploy_action_r2_reuse: "reuse verified bucket",
    deploy_action_r2_create: "create",
    deploy_action_worker_update: "update verified worker",
    deploy_action_worker_create: "create",
    deploy_action_secret_preserve: "preserve existing",
    deploy_action_secret_rotate_env: "rotate from RSSSPOOL_PUBLISH_TOKEN",
    deploy_action_secret_rotate_new: "rotate with new random secret",
    deploy_action_secret_register_env: "register from RSSSPOOL_PUBLISH_TOKEN",
    deploy_action_secret_register_new: "generate and register",

    deploy_dry_run_ok: "Dry-run build and cf validation succeeded for {hostname} (worker: {workerName}, bucket: {bucketName}).",
    deploy_dry_run_noop: "No Cloudflare resources were created or modified.",
    deploy_dry_run_failed: "Dry-run failed: {detail}",
    deploy_confirm_prompt: "Proceed with deployment? [y/N]: ",
    deploy_requires_yes: "Deployment requires explicit approval. Re-run with --yes in non-interactive mode.",
    deploy_cancelled: "Deployment cancelled. No Cloudflare resources were created or modified.",
    deploy_prewrite_failed: "Pre-write verification failed: {detail}",
    deploy_prewrite_abort: "Target state changed or failed verification before writing. Aborting without modifying Cloudflare resources:",
    deploy_r2_no_creation_date: "Created R2 bucket \"{bucketName}\" did not return creation_date; cannot establish verified bucket ownership.",
    deploy_worker_no_id: "Could not confirm immutable Worker ID for \"{workerName}\" after deployment.",
    deploy_worker_no_domain: "Could not confirm custom domain \"{hostname}\" attachment on Worker \"{workerName}\" after deployment.",
    deploy_failed_stage: "Deployment failed at stage \"{stage}\": {detail}",
    deploy_resources_summary: "Created/verified resources: {summary}",
    deploy_resources_deployed: "Deployed resources: {summary}",
    deploy_resources_none: "none",
    deploy_rotate_preserved: "The previous local PUBLISH_TOKEN was preserved unchanged.",
    deploy_previous_preserved: "Any previously published site remains unchanged.",
    deploy_failed_rem: "Next step: Resolve the issue above and re-run \"npm run deploy\" (or inspect your Cloudflare Dashboard if the failure occurred during Worker upload).",
    deploy_verifying_propagation: "Worker deployed to https://{hostname}. Verifying new build propagation...",
    deploy_requesting_publish: "New build verified on https://{hostname}. Requesting site publication...",

    ready_missing_token: "Manual publish token is missing. Refusing to send an unauthenticated readiness request.",
    ready_token_confusion: "Refusing to use CLOUDFLARE_API_TOKEN as the manual publish token.",
    ready_missing_build_id: "Build identifier is missing for propagation check.",
    ready_waiting_tls: "Waiting for https://{hostname}/ to serve the new build...",
    ready_waiting_build: "Waiting for the new Worker and Publisher Durable Object build to propagate on https://{hostname}/...",
    ready_network_error: "Readiness check to {endpoint} did not complete ({detail}). If this is the first deploy, TLS certificate propagation may still be in progress.",
    ready_network_rem: "Next step: Verify https://{hostname}/ and Worker logs, then run \"npm run sync\" once the domain responds.",
    ready_redirect: "Readiness check to {endpoint} received a redirect (HTTP {status}) and was refused to protect PUBLISH_TOKEN.",
    ready_redirect_rem: "Next step: Verify your custom domain DNS and Cloudflare SSL/TLS redirect rules, then retry.",
    ready_forbidden: "Readiness check was rejected (HTTP 403).",
    ready_forbidden_rem: "Next step: Check access rules on https://{hostname}/ and retry with \"npm run sync\".",
    ready_stale_both: "Both Worker and Publisher Durable Object are still serving an older build.",
    ready_stale_worker: "The edge Worker is still serving an older build.",
    ready_stale_publisher: "The Publisher Durable Object is still running an older build.",
    ready_auth_propagating: "Authentication on {endpoint} returned HTTP {status} while the updated secret or Worker is still propagating.",
    ready_old_worker: "An older Worker build without readiness support is still responding.",
    ready_transient_http: "Readiness check returned HTTP {status} while waiting for the new build to propagate.",
    ready_timeout_default: "The deployed Worker and Publisher Durable Object did not report the new build within the timeout.",
    ready_timeout: "New build did not finish propagating within the wait limit: {detail}",
    ready_not_triggered: "Publication was not triggered against the older build.",
    ready_timeout_rem: "Next step: Wait briefly for Cloudflare propagation to finish, then run \"npm run sync\".",

    publish_missing_token: "Manual publish token is missing. Refusing to send an unauthenticated publish request.",
    publish_missing_token_rem: "Next step: Set RSSSPOOL_PUBLISH_TOKEN or run \"npm run deploy -- --rotate-publish-token\" after verifying your target.",
    publish_token_confusion: "Refusing to use CLOUDFLARE_API_TOKEN as the manual publish token.",
    publish_token_confusion_rem: "Next step: Use a separate PUBLISH_TOKEN via user-private secret storage or RSSSPOOL_PUBLISH_TOKEN.",
    publish_network_error: "Publish request to {endpoint} did not complete ({detail}).",
    publish_network_unknown: "The publication result is unknown. If this is the first deploy, TLS certificate propagation may still be in progress.",
    publish_network_rem: "Next step: Verify https://{hostname}/ and Worker logs, then run \"npm run sync\" once the domain responds.",
    publish_redirect: "Publish request to {endpoint} received a redirect (HTTP {status}) and was refused to protect PUBLISH_TOKEN.",
    publish_redirect_rem: "Next step: Verify your custom domain DNS and Cloudflare SSL/TLS redirect rules, then retry.",
    publish_build_mismatch_412: "Publish request reached an older Worker or Publisher Durable Object build (HTTP 412) and was rejected without running publication.",
    publish_build_mismatch_header: "Publish response did not confirm the newly deployed build identifier. An older Worker may still be serving.",
    publish_build_mismatch_rem: "Next step: Wait briefly for Cloudflare propagation to complete, then run \"npm run sync\".",
    publish_complete: "Publication complete: https://{hostname}/",
    publish_accepted: "Publication accepted and running in the background.",
    publish_correlation_id: "Correlation ID: {id}",
    publish_check_logs: "Check https://{hostname}/ and Cloudflare Worker logs to confirm completion.",
    publish_conflict_409: "Another publication is already in progress (HTTP 409). The active job was not replaced.",
    publish_conflict_409_rem: "Next step: Wait for the current job to finish and check https://{hostname}/ and Worker logs before running \"npm run sync\".",
    publish_auth_failed: "Publish authentication failed (HTTP {status}).",
    publish_auth_failed_rem: "After a recent deployment, wait for propagation and retry \"npm run sync\". If authentication still fails, verify the publish token before rotating it with \"npm run deploy -- --rotate-publish-token\".",
    publish_invalid_settings: "Published Worker rejected rssspool.json settings (HTTP 422). Previous published site was preserved.",
    publish_invalid_settings_rem: "Next step: Fix rssspool.json, verify with \"npm run preview\", and redeploy with \"npm run deploy\".",
    publish_http_error: "Publish request failed with HTTP {status}. Previous published site was preserved.",
    publish_http_error_rem: "Next step: Inspect Worker logs in the Cloudflare Dashboard, then run \"npm run sync\".",

    sync_no_target: "No deployed target is recorded for this project. Refusing to send credentials to an unconfirmed destination.",
    sync_no_target_rem: "Next step: Deploy first with \"npm run deploy\".",
    sync_incomplete_state: "Deployment record is incomplete or Worker deployment has not completed. Refusing to send publish credentials.",
    sync_incomplete_state_rem: "Next step: Run \"npm run doctor\" and complete deployment with \"npm run deploy\".",
    sync_trusted_mismatch: "Project deployment state does not match the out-of-project trusted target record. Refusing to send PUBLISH_TOKEN.",
    sync_trusted_mismatch_rem: "Next step: Inspect .rssspool-state/deploy.json for unauthorized edits before running sync.",
    sync_domain_mismatch: "Destination mismatch: project is deployed to \"{recorded}\", not \"{requested}\". Refusing to send PUBLISH_TOKEN.",
    sync_domain_mismatch_rem: "Next step: Run \"npm run sync\" without changing the domain, or deploy the new domain in its own project.",
    sync_env_token_requires_domain: "Using RSSSPOOL_PUBLISH_TOKEN without an out-of-project trusted target record requires an explicit --domain <hostname> to prevent sending the token to a tampered project state.",
    sync_env_token_requires_domain_rem: "Next step: Run \"npm run sync -- --domain {hostname}\" after confirming the destination.",
    sync_missing_local_token: "Manual publish token is not available locally. Refusing to publish without authentication or silently rotate the secret.",
    sync_missing_local_token_rem: "Next step: Set RSSSPOOL_PUBLISH_TOKEN (with --domain <hostname> in CI) or run \"npm run deploy -- --rotate-publish-token\" after verifying your target.",

    error_network: "Network error",
    error_network_code: "Network error ({code})",
    error_timeout: "The operation timed out. Check your network connection and try again.",
    error_permission: "Permission denied ({code}). Check file permissions and try again.",
    error_read_only: "The filesystem is read-only ({code}). Choose a writable directory and try again.",
    error_disk_full: "Not enough disk space ({code}). Free up space and try again.",
    error_not_found: "Required file or directory was not found ({code}).",
    error_invalid_path: "Invalid file or directory path ({code}).",
    error_unexpected_code: "Unexpected error ({code}).",
    error_unexpected: "Unexpected error.",
  },
  ja: {
    help_main: [
      "使い方: rssspool <コマンド> [オプション]",
      "",
      "コマンド:",
      "  init <directory> [--rss <url>]             独立した番組サイトプロジェクトを作成",
      "  preview [--rss <url>]                      dist/ にローカル確認用サイトを生成",
      "  doctor [--domain <hostname>]               ローカル設定・cf CLI・Cloudflare 前提条件を診断",
      "  deploy [--domain <hostname>] [--yes]       Worker をビルドして Cloudflare へ公開",
      "  sync [--domain <hostname>]                 公開済みサイトへ手動更新を要求",
      "",
      "オプション:",
      "  --lang <en|ja>                             CLI の操作言語を指定（RSSSPOOL_LANG と OS ロケールより優先）",
      "  -h, --help                                 ヘルプを表示",
      "  -v, --version                              パッケージのバージョンを表示",
    ].join("\n"),
    help_init: [
      "使い方: rssspool init <directory> [--rss <url>]",
      "",
      "ローカル確認と Cloudflare 公開スクリプトを含む独立した番組サイトプロジェクトを作成します。",
      "",
      "オプション:",
      "  --rss <url>     公開 HTTP(S) の Podcast RSS URL（対話実行時は入力を案内）",
      "  --lang <en|ja>  CLI の操作言語を指定",
      "  -h, --help      ヘルプを表示",
    ].join("\n"),
    help_preview: [
      "使い方: rssspool preview [--rss <url>]",
      "",
      "rssspool.json、custom.css、rssspool.feed.json を使って dist/ に静的サイトを生成します。",
      "",
      "オプション:",
      "  --rss <url>     rssspool.feed.json の RSS URL を一時的に上書き",
      "  --lang <en|ja>  CLI の操作言語を指定",
      "  -h, --help      ヘルプを表示",
    ].join("\n"),
    help_doctor: [
      "使い方: rssspool doctor [--domain <hostname>]",
      "",
      "ローカル設定、ローカル cf CLI、Cloudflare 認証、ゾーン、R2、既存リソースの衝突を読み取り専用で診断します。",
      "",
      "オプション:",
      "  --domain <hostname>  確認対象の独自ドメイン（ホスト名）",
      "  --lang <en|ja>       CLI の操作言語を指定",
      "  -h, --help           ヘルプを表示",
    ].join("\n"),
    help_deploy: [
      "使い方: rssspool deploy [--domain <hostname>] [--yes] [--dry-run] [--rotate-publish-token]",
      "",
      "プロジェクト内の cf CLI を使って番組サイトをビルドし、Cloudflare へ公開します。",
      "",
      "オプション:",
      "  --domain <hostname>       公開先の独自ドメイン（例: podcast.example.com）",
      "  --yes                     対話確認なしで公開計画を承認",
      "  --dry-run                 クラウドに書き込まずに設定検証・ビルド・cf のドライランを実行",
      "  --rotate-publish-token    所有権を確認したうえで新しい PUBLISH_TOKEN を登録",
      "  --lang <en|ja>            CLI の操作言語を指定",
      "  -h, --help                ヘルプを表示",
    ].join("\n"),
    help_sync: [
      "使い方: rssspool sync [--domain <hostname>]",
      "",
      "再デプロイせずに、公開済みサイトへ認証付きの手動更新を要求します。",
      "",
      "オプション:",
      "  --domain <hostname>  公開先ホスト名を確認（信頼記録がない環境で RSSSPOOL_PUBLISH_TOKEN を使う場合は必須）",
      "  --lang <en|ja>       CLI の操作言語を指定",
      "  -h, --help           ヘルプを表示",
    ].join("\n"),

    cli_invalid_lang: "--lang の値が不正です。en または ja を指定してください。",
    cli_unknown_command: "不明なコマンドです。",
    cli_unknown_command_value: "不明なコマンドです: {value}",
    cli_unknown_option: "不明なオプションです。",
    cli_unknown_option_value: "不明なオプションです: {value}",
    cli_unexpected_argument: "想定外の引数が指定されました。",
    cli_missing_directory: "必須引数 <directory> がありません。",
    cli_too_many_arguments: "引数が多すぎます。",
    cli_unexpected_positional: "想定外の位置引数が指定されました。",
    cli_parse_args_error: "コマンドラインオプションが不正です。",

    init_prompt_rss: "公開 RSS URL: ",
    init_created: "RssSpool プロジェクトを作成しました: {directory}",
    init_next_steps: "次の手順:",
    init_invalid_directory: "作成先ディレクトリに有効なパスを指定してください。",
    init_parent_not_dir: "親パスがディレクトリではないため、作成先パスが無効です。",
    init_symlink_target: "作成先パスにシンボリックリンクは指定できません。",
    init_target_not_dir: "作成先パスは既に存在し、ディレクトリではありません。",
    init_target_not_empty: "作成先ディレクトリが空ではありません。",
    init_rss_required_noninteractive: "RSS URL が必要です。非対話実行では --rss <url> を指定してください。",
    init_rss_required: "RSS URL を入力してください。",
    init_cancelled: "初期化を中止しました。",

    preview_generated: "{title}（{count} {unit}）を生成しました",
    preview_unit_one: "件",
    preview_unit_other: "件",
    preview_output: "出力先: dist/index.html",
    preview_csv: "各回対応表 CSV: {path}（RSS 掲載分のみ。過去の割当により公開 URL と異なる場合があります）",
    preview_open: "ブラウザで開く: {url}",

    generate_invalid_rss_url: "RSS URL が不正です。公開の http:// または https:// URL を指定してください。",
    generate_rss_credentials: "RSS URL に認証情報を含めないでください。",
    generate_file_not_found: "{label}: ファイルが見つかりません。",
    generate_invalid_json: "{label}: JSON 形式が不正です。",
    generate_dist_not_directory: "既存の dist は管理対象のディレクトリではありません。移動または削除してから再実行してください。",
    generate_dist_unmanaged: "既存の dist/ に管理外のファイルがあります。移動または削除してから再実行してください。",
    csv_not_directory: "既存の .rssspool は管理対象のディレクトリではありません。移動または削除してから再実行してください。",
    csv_unmanaged: ".rssspool/ ディレクトリに管理外のファイルがあります。移動または削除してから再実行してください。",
    csv_symlink: ".rssspool/episodes.csv はシンボリックリンクです。移動または削除してから再実行してください。",

    feed_invalid_xml: "RSS の XML が不正か、未対応の文書型宣言を含んでいます。",
    feed_missing_channel: "番組名またはエピソードがありません。",
    feed_missing_episode_fields: "各回には識別子とタイトルが必要です。",
    feed_duplicate_episode_id: "エピソードの識別子が重複しています。",
    feed_invalid_url: "公開 RSS の HTTP(S) URL を指定してください。",
    feed_http_error: "RSS の取得に失敗しました (HTTP {status})。",
    feed_network_error: "RSS フィードへの接続に失敗しました。URL、ネットワーク接続、配信元サーバーの状態を確認してください。",
    feed_network_error_code: "RSS フィードへの接続に失敗しました（{code}）。URL、ネットワーク接続、配信元サーバーの状態を確認してください。",
    feed_timeout: "RSS フィードの取得がタイムアウトしました。URL と配信元サーバーの応答を確認して再試行してください。",
    feed_read_error: "RSS フィードの応答本文を読み込めませんでした。配信元サーバーの応答を確認して再試行してください。",
    feed_read_error_code: "RSS フィードの応答本文を読み込めませんでした（{code}）。配信元サーバーの応答を確認して再試行してください。",

    config_not_object: "rssspool.json: オブジェクトを指定してください。",
    config_unknown_key: "rssspool.json: 未知の項目 \"{field}\" があります。",
    config_invalid_title: "rssspool.json: title は空でない文字列にしてください。",
    config_invalid_accent_color: "rssspool.json: accentColor は #RRGGBB 形式で指定してください。",
    config_invalid_hidden_episodes_type: "rssspool.json: hiddenEpisodes は配列で指定してください。",
    config_invalid_hidden_episode_path: "rssspool.json: hiddenEpisodes は id:＋小文字16進数32桁、または episodes/＋小文字16進数32桁＋.html で指定してください。",
    config_invalid_episode_url_pattern: "rssspool.json: episodeUrlPattern は id、year、month、day、episode、season、slug の各変数を使ったサイト内の .html パスで指定してください。未知の変数、親ディレクトリ参照、予約名は使えません。",
    config_redirects_format: "redirects.txt: コメント以外の各行はサイト内の絶対パスで「/旧パス -> /新パス」の形式にしてください。",
    config_redirects_duplicate: "redirects.txt: 転送元 {path} が重複しています。",
    config_redirects_chain: "redirects.txt: 転送先 {path} が別の転送元になっています。",
    config_redirects_admin_path: "redirects.txt: {path} は予約された管理用パスです。",
    config_redirects_page_conflict: "redirects.txt: {path} は生成ページと衝突しています。",
    config_redirects_target: "redirects.txt: 転送先 {path} は \"/\" または公開 .html ページで指定してください。",
    config_redirects_limit: "redirects.txt: 転送ルールの上限（{max} 件）を超えています。",
    naming_invalid_path: "生成された各回のパスが不正です: {path}",
    naming_reserved_path: "生成された各回のパスが予約名です: {path}",
    naming_path_conflict: "短縮 ID の接尾辞を付けても各回のパスが重複しています: {path}",
    naming_dir_conflict: "生成された各回のパスが衝突します（ファイルとディレクトリの両方は作れません）: {path}",
    naming_missing_identifier: "識別子キーのない各回があります。",
    config_invalid_site_url: "rssspool.json: siteUrl はパスやクエリ、フラグメント、認証情報を含まない https:// のオリジンで指定してください。",
    config_invalid_podcast_label: "rssspool.json: podcastLabel は文字列で指定してください。",
    config_invalid_episodes_per_page: "rssspool.json: episodesPerPage は正の安全な整数で指定してください。",
    config_invalid_language: "rssspool.json: language は \"en\" または \"ja\" で指定してください。",

    project_feed_missing: "rssspool.feed.json: ファイルが見つかりません。先に \"rssspool init <directory>\" を実行してください。",
    project_feed_invalid_json: "rssspool.feed.json: JSON 形式が不正です。",
    project_feed_not_object: "rssspool.feed.json: オブジェクトを指定してください。",
    project_feed_unknown_key: "rssspool.feed.json: 未知の項目 \"{field}\" があります。",
    project_feed_invalid_url: "rssspool.feed.json: rssUrl は公開の http:// または https:// URL にしてください。",

    cf_missing: "node_modules にローカルの Cloudflare CLI (cf) が見つかりません。このディレクトリで \"npm install\" を実行して cf@{version} を導入してください（PATH 上のグローバル cf は意図的に使用しません）。",
    cf_unreadable: "node_modules 内のローカル Cloudflare CLI (cf) を読み込めません。\"npm install\" で依存関係を入れ直してください。",
    cf_invalid_json: "cf {command} の JSON 出力を解析できませんでした。",
    cf_unexpected_response: "cf {command} から予期しない JSON 応答が返りました。",
    cf_command_failed: "Cloudflare CLI の実行に失敗しました（{detail}）。",

    deploy_invalid_domain: "ドメイン名が不正です。プロトコルやパスを除いたホスト名（例: podcast.example.com）を指定してください。",
    deploy_domain_ip: "ドメイン名には IP アドレスではなく有効な DNS ホスト名を指定してください。",
    deploy_domain_dns: "ドメイン名が不正です。有効な DNS ホスト名（例: podcast.example.com）を指定してください。",
    deploy_invalid_project_id: "プロジェクト識別子が不正です。",
    deploy_invalid_publish_token_length: "RSSSPOOL_PUBLISH_TOKEN は空白を含まない 16 文字以上で指定してください。",
    deploy_publish_token_reuse: "RSSSPOOL_PUBLISH_TOKEN は CLOUDFLARE_API_TOKEN と別にしてください。Cloudflare の API トークンを公開用に流用しないでください。",
    deploy_operation_cancelled: "操作を中止しました。",
    deploy_invalid_selection: "選択が不正です。",
    deploy_select_prompt: "番号を選択 [1-{max}]: ",
    deploy_state_invalid_json: "公開状態ファイルの JSON 形式が不正です。",
    deploy_state_missing_fields: "公開状態ファイルに必要なリソース識別子が不足しています。",

    doctor_heading: "RssSpool Cloudflare 診断",
    doctor_verified: "確認できた項目:",
    doctor_warnings: "警告:",
    doctor_unverified: "読み取り専用診断では未確認の項目:",
    doctor_action_required: "対処が必要な項目:",
    doctor_next_step: "次の手順: {remediation}",
    doctor_unverified_write: "R2 バケット・Worker・Durable Object・シークレット・独自ドメインの作成／更新に必要な書き込み権限（実際の公開時にのみ確認できます）。",
    doctor_unverified_quota: "Cloudflare Free プランの無料枠残量と請求状態（Cloudflare ダッシュボードで確認してください）。",
    doctor_unverified_tls: "独自ドメインへの HTTPS 到達性と TLS 証明書の発行状況。",
    doctor_unverified_domain: "対象ドメインと DNS／Worker／バケットの衝突確認（--domain <hostname> を指定するか公開後に確認してください）。",

    check_config_ok: "rssspool.feed.json、rssspool.json、custom.css を検証しました",
    check_config_rem: "rssspool.feed.json、rssspool.json、または custom.css を修正してから再実行してください。",
    check_cf_ok: "node_modules 内のローカル cf v{version} を確認しました",
    check_cf_rem: "このディレクトリで \"npm install\" を実行して cf@{version} を導入してください。",
    check_state_incomplete: "既存の公開記録（{path}）が不完全です: {reason}",
    check_state_incomplete_rem: "Cloudflare アカウントを手動で確認してください。完全な記録がない場合、RssSpool は既存リソースを自動で引き継いだり削除したりしません。",
    check_state_valid: "{hostname} の公開記録あり（Worker: {workerName}、バケット: {bucketName}、段階: {stage}）",
    check_state_missing: "過去の公開記録なし（初回構築）",
    check_trusted_mismatch: "プロジェクト内の公開状態がプロジェクト外の信頼記録と一致しません。",
    check_trusted_mismatch_rem: "続行前に .rssspool-state/deploy.json に意図しない変更がないか確認してください。",
    check_domain_rem: "--domain podcast.example.com のような有効なホスト名を指定してください。",
    check_domain_mismatch: "公開先ドメインが一致しません: 記録は \"{recorded}\" ですが、\"{requested}\" が指定されました。",
    check_domain_mismatch_rem: "記録済みの \"{recorded}\" を使うか、\"{requested}\" 用に別のプロジェクトを作成してください。",
    check_publish_token_rem: "CLOUDFLARE_API_TOKEN とは別の専用シークレットを RSSSPOOL_PUBLISH_TOKEN に設定してください。",
    check_hygiene_secret_key: "rssspool.json に秘密情報の可能性があるキー \"{key}\" が含まれています。rssspool.json に秘密を保存しないでください。",

    auth_required: "公開前に Cloudflare の認証が必要です。",
    auth_login_prompt: "ブラウザで Cloudflare に認証しますか（cf auth login）？ [y/N]: ",
    auth_login_cancelled: "変更を行う前に Cloudflare ログインを中止しました。",
    auth_login_cancelled_rem: "再度 `npm run deploy` を実行して認証するか、CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を設定してください。",
    auth_login_failed: "Cloudflare 認証に失敗しました（{detail}）。",
    auth_login_failed_rem: "`npm run deploy` を再試行するか、CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を設定してください。",
    auth_expired: "Cloudflare の認証情報が無効または期限切れです。",
    auth_missing: "Cloudflare に未認証です。",
    auth_missing_rem: "対話環境で `npm run deploy` を実行してブラウザ認証するか、非対話実行では CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を設定してください。",
    auth_ok: "{source} で認証済み",
    auth_source_token: "CLOUDFLARE_API_TOKEN",
    auth_source_oauth: "cf OAuth プロファイル",

    account_non_interactive_missing: "非対話での公開には環境変数 {vars} が必要です。",
    account_non_interactive_missing_rem: "CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を設定し、--domain <hostname> と --yes を指定して再実行してください。",
    account_mismatch: "アカウントが一致しません: 記録は \"{recorded}\" ですが、CLOUDFLARE_ACCOUNT_ID は \"{requested}\" です。",
    account_mismatch_rem: "CLOUDFLARE_ACCOUNT_ID={recorded} を設定するか、別のプロジェクトを作成してください。",
    account_ok: "アカウント: {name} ({id})",
    account_ok_no_list: "アカウント: {id}（Account Settings:Read 権限がないため、明示されたアカウント ID で続行）",
    account_ok_id: "アカウント: {id}",
    account_warn_no_list: "アカウント一覧権限（Account Settings:Read）がないため、アカウント名は確認できませんでした。",
    account_not_found: "現在の認証情報ではアカウント \"{id}\" にアクセスできません。",
    account_not_found_rem: "CLOUDFLARE_ACCOUNT_ID を確認し、トークンまたはログインにそのアカウントへの権限があるか確認してください。",
    account_choose: "利用可能な Cloudflare アカウント:",
    account_ambiguous: "複数の Cloudflare アカウント（{count} 件）にアクセスできます。CLOUDFLARE_ACCOUNT_ID を指定してください。",
    account_ambiguous_rem: "対象のアカウント ID を CLOUDFLARE_ACCOUNT_ID に設定してください。",
    account_list_failed: "Cloudflare アカウント一覧を取得できませんでした（{detail}）。",
    account_none: "アクセス可能な Cloudflare アカウントが見つかりません。",
    account_none_rem: "CLOUDFLARE_ACCOUNT_ID を設定するか、Account Settings:Read 権限を付与してください。",

    zones_ok: "アカウント内に有効なゾーンが {count} 件あります",
    zones_forbidden: "ゾーン一覧の取得権限がありません（Zone:Read が必要）。",
    zones_failed: "ゾーン一覧の取得に失敗しました（{detail}）。",
    zones_rem: "対象ゾーンに Zone:Read 権限を付与してください（または cf auth login で再認証してください）。",
    zones_choose: "利用可能な Cloudflare ゾーン:",
    zones_prompt_subdomain: "{zone} 配下のサブドメインまたはホスト名（例: podcast）: ",
    domain_required: "公開先ホスト名が必要です。",
    domain_required_rem: "podcast のようなサブドメインを入力するか、--domain podcast.example.com を指定してください。",
    domain_invalid_zone_rem: "{zone} 配下の有効で未使用のサブドメインを指定してください。",
    domain_required_noninteractive: "公開先ドメインが必要です。非対話実行では --domain <hostname> を指定してください。",
    domain_required_noninteractive_rem: "有効なゾーン配下のホスト名を --domain podcast.example.com の形式で指定してください。",
    zone_inactive: "ゾーン \"{zone}\" は有効ではありません（状態: {status}）。",
    zone_out_of_scope: "ドメイン \"{hostname}\" はアカウント \"{accountId}\" 内の有効な Cloudflare ゾーンに属していません。",
    zone_out_of_scope_rem: "この Cloudflare アカウントで管理されている有効なゾーン配下のホスト名を選んでください。",
    zone_mismatch: "ゾーンが一致しません: 記録は \"{recorded}\" ですが、\"{hostname}\" はゾーン \"{resolved}\" に解決されました。",
    zone_mismatch_rem: "続行前にゾーンの所有権を手動で確認してください。",
    zone_match_ok: "ドメイン {hostname} は有効なゾーン {zone} ({id}) に一致しました",
    warn_site_url_mismatch: "rssspool.json の siteUrl（\"{siteUrl}\"）が \"https://{hostname}\" と異なります。",

    r2_ok: "R2 を利用できます（表示可能なバケット: {count} 件）",
    r2_not_enabled: "このアカウントでは Cloudflare R2 が有効になっていません。",
    r2_not_enabled_rem: "公開前に Cloudflare ダッシュボード（R2 Object Storage）で R2 を手動で有効にしてください。RssSpool は請求設定やプランを自動変更しません。",
    r2_forbidden: "R2 バケットの確認権限がありません（Workers R2 Storage:Read/Edit が必要）。",
    r2_forbidden_rem: "API トークンに Workers R2 Storage:Edit（doctor のみなら Read）権限を付与してください。",
    r2_failed: "R2 の利用可否を確認できませんでした（{detail}）。",
    r2_failed_rem: "ネットワーク接続と Cloudflare ダッシュボードの R2 状態を確認してください。",

    worker_domain_conflict: "独自ドメインの衝突: \"{hostname}\" は別の Worker \"{worker}\" に割り当てられています。",
    worker_domain_conflict_rem: "未使用のサブドメインを選ぶか、別の Worker から独自ドメインを手動で外してください。",
    worker_conflict: "Worker の衝突: \"{workerName}\" はアカウント \"{accountId}\" に既に存在し、このプロジェクトの公開記録と不変 ID を照合できません。{hint}",
    worker_conflict_hint: " 前回の公開が段階 \"deploy_worker\" で Worker ID 確認前に中断しています。",
    worker_conflict_rem: "Cloudflare ダッシュボードで Worker \"{workerName}\" を確認してください。初回公開の中断による残存であれば手動で削除するか、別のサブドメインを選んで再試行してください。",
    worker_domain_unverifiable: "Worker \"{workerName}\" の応答に検証可能な独自ドメイン参照が含まれていませんでした。",
    worker_domain_id_mismatch: "Worker \"{workerName}\" 上の独自ドメイン \"{hostname}\" の ID が記録と異なります。",
    worker_domain_missing: "Worker \"{workerName}\" にゾーン \"{zoneId}\" の独自ドメイン \"{hostname}\" が割り当てられていません。",
    worker_domain_failed: "独自ドメインの確認に失敗しました: {reason}",
    worker_domain_failed_rem: "再デプロイ前に Cloudflare ダッシュボードで Worker の独自ドメインを確認してください。",
    worker_verified_ok: "Worker \"{workerName}\" ({id}) と独自ドメイン \"{hostname}\" の所有権を確認しました",
    worker_recorded_missing: "記録済みの Worker \"{workerName}\" がアカウント \"{accountId}\" に見つかりませんでした。",
    worker_recorded_missing_rem: "過去回の履歴を失わないよう、リソースを作り直す前に Cloudflare アカウントを手動で確認してください。",
    worker_available_ok: "Worker 名 \"{workerName}\" は利用可能です",
    worker_forbidden: "Worker の確認権限がありません（Workers Scripts:Read/Edit が必要）。",
    worker_failed: "Worker \"{workerName}\" を確認できませんでした（{detail}）。",
    worker_rem: "Workers Scripts:Edit（doctor のみなら Read）権限を付与して再試行してください。",

    dns_conflict: "\"{hostname}\" の DNS 衝突: 既存のレコード（{summary}）があり、Worker \"{workerName}\" の確認済み独自ドメイン \"{domainId}\" に帰属すると確認できません。",
    dns_conflict_rem: "未使用のサブドメインを選ぶか、既存の DNS レコードを手動で確認してください。RssSpool は未確認の DNS レコードを上書きしません。",
    dns_verified_ok: "{hostname} の既存 DNS レコードは Worker \"{workerName}\" ({workerId}) の確認済み独自ドメイン ({domainId}) と一致しました",
    dns_available_ok: "{hostname} に衝突する DNS レコードはありません",
    dns_forbidden: "DNS レコードの確認権限がありません（DNS:Read が必要）。",
    dns_failed: "{hostname} の DNS レコードを確認できませんでした（{detail}）。",
    dns_rem: "対象ゾーンに DNS:Read 権限を付与して再試行してください。",

    r2_conflict: "R2 バケットの衝突: \"{bucketName}\" は既に存在し、creation_date をこのプロジェクトの公開記録と照合できません。",
    r2_conflict_rem: "既存の R2 バケットを手動で確認してください。RssSpool は名前だけ、または creation_date が欠落している既存バケットを引き継ぎません。",
    r2_public: "R2 バケット \"{bucketName}\" で公開アクセス（r2.dev または独自ドメイン）が有効です。RssSpool には非公開の R2 バケットが必要です。",
    r2_public_rem: "Cloudflare ダッシュボードでバケットの r2.dev と独自ドメインの公開アクセスを無効にしてください。",
    r2_verified_ok: "非公開の R2 バケット \"{bucketName}\" を確認しました",
    r2_privacy_forbidden: "権限不足のため R2 バケット \"{bucketName}\" の非公開状態を確認できません。",
    r2_privacy_failed: "R2 バケット \"{bucketName}\" の非公開状態を確認できませんでした（{detail}）。",
    r2_privacy_rem: "Workers R2 Storage:Read/Edit 権限を付与し、バケットの r2.dev と独自ドメインが無効であることを確認してから再試行してください。",
    r2_recorded_missing: "記録済みの R2 バケット \"{bucketName}\" がアカウント \"{accountId}\" に見つかりませんでした。",
    r2_recorded_missing_rem: "再デプロイ前に Cloudflare の R2 バケットを手動で確認してください。",
    r2_available_ok: "R2 バケット名 \"{bucketName}\" は利用可能です",
    r2_inspect_failed: "R2 バケット \"{bucketName}\" を確認できませんでした（{detail}）。",
    r2_inspect_rem: "R2 権限を確認して再試行してください。",

    do_conflict: "Durable Object 名前空間の衝突: Worker \"{workerName}\" 用の名前空間が既に存在しますが、Worker の所有権を確認できません。",
    do_conflict_rem: "既存の Durable Object 名前空間を手動で確認してください。RssSpool は旧形式や外部の Durable Object を引き継ぎません。",
    do_non_sqlite: "\"{workerName}\" の Durable Object \"{className}\" は SQLite ストレージを使用していません。",
    do_non_sqlite_rem: "v1.0 では新規の SQLite 付き Publisher Durable Object が必要です。v1.0 未満の旧 DO からの移行には対応していません。",
    do_verified_ok: "\"{workerName}\" の SQLite Durable Object \"{className}\" を確認しました",
    do_available_ok: "\"{workerName}\" に衝突する Durable Object 名前空間はありません",
    do_warn_forbidden: "Durable Object 名前空間一覧の権限がないため事前確認を省略しました。",
    do_warn_failed: "Durable Object 名前空間一覧を取得できませんでした（{detail}）。",

    publish_token_env_ok: "RSSSPOOL_PUBLISH_TOKEN から公開用トークンを利用できます",
    publish_token_store_ok: "利用者専用の秘密保存先から公開用トークンを利用できます",
    publish_token_missing_check: "この公開済みサイトの公開用トークンがローカルに見つかりません。",
    publish_token_missing_warn: "ローカルに PUBLISH_TOKEN がありません。RSSSPOOL_PUBLISH_TOKEN を指定するか、\"npm run deploy -- --rotate-publish-token\" を実行して新しいトークンを登録してください。",
    publish_token_missing_rem: "RSSSPOOL_PUBLISH_TOKEN を設定するか、\"npm run deploy -- --rotate-publish-token\" を再実行して新しいトークンを登録してください。",

    state_drift_r2: "承認後から公開前までの間に R2 バケット \"{bucketName}\" の状態が変わりました。",
    state_drift_worker: "承認後から公開前までの間に Worker \"{workerName}\" の状態が変わりました。",
    state_drift_rem: "再試行前に `npm run doctor` を再実行し、Cloudflare アカウントの状態を確認してください。",

    deploy_plan_heading: "公開計画:",
    deploy_plan_account: "  アカウント:     {name} ({id})",
    deploy_plan_domain: "  ドメイン:       https://{hostname} (ゾーン: {zone})",
    deploy_plan_r2: "  R2 バケット:    {bucketName} ({action}、非公開)",
    deploy_plan_worker: "  Worker:         {workerName} ({action}、workers.dev とプレビュー URL は無効)",
    deploy_plan_do: "  Durable Object: {className} (SQLite、インスタンス \"{instanceName}\")",
    deploy_plan_cron: "  Cron スケジュール: {schedule}",
    deploy_plan_secret: "  Worker シークレット: PUBLISH_TOKEN ({action})",
    deploy_cost_heading: "費用と課金の注意:",
    deploy_cost_body: "  RssSpool は Cloudflare Free プランでの利用を前提としていますが、アカウントで R2 の有効化が必要であり、\n  無料枠を超えた利用（Workers リクエスト、Durable Objects 実行時間／SQLite 行数、\n  R2 容量／操作回数）には料金が発生する場合があります。RssSpool はプランや請求設定を変更しません。",
    deploy_cost_refs: "  料金ページ: {urls}",

    deploy_action_r2_reuse: "確認済みバケットを再利用",
    deploy_action_r2_create: "新規作成",
    deploy_action_worker_update: "確認済み Worker を更新",
    deploy_action_worker_create: "新規作成",
    deploy_action_secret_preserve: "既存の秘密を保持",
    deploy_action_secret_rotate_env: "RSSSPOOL_PUBLISH_TOKEN から再登録",
    deploy_action_secret_rotate_new: "新しいランダムな秘密で再登録",
    deploy_action_secret_register_env: "RSSSPOOL_PUBLISH_TOKEN から登録",
    deploy_action_secret_register_new: "生成して登録",

    deploy_dry_run_ok: "{hostname} のドライラン用ビルドと cf 検証が成功しました（Worker: {workerName}、バケット: {bucketName}）。",
    deploy_dry_run_noop: "Cloudflare のリソースは作成・変更されていません。",
    deploy_dry_run_failed: "ドライランに失敗しました: {detail}",
    deploy_confirm_prompt: "この内容で公開を進めますか？ [y/N]: ",
    deploy_requires_yes: "公開には明示的な承認が必要です。非対話実行では --yes を付けて再実行してください。",
    deploy_cancelled: "公開を中止しました。Cloudflare のリソースは作成・変更されていません。",
    deploy_prewrite_failed: "書き込み前の再確認に失敗しました: {detail}",
    deploy_prewrite_abort: "書き込み前に公開先の状態が変化したか確認に失敗しました。Cloudflare のリソースを変更せず中止します:",
    deploy_r2_no_creation_date: "作成した R2 バケット \"{bucketName}\" から creation_date が返らないため、所有権を確認できません。",
    deploy_worker_no_id: "デプロイ後に Worker \"{workerName}\" の不変 ID を確認できませんでした。",
    deploy_worker_no_domain: "デプロイ後に Worker \"{workerName}\" への独自ドメイン \"{hostname}\" の割り当てを確認できませんでした。",
    deploy_failed_stage: "段階 \"{stage}\" で公開に失敗しました: {detail}",
    deploy_resources_summary: "作成／確認済みリソース: {summary}",
    deploy_resources_deployed: "デプロイ済みリソース: {summary}",
    deploy_resources_none: "なし",
    deploy_rotate_preserved: "以前のローカル PUBLISH_TOKEN は変更せず保持しました。",
    deploy_previous_preserved: "直前に公開成功していたサイトは維持されます。",
    deploy_failed_rem: "次の手順: 上記の問題を解決して \"npm run deploy\" を再実行してください（Worker のアップロード中に失敗した場合は Cloudflare ダッシュボードも確認してください）。",
    deploy_verifying_propagation: "Worker を https://{hostname} にデプロイしました。新しいビルドの反映を確認しています...",
    deploy_requesting_publish: "https://{hostname} で新しいビルドを確認しました。公開を要求しています...",

    ready_missing_token: "手動公開用トークンが見つかりません。未認証の反映確認リクエストは送信しません。",
    ready_token_confusion: "CLOUDFLARE_API_TOKEN は手動公開用トークンとして使用しません。",
    ready_missing_build_id: "反映確認に必要なビルド識別子がありません。",
    ready_waiting_tls: "https://{hostname}/ で新しいビルドが応答するのを待っています...",
    ready_waiting_build: "https://{hostname}/ で新しい Worker と Publisher Durable Object のビルド反映を待っています...",
    ready_network_error: "{endpoint} への反映確認が完了しませんでした（{detail}）。初回公開直後は TLS 証明書の反映に時間がかかる場合があります。",
    ready_network_rem: "次の手順: https://{hostname}/ と Worker のログを確認し、応答するようになってから \"npm run sync\" を実行してください。",
    ready_redirect: "{endpoint} への反映確認がリダイレクト（HTTP {status}）を返したため、PUBLISH_TOKEN 保護のため中断しました。",
    ready_redirect_rem: "次の手順: 独自ドメインの DNS と Cloudflare の SSL/TLS リダイレクト設定を確認して再試行してください。",
    ready_forbidden: "反映確認が拒否されました（HTTP 403）。",
    ready_forbidden_rem: "次の手順: https://{hostname}/ のアクセス制限を確認し、\"npm run sync\" で再試行してください。",
    ready_stale_both: "Worker と Publisher Durable Object の両方がまだ旧ビルドを返しています。",
    ready_stale_worker: "エッジの Worker がまだ旧ビルドを返しています。",
    ready_stale_publisher: "Publisher Durable Object がまだ旧ビルドで動作しています。",
    ready_auth_propagating: "更新したシークレットまたは Worker の反映中のため、{endpoint} の認証が HTTP {status} を返しました。",
    ready_old_worker: "反映確認に対応していない旧ビルドの Worker が応答しています。",
    ready_transient_http: "新しいビルドの反映待ち中に HTTP {status} が返りました。",
    ready_timeout_default: "待機時間内に新しいビルドの反映を確認できませんでした。",
    ready_timeout: "待機時間内に新しいビルドの反映が完了しませんでした: {detail}",
    ready_not_triggered: "旧ビルドに対する公開処理は実行しませんでした。",
    ready_timeout_rem: "次の手順: Cloudflare 側の反映を少し待ってから \"npm run sync\" を実行してください。",

    publish_missing_token: "手動公開用トークンが見つかりません。未認証の公開リクエストは送信しません。",
    publish_missing_token_rem: "次の手順: 対象を確認したうえで RSSSPOOL_PUBLISH_TOKEN を設定するか、\"npm run deploy -- --rotate-publish-token\" を実行してください。",
    publish_token_confusion: "CLOUDFLARE_API_TOKEN は手動公開用トークンとして使用しません。",
    publish_token_confusion_rem: "次の手順: 利用者専用の秘密保存先または RSSSPOOL_PUBLISH_TOKEN で別の PUBLISH_TOKEN を指定してください。",
    publish_network_error: "{endpoint} への公開リクエストが完了しませんでした（{detail}）。",
    publish_network_unknown: "公開結果は不明です。初回公開直後は TLS 証明書の反映に時間がかかる場合があります。",
    publish_network_rem: "次の手順: https://{hostname}/ と Worker のログを確認し、応答するようになってから \"npm run sync\" を実行してください。",
    publish_redirect: "{endpoint} への公開リクエストがリダイレクト（HTTP {status}）を返したため、PUBLISH_TOKEN 保護のため中断しました。",
    publish_redirect_rem: "次の手順: 独自ドメインの DNS と Cloudflare の SSL/TLS リダイレクト設定を確認して再試行してください。",
    publish_build_mismatch_412: "公開リクエストが旧ビルドの Worker または Publisher Durable Object（HTTP 412）に到達したため、公開を実行せず拒否されました。",
    publish_build_mismatch_header: "公開応答で新しいビルド識別子を確認できませんでした。旧ビルドの Worker がまだ応答している可能性があります。",
    publish_build_mismatch_rem: "次の手順: Cloudflare 側の反映完了を少し待ってから \"npm run sync\" を実行してください。",
    publish_complete: "公開が完了しました: https://{hostname}/",
    publish_accepted: "公開リクエストを受け付けました。バックグラウンドで処理中です。",
    publish_correlation_id: "照合用 ID: {id}",
    publish_check_logs: "完了は https://{hostname}/ と Cloudflare Worker のログで確認してください。",
    publish_conflict_409: "別の公開処理が進行中です（HTTP 409）。実行中の処理は置き換えていません。",
    publish_conflict_409_rem: "次の手順: 現在の処理の完了を待ち、https://{hostname}/ と Worker のログを確認してから \"npm run sync\" を実行してください。",
    publish_auth_failed: "公開時の認証に失敗しました（HTTP {status}）。",
    publish_auth_failed_rem: "直前にデプロイした場合は反映を待って \"npm run sync\" を再試行してください。解消しない場合は公開用トークンを確認し、必要なら \"npm run deploy -- --rotate-publish-token\" で再登録してください。",
    publish_invalid_settings: "公開済み Worker が rssspool.json の設定を拒否しました（HTTP 422）。直前の公開サイトは維持されます。",
    publish_invalid_settings_rem: "次の手順: rssspool.json を修正し、\"npm run preview\" で確認してから \"npm run deploy\" で再デプロイしてください。",
    publish_http_error: "公開リクエストが HTTP {status} で失敗しました。直前の公開サイトは維持されます。",
    publish_http_error_rem: "次の手順: Cloudflare ダッシュボードで Worker のログを確認してから \"npm run sync\" を実行してください。",

    sync_no_target: "このプロジェクトの公開先は記録されていません。未確認の宛先へ認証情報は送信しません。",
    sync_no_target_rem: "次の手順: 先に \"npm run deploy\" で公開してください。",
    sync_incomplete_state: "公開記録が不完全か、Worker のデプロイが完了していません。公開用の認証情報は送信しません。",
    sync_incomplete_state_rem: "次の手順: \"npm run doctor\" を実行し、\"npm run deploy\" で公開を完了してください。",
    sync_trusted_mismatch: "プロジェクト内の公開状態がプロジェクト外の信頼記録と一致しません。PUBLISH_TOKEN は送信しません。",
    sync_trusted_mismatch_rem: "次の手順: sync を実行する前に .rssspool-state/deploy.json に不正な変更がないか確認してください。",
    sync_domain_mismatch: "宛先が一致しません: 公開先は \"{recorded}\" ですが、\"{requested}\" が指定されました。PUBLISH_TOKEN は送信しません。",
    sync_domain_mismatch_rem: "次の手順: ドメインを変更せずに \"npm run sync\" を実行するか、新しいドメイン用に別のプロジェクトを作成してください。",
    sync_env_token_requires_domain: "信頼記録がない状態で RSSSPOOL_PUBLISH_TOKEN を使うには、改ざんされた公開状態への誤送信を防ぐため --domain <hostname> の明示が必要です。",
    sync_env_token_requires_domain_rem: "次の手順: 宛先を確認してから \"npm run sync -- --domain {hostname}\" を実行してください。",
    sync_missing_local_token: "手動公開用トークンがローカルにありません。無認証での公開や秘密の暗黙の再発行は行いません。",
    sync_missing_local_token_rem: "次の手順: 対象を確認したうえで RSSSPOOL_PUBLISH_TOKEN（CI では --domain <hostname> と併用）を設定するか、\"npm run deploy -- --rotate-publish-token\" を実行してください。",

    error_network: "通信エラー",
    error_network_code: "通信エラー（{code}）",
    error_timeout: "処理がタイムアウトしました。ネットワーク接続を確認して再試行してください。",
    error_permission: "アクセス権限がありません（{code}）。ファイルの権限を確認して再試行してください。",
    error_read_only: "読み取り専用のファイルシステムです（{code}）。書き込み可能なディレクトリを指定して再試行してください。",
    error_disk_full: "ディスクの空き容量が不足しています（{code}）。容量を確保して再試行してください。",
    error_not_found: "必要なファイルまたはディレクトリが見つかりませんでした（{code}）。",
    error_invalid_path: "ファイルまたはディレクトリのパスが不正です（{code}）。",
    error_unexpected_code: "予期しないエラーが発生しました（{code}）。",
    error_unexpected: "予期しないエラーが発生しました。",
  },
};

function interpolate(template, params) {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) =>
    Object.hasOwn(params, name) && params[name] !== undefined && params[name] !== null
      ? String(params[name])
      : ""
  );
}

export function siteText(lang, key) {
  const locale = isSupportedLanguage(lang) ? lang : defaultLanguage;
  return siteMessages[locale][key];
}

export function cliText(lang, key, params) {
  const locale = isSupportedLanguage(lang) ? lang : defaultLanguage;
  return interpolate(cliMessages[locale][key], params);
}

export function formatCfDetail(error, lang = defaultLanguage) {
  const parts = [];
  if (error?.command) parts.push(`cf ${error.command}`);
  if (typeof error?.statusCode === "number") parts.push(`HTTP ${error.statusCode}`);
  if (typeof error?.apiCode === "number") parts.push(`code ${error.apiCode}`);
  if (!parts.length && typeof error?.exitCode === "number") parts.push(`exit ${error.exitCode}`);
  return parts.length ? parts.join(", ") : cliText(lang, "error_unexpected");
}

export class AppError extends Error {
  constructor(code, params = {}, options) {
    super(cliText(defaultLanguage, code, params), options);
    this.name = "AppError";
    this.code = code;
    this.params = params;
  }
}

export function formatCliError(error, lang, extraSecrets = [], redact = (value) => value) {
  if (error?.code && Object.hasOwn(cliMessages.en, error.code)) {
    const params = error.code === "cf_command_failed"
      ? { detail: formatCfDetail(error, lang) }
      : error.params;
    return redact(cliText(lang, error.code, params), extraSecrets);
  }
  if (isTimeoutError(error)) {
    return cliText(lang, "error_timeout");
  }
  if (typeof error?.code === "string" && Object.hasOwn(systemErrorCodeMap, error.code)) {
    return cliText(lang, systemErrorCodeMap[error.code], { code: error.code });
  }
  const code = safeErrorCode(error);
  if (code) {
    return cliText(lang, "error_unexpected_code", { code });
  }
  return cliText(lang, "error_unexpected");
}
