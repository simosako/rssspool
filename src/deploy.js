import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  CfMissingError,
  classifyCfError,
  createCfClient,
  pinnedCfVersion,
  redactText,
} from "./cloudflare.js";
import {
  buildWorkerBundle,
  durableObjectClassName,
  durableObjectInstanceName,
  loadValidatedProjectInputs,
  workerCronSchedule,
} from "./worker-build.js";

const stateDirectoryName = ".rssspool-state";
const stateFileName = "deploy.json";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ipv4Pattern = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const hostnameLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const secretKeyPattern = /(?:token|secret|password|apikey|api_key|authorization)/i;

const pricingUrls = [
  "https://developers.cloudflare.com/workers/platform/pricing/",
  "https://developers.cloudflare.com/durable-objects/platform/pricing/",
  "https://developers.cloudflare.com/r2/pricing/",
];

function writeLine(stream, text = "") {
  stream.write(`${text}\n`);
}

export function validateHostname(value) {
  if (typeof value !== "string") {
    throw new Error("Invalid domain name. Provide a hostname such as podcast.example.com without protocol or path.");
  }
  const trimmed = value.trim().toLowerCase();
  if (
    !trimmed ||
    trimmed.length > 253 ||
    trimmed.includes("://") ||
    trimmed.includes("/") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes("@") ||
    trimmed.includes("*") ||
    /[\s\\\p{Cc}]/u.test(trimmed)
  ) {
    throw new Error("Invalid domain name. Provide a hostname such as podcast.example.com without protocol or path.");
  }
  if (ipv4Pattern.test(trimmed) || trimmed.includes(":")) {
    throw new Error("Domain name must be a valid DNS hostname, not an IP address.");
  }
  const labels = trimmed.split(".");
  if (labels.length < 2 || labels.some((label) => !hostnameLabelPattern.test(label))) {
    throw new Error("Invalid domain name. Provide a valid DNS hostname such as podcast.example.com.");
  }
  return trimmed;
}

export function deriveResourceNames(hostname) {
  const normalized = validateHostname(hostname);
  const slug = normalized
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
    .replace(/-+$/g, "") || "site";
  const suffix = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  const name = `rssspool-${slug}-${suffix}`;
  return { workerName: name, bucketName: name };
}

function getStatePath(cwd) {
  return join(cwd, stateDirectoryName, stateFileName);
}

function isValidDeployState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return false;
  return (
    state.schemaVersion === 1 &&
    typeof state.projectId === "string" &&
    uuidPattern.test(state.projectId) &&
    typeof state.accountId === "string" &&
    state.accountId.length > 0 &&
    typeof state.zoneId === "string" &&
    state.zoneId.length > 0 &&
    typeof state.zoneName === "string" &&
    state.zoneName.length > 0 &&
    typeof state.hostname === "string" &&
    state.hostname.length > 0 &&
    typeof state.workerName === "string" &&
    state.workerName.length > 0 &&
    typeof state.bucketName === "string" &&
    state.bucketName.length > 0
  );
}

export async function readDeployState(cwd = process.cwd()) {
  const filePath = getStatePath(cwd);
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { status: "missing", state: null, path: filePath };
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "incomplete", state: null, path: filePath, reason: "Invalid JSON in deployment state file." };
  }
  if (!isValidDeployState(parsed)) {
    return { status: "incomplete", state: null, path: filePath, reason: "Deployment state file is missing required resource identifiers." };
  }
  return { status: "valid", state: parsed, path: filePath };
}

export async function writeDeployState(cwd, state) {
  const dirPath = join(cwd, stateDirectoryName);
  const filePath = join(dirPath, stateFileName);
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  await chmod(dirPath, 0o700).catch(() => {});
  const sanitized = {
    schemaVersion: 1,
    projectId: state.projectId,
    accountId: state.accountId,
    accountName: state.accountName ?? null,
    zoneId: state.zoneId,
    zoneName: state.zoneName,
    hostname: state.hostname,
    workerName: state.workerName,
    bucketName: state.bucketName,
    durableObjectClass: durableObjectClassName,
    durableObjectInstance: durableObjectInstanceName,
    r2Created: Boolean(state.r2Created),
    r2CreationDate: state.r2CreationDate ?? null,
    workerDeployed: Boolean(state.workerDeployed),
    workerId: state.workerId ?? null,
    secretRegistered: Boolean(state.secretRegistered),
    stage: state.stage ?? "planned",
    rssspoolVersion: state.rssspoolVersion ?? null,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(filePath, `${JSON.stringify(sanitized, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(filePath, 0o600).catch(() => {});
  return sanitized;
}

export function getSecretStoreDir(env = process.env) {
  if (env.RSSSPOOL_SECRET_DIR) return env.RSSSPOOL_SECRET_DIR;
  const base = env.XDG_STATE_HOME || env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "rssspool", "secrets");
}

function getSecretFilePath(projectId, env = process.env) {
  if (!uuidPattern.test(projectId)) {
    throw new Error("Invalid project identifier for secret storage.");
  }
  return join(getSecretStoreDir(env), `${projectId}.json`);
}

export async function readLocalPublishSecret(state, env = process.env) {
  if (!state?.projectId) return null;
  const filePath = getSecretFilePath(state.projectId, env);
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    parsed?.schemaVersion !== 1 ||
    parsed.projectId !== state.projectId ||
    parsed.accountId !== state.accountId ||
    parsed.hostname !== state.hostname ||
    parsed.workerName !== state.workerName ||
    typeof parsed.publishToken !== "string" ||
    !parsed.publishToken
  ) {
    return null;
  }
  return parsed.publishToken;
}

export async function writeLocalPublishSecret(state, publishToken, env = process.env) {
  const dirPath = getSecretStoreDir(env);
  const filePath = getSecretFilePath(state.projectId, env);
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  await chmod(dirPath, 0o700).catch(() => {});
  const payload = {
    schemaVersion: 1,
    projectId: state.projectId,
    accountId: state.accountId,
    hostname: state.hostname,
    workerName: state.workerName,
    publishToken,
  };
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(filePath, 0o600).catch(() => {});
  return filePath;
}

function validateEnvPublishToken(env) {
  const value = env.RSSSPOOL_PUBLISH_TOKEN;
  if (value === undefined || value === "") return null;
  if (/[\s\p{Cc}]/u.test(value) || value.length < 16) {
    throw new Error("RSSSPOOL_PUBLISH_TOKEN must be at least 16 characters without whitespace.");
  }
  if (env.CLOUDFLARE_API_TOKEN && value === env.CLOUDFLARE_API_TOKEN) {
    throw new Error("RSSSPOOL_PUBLISH_TOKEN must be separate from CLOUDFLARE_API_TOKEN. Do not reuse your Cloudflare API token for publishing.");
  }
  return value;
}

function generatePublishToken() {
  return randomBytes(32).toString("base64url");
}

function findMatchingZone(hostname, zones) {
  const matches = zones
    .filter((zone) => typeof zone?.name === "string" && (hostname === zone.name.toLowerCase() || hostname.endsWith(`.${zone.name.toLowerCase()}`)))
    .sort((a, b) => b.name.length - a.name.length);
  return matches[0] ?? null;
}

function isWorkerCustomDomainRecord(record, state) {
  if (!record || typeof record !== "object") return false;
  const originWorker = record.meta?.origin_worker_id;
  if (typeof originWorker === "string" && originWorker.length > 0) {
    if (state?.workerId && originWorker !== state.workerId) return false;
    return true;
  }
  if (record.type === "AAAA" && record.content === "100::" && record.proxied === true) {
    return true;
  }
  return false;
}

function createPrompter(stdin, stdout) {
  let rl = null;
  let closed = false;
  let aborted = false;
  const queuedLines = [];
  const waiters = [];

  function rejectWaiters() {
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter.reject(new Error("Operation cancelled."));
    }
  }

  function ensureOpen() {
    if (aborted) {
      throw new Error("Operation cancelled.");
    }
    if (!rl) {
      if (!stdin?.isTTY || stdin.readableEnded || stdin.destroyed) {
        throw new Error("Operation cancelled.");
      }
      rl = createInterface({ input: stdin, output: stdout, terminal: false });
      rl.on("line", (line) => {
        if (waiters.length > 0) {
          const waiter = waiters.shift();
          waiter.resolve(line);
        } else {
          queuedLines.push(line);
        }
      });
      rl.once("close", () => {
        closed = true;
        rejectWaiters();
      });
      rl.once("SIGINT", () => {
        aborted = true;
        rejectWaiters();
      });
    }
    return rl;
  }

  return {
    async question(prompt) {
      ensureOpen();
      if (aborted) {
        throw new Error("Operation cancelled.");
      }
      stdout.write(prompt);
      if (queuedLines.length > 0) {
        return queuedLines.shift();
      }
      if (closed) {
        throw new Error("Operation cancelled.");
      }
      return new Promise((resolvePromise, rejectPromise) => {
        waiters.push({ resolve: resolvePromise, reject: rejectPromise });
      });
    },
    async confirm(prompt) {
      const answer = (await this.question(prompt)).trim().toLowerCase();
      return answer === "y" || answer === "yes";
    },
    async choose(title, items, formatItem) {
      writeLine(stdout, title);
      items.forEach((item, index) => {
        writeLine(stdout, `  ${index + 1}. ${formatItem(item)}`);
      });
      const answer = (await this.question(`Select [1-${items.length}]: `)).trim();
      const index = Number(answer);
      if (!Number.isInteger(index) || index < 1 || index > items.length) {
        throw new Error("Invalid selection.");
      }
      return items[index - 1];
    },
    pause() {
      if (rl && !closed) rl.pause();
    },
    resume() {
      if (rl && !closed) rl.resume();
    },
    close() {
      if (rl && !closed) {
        closed = true;
        rl.close();
      }
      rejectWaiters();
    },
  };
}

function checkProjectHygiene(rawConfig) {
  const warnings = [];
  for (const key of Object.keys(rawConfig ?? {})) {
    if (secretKeyPattern.test(key)) {
      warnings.push(`rssspool.json contains a suspicious key "${key}". Never store secrets in rssspool.json.`);
    }
  }
  return warnings;
}

async function inspectPreflight({
  cwd,
  env,
  domainOption,
  cf,
  interactive,
  allowLogin,
  prompter,
  stdout,
}) {
  const checks = [];
  const issues = [];
  const warnings = [];
  const unverified = [
    "Write permissions for creating/updating R2 buckets, Workers, Durable Objects, Secrets, and Custom Domains (verified only when deploying).",
    "Remaining Cloudflare Free plan quota and billing status (check in the Cloudflare Dashboard).",
    "Live HTTPS reachability and TLS certificate issuance for the custom domain.",
  ];

  let projectInputs = null;
  try {
    projectInputs = await loadValidatedProjectInputs(cwd);
    checks.push({ name: "project-config", ok: true, detail: `Validated rssspool.feed.json, rssspool.json, and custom.css` });
    warnings.push(...checkProjectHygiene(projectInputs.rawConfig));
  } catch (error) {
    const message = redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]);
    checks.push({ name: "project-config", ok: false, detail: message });
    issues.push({
      code: "invalid_config",
      message,
      remediation: "Fix rssspool.feed.json, rssspool.json, or custom.css, then re-run.",
    });
  }

  let cfInfo = null;
  try {
    cfInfo = await cf.checkInstalled();
    checks.push({ name: "local-cf", ok: true, detail: `Local cf v${cfInfo.version} found in node_modules` });
  } catch (error) {
    const message = error instanceof CfMissingError ? error.message : redactText(error.message);
    checks.push({ name: "local-cf", ok: false, detail: message });
    issues.push({
      code: "missing_cf",
      message,
      remediation: `Run "npm install" in this project directory to install cf@${pinnedCfVersion}.`,
    });
  }

  const stateRecord = await readDeployState(cwd);
  if (stateRecord.status === "incomplete") {
    checks.push({ name: "deploy-state", ok: false, detail: stateRecord.reason });
    issues.push({
      code: "incomplete_state",
      message: `Existing deployment record (${stateDirectoryName}/${stateFileName}) is incomplete: ${stateRecord.reason}`,
      remediation: "Inspect your Cloudflare account manually to confirm existing resources. RssSpool will not automatically adopt or delete resources without a complete record.",
    });
  } else if (stateRecord.status === "valid") {
    checks.push({
      name: "deploy-state",
      ok: true,
      detail: `Recorded deployment for ${stateRecord.state.hostname} (worker: ${stateRecord.state.workerName}, bucket: ${stateRecord.state.bucketName}, stage: ${stateRecord.state.stage})`,
    });
  } else {
    checks.push({ name: "deploy-state", ok: true, detail: "No prior deployment recorded (fresh setup)" });
  }

  let requestedHostname = null;
  if (domainOption !== undefined) {
    try {
      requestedHostname = validateHostname(domainOption);
    } catch (error) {
      checks.push({ name: "domain-format", ok: false, detail: error.message });
      issues.push({
        code: "invalid_domain",
        message: error.message,
        remediation: "Pass a valid hostname such as --domain podcast.example.com.",
      });
    }
  }

  if (stateRecord.status === "valid" && requestedHostname && requestedHostname !== stateRecord.state.hostname) {
    const message = `Target domain mismatch: project is recorded for "${stateRecord.state.hostname}", but "${requestedHostname}" was requested.`;
    checks.push({ name: "domain-match", ok: false, detail: message });
    issues.push({
      code: "target_conflict",
      message,
      remediation: `Use the recorded domain "${stateRecord.state.hostname}" or initialize a separate project directory for "${requestedHostname}".`,
    });
  }

  let envPublishToken = null;
  try {
    envPublishToken = validateEnvPublishToken(env);
  } catch (error) {
    checks.push({ name: "publish-token-env", ok: false, detail: error.message });
    issues.push({
      code: "invalid_publish_token",
      message: error.message,
      remediation: "Set RSSSPOOL_PUBLISH_TOKEN to a dedicated random secret separate from CLOUDFLARE_API_TOKEN.",
    });
  }

  if (!cfInfo) {
    return {
      ok: false,
      checks,
      issues,
      warnings,
      unverified,
      projectInputs,
      cfInfo,
      stateRecord,
      auth: null,
      account: null,
      zone: null,
      hostname: requestedHostname ?? stateRecord.state?.hostname ?? null,
      workerName: null,
      bucketName: null,
      remote: {},
      envPublishToken,
    };
  }

  let whoami = null;
  const hasApiTokenEnv = Boolean(env.CLOUDFLARE_API_TOKEN);
  try {
    whoami = await cf.whoami();
  } catch (error) {
    const kind = classifyCfError(error);
    whoami = { authenticated: false, error: error.message, kind };
  }

  const isAuthenticated = Boolean(whoami?.authenticated && whoami?.tokenValid !== false);
  if (!isAuthenticated && allowLogin && interactive && !hasApiTokenEnv) {
    writeLine(stdout, "Cloudflare authentication is required before deploying.");
    const proceedLogin = await prompter.confirm("Open Cloudflare browser authentication (cf auth login)? [y/N]: ");
    if (!proceedLogin) {
      issues.push({
        code: "login_cancelled",
        message: "Cloudflare login was cancelled before making any changes.",
        remediation: "Run `npm run deploy` again to authenticate, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
      });
    } else {
      prompter.pause();
      try {
        await cf.login({
          onOutputLine: (line) => writeLine(stdout, `  ${line}`),
        });
        whoami = await cf.whoami();
      } catch (error) {
        issues.push({
          code: "login_failed",
          message: `Cloudflare authentication failed: ${redactText(error.message)}`,
          remediation: "Retry `npm run deploy` or configure CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
        });
      } finally {
        prompter.resume();
      }
    }
  }

  const authenticated = Boolean(whoami?.authenticated && whoami?.tokenValid !== false);
  if (!authenticated) {
    const reason = whoami?.tokenValid === false
      ? "Cloudflare credentials are disabled or expired."
      : "Not authenticated with Cloudflare.";
    checks.push({ name: "auth", ok: false, detail: reason });
    if (!issues.some((issue) => issue.code === "login_cancelled" || issue.code === "login_failed")) {
      issues.push({
        code: "unauthenticated",
        message: reason,
        remediation: "Run `npm run deploy` interactively to sign in via browser, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for non-interactive use.",
      });
    }
    return {
      ok: false,
      checks,
      issues,
      warnings,
      unverified,
      projectInputs,
      cfInfo,
      stateRecord,
      auth: whoami,
      account: null,
      zone: null,
      hostname: requestedHostname ?? stateRecord.state?.hostname ?? null,
      workerName: null,
      bucketName: null,
      remote: {},
      envPublishToken,
    };
  }

  const authSource = hasApiTokenEnv ? "CLOUDFLARE_API_TOKEN" : "cf OAuth profile";
  checks.push({ name: "auth", ok: true, detail: `Authenticated via ${authSource}` });

  let accounts = Array.isArray(whoami.accounts) ? whoami.accounts : [];
  let accountListError = null;
  if (!accounts.length) {
    try {
      accounts = await cf.listAccounts();
    } catch (error) {
      accountListError = error;
    }
  }

  const envAccountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || null;
  if (!interactive && allowLogin && (!hasApiTokenEnv || !envAccountId)) {
    const missingVars = [];
    if (!hasApiTokenEnv) missingVars.push("CLOUDFLARE_API_TOKEN");
    if (!envAccountId) missingVars.push("CLOUDFLARE_ACCOUNT_ID");
    const message = `Non-interactive deploy requires ${missingVars.join(" and ")} in the environment.`;
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: "missing_non_interactive_auth",
      message,
      remediation: "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, pass --domain <hostname> and --yes, then retry.",
    });
    return {
      ok: false,
      checks,
      issues,
      warnings,
      unverified,
      projectInputs,
      cfInfo,
      stateRecord,
      auth: whoami,
      account: null,
      zone: null,
      hostname: requestedHostname ?? stateRecord.state?.hostname ?? null,
      workerName: null,
      bucketName: null,
      remote: {},
      envPublishToken,
    };
  }

  if (stateRecord.status === "valid" && envAccountId && envAccountId !== stateRecord.state.accountId) {
    const message = `Account mismatch: project is recorded for account "${stateRecord.state.accountId}", but CLOUDFLARE_ACCOUNT_ID is "${envAccountId}".`;
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: "account_mismatch",
      message,
      remediation: `Set CLOUDFLARE_ACCOUNT_ID=${stateRecord.state.accountId} or use a separate project directory.`,
    });
  }

  let selectedAccount = null;
  const targetAccountId = envAccountId ?? stateRecord.state?.accountId ?? null;
  if (targetAccountId) {
    const matched = accounts.find((entry) => entry.id === targetAccountId);
    if (matched) {
      selectedAccount = { id: matched.id, name: matched.name ?? matched.id };
      checks.push({ name: "account", ok: true, detail: `Account: ${selectedAccount.name} (${selectedAccount.id})` });
    } else if (accounts.length > 0) {
      const message = `Account "${targetAccountId}" is not accessible with the current credentials.`;
      checks.push({ name: "account", ok: false, detail: message });
      issues.push({
        code: "account_not_found",
        message,
        remediation: "Verify CLOUDFLARE_ACCOUNT_ID and ensure your token or login has access to that account.",
      });
    } else if (accountListError && classifyCfError(accountListError) === "forbidden") {
      selectedAccount = { id: targetAccountId, name: stateRecord.state?.accountName ?? targetAccountId };
      checks.push({ name: "account", ok: true, detail: `Account: ${selectedAccount.id} (Account Settings:Read unavailable; continuing with explicit account ID)` });
      warnings.push("Account listing permission (Account Settings:Read) is unavailable; account name could not be verified.");
    } else {
      selectedAccount = { id: targetAccountId, name: stateRecord.state?.accountName ?? targetAccountId };
      checks.push({ name: "account", ok: true, detail: `Account: ${selectedAccount.id}` });
    }
  } else if (accounts.length === 1) {
    selectedAccount = { id: accounts[0].id, name: accounts[0].name ?? accounts[0].id };
    checks.push({ name: "account", ok: true, detail: `Account: ${selectedAccount.name} (${selectedAccount.id})` });
  } else if (accounts.length > 1) {
    if (interactive && allowLogin) {
      const chosen = await prompter.choose(
        "Available Cloudflare accounts:",
        accounts,
        (acc) => `${acc.name ?? acc.id} (${acc.id})`
      );
      selectedAccount = { id: chosen.id, name: chosen.name ?? chosen.id };
      checks.push({ name: "account", ok: true, detail: `Account: ${selectedAccount.name} (${selectedAccount.id})` });
    } else {
      const message = `Multiple Cloudflare accounts are accessible (${accounts.length}). Specify CLOUDFLARE_ACCOUNT_ID.`;
      checks.push({ name: "account", ok: false, detail: message });
      issues.push({
        code: "ambiguous_account",
        message,
        remediation: "Set CLOUDFLARE_ACCOUNT_ID to the target account ID.",
      });
    }
  } else {
    const message = accountListError
      ? `Unable to list Cloudflare accounts: ${redactText(accountListError.message)}`
      : "No accessible Cloudflare accounts were found.";
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: accountListError && classifyCfError(accountListError) === "forbidden" ? "forbidden" : "no_accounts",
      message,
      remediation: "Set CLOUDFLARE_ACCOUNT_ID or grant Account Settings:Read permission to your credentials.",
    });
  }

  if (!selectedAccount) {
    return {
      ok: false,
      checks,
      issues,
      warnings,
      unverified,
      projectInputs,
      cfInfo,
      stateRecord,
      auth: whoami,
      account: null,
      zone: null,
      hostname: requestedHostname ?? stateRecord.state?.hostname ?? null,
      workerName: null,
      bucketName: null,
      remote: {},
      envPublishToken,
    };
  }

  let zones = [];
  let activeZones = [];
  try {
    zones = await cf.listZones(selectedAccount.id);
    activeZones = zones.filter((zone) => !zone.status || zone.status === "active");
    checks.push({ name: "zones", ok: true, detail: `Found ${activeZones.length} active zone(s) in account` });
  } catch (error) {
    const kind = classifyCfError(error);
    const message = kind === "forbidden"
      ? "Missing permission to list zones (Zone:Read required)."
      : `Failed to list zones: ${redactText(error.message)}`;
    checks.push({ name: "zones", ok: false, detail: message });
    issues.push({
      code: kind === "forbidden" ? "forbidden" : "zones_error",
      message,
      remediation: "Grant Zone:Read permission on the target zone (or re-authenticate with cf auth login).",
    });
  }

  let r2Buckets = null;
  try {
    r2Buckets = await cf.listR2Buckets(selectedAccount.id);
    checks.push({ name: "r2", ok: true, detail: `R2 is available (${r2Buckets.length} bucket(s) visible)` });
  } catch (error) {
    const kind = classifyCfError(error);
    if (kind === "r2_not_enabled") {
      const message = "Cloudflare R2 is not enabled on this account.";
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "r2_not_enabled",
        message,
        remediation: "Enable R2 manually in the Cloudflare Dashboard (R2 Object Storage) before deploying. RssSpool will not change billing or plans automatically.",
      });
    } else if (kind === "forbidden") {
      const message = "Missing permission to inspect R2 buckets (Workers R2 Storage:Read/Edit required).";
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "forbidden",
        message,
        remediation: "Grant Workers R2 Storage:Edit (or Read for doctor) permission to your API token.",
      });
    } else {
      const message = `Failed to check R2 availability: ${redactText(error.message)}`;
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "r2_error",
        message,
        remediation: "Verify network connectivity and R2 status in the Cloudflare Dashboard.",
      });
    }
  }

  let hostname = requestedHostname ?? stateRecord.state?.hostname ?? null;
  let matchedZone = null;

  if (!hostname && interactive && allowLogin && activeZones.length > 0 && stateRecord.status !== "incomplete") {
    const chosenZone = activeZones.length === 1
      ? activeZones[0]
      : await prompter.choose("Available Cloudflare zones:", activeZones, (zone) => `${zone.name} (${zone.id})`);
    const input = (await prompter.question(`Subdomain or hostname under ${chosenZone.name} (e.g. podcast): `)).trim().toLowerCase();
    if (!input) {
      issues.push({
        code: "missing_domain",
        message: "A target hostname is required.",
        remediation: "Enter a subdomain such as podcast or pass --domain podcast.example.com.",
      });
    } else {
      const candidate = input.includes(".") ? input : `${input}.${chosenZone.name.toLowerCase()}`;
      try {
        hostname = validateHostname(candidate);
      } catch (error) {
        issues.push({
          code: "invalid_domain",
          message: error.message,
          remediation: `Provide a valid unused subdomain under ${chosenZone.name}.`,
        });
      }
    }
  }

  if (hostname) {
    matchedZone = findMatchingZone(hostname, activeZones);
    if (!matchedZone) {
      const inactiveMatch = findMatchingZone(hostname, zones);
      const message = inactiveMatch
        ? `Zone "${inactiveMatch.name}" is not active (status: ${inactiveMatch.status}).`
        : `Domain "${hostname}" does not belong to any active Cloudflare zone in account "${selectedAccount.id}".`;
      checks.push({ name: "zone-match", ok: false, detail: message });
      issues.push({
        code: "zone_out_of_scope",
        message,
        remediation: "Choose a hostname under an active zone managed in this Cloudflare account.",
      });
    } else if (stateRecord.status === "valid" && stateRecord.state.zoneId !== matchedZone.id) {
      const message = `Zone mismatch: project is recorded for zone "${stateRecord.state.zoneId}", but "${hostname}" resolved to zone "${matchedZone.id}".`;
      checks.push({ name: "zone-match", ok: false, detail: message });
      issues.push({
        code: "target_conflict",
        message,
        remediation: "Inspect the zone ownership manually before proceeding.",
      });
    } else {
      checks.push({ name: "zone-match", ok: true, detail: `Domain ${hostname} matched active zone ${matchedZone.name} (${matchedZone.id})` });
    }
    if (projectInputs?.rawConfig?.siteUrl && projectInputs.rawConfig.siteUrl !== `https://${hostname}`) {
      warnings.push(`rssspool.json siteUrl is "${projectInputs.rawConfig.siteUrl}", which differs from "https://${hostname}".`);
    }
  } else if (allowLogin) {
    const message = "Target domain is required. Pass --domain <hostname> in non-interactive mode.";
    checks.push({ name: "domain", ok: false, detail: message });
    issues.push({
      code: "missing_domain",
      message,
      remediation: "Pass --domain podcast.example.com (under an active zone in your Cloudflare account).",
    });
  } else {
    unverified.unshift("Target domain and DNS/Worker/bucket collision checks (pass --domain <hostname> or deploy first to verify).");
  }

  let workerName = null;
  let bucketName = null;
  const remote = {
    dnsRecords: [],
    worker: null,
    bucket: null,
    doNamespaces: [],
    r2Public: false,
  };

  if (hostname && matchedZone && stateRecord.status !== "incomplete") {
    const derived = deriveResourceNames(hostname);
    workerName = stateRecord.status === "valid" ? stateRecord.state.workerName : derived.workerName;
    bucketName = stateRecord.status === "valid" ? stateRecord.state.bucketName : derived.bucketName;
    const isOwnedState = stateRecord.status === "valid" &&
      stateRecord.state.accountId === selectedAccount.id &&
      stateRecord.state.zoneId === matchedZone.id &&
      stateRecord.state.hostname === hostname;

    try {
      const records = await cf.listDnsRecords(matchedZone.id, hostname, selectedAccount.id);
      remote.dnsRecords = records;
      if (records.length > 0) {
        const ownedDeployed = isOwnedState && stateRecord.state.workerDeployed;
        const conflicting = ownedDeployed
          ? records.filter((record) => !isWorkerCustomDomainRecord(record, stateRecord.state))
          : records;
        if (conflicting.length > 0) {
          const summary = conflicting.map((r) => `${r.type ?? "RECORD"} ${r.name ?? hostname}`).join(", ");
          const message = `DNS conflict for "${hostname}": existing record(s) found (${summary}) that cannot be attributed to this RssSpool project.`;
          checks.push({ name: "dns-conflict", ok: false, detail: message });
          issues.push({
            code: "target_conflict",
            message,
            remediation: "Choose an unused subdomain or inspect the existing DNS records manually. RssSpool will not overwrite existing DNS records.",
          });
        } else {
          checks.push({ name: "dns-conflict", ok: true, detail: `Existing DNS record for ${hostname} matches recorded Worker custom domain` });
        }
      } else {
        checks.push({ name: "dns-conflict", ok: true, detail: `No conflicting DNS records found for ${hostname}` });
      }
    } catch (error) {
      const kind = classifyCfError(error);
      const message = kind === "forbidden"
        ? "Missing permission to inspect DNS records (DNS:Read required)."
        : `Failed to inspect DNS records for ${hostname}: ${redactText(error.message)}`;
      checks.push({ name: "dns-conflict", ok: false, detail: message });
      issues.push({
        code: kind === "forbidden" ? "forbidden" : "dns_error",
        message,
        remediation: "Grant DNS:Read permission for the target zone and retry.",
      });
    }

    try {
      let existingWorker = await cf.getWorker(selectedAccount.id, workerName);
      if (!existingWorker) {
        const allWorkers = await cf.listWorkers(selectedAccount.id);
        existingWorker = allWorkers.find((item) => item?.name === workerName || item?.id === workerName) ?? null;
      }
      remote.worker = existingWorker;
      const canReuseWorker = isOwnedState && (
        stateRecord.state.workerDeployed ||
        stateRecord.state.stage === "deploy_worker" ||
        stateRecord.state.stage === "worker_deployed" ||
        stateRecord.state.stage === "complete" ||
        stateRecord.state.stage === "accepted"
      );
      if (existingWorker) {
        const idMismatch = Boolean(stateRecord.state?.workerId && existingWorker.id && existingWorker.id !== stateRecord.state.workerId);
        if (!canReuseWorker || idMismatch) {
          const message = `Worker conflict: "${workerName}" already exists in account "${selectedAccount.id}" and cannot be verified as owned by this project.`;
          checks.push({ name: "worker-conflict", ok: false, detail: message });
          issues.push({
            code: "target_conflict",
            message,
            remediation: "Inspect the existing Worker manually. RssSpool will not adopt or overwrite an existing Worker by name alone.",
          });
        } else {
          checks.push({ name: "worker-conflict", ok: true, detail: `Verified ownership of existing Worker "${workerName}"` });
        }
      } else if (isOwnedState && stateRecord.state.workerDeployed) {
        const message = `Recorded Worker "${workerName}" was not found in account "${selectedAccount.id}".`;
        checks.push({ name: "worker-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: "Inspect your Cloudflare account manually before recreating or moving resources to avoid losing episode history.",
        });
      } else {
        checks.push({ name: "worker-conflict", ok: true, detail: `Worker name "${workerName}" is available` });
      }
    } catch (error) {
      const kind = classifyCfError(error);
      const message = kind === "forbidden"
        ? "Missing permission to inspect Workers (Workers Scripts:Read/Edit required)."
        : `Failed to inspect Worker "${workerName}": ${redactText(error.message)}`;
      checks.push({ name: "worker-conflict", ok: false, detail: message });
      issues.push({
        code: kind === "forbidden" ? "forbidden" : "worker_error",
        message,
        remediation: "Grant Workers Scripts:Edit (or Read for doctor) permission and retry.",
      });
    }

    if (r2Buckets !== null) {
      try {
        let existingBucket = r2Buckets.find((bucket) => bucket?.name === bucketName) ?? null;
        if (!existingBucket) {
          existingBucket = await cf.getR2Bucket(selectedAccount.id, bucketName);
        }
        remote.bucket = existingBucket;
        const canReuseBucket = isOwnedState && stateRecord.state.r2Created === true;
        if (existingBucket) {
          const dateMismatch = Boolean(
            stateRecord.state?.r2CreationDate &&
            existingBucket.creation_date &&
            existingBucket.creation_date !== stateRecord.state.r2CreationDate
          );
          if (!canReuseBucket || dateMismatch) {
            const message = `R2 bucket conflict: "${bucketName}" already exists and cannot be verified as owned by this project.`;
            checks.push({ name: "r2-conflict", ok: false, detail: message });
            issues.push({
              code: "target_conflict",
              message,
              remediation: "Inspect the existing R2 bucket manually. RssSpool will not adopt an existing bucket by name alone.",
            });
          } else {
            const [managed, customDomains] = await Promise.all([
              cf.getR2ManagedDomain(selectedAccount.id, bucketName).catch(() => null),
              cf.listR2CustomDomains(selectedAccount.id, bucketName).catch(() => []),
            ]);
            if (managed?.enabled === true || customDomains.length > 0) {
              remote.r2Public = true;
              const message = `R2 bucket "${bucketName}" has public access enabled (r2.dev or custom domain). RssSpool requires a private R2 bucket.`;
              checks.push({ name: "r2-privacy", ok: false, detail: message });
              issues.push({
                code: "r2_not_private",
                message,
                remediation: "Disable public r2.dev and R2 custom domain access on the bucket in the Cloudflare Dashboard.",
              });
            } else {
              checks.push({ name: "r2-conflict", ok: true, detail: `Verified private R2 bucket "${bucketName}"` });
            }
          }
        } else if (isOwnedState && stateRecord.state.r2Created && stateRecord.state.workerDeployed) {
          const message = `Recorded R2 bucket "${bucketName}" was not found in account "${selectedAccount.id}".`;
          checks.push({ name: "r2-conflict", ok: false, detail: message });
          issues.push({
            code: "target_conflict",
            message,
            remediation: "Inspect your Cloudflare R2 buckets manually before redeploying.",
          });
        } else {
          checks.push({ name: "r2-conflict", ok: true, detail: `R2 bucket name "${bucketName}" is available` });
        }
      } catch (error) {
        const kind = classifyCfError(error);
        const message = `Failed to inspect R2 bucket "${bucketName}": ${redactText(error.message)}`;
        checks.push({ name: "r2-conflict", ok: false, detail: message });
        issues.push({
          code: kind === "forbidden" ? "forbidden" : "r2_error",
          message,
          remediation: "Verify R2 permissions and retry.",
        });
      }
    }

    try {
      const namespaces = await cf.listDurableObjectNamespaces(selectedAccount.id);
      const matchedDo = namespaces.filter((ns) => ns?.script === workerName);
      remote.doNamespaces = matchedDo;
      if (matchedDo.length > 0) {
        if (!isOwnedState || !stateRecord.state.workerDeployed) {
          const message = `Durable Object namespace conflict: namespace already exists for Worker "${workerName}" without a matching deployment record.`;
          checks.push({ name: "do-conflict", ok: false, detail: message });
          issues.push({
            code: "target_conflict",
            message,
            remediation: "Inspect existing Durable Object namespaces manually. RssSpool will not adopt legacy or external Durable Objects.",
          });
        } else if (matchedDo.some((ns) => ns.class === durableObjectClassName && ns.use_sqlite === false)) {
          const message = `Durable Object "${durableObjectClassName}" for "${workerName}" does not use SQLite storage.`;
          checks.push({ name: "do-conflict", ok: false, detail: message });
          issues.push({
            code: "target_conflict",
            message,
            remediation: "v1.0 requires a fresh SQLite-backed Publisher Durable Object. Migration from pre-v1.0 legacy DOs is not supported.",
          });
        } else {
          checks.push({ name: "do-conflict", ok: true, detail: `Verified SQLite Durable Object "${durableObjectClassName}" for "${workerName}"` });
        }
      } else {
        checks.push({ name: "do-conflict", ok: true, detail: `No conflicting Durable Object namespaces found for "${workerName}"` });
      }
    } catch (error) {
      const kind = classifyCfError(error);
      if (kind === "forbidden") {
        warnings.push("Durable Object namespace list permission unavailable; skipped pre-check.");
      } else {
        warnings.push(`Could not list Durable Object namespaces: ${redactText(error.message)}`);
      }
    }
  }

  let localPublishToken = null;
  if (stateRecord.status === "valid") {
    localPublishToken = await readLocalPublishSecret(stateRecord.state, env);
    if (stateRecord.state.secretRegistered) {
      if (envPublishToken || localPublishToken) {
        checks.push({
          name: "publish-token",
          ok: true,
          detail: envPublishToken
            ? "Publish token available via RSSSPOOL_PUBLISH_TOKEN"
            : "Publish token available in user-private secret store",
        });
      } else {
        checks.push({
          name: "publish-token",
          ok: false,
          detail: "Publish token is missing locally for this deployed site.",
        });
        warnings.push(
          'Local PUBLISH_TOKEN is missing. Provide RSSSPOOL_PUBLISH_TOKEN or run "npm run deploy -- --rotate-publish-token" to register a new token.'
        );
      }
    }
  }

  return {
    ok: issues.length === 0,
    checks,
    issues,
    warnings,
    unverified,
    projectInputs,
    cfInfo,
    stateRecord,
    auth: whoami,
    account: selectedAccount,
    zone: matchedZone,
    hostname,
    workerName,
    bucketName,
    remote,
    envPublishToken,
    localPublishToken,
  };
}

function printPreflightReport(report, stdout, stderr) {
  writeLine(stdout, "RssSpool Cloudflare Diagnostics");
  writeLine(stdout, "");
  writeLine(stdout, "Verified checks:");
  for (const check of report.checks) {
    const marker = check.ok ? "OK  " : "FAIL";
    writeLine(stdout, `  [${marker}] ${check.detail}`);
  }
  if (report.warnings.length > 0) {
    writeLine(stdout, "");
    writeLine(stdout, "Warnings:");
    for (const warning of report.warnings) {
      writeLine(stdout, `  - ${warning}`);
    }
  }
  writeLine(stdout, "");
  writeLine(stdout, "Not verified by read-only check:");
  for (const item of report.unverified) {
    writeLine(stdout, `  - ${item}`);
  }
  if (report.issues.length > 0) {
    writeLine(stderr, "");
    writeLine(stderr, "Action required:");
    for (const issue of report.issues) {
      writeLine(stderr, `  - ${issue.message}`);
      writeLine(stderr, `    Next step: ${issue.remediation}`);
    }
  }
}

export async function runDoctor({
  cwd = process.cwd(),
  env = process.env,
  domain,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cfRunner,
} = {}) {
  const cf = createCfClient({ cwd, env, runner: cfRunner });
  const report = await inspectPreflight({
    cwd,
    env,
    domainOption: domain,
    cf,
    interactive: false,
    allowLogin: false,
    prompter: null,
    stdout,
  });
  printPreflightReport(report, stdout, stderr);
  return report.ok ? 0 : 1;
}

export async function executePublishRequest({
  hostname,
  token,
  apiToken,
  fetchImpl = globalThis.fetch,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const normalizedHost = validateHostname(hostname);
  if (typeof token !== "string" || !token) {
    writeLine(stderr, "Manual publish token is missing. Refusing to send an unauthenticated publish request.");
    writeLine(stderr, 'Next step: Set RSSSPOOL_PUBLISH_TOKEN or run "npm run deploy -- --rotate-publish-token" after verifying your target.');
    return { ok: false, code: 1, reason: "missing_token" };
  }
  if (apiToken && token === apiToken) {
    writeLine(stderr, "Refusing to use CLOUDFLARE_API_TOKEN as the manual publish token.");
    writeLine(stderr, "Next step: Use a separate PUBLISH_TOKEN via user-private secret storage or RSSSPOOL_PUBLISH_TOKEN.");
    return { ok: false, code: 1, reason: "token_confusion" };
  }

  const endpoint = `https://${normalizedHost}/publish`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
  } catch (error) {
    const safeError = redactText(error?.message ?? "Network error", [token, apiToken]);
    writeLine(stderr, `Publish request to ${endpoint} did not complete (${safeError}).`);
    writeLine(stderr, "The publication result is unknown. If this is the first deploy, TLS certificate propagation may still be in progress.");
    writeLine(stderr, `Next step: Verify https://${normalizedHost}/ and Worker logs, then run "npm run sync" once the domain responds.`);
    return { ok: false, code: 1, reason: "network_error" };
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    writeLine(stderr, `Publish request to ${endpoint} received a redirect (HTTP ${response.status || "3xx"}) and was refused to protect PUBLISH_TOKEN.`);
    writeLine(stderr, "Next step: Verify your custom domain DNS and Cloudflare SSL/TLS redirect rules, then retry.");
    return { ok: false, code: 1, reason: "redirect_refused" };
  }

  let bodyText = "";
  try {
    bodyText = redactText(await response.text(), [token, apiToken]);
  } catch {
    bodyText = "";
  }

  if (response.status === 200) {
    writeLine(stdout, `Publication complete: https://${normalizedHost}/`);
    return { ok: true, code: 0, status: 200 };
  }

  if (response.status === 202) {
    const idMatch = bodyText.match(/(?:照合用 ID|correlation id|version)\s*[:：]\s*([0-9a-f-]{8,})/i)
      ?? bodyText.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
    const correlationId = idMatch ? idMatch[1] : null;
    writeLine(stdout, "Publication accepted and running in the background.");
    if (correlationId) {
      writeLine(stdout, `Correlation ID: ${correlationId}`);
    }
    writeLine(stdout, `Check https://${normalizedHost}/ and Cloudflare Worker logs to confirm completion.`);
    return { ok: true, code: 0, status: 202, correlationId };
  }

  if (response.status === 409) {
    writeLine(stderr, "Another publication is already in progress (HTTP 409). The active job was not replaced.");
    writeLine(stderr, `Next step: Wait for the current job to finish and check https://${normalizedHost}/ and Worker logs before running "npm run sync".`);
    return { ok: false, code: 1, status: 409, reason: "conflict" };
  }

  if (response.status === 401 || response.status === 403 || response.status === 503) {
    writeLine(stderr, `Publish authentication failed (HTTP ${response.status}).`);
    writeLine(stderr, 'Next step: Verify RSSSPOOL_PUBLISH_TOKEN matches the Worker secret, or run "npm run deploy -- --rotate-publish-token".');
    return { ok: false, code: 1, status: response.status, reason: "auth_rejected" };
  }

  if (response.status === 422) {
    writeLine(stderr, "Published Worker rejected rssspool.json settings (HTTP 422). Previous published site was preserved.");
    writeLine(stderr, 'Next step: Fix rssspool.json, verify with "npm run preview", and redeploy with "npm run deploy".');
    return { ok: false, code: 1, status: 422, reason: "invalid_settings" };
  }

  writeLine(stderr, `Publish request failed with HTTP ${response.status}. Previous published site was preserved.`);
  writeLine(stderr, 'Next step: Inspect Worker logs in the Cloudflare Dashboard, then run "npm run sync".');
  return { ok: false, code: 1, status: response.status, reason: "http_error" };
}

function formatDeployPlan({ account, zone, hostname, workerName, bucketName, r2Action, workerAction, secretAction }) {
  return [
    "Deployment plan:",
    `  Account:        ${account.name} (${account.id})`,
    `  Domain:         https://${hostname} (zone: ${zone.name})`,
    `  R2 bucket:      ${bucketName} (${r2Action}, private)`,
    `  Worker:         ${workerName} (${workerAction}; workers.dev and preview URLs disabled)`,
    `  Durable Object: ${durableObjectClassName} (SQLite, instance "${durableObjectInstanceName}")`,
    `  Cron schedule:  ${workerCronSchedule}`,
    `  Worker secret:  PUBLISH_TOKEN (${secretAction})`,
    "",
    "Cost and billing notice:",
    "  RssSpool targets the Cloudflare Free plan, but R2 must be enabled in your Cloudflare account",
    "  and usage beyond Free tier allowances (Workers requests, Durable Objects duration/SQLite rows,",
    "  and R2 storage/operations) can incur charges. RssSpool will not modify your plan or billing.",
    `  Pricing references: ${pricingUrls.join(" , ")}`,
  ].join("\n");
}

async function createTempSecretsFile(cwd, publishToken) {
  const dir = await mkdtemp(join(cwd, ".rssspool-secrets-"));
  await chmod(dir, 0o700).catch(() => {});
  const filePath = join(dir, "secrets.json");
  await writeFile(filePath, `${JSON.stringify({ PUBLISH_TOKEN: publishToken })}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(filePath, 0o600).catch(() => {});
  return {
    filePath,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export async function runDeploy({
  cwd = process.cwd(),
  env = process.env,
  domain,
  yes = false,
  dryRun = false,
  rotatePublishToken = false,
  version = "1.0.0",
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cfRunner,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cf = createCfClient({ cwd, env, runner: cfRunner });
  const interactive = Boolean(stdin?.isTTY && stdout?.isTTY && !env.CI);

  if (dryRun) {
    let projectInputs;
    try {
      projectInputs = await loadValidatedProjectInputs(cwd);
    } catch (error) {
      writeLine(stderr, redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
      return 1;
    }
    try {
      await cf.checkInstalled();
    } catch (error) {
      writeLine(stderr, error.message);
      return 1;
    }
    const stateRecord = await readDeployState(cwd);
    let hostname;
    try {
      hostname = domain ? validateHostname(domain) : stateRecord.state?.hostname ?? "podcast.example.com";
    } catch (error) {
      writeLine(stderr, error.message);
      return 1;
    }
    const names = stateRecord.status === "valid"
      ? { workerName: stateRecord.state.workerName, bucketName: stateRecord.state.bucketName }
      : deriveResourceNames(hostname);
    const bundle = await buildWorkerBundle({
      cwd,
      workerName: names.workerName,
      bucketName: names.bucketName,
      hostname,
      accountId: undefined,
      feedUrl: projectInputs.feedUrl,
      rawConfig: projectInputs.rawConfig,
      customCss: projectInputs.customCss,
      baseCss: projectInputs.baseCss,
      version,
    });
    try {
      await cf.deployPrebuilt({ buildDir: bundle.buildDir, accountId: null, dryRun: true });
      await cf.checkTriggersDryRun({ buildDir: bundle.buildDir, accountId: null });
      writeLine(stdout, `Dry-run build and cf validation succeeded for ${hostname} (worker: ${names.workerName}, bucket: ${names.bucketName}).`);
      writeLine(stdout, "No Cloudflare resources were created or modified.");
      return 0;
    } catch (error) {
      writeLine(stderr, `Dry-run failed: ${redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN])}`);
      return 1;
    } finally {
      await bundle.cleanup();
    }
  }

  const prompter = interactive ? createPrompter(stdin, stdout) : null;
  let report;
  try {
    report = await inspectPreflight({
      cwd,
      env,
      domainOption: domain,
      cf,
      interactive,
      allowLogin: true,
      prompter,
      stdout,
    });
  } catch (error) {
    prompter?.close();
    writeLine(stderr, redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
    return 1;
  }

  if (!report.ok) {
    prompter?.close();
    printPreflightReport(report, stdout, stderr);
    return 1;
  }

  const existingState = report.stateRecord.status === "valid" ? report.stateRecord.state : null;
  const needsSecretRegistration = !existingState?.secretRegistered || rotatePublishToken;
  const existingToken = report.envPublishToken ?? report.localPublishToken;

  if (!needsSecretRegistration && !existingToken) {
    prompter?.close();
    writeLine(stderr, "Local PUBLISH_TOKEN is missing for this deployed site.");
    writeLine(stderr, 'Next step: Set RSSSPOOL_PUBLISH_TOKEN or re-run with "npm run deploy -- --rotate-publish-token" to register a new token.');
    return 1;
  }

  const r2Action = report.remote.bucket ? "reuse verified bucket" : "create";
  const workerAction = report.remote.worker ? "update verified worker" : "create";
  const secretAction = !needsSecretRegistration
    ? "preserve existing"
    : rotatePublishToken
      ? report.envPublishToken ? "rotate from RSSSPOOL_PUBLISH_TOKEN" : "rotate with new random secret"
      : report.envPublishToken ? "register from RSSSPOOL_PUBLISH_TOKEN" : "generate and register";

  writeLine(stdout, "");
  writeLine(stdout, formatDeployPlan({
    account: report.account,
    zone: report.zone,
    hostname: report.hostname,
    workerName: report.workerName,
    bucketName: report.bucketName,
    r2Action,
    workerAction,
    secretAction,
  }));
  writeLine(stdout, "");

  if (!yes) {
    if (!interactive) {
      prompter?.close();
      writeLine(stderr, "Deployment requires explicit approval. Re-run with --yes in non-interactive mode.");
      return 1;
    }
    let approved = false;
    try {
      approved = await prompter.confirm("Proceed with deployment? [y/N]: ");
    } catch (error) {
      writeLine(stderr, error.message);
      return 1;
    } finally {
      prompter?.close();
    }
    if (!approved) {
      writeLine(stderr, "Deployment cancelled. No Cloudflare resources were created or modified.");
      return 1;
    }
  } else {
    prompter?.close();
  }

  let state = await writeDeployState(cwd, {
    projectId: existingState?.projectId ?? randomUUID(),
    accountId: report.account.id,
    accountName: report.account.name,
    zoneId: report.zone.id,
    zoneName: report.zone.name,
    hostname: report.hostname,
    workerName: report.workerName,
    bucketName: report.bucketName,
    r2Created: Boolean(existingState?.r2Created && report.remote.bucket),
    r2CreationDate: report.remote.bucket?.creation_date ?? existingState?.r2CreationDate ?? null,
    workerDeployed: Boolean(existingState?.workerDeployed && report.remote.worker),
    workerId: report.remote.worker?.id ?? existingState?.workerId ?? null,
    secretRegistered: Boolean(existingState?.secretRegistered && !rotatePublishToken),
    stage: "planned",
    rssspoolVersion: version,
  });

  const createdSummary = () => {
    const items = [];
    if (state.r2Created) items.push(`R2 bucket: ${state.bucketName}`);
    if (state.workerDeployed) items.push(`Worker: ${state.workerName} (https://${state.hostname})`);
    return items.length ? items.join(", ") : "none";
  };

  let stage = "build_worker";
  let bundle = null;
  let tempSecrets = null;
  let publishToken = existingToken;

  try {
    bundle = await buildWorkerBundle({
      cwd,
      workerName: state.workerName,
      bucketName: state.bucketName,
      hostname: state.hostname,
      accountId: state.accountId,
      feedUrl: report.projectInputs.feedUrl,
      rawConfig: report.projectInputs.rawConfig,
      customCss: report.projectInputs.customCss,
      baseCss: report.projectInputs.baseCss,
      version,
    });

    stage = "ensure_r2";
    if (!report.remote.bucket) {
      const createdBucket = await cf.createR2Bucket(state.accountId, state.bucketName);
      state = await writeDeployState(cwd, {
        ...state,
        r2Created: true,
        r2CreationDate: createdBucket?.creation_date ?? null,
        stage: "r2_ready",
      });
    } else if (!state.r2Created) {
      state = await writeDeployState(cwd, {
        ...state,
        r2Created: true,
        r2CreationDate: report.remote.bucket.creation_date ?? state.r2CreationDate,
        stage: "r2_ready",
      });
    }

    stage = "prepare_secret";
    if (needsSecretRegistration) {
      if (report.envPublishToken) {
        publishToken = report.envPublishToken;
      } else if (!rotatePublishToken && report.localPublishToken) {
        publishToken = report.localPublishToken;
      } else {
        publishToken = generatePublishToken();
        await writeLocalPublishSecret(state, publishToken, env);
      }
      tempSecrets = await createTempSecretsFile(cwd, publishToken);
    }

    stage = "deploy_worker";
    state = await writeDeployState(cwd, { ...state, stage: "deploy_worker" });
    await cf.deployPrebuilt({
      buildDir: bundle.buildDir,
      accountId: state.accountId,
      secretsFile: tempSecrets?.filePath,
      dryRun: false,
    });

    let remoteWorker = null;
    try {
      remoteWorker = await cf.getWorker(state.accountId, state.workerName);
    } catch {
      remoteWorker = null;
    }

    state = await writeDeployState(cwd, {
      ...state,
      workerDeployed: true,
      workerId: remoteWorker?.id ?? state.workerId,
      secretRegistered: true,
      stage: "worker_deployed",
    });
  } catch (error) {
    const safeMessage = redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN, publishToken]);
    writeLine(stderr, `Deployment failed at stage "${stage}": ${safeMessage}`);
    writeLine(stderr, `Created/verified resources: ${createdSummary()}`);
    writeLine(stderr, "Any previously published site remains unchanged.");
    writeLine(stderr, 'Next step: Resolve the issue above and re-run "npm run deploy" to resume safely using verified resources.');
    return 1;
  } finally {
    if (tempSecrets) await tempSecrets.cleanup();
    if (bundle) await bundle.cleanup();
  }

  writeLine(stdout, `Worker deployed to https://${state.hostname}. Requesting site publication...`);
  const publishResult = await executePublishRequest({
    hostname: state.hostname,
    token: publishToken,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    fetchImpl,
    stdout,
    stderr,
  });

  if (publishResult.ok) {
    await writeDeployState(cwd, {
      ...state,
      stage: publishResult.status === 202 ? "accepted" : "complete",
    });
    return 0;
  }

  writeLine(stderr, `Deployed resources: ${createdSummary()}`);
  return 1;
}

export async function runSync({
  cwd = process.cwd(),
  env = process.env,
  domain,
  stdout = process.stdout,
  stderr = process.stderr,
  fetchImpl = globalThis.fetch,
} = {}) {
  const stateRecord = await readDeployState(cwd);
  if (stateRecord.status === "missing") {
    writeLine(stderr, "No deployed target is recorded for this project. Refusing to send credentials to an unconfirmed destination.");
    writeLine(stderr, 'Next step: Deploy first with "npm run deploy".');
    return 1;
  }
  if (stateRecord.status === "incomplete" || !stateRecord.state.workerDeployed) {
    writeLine(stderr, "Deployment record is incomplete or Worker deployment has not completed. Refusing to send publish credentials.");
    writeLine(stderr, 'Next step: Run "npm run doctor" and complete deployment with "npm run deploy".');
    return 1;
  }

  const state = stateRecord.state;
  if (domain !== undefined) {
    let requested;
    try {
      requested = validateHostname(domain);
    } catch (error) {
      writeLine(stderr, error.message);
      return 1;
    }
    if (requested !== state.hostname) {
      writeLine(stderr, `Destination mismatch: project is deployed to "${state.hostname}", not "${requested}". Refusing to send PUBLISH_TOKEN.`);
      writeLine(stderr, `Next step: Run "npm run sync" without changing the domain, or deploy the new domain in its own project.`);
      return 1;
    }
  }

  let envToken;
  try {
    envToken = validateEnvPublishToken(env);
  } catch (error) {
    writeLine(stderr, error.message);
    return 1;
  }

  const token = envToken ?? await readLocalPublishSecret(state, env);
  if (!token) {
    writeLine(stderr, "Manual publish token is not available locally. Refusing to publish without authentication or silently rotate the secret.");
    writeLine(stderr, 'Next step: Set RSSSPOOL_PUBLISH_TOKEN or run "npm run deploy -- --rotate-publish-token" after verifying your target.');
    return 1;
  }

  const result = await executePublishRequest({
    hostname: state.hostname,
    token,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    fetchImpl,
    stdout,
    stderr,
  });
  return result.code;
}
