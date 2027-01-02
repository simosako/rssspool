import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { promisify } from "node:util";
import {
  CfCommandError,
  CfIncompatibleError,
  CfMissingError,
  checkNodeVersionCompatibility,
  classifyCfError,
  compareSemver,
  createCfClient,
  getSemverUpdateType,
  parseSemver,
  recommendedCfRange,
  recommendedNodeRange as defaultRecommendedNodeRange,
  redactText,
} from "./cloudflare.js";
import {
  AppError,
  cliText,
  defaultLanguage,
  formatCfDetail,
  formatCliError,
  isTimeoutError,
  safeErrorCode,
} from "./i18n.js";
import { currentDoSchemaVersion } from "./publication.js";
import {
  buildWorkerBundle,
  durableObjectClassName,
  durableObjectInstanceName,
  loadValidatedProjectInputs,
  workerCompatibilityDate,
  workerCronSchedule,
} from "./worker-build.js";

const execFileAsync = promisify(execFile);
const stateDirectoryName = ".rssspool-state";
const stateFileName = "deploy.json";
const defaultReadinessTimeoutMs = 75_000;
const defaultReadinessIntervalMs = 2_000;
const defaultPublishTimeoutMs = 90_000;
const defaultRemoteStatusTimeoutMs = 15_000;
const defaultUpdateCheckTimeoutMs = 3_000;
const defaultRegistryLatestUrl = "https://registry.npmjs.org/rssspool/latest";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ipv4Pattern = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const hostnameLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const pricingUrls = [
  "https://developers.cloudflare.com/workers/platform/pricing/",
  "https://developers.cloudflare.com/durable-objects/platform/pricing/",
  "https://developers.cloudflare.com/r2/pricing/",
];

function writeLine(stream, text = "") {
  stream.write(`${text}\n`);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

async function writePrivateJsonAtomic(filePath, payload) {
  const dirPath = dirname(filePath);
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  await chmod(dirPath, 0o700).catch(() => {});
  const tempPath = join(dirPath, `.tmp-${randomUUID()}.json`);
  try {
    await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(tempPath, 0o600).catch(() => {});
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

function networkErrorDetail(error, lang) {
  if (isTimeoutError(error)) return cliText(lang, "error_timeout");
  const code = safeErrorCode(error);
  return code ? cliText(lang, "error_network_code", { code }) : cliText(lang, "error_network");
}

function errorDetail(error, lang, extraSecrets = []) {
  if (error instanceof CfCommandError) {
    return formatCfDetail(error, lang);
  }
  return formatCliError(error, lang, extraSecrets, redactText);
}

async function readLocalPackageMeta() {
  try {
    const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw);
    return {
      version: typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : null,
      nodeRange: typeof parsed?.engines?.node === "string" && parsed.engines.node.trim()
        ? parsed.engines.node.trim()
        : ">=24",
    };
  } catch {
    return { version: null, nodeRange: ">=24" };
  }
}

export async function readRequiredNodeRange() {
  return (await readLocalPackageMeta()).nodeRange;
}

function isTruthyDisableFlag(value) {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export async function checkLatestRssSpoolVersion({
  currentVersion,
  env = {},
  disabled = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = defaultUpdateCheckTimeoutMs,
  registryUrl = defaultRegistryLatestUrl,
} = {}) {
  if (disabled === true) {
    return { status: "skipped", reason: "option" };
  }
  if (Boolean(env?.CI)) {
    return { status: "skipped", reason: "ci" };
  }
  if (isTruthyDisableFlag(env?.RSSSPOOL_NO_UPDATE_CHECK) || isTruthyDisableFlag(env?.NO_UPDATE_NOTIFIER)) {
    return { status: "skipped", reason: "env" };
  }
  if (typeof fetchImpl !== "function") {
    return { status: "skipped", reason: "disabled_fetch" };
  }
  const parsedCurrent = parseSemver(currentVersion);
  if (!parsedCurrent || parsedCurrent.prerelease !== null) {
    return { status: "skipped", reason: "invalid_current" };
  }

  let response;
  try {
    response = await fetchImpl(registryUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      redirect: "manual",
    });
  } catch {
    return { status: "unavailable", reason: "network" };
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel?.().catch(() => {});
    return { status: "unavailable", reason: "redirect" };
  }

  if (response.status !== 200) {
    await response.body?.cancel?.().catch(() => {});
    return { status: "unavailable", reason: "http_error" };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { status: "unavailable", reason: "invalid_json" };
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.version !== "string") {
    return { status: "unavailable", reason: "invalid_payload" };
  }

  const parsedLatest = parseSemver(payload.version);
  if (!parsedLatest) {
    return { status: "unavailable", reason: "invalid_payload" };
  }
  if (parsedLatest.prerelease !== null) {
    return { status: "up_to_date", reason: "prerelease_ignored" };
  }

  const latest = `${parsedLatest.major}.${parsedLatest.minor}.${parsedLatest.patch}`;
  const updateType = getSemverUpdateType(currentVersion, latest);
  if (!updateType) {
    return { status: "up_to_date", latest };
  }
  return { status: "update_available", latest, updateType };
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function extractPackageName(spec) {
  if (typeof spec !== "string") return null;
  const trimmed = spec.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("@")) {
    const slashIndex = trimmed.indexOf("/");
    if (slashIndex === -1) return null;
    const atIndex = trimmed.indexOf("@", slashIndex + 1);
    return atIndex === -1 ? trimmed : trimmed.slice(0, atIndex);
  }
  const atIndex = trimmed.indexOf("@");
  return atIndex === -1 ? trimmed : trimmed.slice(0, atIndex);
}

function hasPackageKey(record, packageName) {
  return Object.keys(record).some((key) => extractPackageName(key) === packageName);
}

async function inspectScaffoldDrift({
  cwd,
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
  warnings,
  lang,
}) {
  if (!standardScripts || typeof standardScripts !== "object" || !Array.isArray(gitignoreLines)) {
    return;
  }
  let scaffold;
  try {
    scaffold = await planProjectScaffoldSync({
      cwd,
      standardScripts,
      standardAllowScripts,
      standardOverrides,
      gitignoreLines,
    });
  } catch {
    return;
  }
  if (!scaffold.hasChanges) return;
  const parts = [];
  if (scaffold.cfChange) {
    parts.push(`cf ${scaffold.cfChange.from ?? cliText(lang, "upgrade_scaffold_cf_missing")} -> ${scaffold.cfChange.to}`);
  }
  if (scaffold.addedScripts.length > 0) {
    parts.push(`scripts: ${scaffold.addedScripts.join(", ")}`);
  }
  if (scaffold.addedAllowScripts.length > 0) {
    parts.push(`allowScripts: ${scaffold.addedAllowScripts.join(", ")}`);
  }
  if (scaffold.addedOverrides.length > 0) {
    parts.push(`overrides: ${scaffold.addedOverrides.join(", ")}`);
  }
  if (scaffold.addedGitignore.length > 0) {
    parts.push(`.gitignore: ${scaffold.addedGitignore.join(", ")}`);
  }
  if (parts.length > 0) {
    warnings.push(cliText(lang, "warn_scaffold_drift", { details: parts.join("; ") }));
  }
}

function formatRemoteStatusFailure(result, lang) {
  if (!result) return cliText(lang, "error_unexpected");
  if (result.reason === "redirect_refused") {
    return cliText(lang, "remote_status_reason_redirect", { status: result.status ?? "3xx" });
  }
  if (result.reason === "auth_rejected" || result.reason === "http_error") {
    return cliText(lang, "remote_status_reason_http", { status: result.status ?? "unknown" });
  }
  if (result.reason === "invalid_json" || result.reason === "invalid_status") {
    return cliText(lang, "remote_status_reason_invalid");
  }
  if (result.reason === "missing_token") {
    return cliText(lang, "remote_status_reason_missing_token");
  }
  if (result.reason === "network_error" && result.detail) {
    return result.detail;
  }
  return cliText(lang, "error_unexpected");
}

export async function fetchRemotePublishStatus({
  hostname,
  token,
  apiToken,
  lang = defaultLanguage,
  fetchImpl = globalThis.fetch,
  timeoutMs = defaultRemoteStatusTimeoutMs,
} = {}) {
  const normalizedHost = validateHostname(hostname);
  if (!isNonEmptyString(token)) {
    return { ok: false, reason: "missing_token" };
  }
  if (apiToken && token === apiToken) {
    return { ok: false, reason: "token_confusion" };
  }

  const endpoint = `https://${normalizedHost}/publish`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      redirect: "manual",
    });
  } catch (error) {
    return { ok: false, reason: "network_error", detail: networkErrorDetail(error, lang) };
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel?.().catch(() => {});
    return { ok: false, reason: "redirect_refused", status: response.status || "3xx" };
  }

  if (response.status !== 200) {
    await response.body?.cancel?.().catch(() => {});
    return {
      ok: false,
      reason: response.status === 401 || response.status === 403 || response.status === 503 ? "auth_rejected" : "http_error",
      status: response.status,
    };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: "invalid_json", status: 200 };
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, reason: "invalid_status", status: 200 };
  }

  const hasSchemaVersion = payload.doSchemaVersion !== undefined;
  if (hasSchemaVersion && (!Number.isSafeInteger(payload.doSchemaVersion) || payload.doSchemaVersion < 1)) {
    return { ok: false, reason: "invalid_status", status: 200 };
  }

  const legacyStatus = !hasSchemaVersion;
  const doSchemaVersion = legacyStatus ? 1 : payload.doSchemaVersion;
  const targetSchemaVersion = !legacyStatus && Number.isSafeInteger(payload.targetSchemaVersion) && payload.targetSchemaVersion >= 1
    ? payload.targetSchemaVersion
    : doSchemaVersion;
  const schemaCompatible = legacyStatus
    ? true
    : typeof payload.schemaCompatible === "boolean"
      ? payload.schemaCompatible
      : doSchemaVersion <= targetSchemaVersion;

  return {
    ok: true,
    status: {
      workerBuildId: typeof payload.workerBuildId === "string" ? payload.workerBuildId : null,
      publisherBuildId: typeof payload.publisherBuildId === "string" ? payload.publisherBuildId : null,
      rssspoolVersion: typeof payload.rssspoolVersion === "string" ? payload.rssspoolVersion : null,
      compatibilityDate: typeof payload.compatibilityDate === "string" ? payload.compatibilityDate : null,
      doSchemaVersion,
      targetSchemaVersion,
      r2Format: Number.isSafeInteger(payload.r2Format) ? payload.r2Format : 2,
      schemaCompatible,
      legacyStatus,
    },
  };
}

export function validateHostname(value) {
  if (typeof value !== "string") {
    throw new AppError("deploy_invalid_domain");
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
    throw new AppError("deploy_invalid_domain");
  }
  if (ipv4Pattern.test(trimmed) || trimmed.includes(":")) {
    throw new AppError("deploy_domain_ip");
  }
  const labels = trimmed.split(".");
  if (labels.length < 2 || labels.some((label) => !hostnameLabelPattern.test(label))) {
    throw new AppError("deploy_domain_dns");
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
    isNonEmptyString(state.accountId) &&
    isNonEmptyString(state.zoneId) &&
    isNonEmptyString(state.zoneName) &&
    isNonEmptyString(state.hostname) &&
    isNonEmptyString(state.workerName) &&
    isNonEmptyString(state.bucketName)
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
    return { status: "incomplete", state: null, path: filePath, reasonCode: "deploy_state_invalid_json" };
  }
  if (!isValidDeployState(parsed)) {
    return { status: "incomplete", state: null, path: filePath, reasonCode: "deploy_state_missing_fields" };
  }
  return { status: "valid", state: parsed, path: filePath };
}

export async function writeDeployState(cwd, state) {
  const filePath = getStatePath(cwd);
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
    r2CreationDate: isNonEmptyString(state.r2CreationDate) ? state.r2CreationDate : null,
    workerDeployed: Boolean(state.workerDeployed),
    workerId: isNonEmptyString(state.workerId) ? state.workerId : null,
    workerCreatedOn: isNonEmptyString(state.workerCreatedOn) ? state.workerCreatedOn : null,
    customDomainId: isNonEmptyString(state.customDomainId) ? state.customDomainId : null,
    buildId: isNonEmptyString(state.buildId) ? state.buildId : null,
    secretRegistered: Boolean(state.secretRegistered),
    stage: state.stage ?? "planned",
    rssspoolVersion: state.rssspoolVersion ?? null,
    updatedAt: new Date().toISOString(),
  };
  await writePrivateJsonAtomic(filePath, sanitized);
  return sanitized;
}

export function getSecretStoreDir(env = process.env) {
  if (env.RSSSPOOL_SECRET_DIR) return env.RSSSPOOL_SECRET_DIR;
  const base = env.XDG_STATE_HOME || env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "rssspool", "secrets");
}

function getSecretFilePath(projectId, env = process.env) {
  if (!uuidPattern.test(projectId)) {
    throw new AppError("deploy_invalid_project_id");
  }
  return join(getSecretStoreDir(env), `${projectId}.json`);
}

function getTrustedTargetFilePath(projectId, env = process.env) {
  if (!uuidPattern.test(projectId)) {
    throw new AppError("deploy_invalid_project_id");
  }
  return join(getSecretStoreDir(env), "targets", `${projectId}.json`);
}

export async function readTrustedTarget(projectId, env = process.env) {
  if (!projectId || !uuidPattern.test(projectId)) return null;
  const filePath = getTrustedTargetFilePath(projectId, env);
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
    return { corrupt: true };
  }
  if (
    parsed?.schemaVersion !== 1 ||
    parsed.projectId !== projectId ||
    !isNonEmptyString(parsed.accountId) ||
    !isNonEmptyString(parsed.zoneId) ||
    !isNonEmptyString(parsed.hostname) ||
    !isNonEmptyString(parsed.workerName) ||
    !isNonEmptyString(parsed.workerId)
  ) {
    return { corrupt: true };
  }
  return parsed;
}

export async function writeTrustedTarget(state, env = process.env) {
  const filePath = getTrustedTargetFilePath(state.projectId, env);
  const payload = {
    schemaVersion: 1,
    projectId: state.projectId,
    accountId: state.accountId,
    zoneId: state.zoneId,
    hostname: state.hostname,
    workerName: state.workerName,
    workerId: state.workerId,
  };
  await writePrivateJsonAtomic(filePath, payload);
  return filePath;
}

function trustedTargetMatchesState(trusted, state) {
  if (!trusted || trusted.corrupt) return false;
  return (
    trusted.projectId === state.projectId &&
    trusted.accountId === state.accountId &&
    trusted.zoneId === state.zoneId &&
    trusted.hostname === state.hostname &&
    trusted.workerName === state.workerName &&
    (!state.workerId || trusted.workerId === state.workerId)
  );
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
    !isNonEmptyString(parsed.publishToken)
  ) {
    return null;
  }
  if (isNonEmptyString(parsed.workerId) && isNonEmptyString(state.workerId) && parsed.workerId !== state.workerId) {
    return null;
  }
  return parsed.publishToken;
}

export async function writeLocalPublishSecret(state, publishToken, env = process.env) {
  const filePath = getSecretFilePath(state.projectId, env);
  const payload = {
    schemaVersion: 1,
    projectId: state.projectId,
    accountId: state.accountId,
    zoneId: state.zoneId,
    hostname: state.hostname,
    workerName: state.workerName,
    workerId: isNonEmptyString(state.workerId) ? state.workerId : null,
    publishToken,
  };
  await writePrivateJsonAtomic(filePath, payload);
  return filePath;
}

function validateEnvPublishToken(env) {
  const value = env.RSSSPOOL_PUBLISH_TOKEN;
  if (value === undefined || value === "") return null;
  if (/[\s\p{Cc}]/u.test(value) || value.length < 16) {
    throw new AppError("deploy_invalid_publish_token_length");
  }
  if (env.CLOUDFLARE_API_TOKEN && value === env.CLOUDFLARE_API_TOKEN) {
    throw new AppError("deploy_publish_token_reuse");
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

function findMatchingWorkerCustomDomain(worker, hostname, zoneId, recordedDomainId) {
  const domains = worker?.references?.domains;
  if (!Array.isArray(domains)) {
    return { status: "unverifiable", domain: null };
  }
  const matches = domains.filter(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof entry.hostname === "string" &&
      entry.hostname.toLowerCase() === hostname &&
      entry.zone_id === zoneId
  );
  if (matches.length !== 1) {
    return { status: "missing", domain: null };
  }
  const matched = matches[0];
  if (!isNonEmptyString(matched.id)) {
    return { status: "unverifiable", domain: null };
  }
  if (isNonEmptyString(recordedDomainId) && matched.id !== recordedDomainId) {
    return { status: "id_mismatch", domain: matched };
  }
  return { status: "verified", domain: matched };
}

function isDnsRecordAttributedToVerifiedCustomDomain(record, verifiedCustomDomain) {
  if (!record || typeof record !== "object") return false;
  if (!isNonEmptyString(verifiedCustomDomain?.id)) return false;
  if (record.type !== "AAAA" || record.content !== "100::" || record.proxied !== true) return false;
  if (record.meta?.read_only !== true) return false;
  const originWorkerId = record.meta?.origin_worker_id;
  if (!isNonEmptyString(originWorkerId)) return false;
  return originWorkerId === verifiedCustomDomain.id;
}

function createPrompter(stdin, stdout, lang = defaultLanguage) {
  let rl = null;
  let closed = false;
  let aborted = false;
  const queuedLines = [];
  const waiters = [];

  function rejectWaiters() {
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter.reject(new AppError("deploy_operation_cancelled"));
    }
  }

  function ensureOpen() {
    if (aborted) {
      throw new AppError("deploy_operation_cancelled");
    }
    if (!rl) {
      if (!stdin?.isTTY || stdin.readableEnded || stdin.destroyed) {
        throw new AppError("deploy_operation_cancelled");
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
        throw new AppError("deploy_operation_cancelled");
      }
      stdout.write(prompt);
      if (queuedLines.length > 0) {
        return queuedLines.shift();
      }
      if (closed) {
        throw new AppError("deploy_operation_cancelled");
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
      const answer = (await this.question(cliText(lang, "deploy_select_prompt", { max: items.length }))).trim();
      const index = Number(answer);
      if (!Number.isInteger(index) || index < 1 || index > items.length) {
        throw new AppError("deploy_invalid_selection");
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

function emptyRemoteState() {
  return {
    dnsRecords: [],
    worker: null,
    customDomain: null,
    bucket: null,
    doNamespaces: [],
    r2Public: false,
  };
}

function failedPreflight(base, overrides = {}) {
  return {
    ok: false,
    checks: base.checks,
    issues: base.issues,
    warnings: base.warnings,
    unverified: base.unverified,
    projectInputs: base.projectInputs,
    cfInfo: base.cfInfo,
    stateRecord: base.stateRecord,
    auth: null,
    account: null,
    zone: null,
    hostname: base.requestedHostname ?? base.stateRecord.state?.hostname ?? null,
    workerName: null,
    bucketName: null,
    remote: {},
    envPublishToken: base.envPublishToken,
    ...overrides,
  };
}

async function verifyWorkerResource({
  cf,
  accountId,
  zoneId,
  hostname,
  workerName,
  stateRecord,
  isOwnedState,
  remote,
  checks,
  issues,
  lang,
}) {
  let verifiedOwnedWorker = null;
  let workerInspectionOk = false;

  try {
    let existingWorker = await cf.getWorker(accountId, workerName);
    const allWorkers = await cf.listWorkers(accountId);
    if (!existingWorker) {
      existingWorker = allWorkers.find((item) => item?.name === workerName || item?.id === workerName) ?? null;
    }
    remote.worker = existingWorker;

    for (const candidate of allWorkers) {
      if (!candidate || candidate.name === workerName) continue;
      const otherDomains = candidate.references?.domains;
      if (
        Array.isArray(otherDomains) &&
        otherDomains.some((d) => typeof d?.hostname === "string" && d.hostname.toLowerCase() === hostname)
      ) {
        const message = cliText(lang, "worker_domain_conflict", { hostname, worker: candidate.name ?? candidate.id });
        checks.push({ name: "worker-domain-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "worker_domain_conflict_rem"),
        });
      }
    }

    if (existingWorker) {
      const hasRecordedWorkerProof = isOwnedState &&
        stateRecord.state.workerDeployed === true &&
        isNonEmptyString(stateRecord.state.workerId) &&
        isNonEmptyString(existingWorker.id) &&
        existingWorker.id === stateRecord.state.workerId &&
        (!isNonEmptyString(stateRecord.state.workerCreatedOn) ||
          (isNonEmptyString(existingWorker.created_on) && existingWorker.created_on === stateRecord.state.workerCreatedOn));

      if (!hasRecordedWorkerProof) {
        const interruptedDeployHint = isOwnedState && stateRecord.state.stage === "deploy_worker"
          ? cliText(lang, "worker_conflict_hint")
          : "";
        const message = cliText(lang, "worker_conflict", { workerName, accountId, hint: interruptedDeployHint });
        checks.push({ name: "worker-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "worker_conflict_rem", { workerName }),
        });
      } else {
        const domainCheck = findMatchingWorkerCustomDomain(
          existingWorker,
          hostname,
          zoneId,
          stateRecord.state.customDomainId
        );
        if (domainCheck.status !== "verified") {
          const reason = domainCheck.status === "unverifiable"
            ? cliText(lang, "worker_domain_unverifiable", { workerName })
            : domainCheck.status === "id_mismatch"
              ? cliText(lang, "worker_domain_id_mismatch", { hostname, workerName })
              : cliText(lang, "worker_domain_missing", { workerName, hostname, zoneId });
          checks.push({ name: "worker-domain", ok: false, detail: reason });
          issues.push({
            code: "target_conflict",
            message: cliText(lang, "worker_domain_failed", { reason }),
            remediation: cliText(lang, "worker_domain_failed_rem"),
          });
        } else {
          verifiedOwnedWorker = existingWorker;
          remote.customDomain = domainCheck.domain;
          workerInspectionOk = true;
          checks.push({
            name: "worker-conflict",
            ok: true,
            detail: cliText(lang, "worker_verified_ok", { workerName, id: existingWorker.id, hostname }),
          });
        }
      }
    } else if (isOwnedState && stateRecord.state.workerDeployed) {
      const message = cliText(lang, "worker_recorded_missing", { workerName, accountId });
      checks.push({ name: "worker-conflict", ok: false, detail: message });
      issues.push({
        code: "target_conflict",
        message,
        remediation: cliText(lang, "worker_recorded_missing_rem"),
      });
    } else {
      workerInspectionOk = true;
      checks.push({ name: "worker-conflict", ok: true, detail: cliText(lang, "worker_available_ok", { workerName }) });
    }
  } catch (error) {
    const kind = classifyCfError(error);
    const message = kind === "forbidden"
      ? cliText(lang, "worker_forbidden")
      : cliText(lang, "worker_failed", { workerName, detail: errorDetail(error, lang) });
    checks.push({ name: "worker-conflict", ok: false, detail: message });
    issues.push({
      code: kind === "forbidden" ? "forbidden" : "worker_error",
      message,
      remediation: cliText(lang, "worker_rem"),
    });
  }

  return { verifiedOwnedWorker, workerInspectionOk };
}

async function verifyDnsResource({
  cf,
  accountId,
  zoneId,
  hostname,
  workerName,
  verifiedOwnedWorker,
  workerInspectionOk,
  remote,
  checks,
  issues,
  lang,
}) {
  try {
    const records = await cf.listDnsRecords(zoneId, hostname, accountId);
    remote.dnsRecords = records;
    if (records.length > 0) {
      const conflicting = verifiedOwnedWorker && remote.customDomain && workerInspectionOk
        ? records.filter((record) => !isDnsRecordAttributedToVerifiedCustomDomain(record, remote.customDomain))
        : records;
      if (conflicting.length > 0) {
        const summary = conflicting.map((r) => `${r.type ?? "RECORD"} ${r.name ?? hostname}`).join(", ");
        const message = cliText(lang, "dns_conflict", {
          hostname,
          summary,
          domainId: remote.customDomain?.id ?? "unknown",
          workerName,
        });
        checks.push({ name: "dns-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "dns_conflict_rem"),
        });
      } else {
        checks.push({
          name: "dns-conflict",
          ok: true,
          detail: cliText(lang, "dns_verified_ok", {
            hostname,
            domainId: remote.customDomain.id,
            workerName,
            workerId: verifiedOwnedWorker.id,
          }),
        });
      }
    } else {
      checks.push({ name: "dns-conflict", ok: true, detail: cliText(lang, "dns_available_ok", { hostname }) });
    }
  } catch (error) {
    const kind = classifyCfError(error);
    const message = kind === "forbidden"
      ? cliText(lang, "dns_forbidden")
      : cliText(lang, "dns_failed", { hostname, detail: errorDetail(error, lang) });
    checks.push({ name: "dns-conflict", ok: false, detail: message });
    issues.push({
      code: kind === "forbidden" ? "forbidden" : "dns_error",
      message,
      remediation: cliText(lang, "dns_rem"),
    });
  }
}

async function verifyR2Resource({
  cf,
  accountId,
  bucketName,
  stateRecord,
  isOwnedState,
  r2Buckets,
  remote,
  checks,
  issues,
  lang,
}) {
  if (r2Buckets === null) return;
  try {
    let existingBucket = r2Buckets.find((bucket) => bucket?.name === bucketName) ?? null;
    if (!existingBucket) {
      existingBucket = await cf.getR2Bucket(accountId, bucketName);
    }
    remote.bucket = existingBucket;
    if (existingBucket) {
      const hasImmutableR2Proof = isOwnedState &&
        stateRecord.state.r2Created === true &&
        isNonEmptyString(stateRecord.state.r2CreationDate) &&
        isNonEmptyString(existingBucket.creation_date) &&
        existingBucket.creation_date === stateRecord.state.r2CreationDate;

      if (!hasImmutableR2Proof) {
        const message = cliText(lang, "r2_conflict", { bucketName });
        checks.push({ name: "r2-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "r2_conflict_rem"),
        });
      } else {
        try {
          const [managed, customDomains] = await Promise.all([
            cf.getR2ManagedDomain(accountId, bucketName),
            cf.listR2CustomDomains(accountId, bucketName),
          ]);
          if (managed.enabled === true || customDomains.length > 0) {
            remote.r2Public = true;
            const message = cliText(lang, "r2_public", { bucketName });
            checks.push({ name: "r2-privacy", ok: false, detail: message });
            issues.push({
              code: "r2_not_private",
              message,
              remediation: cliText(lang, "r2_public_rem"),
            });
          } else {
            checks.push({ name: "r2-conflict", ok: true, detail: cliText(lang, "r2_verified_ok", { bucketName }) });
          }
        } catch (privacyError) {
          const kind = classifyCfError(privacyError);
          const message = kind === "forbidden"
            ? cliText(lang, "r2_privacy_forbidden", { bucketName })
            : cliText(lang, "r2_privacy_failed", { bucketName, detail: errorDetail(privacyError, lang) });
          checks.push({ name: "r2-privacy", ok: false, detail: message });
          issues.push({
            code: kind === "forbidden" ? "forbidden" : "r2_privacy_unverified",
            message,
            remediation: cliText(lang, "r2_privacy_rem"),
          });
        }
      }
    } else if (isOwnedState && stateRecord.state.r2Created && stateRecord.state.workerDeployed) {
      const message = cliText(lang, "r2_recorded_missing", { bucketName, accountId });
      checks.push({ name: "r2-conflict", ok: false, detail: message });
      issues.push({
        code: "target_conflict",
        message,
        remediation: cliText(lang, "r2_recorded_missing_rem"),
      });
    } else {
      checks.push({ name: "r2-conflict", ok: true, detail: cliText(lang, "r2_available_ok", { bucketName }) });
    }
  } catch (error) {
    const kind = classifyCfError(error);
    const message = cliText(lang, "r2_inspect_failed", { bucketName, detail: errorDetail(error, lang) });
    checks.push({ name: "r2-conflict", ok: false, detail: message });
    issues.push({
      code: kind === "forbidden" ? "forbidden" : "r2_error",
      message,
      remediation: cliText(lang, "r2_inspect_rem"),
    });
  }
}

async function verifyDoResource({
  cf,
  accountId,
  workerName,
  verifiedOwnedWorker,
  remote,
  checks,
  issues,
  warnings,
  lang,
}) {
  try {
    const namespaces = await cf.listDurableObjectNamespaces(accountId);
    const matchedDo = namespaces.filter((ns) => ns?.script === workerName);
    remote.doNamespaces = matchedDo;
    if (matchedDo.length > 0) {
      if (!verifiedOwnedWorker) {
        const message = cliText(lang, "do_conflict", { workerName });
        checks.push({ name: "do-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "do_conflict_rem"),
        });
      } else if (matchedDo.some((ns) => ns.class === durableObjectClassName && ns.use_sqlite === false)) {
        const message = cliText(lang, "do_non_sqlite", { className: durableObjectClassName, workerName });
        checks.push({ name: "do-conflict", ok: false, detail: message });
        issues.push({
          code: "target_conflict",
          message,
          remediation: cliText(lang, "do_non_sqlite_rem"),
        });
      } else {
        checks.push({ name: "do-conflict", ok: true, detail: cliText(lang, "do_verified_ok", { className: durableObjectClassName, workerName }) });
      }
    } else {
      checks.push({ name: "do-conflict", ok: true, detail: cliText(lang, "do_available_ok", { workerName }) });
    }
  } catch (error) {
    const kind = classifyCfError(error);
    if (kind === "forbidden") {
      warnings.push(cliText(lang, "do_warn_forbidden"));
    } else {
      warnings.push(cliText(lang, "do_warn_failed", { detail: errorDetail(error, lang) }));
    }
  }
}

async function verifyTargetResources({
  cf,
  accountId,
  zoneId,
  hostname,
  workerName,
  bucketName,
  stateRecord,
  r2Buckets,
  checks,
  issues,
  warnings,
  lang = defaultLanguage,
}) {
  const remote = emptyRemoteState();
  const isOwnedState = stateRecord.status === "valid" &&
    stateRecord.state.accountId === accountId &&
    stateRecord.state.zoneId === zoneId &&
    stateRecord.state.hostname === hostname &&
    stateRecord.state.workerName === workerName &&
    stateRecord.state.bucketName === bucketName;

  const { verifiedOwnedWorker, workerInspectionOk } = await verifyWorkerResource({
    cf, accountId, zoneId, hostname, workerName, stateRecord, isOwnedState, remote, checks, issues, lang,
  });
  await verifyDnsResource({
    cf, accountId, zoneId, hostname, workerName, verifiedOwnedWorker, workerInspectionOk, remote, checks, issues, lang,
  });
  await verifyR2Resource({
    cf, accountId, bucketName, stateRecord, isOwnedState, r2Buckets, remote, checks, issues, lang,
  });
  await verifyDoResource({
    cf, accountId, workerName, verifiedOwnedWorker, remote, checks, issues, warnings, lang,
  });

  return remote;
}

async function inspectLocalPrerequisites({
  cwd,
  env,
  domainOption,
  cf,
  checks,
  issues,
  warnings,
  lang,
  nodeVersion,
  requiredNodeRange,
  recommendedNodeRange,
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
}) {
  const nodeCompat = checkNodeVersionCompatibility(nodeVersion, requiredNodeRange, {
    recommendedRange: recommendedNodeRange,
  });
  if (nodeCompat.ok) {
    checks.push({ name: "node-version", ok: true, detail: cliText(lang, "check_node_ok", nodeCompat) });
    if (nodeCompat.atMinimumWarning) {
      warnings.push(cliText(lang, "warn_node_minimum", nodeCompat));
    }
  } else {
    const message = cliText(lang, "check_node_incompatible", nodeCompat);
    checks.push({ name: "node-version", ok: false, detail: message });
    issues.push({
      code: "incompatible_node",
      message,
      remediation: cliText(lang, "check_node_rem", { required: nodeCompat.required }),
    });
  }

  let projectInputs = null;
  try {
    projectInputs = await loadValidatedProjectInputs(cwd);
    checks.push({ name: "project-config", ok: true, detail: cliText(lang, "check_config_ok") });
  } catch (error) {
    const message = errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]);
    checks.push({ name: "project-config", ok: false, detail: message });
    issues.push({
      code: "invalid_config",
      message,
      remediation: cliText(lang, "check_config_rem"),
    });
  }

  await inspectScaffoldDrift({
    cwd,
    standardScripts,
    standardAllowScripts,
    standardOverrides,
    gitignoreLines,
    warnings,
    lang,
  });

  let cfInfo = null;
  try {
    cfInfo = await cf.checkInstalled();
    checks.push({ name: "local-cf", ok: true, detail: cliText(lang, "check_cf_ok", { version: cfInfo.version, range: recommendedCfRange }) });
  } catch (error) {
    const message = error instanceof CfMissingError || error instanceof CfIncompatibleError
      ? formatCliError(error, lang, [], redactText)
      : errorDetail(error, lang);
    checks.push({ name: "local-cf", ok: false, detail: message });
    issues.push({
      code: error instanceof CfIncompatibleError ? "incompatible_cf" : "missing_cf",
      message,
      remediation: error instanceof CfIncompatibleError
        ? cliText(lang, "check_cf_incompatible_rem", { range: recommendedCfRange })
        : cliText(lang, "check_cf_rem", { range: recommendedCfRange }),
    });
  }

  const stateRecord = await readDeployState(cwd);
  if (stateRecord.status === "incomplete") {
    const reason = cliText(lang, stateRecord.reasonCode);
    checks.push({ name: "deploy-state", ok: false, detail: reason });
    issues.push({
      code: "incomplete_state",
      message: cliText(lang, "check_state_incomplete", { path: `${stateDirectoryName}/${stateFileName}`, reason }),
      remediation: cliText(lang, "check_state_incomplete_rem"),
    });
  } else if (stateRecord.status === "valid") {
    checks.push({
      name: "deploy-state",
      ok: true,
      detail: cliText(lang, "check_state_valid", {
        hostname: stateRecord.state.hostname,
        workerName: stateRecord.state.workerName,
        bucketName: stateRecord.state.bucketName,
        stage: stateRecord.state.stage,
      }),
    });
    const trusted = await readTrustedTarget(stateRecord.state.projectId, env);
    if (trusted && !trustedTargetMatchesState(trusted, stateRecord.state)) {
      const message = cliText(lang, "check_trusted_mismatch");
      checks.push({ name: "trusted-target", ok: false, detail: message });
      issues.push({
        code: "target_conflict",
        message,
        remediation: cliText(lang, "check_trusted_mismatch_rem"),
      });
    }
  } else {
    checks.push({ name: "deploy-state", ok: true, detail: cliText(lang, "check_state_missing") });
  }

  let requestedHostname = null;
  if (domainOption !== undefined) {
    try {
      requestedHostname = validateHostname(domainOption);
    } catch (error) {
      const message = formatCliError(error, lang, [], redactText);
      checks.push({ name: "domain-format", ok: false, detail: message });
      issues.push({
        code: "invalid_domain",
        message,
        remediation: cliText(lang, "check_domain_rem"),
      });
    }
  }

  if (stateRecord.status === "valid" && requestedHostname && requestedHostname !== stateRecord.state.hostname) {
    const message = cliText(lang, "check_domain_mismatch", {
      recorded: stateRecord.state.hostname,
      requested: requestedHostname,
    });
    checks.push({ name: "domain-match", ok: false, detail: message });
    issues.push({
      code: "target_conflict",
      message,
      remediation: cliText(lang, "check_domain_mismatch_rem", {
        recorded: stateRecord.state.hostname,
        requested: requestedHostname,
      }),
    });
  }

  let envPublishToken = null;
  try {
    envPublishToken = validateEnvPublishToken(env);
  } catch (error) {
    const message = formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText);
    checks.push({ name: "publish-token-env", ok: false, detail: message });
    issues.push({
      code: "invalid_publish_token",
      message,
      remediation: cliText(lang, "check_publish_token_rem"),
    });
  }

  return { projectInputs, cfInfo, stateRecord, requestedHostname, envPublishToken };
}

async function resolveAuthentication({ cf, env, interactive, allowLogin, prompter, stdout, checks, issues, lang }) {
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
    writeLine(stdout, cliText(lang, "auth_required"));
    const proceedLogin = await prompter.confirm(cliText(lang, "auth_login_prompt"));
    if (!proceedLogin) {
      issues.push({
        code: "login_cancelled",
        message: cliText(lang, "auth_login_cancelled"),
        remediation: cliText(lang, "auth_login_cancelled_rem"),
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
          message: cliText(lang, "auth_login_failed", { detail: errorDetail(error, lang) }),
          remediation: cliText(lang, "auth_login_failed_rem"),
        });
      } finally {
        prompter.resume();
      }
    }
  }

  const authenticated = Boolean(whoami?.authenticated && whoami?.tokenValid !== false);
  if (!authenticated) {
    const reason = whoami?.tokenValid === false
      ? cliText(lang, "auth_expired")
      : cliText(lang, "auth_missing");
    checks.push({ name: "auth", ok: false, detail: reason });
    if (!issues.some((issue) => issue.code === "login_cancelled" || issue.code === "login_failed")) {
      issues.push({
        code: "unauthenticated",
        message: reason,
        remediation: cliText(lang, "auth_missing_rem"),
      });
    }
    return { authenticated: false, whoami, hasApiTokenEnv };
  }

  const authSource = hasApiTokenEnv ? cliText(lang, "auth_source_token") : cliText(lang, "auth_source_oauth");
  checks.push({ name: "auth", ok: true, detail: cliText(lang, "auth_ok", { source: authSource }) });
  return { authenticated: true, whoami, hasApiTokenEnv };
}

async function resolveAccount({
  cf,
  env,
  whoami,
  hasApiTokenEnv,
  stateRecord,
  interactive,
  allowLogin,
  prompter,
  checks,
  issues,
  warnings,
  lang,
}) {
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
    const separator = lang === "ja" ? "、" : " and ";
    const message = cliText(lang, "account_non_interactive_missing", { vars: missingVars.join(separator) });
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: "missing_non_interactive_auth",
      message,
      remediation: cliText(lang, "account_non_interactive_missing_rem"),
    });
    return null;
  }

  if (stateRecord.status === "valid" && envAccountId && envAccountId !== stateRecord.state.accountId) {
    const message = cliText(lang, "account_mismatch", {
      recorded: stateRecord.state.accountId,
      requested: envAccountId,
    });
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: "account_mismatch",
      message,
      remediation: cliText(lang, "account_mismatch_rem", { recorded: stateRecord.state.accountId }),
    });
  }

  const targetAccountId = envAccountId ?? stateRecord.state?.accountId ?? null;
  if (targetAccountId) {
    const matched = accounts.find((entry) => entry.id === targetAccountId);
    if (matched) {
      const selected = { id: matched.id, name: matched.name ?? matched.id };
      checks.push({ name: "account", ok: true, detail: cliText(lang, "account_ok", selected) });
      return selected;
    }
    if (accounts.length > 0) {
      const message = cliText(lang, "account_not_found", { id: targetAccountId });
      checks.push({ name: "account", ok: false, detail: message });
      issues.push({
        code: "account_not_found",
        message,
        remediation: cliText(lang, "account_not_found_rem"),
      });
      return null;
    }
    const selected = { id: targetAccountId, name: stateRecord.state?.accountName ?? targetAccountId };
    if (accountListError && classifyCfError(accountListError) === "forbidden") {
      checks.push({ name: "account", ok: true, detail: cliText(lang, "account_ok_no_list", { id: selected.id }) });
      warnings.push(cliText(lang, "account_warn_no_list"));
    } else {
      checks.push({ name: "account", ok: true, detail: cliText(lang, "account_ok_id", { id: selected.id }) });
    }
    return selected;
  }

  if (accounts.length === 1) {
    const selected = { id: accounts[0].id, name: accounts[0].name ?? accounts[0].id };
    checks.push({ name: "account", ok: true, detail: cliText(lang, "account_ok", selected) });
    return selected;
  }

  if (accounts.length > 1) {
    if (interactive && allowLogin) {
      const chosen = await prompter.choose(
        cliText(lang, "account_choose"),
        accounts,
        (acc) => `${acc.name ?? acc.id} (${acc.id})`
      );
      const selected = { id: chosen.id, name: chosen.name ?? chosen.id };
      checks.push({ name: "account", ok: true, detail: cliText(lang, "account_ok", selected) });
      return selected;
    }
    const message = cliText(lang, "account_ambiguous", { count: accounts.length });
    checks.push({ name: "account", ok: false, detail: message });
    issues.push({
      code: "ambiguous_account",
      message,
      remediation: cliText(lang, "account_ambiguous_rem"),
    });
    return null;
  }

  const message = accountListError
    ? cliText(lang, "account_list_failed", { detail: errorDetail(accountListError, lang) })
    : cliText(lang, "account_none");
  checks.push({ name: "account", ok: false, detail: message });
  issues.push({
    code: accountListError && classifyCfError(accountListError) === "forbidden" ? "forbidden" : "no_accounts",
    message,
    remediation: cliText(lang, "account_none_rem"),
  });
  return null;
}

async function resolveZonesAndR2({ cf, accountId, checks, issues, lang }) {
  let zones = [];
  let activeZones = [];
  try {
    zones = await cf.listZones(accountId);
    activeZones = zones.filter((zone) => !zone.status || zone.status === "active");
    checks.push({ name: "zones", ok: true, detail: cliText(lang, "zones_ok", { count: activeZones.length }) });
  } catch (error) {
    const kind = classifyCfError(error);
    const message = kind === "forbidden"
      ? cliText(lang, "zones_forbidden")
      : cliText(lang, "zones_failed", { detail: errorDetail(error, lang) });
    checks.push({ name: "zones", ok: false, detail: message });
    issues.push({
      code: kind === "forbidden" ? "forbidden" : "zones_error",
      message,
      remediation: cliText(lang, "zones_rem"),
    });
  }

  let r2Buckets = null;
  try {
    r2Buckets = await cf.listR2Buckets(accountId);
    checks.push({ name: "r2", ok: true, detail: cliText(lang, "r2_ok", { count: r2Buckets.length }) });
  } catch (error) {
    const kind = classifyCfError(error);
    if (kind === "r2_not_enabled") {
      const message = cliText(lang, "r2_not_enabled");
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "r2_not_enabled",
        message,
        remediation: cliText(lang, "r2_not_enabled_rem"),
      });
    } else if (kind === "forbidden") {
      const message = cliText(lang, "r2_forbidden");
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "forbidden",
        message,
        remediation: cliText(lang, "r2_forbidden_rem"),
      });
    } else {
      const message = cliText(lang, "r2_failed", { detail: errorDetail(error, lang) });
      checks.push({ name: "r2", ok: false, detail: message });
      issues.push({
        code: "r2_error",
        message,
        remediation: cliText(lang, "r2_failed_rem"),
      });
    }
  }

  return { zones, activeZones, r2Buckets };
}

async function resolveHostnameAndZone({
  requestedHostname,
  stateRecord,
  selectedAccount,
  zones,
  activeZones,
  projectInputs,
  interactive,
  allowLogin,
  prompter,
  checks,
  issues,
  warnings,
  unverified,
  lang,
}) {
  let hostname = requestedHostname ?? stateRecord.state?.hostname ?? null;
  let matchedZone = null;

  if (!hostname && interactive && allowLogin && activeZones.length > 0 && stateRecord.status !== "incomplete") {
    const chosenZone = activeZones.length === 1
      ? activeZones[0]
      : await prompter.choose(cliText(lang, "zones_choose"), activeZones, (zone) => `${zone.name} (${zone.id})`);
    const input = (await prompter.question(cliText(lang, "zones_prompt_subdomain", { zone: chosenZone.name }))).trim().toLowerCase();
    if (!input) {
      issues.push({
        code: "missing_domain",
        message: cliText(lang, "domain_required"),
        remediation: cliText(lang, "domain_required_rem"),
      });
    } else {
      const candidate = input.includes(".") ? input : `${input}.${chosenZone.name.toLowerCase()}`;
      try {
        hostname = validateHostname(candidate);
      } catch (error) {
        issues.push({
          code: "invalid_domain",
          message: formatCliError(error, lang, [], redactText),
          remediation: cliText(lang, "domain_invalid_zone_rem", { zone: chosenZone.name }),
        });
      }
    }
  }

  if (hostname) {
    matchedZone = findMatchingZone(hostname, activeZones);
    if (!matchedZone) {
      const inactiveMatch = findMatchingZone(hostname, zones);
      const message = inactiveMatch
        ? cliText(lang, "zone_inactive", { zone: inactiveMatch.name, status: inactiveMatch.status })
        : cliText(lang, "zone_out_of_scope", { hostname, accountId: selectedAccount.id });
      checks.push({ name: "zone-match", ok: false, detail: message });
      issues.push({
        code: "zone_out_of_scope",
        message,
        remediation: cliText(lang, "zone_out_of_scope_rem"),
      });
    } else if (stateRecord.status === "valid" && stateRecord.state.zoneId !== matchedZone.id) {
      const message = cliText(lang, "zone_mismatch", {
        recorded: stateRecord.state.zoneId,
        hostname,
        resolved: matchedZone.id,
      });
      checks.push({ name: "zone-match", ok: false, detail: message });
      issues.push({
        code: "target_conflict",
        message,
        remediation: cliText(lang, "zone_mismatch_rem"),
      });
    } else {
      checks.push({ name: "zone-match", ok: true, detail: cliText(lang, "zone_match_ok", { hostname, zone: matchedZone.name, id: matchedZone.id }) });
    }
    if (projectInputs?.theme?.siteUrl && projectInputs.theme.siteUrl !== `https://${hostname}`) {
      warnings.push(cliText(lang, "warn_site_url_mismatch", { siteUrl: projectInputs.theme.siteUrl, hostname }));
    }
  } else if (allowLogin) {
    const message = cliText(lang, "domain_required_noninteractive");
    checks.push({ name: "domain", ok: false, detail: message });
    issues.push({
      code: "missing_domain",
      message,
      remediation: cliText(lang, "domain_required_noninteractive_rem"),
    });
  } else {
    unverified.unshift(cliText(lang, "doctor_unverified_domain"));
  }

  return { hostname, matchedZone };
}

async function inspectLocalPublishToken({ stateRecord, env, envPublishToken, checks, warnings, lang }) {
  if (stateRecord.status !== "valid") return null;
  const localPublishToken = await readLocalPublishSecret(stateRecord.state, env);
  if (stateRecord.state.secretRegistered) {
    if (envPublishToken || localPublishToken) {
      checks.push({
        name: "publish-token",
        ok: true,
        detail: envPublishToken
          ? cliText(lang, "publish_token_env_ok")
          : cliText(lang, "publish_token_store_ok"),
      });
    } else {
      checks.push({
        name: "publish-token",
        ok: false,
        detail: cliText(lang, "publish_token_missing_check"),
      });
      warnings.push(cliText(lang, "publish_token_missing_warn"));
    }
  }
  return localPublishToken;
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
  lang = defaultLanguage,
  fetchImpl = globalThis.fetch,
  nodeVersion = process.versions.node,
  requiredNodeRange,
  recommendedNodeRange = defaultRecommendedNodeRange,
  targetSchemaVersion = currentDoSchemaVersion,
  version,
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
  includeDriftWarnings = false,
}) {
  const resolvedNodeRange = requiredNodeRange ?? await readRequiredNodeRange();
  const checks = [];
  const issues = [];
  const warnings = [];
  const unverified = [
    cliText(lang, "doctor_unverified_write"),
    cliText(lang, "doctor_unverified_quota"),
    cliText(lang, "doctor_unverified_tls"),
  ];

  const prereq = await inspectLocalPrerequisites({
    cwd,
    env,
    domainOption,
    cf,
    checks,
    issues,
    warnings,
    lang,
    nodeVersion,
    requiredNodeRange: resolvedNodeRange,
    recommendedNodeRange,
    standardScripts,
    standardAllowScripts,
    standardOverrides,
    gitignoreLines,
  });
  const base = { checks, issues, warnings, unverified, ...prereq };
  if (!prereq.cfInfo) {
    return failedPreflight(base);
  }

  const { authenticated, whoami, hasApiTokenEnv } = await resolveAuthentication({
    cf, env, interactive, allowLogin, prompter, stdout, checks, issues, lang,
  });
  if (!authenticated) {
    return failedPreflight(base, { auth: whoami });
  }

  const selectedAccount = await resolveAccount({
    cf, env, whoami, hasApiTokenEnv, stateRecord: prereq.stateRecord, interactive, allowLogin, prompter, checks, issues, warnings, lang,
  });
  if (!selectedAccount) {
    return failedPreflight(base, { auth: whoami });
  }

  const { zones, activeZones, r2Buckets } = await resolveZonesAndR2({
    cf, accountId: selectedAccount.id, checks, issues, lang,
  });

  const { hostname, matchedZone } = await resolveHostnameAndZone({
    requestedHostname: prereq.requestedHostname,
    stateRecord: prereq.stateRecord,
    selectedAccount,
    zones,
    activeZones,
    projectInputs: prereq.projectInputs,
    interactive,
    allowLogin,
    prompter,
    checks,
    issues,
    warnings,
    unverified,
    lang,
  });

  let workerName = null;
  let bucketName = null;
  let remote = emptyRemoteState();

  if (hostname && matchedZone && prereq.stateRecord.status !== "incomplete") {
    const derived = deriveResourceNames(hostname);
    workerName = prereq.stateRecord.status === "valid" ? prereq.stateRecord.state.workerName : derived.workerName;
    bucketName = prereq.stateRecord.status === "valid" ? prereq.stateRecord.state.bucketName : derived.bucketName;
    remote = await verifyTargetResources({
      cf,
      accountId: selectedAccount.id,
      zoneId: matchedZone.id,
      hostname,
      workerName,
      bucketName,
      stateRecord: prereq.stateRecord,
      r2Buckets,
      checks,
      issues,
      warnings,
      lang,
    });
  }

  const localPublishToken = await inspectLocalPublishToken({
    stateRecord: prereq.stateRecord,
    env,
    envPublishToken: prereq.envPublishToken,
    checks,
    warnings,
    lang,
  });

  let remotePublishStatus = null;
  const hasTrustedConflict = issues.some((issue) => issue.code === "target_conflict");
  if (
    prereq.stateRecord.status === "valid" &&
    !hasTrustedConflict &&
    hostname &&
    remote.worker &&
    remote.customDomain
  ) {
    const tokenForStatus = prereq.envPublishToken ?? localPublishToken;
    if (tokenForStatus && (!env.CLOUDFLARE_API_TOKEN || tokenForStatus !== env.CLOUDFLARE_API_TOKEN)) {
      remotePublishStatus = await fetchRemotePublishStatus({
        hostname,
        token: tokenForStatus,
        apiToken: env.CLOUDFLARE_API_TOKEN,
        lang,
        fetchImpl,
      });
      if (remotePublishStatus.ok) {
        const st = remotePublishStatus.status;
        if (st.doSchemaVersion > targetSchemaVersion) {
          const message = cliText(lang, "schema_downgrade_blocked", {
            remote: st.doSchemaVersion,
            target: targetSchemaVersion,
          });
          checks.push({ name: "remote-status", ok: false, detail: message });
          issues.push({
            code: "schema_downgrade",
            message,
            remediation: cliText(lang, "schema_downgrade_blocked_rem", { remote: st.doSchemaVersion }),
          });
        } else {
          const detail = st.legacyStatus
            ? cliText(lang, "remote_status_legacy_ok", { doSchemaVersion: st.doSchemaVersion })
            : cliText(lang, "remote_status_ok", {
                version: st.rssspoolVersion ?? "unknown",
                compatibilityDate: st.compatibilityDate ?? "unknown",
                doSchemaVersion: st.doSchemaVersion,
                targetSchemaVersion: st.targetSchemaVersion,
                r2Format: st.r2Format,
              });
          checks.push({ name: "remote-status", ok: true, detail });
          if (!st.schemaCompatible) {
            warnings.push(cliText(lang, "remote_status_cloud_incompatible", {
              remote: st.doSchemaVersion,
              cloudTarget: st.targetSchemaVersion,
              target: targetSchemaVersion,
            }));
          }
          if (includeDriftWarnings) {
            if (version) {
              if (st.legacyStatus) {
                warnings.push(cliText(lang, "warn_cloud_version_legacy", { local: version }));
              } else if (st.rssspoolVersion) {
                const versionCmp = compareSemver(version, st.rssspoolVersion);
                if (versionCmp !== null && versionCmp > 0) {
                  warnings.push(cliText(lang, "warn_cloud_version_older", {
                    remote: st.rssspoolVersion,
                    local: version,
                  }));
                } else if (versionCmp !== null && versionCmp < 0) {
                  warnings.push(cliText(lang, "warn_cloud_version_newer", {
                    remote: st.rssspoolVersion,
                    local: version,
                  }));
                }
              }
            }
            if (!st.legacyStatus && st.compatibilityDate && st.compatibilityDate !== workerCompatibilityDate) {
              warnings.push(cliText(lang, "warn_cloud_compat_date_diff", {
                remote: st.compatibilityDate,
                local: workerCompatibilityDate,
              }));
            }
            if (st.doSchemaVersion < targetSchemaVersion) {
              warnings.push(cliText(lang, "warn_cloud_schema_upgrade_pending", {
                remote: st.doSchemaVersion,
                target: targetSchemaVersion,
              }));
            }
          }
        }
      } else {
        warnings.push(cliText(lang, "remote_status_unverified", {
          detail: formatRemoteStatusFailure(remotePublishStatus, lang),
        }));
      }
    } else {
      remotePublishStatus = { ok: false, reason: "missing_token" };
    }
  }

  return {
    ok: issues.length === 0,
    checks,
    issues,
    warnings,
    unverified,
    projectInputs: prereq.projectInputs,
    cfInfo: prereq.cfInfo,
    stateRecord: prereq.stateRecord,
    auth: whoami,
    account: selectedAccount,
    zone: matchedZone,
    hostname,
    workerName,
    bucketName,
    remote,
    remotePublishStatus,
    envPublishToken: prereq.envPublishToken,
    localPublishToken,
  };
}

async function reverifyBeforeWrite({ cf, report, lang = defaultLanguage }) {
  const recheckChecks = [];
  const recheckIssues = [];
  const recheckWarnings = [];
  const r2Buckets = await cf.listR2Buckets(report.account.id);
  const liveRemote = await verifyTargetResources({
    cf,
    accountId: report.account.id,
    zoneId: report.zone.id,
    hostname: report.hostname,
    workerName: report.workerName,
    bucketName: report.bucketName,
    stateRecord: report.stateRecord,
    r2Buckets,
    checks: recheckChecks,
    issues: recheckIssues,
    warnings: recheckWarnings,
    lang,
  });

  if (recheckIssues.length > 0) {
    return { ok: false, issues: recheckIssues, remote: liveRemote };
  }

  const approvedHadBucket = Boolean(report.remote.bucket);
  const liveHasBucket = Boolean(liveRemote.bucket);
  if (approvedHadBucket !== liveHasBucket) {
    return {
      ok: false,
      issues: [{
        code: "state_drift",
        message: cliText(lang, "state_drift_r2", { bucketName: report.bucketName }),
        remediation: cliText(lang, "state_drift_rem"),
      }],
      remote: liveRemote,
    };
  }

  const approvedHadWorker = Boolean(report.remote.worker);
  const liveHasWorker = Boolean(liveRemote.worker);
  if (
    approvedHadWorker !== liveHasWorker ||
    (approvedHadWorker && report.remote.worker.id !== liveRemote.worker.id)
  ) {
    return {
      ok: false,
      issues: [{
        code: "state_drift",
        message: cliText(lang, "state_drift_worker", { workerName: report.workerName }),
        remediation: cliText(lang, "state_drift_rem"),
      }],
      remote: liveRemote,
    };
  }

  return { ok: true, issues: [], remote: liveRemote };
}

function printPreflightReport(report, stdout, stderr, lang = defaultLanguage) {
  writeLine(stdout, cliText(lang, "doctor_heading"));
  writeLine(stdout, "");
  writeLine(stdout, cliText(lang, "doctor_verified"));
  for (const check of report.checks) {
    const marker = check.ok ? "OK  " : "FAIL";
    writeLine(stdout, `  [${marker}] ${check.detail}`);
  }
  if (report.warnings.length > 0) {
    writeLine(stdout, "");
    writeLine(stdout, cliText(lang, "doctor_warnings"));
    for (const warning of report.warnings) {
      writeLine(stdout, `  - ${warning}`);
    }
  }
  writeLine(stdout, "");
  writeLine(stdout, cliText(lang, "doctor_unverified"));
  for (const item of report.unverified) {
    writeLine(stdout, `  - ${item}`);
  }
  if (report.issues.length > 0) {
    writeLine(stderr, "");
    writeLine(stderr, cliText(lang, "doctor_action_required"));
    for (const issue of report.issues) {
      writeLine(stderr, `  - ${issue.message}`);
      writeLine(stderr, `    ${cliText(lang, "doctor_next_step", { remediation: issue.remediation })}`);
    }
  }
}

export async function runDoctor({
  cwd = process.cwd(),
  env = process.env,
  domain,
  lang = defaultLanguage,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cfRunner,
  fetchImpl = globalThis.fetch,
  registryFetchImpl,
  updateCheckTimeoutMs = defaultUpdateCheckTimeoutMs,
  registryUrl = defaultRegistryLatestUrl,
  noUpdateCheck = false,
  version,
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
  nodeVersion = process.versions.node,
  requiredNodeRange,
  recommendedNodeRange = defaultRecommendedNodeRange,
  targetSchemaVersion = currentDoSchemaVersion,
} = {}) {
  const meta = version === undefined || requiredNodeRange === undefined ? await readLocalPackageMeta() : null;
  const resolvedVersion = version ?? meta?.version ?? null;
  const resolvedNodeRange = requiredNodeRange ?? meta?.nodeRange ?? ">=24";
  const resolvedRegistryFetch = registryFetchImpl !== undefined
    ? registryFetchImpl
    : fetchImpl === globalThis.fetch && !cfRunner
      ? globalThis.fetch
      : null;

  const cf = createCfClient({ cwd, env, runner: cfRunner });
  const updateCheckPromise = resolvedRegistryFetch
    ? checkLatestRssSpoolVersion({
        currentVersion: resolvedVersion,
        env,
        disabled: Boolean(noUpdateCheck),
        fetchImpl: resolvedRegistryFetch,
        timeoutMs: updateCheckTimeoutMs,
        registryUrl,
      })
    : Promise.resolve({ status: "skipped", reason: "disabled_fetch" });

  const [report, updateResult] = await Promise.all([
    inspectPreflight({
      cwd,
      env,
      domainOption: domain,
      cf,
      interactive: false,
      allowLogin: false,
      prompter: null,
      stdout,
      lang,
      fetchImpl,
      nodeVersion,
      requiredNodeRange: resolvedNodeRange,
      recommendedNodeRange,
      targetSchemaVersion,
      version: resolvedVersion,
      standardScripts,
      standardAllowScripts,
      standardOverrides,
      gitignoreLines,
      includeDriftWarnings: true,
    }),
    updateCheckPromise,
  ]);

  if (updateResult.status === "update_available") {
    const key = updateResult.updateType === "major" ? "warn_update_available_major" : "warn_update_available";
    report.warnings.push(cliText(lang, key, {
      current: resolvedVersion,
      latest: updateResult.latest,
    }));
  } else if (updateResult.status === "unavailable") {
    report.unverified.push(cliText(lang, "doctor_unverified_update_check"));
  }

  printPreflightReport(report, stdout, stderr, lang);
  return report.ok ? 0 : 1;
}

function defaultSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function waitForBuildPropagation({
  hostname,
  token,
  apiToken,
  expectedBuildId,
  lang = defaultLanguage,
  fetchImpl = globalThis.fetch,
  timeoutMs = defaultReadinessTimeoutMs,
  intervalMs = defaultReadinessIntervalMs,
  sleepImpl = defaultSleep,
  nowImpl = Date.now,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const normalizedHost = validateHostname(hostname);
  if (!isNonEmptyString(token)) {
    writeLine(stderr, cliText(lang, "ready_missing_token"));
    return { ok: false, code: 1, reason: "missing_token" };
  }
  if (apiToken && token === apiToken) {
    writeLine(stderr, cliText(lang, "ready_token_confusion"));
    return { ok: false, code: 1, reason: "token_confusion" };
  }
  if (!isNonEmptyString(expectedBuildId)) {
    writeLine(stderr, cliText(lang, "ready_missing_build_id"));
    return { ok: false, code: 1, reason: "missing_build_id" };
  }

  const endpoint = `https://${normalizedHost}/publish`;
  const deadline = nowImpl() + Math.max(0, timeoutMs);
  let lastReason = "propagation_timeout";
  let lastDetail = cliText(lang, "ready_timeout_default");
  let notifiedWaiting = false;

  while (true) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "GET",
        signal: AbortSignal.timeout(Math.max(1, deadline - nowImpl())),
        headers: { authorization: `Bearer ${token}` },
        redirect: "manual",
      });
    } catch (error) {
      const safeError = networkErrorDetail(error, lang);
      lastReason = "network_error";
      lastDetail = cliText(lang, "ready_network_error", { endpoint, detail: safeError });
      const remaining = deadline - nowImpl();
      if (remaining <= 0) {
        writeLine(stderr, lastDetail);
        writeLine(stderr, cliText(lang, "ready_network_rem", { hostname: normalizedHost }));
        return { ok: false, code: 1, reason: "network_error" };
      }
      if (!notifiedWaiting) {
        writeLine(stdout, cliText(lang, "ready_waiting_tls", { hostname: normalizedHost }));
        notifiedWaiting = true;
      }
      await sleepImpl(Math.min(intervalMs, remaining));
      continue;
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel?.().catch(() => {});
      writeLine(stderr, cliText(lang, "ready_redirect", { endpoint, status: response.status || "3xx" }));
      writeLine(stderr, cliText(lang, "ready_redirect_rem"));
      return { ok: false, code: 1, reason: "redirect_refused" };
    }

    if (response.status === 403) {
      await response.body?.cancel?.().catch(() => {});
      writeLine(stderr, cliText(lang, "ready_forbidden"));
      writeLine(stderr, cliText(lang, "ready_forbidden_rem", { hostname: normalizedHost }));
      return { ok: false, code: 1, reason: "auth_rejected" };
    }

    if (response.status === 200) {
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      const workerReady = payload?.workerBuildId === expectedBuildId;
      const publisherReady = payload?.publisherBuildId === expectedBuildId;
      if (workerReady && publisherReady && payload?.schemaCompatible === false) {
        const remoteVer = Number.isSafeInteger(payload?.doSchemaVersion) ? payload.doSchemaVersion : "unknown";
        const targetVer = Number.isSafeInteger(payload?.targetSchemaVersion) ? payload.targetSchemaVersion : currentDoSchemaVersion;
        writeLine(stderr, cliText(lang, "ready_schema_incompatible", { remote: remoteVer, target: targetVer }));
        writeLine(stderr, cliText(lang, "ready_schema_incompatible_rem", { remote: remoteVer }));
        return { ok: false, code: 1, reason: "schema_incompatible" };
      }
      if (workerReady && publisherReady && nowImpl() <= deadline) {
        return { ok: true, code: 0 };
      }
      lastReason = "stale_build";
      if (!workerReady && !publisherReady) {
        lastDetail = cliText(lang, "ready_stale_both");
      } else if (!workerReady) {
        lastDetail = cliText(lang, "ready_stale_worker");
      } else {
        lastDetail = cliText(lang, "ready_stale_publisher");
      }
    } else if (response.status === 401 || response.status === 503) {
      await response.body?.cancel?.().catch(() => {});
      lastReason = "auth_propagating";
      lastDetail = cliText(lang, "ready_auth_propagating", { endpoint, status: response.status });
    } else if (response.status === 404) {
      await response.body?.cancel?.().catch(() => {});
      lastReason = "old_worker";
      lastDetail = cliText(lang, "ready_old_worker");
    } else {
      await response.body?.cancel?.().catch(() => {});
      lastReason = "transient_http";
      lastDetail = cliText(lang, "ready_transient_http", { status: response.status });
    }

    const remaining = deadline - nowImpl();
    if (remaining <= 0) {
      writeLine(stderr, cliText(lang, "ready_timeout", { detail: lastDetail }));
      writeLine(stderr, cliText(lang, "ready_not_triggered"));
      writeLine(stderr, cliText(lang, "ready_timeout_rem"));
      return { ok: false, code: 1, reason: lastReason };
    }

    if (!notifiedWaiting) {
      writeLine(stdout, cliText(lang, "ready_waiting_build", { hostname: normalizedHost }));
      notifiedWaiting = true;
    }
    await sleepImpl(Math.min(intervalMs, remaining));
  }
}

export async function executePublishRequest({
  hostname,
  token,
  apiToken,
  expectedBuildId = null,
  lang = defaultLanguage,
  fetchImpl = globalThis.fetch,
  timeoutMs = defaultPublishTimeoutMs,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const normalizedHost = validateHostname(hostname);
  if (!isNonEmptyString(token)) {
    writeLine(stderr, cliText(lang, "publish_missing_token"));
    writeLine(stderr, cliText(lang, "publish_missing_token_rem"));
    return { ok: false, code: 1, reason: "missing_token" };
  }
  if (apiToken && token === apiToken) {
    writeLine(stderr, cliText(lang, "publish_token_confusion"));
    writeLine(stderr, cliText(lang, "publish_token_confusion_rem"));
    return { ok: false, code: 1, reason: "token_confusion" };
  }

  const endpoint = `https://${normalizedHost}/publish`;
  const headers = { authorization: `Bearer ${token}` };
  if (isNonEmptyString(expectedBuildId)) {
    headers["x-rssspool-build-id"] = expectedBuildId;
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      redirect: "manual",
    });
  } catch (error) {
    const safeError = networkErrorDetail(error, lang);
    writeLine(stderr, cliText(lang, "publish_network_error", { endpoint, detail: safeError }));
    writeLine(stderr, cliText(lang, "publish_network_unknown"));
    writeLine(stderr, cliText(lang, "publish_network_rem", { hostname: normalizedHost }));
    return { ok: false, code: 1, reason: "network_error" };
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel?.().catch(() => {});
    writeLine(stderr, cliText(lang, "publish_redirect", { endpoint, status: response.status || "3xx" }));
    writeLine(stderr, cliText(lang, "publish_redirect_rem"));
    return { ok: false, code: 1, reason: "redirect_refused" };
  }

  let bodyText = "";
  try {
    bodyText = redactText(await response.text(), [token, apiToken]);
  } catch {
    bodyText = "";
  }

  if (response.status === 412) {
    writeLine(stderr, cliText(lang, "publish_build_mismatch_412"));
    writeLine(stderr, cliText(lang, "publish_build_mismatch_rem"));
    return { ok: false, code: 1, status: 412, reason: "build_mismatch" };
  }

  if (response.status === 200 || response.status === 202) {
    if (isNonEmptyString(expectedBuildId)) {
      const echoedBuildId = response.headers?.get?.("x-rssspool-build-id");
      if (echoedBuildId !== expectedBuildId) {
        writeLine(stderr, cliText(lang, "publish_build_mismatch_header"));
        writeLine(stderr, cliText(lang, "publish_build_mismatch_rem"));
        return { ok: false, code: 1, status: response.status, reason: "build_mismatch" };
      }
    }
  }

  if (response.status === 200) {
    writeLine(stdout, cliText(lang, "publish_complete", { hostname: normalizedHost }));
    return { ok: true, code: 0, status: 200 };
  }

  if (response.status === 202) {
    const idMatch = bodyText.match(/(?:照合用 ID|correlation id|version)\s*[:：]\s*([0-9a-f-]{8,})/i)
      ?? bodyText.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
    const correlationId = idMatch ? idMatch[1] : null;
    writeLine(stdout, cliText(lang, "publish_accepted"));
    if (correlationId) {
      writeLine(stdout, cliText(lang, "publish_correlation_id", { id: correlationId }));
    }
    writeLine(stdout, cliText(lang, "publish_check_logs", { hostname: normalizedHost }));
    return { ok: true, code: 0, status: 202, correlationId };
  }

  if (response.status === 409) {
    writeLine(stderr, cliText(lang, "publish_conflict_409"));
    writeLine(stderr, cliText(lang, "publish_conflict_409_rem", { hostname: normalizedHost }));
    return { ok: false, code: 1, status: 409, reason: "conflict" };
  }

  if (response.status === 401 || response.status === 403 || response.status === 503) {
    writeLine(stderr, cliText(lang, "publish_auth_failed", { status: response.status }));
    writeLine(stderr, cliText(lang, "publish_auth_failed_rem"));
    return { ok: false, code: 1, status: response.status, reason: "auth_rejected" };
  }

  if (response.status === 422) {
    writeLine(stderr, cliText(lang, "publish_invalid_settings"));
    writeLine(stderr, cliText(lang, "publish_invalid_settings_rem"));
    return { ok: false, code: 1, status: 422, reason: "invalid_settings" };
  }

  if (response.status === 426) {
    writeLine(stderr, cliText(lang, "publish_schema_incompatible"));
    writeLine(stderr, cliText(lang, "publish_schema_incompatible_rem"));
    return { ok: false, code: 1, status: 426, reason: "schema_incompatible" };
  }

  writeLine(stderr, cliText(lang, "publish_http_error", { status: response.status }));
  writeLine(stderr, cliText(lang, "publish_http_error_rem"));
  return { ok: false, code: 1, status: response.status, reason: "http_error" };
}

function formatDeployPlan({
  account,
  zone,
  hostname,
  workerName,
  bucketName,
  r2Action,
  workerAction,
  secretAction,
  isExistingWorker,
  remotePublishStatus,
  version,
  targetSchemaVersion,
  lang,
}) {
  const lines = [
    cliText(lang, "deploy_plan_heading"),
    cliText(lang, "deploy_plan_account", { name: account.name, id: account.id }),
    cliText(lang, "deploy_plan_domain", { hostname, zone: zone.name }),
    cliText(lang, "deploy_plan_r2", { bucketName, action: r2Action }),
    cliText(lang, "deploy_plan_worker", { workerName, action: workerAction }),
    cliText(lang, "deploy_plan_do", { className: durableObjectClassName, instanceName: durableObjectInstanceName }),
    cliText(lang, "deploy_plan_cron", { schedule: workerCronSchedule }),
    cliText(lang, "deploy_plan_secret", { action: secretAction }),
  ];
  if (isExistingWorker) {
    const cloudSummary = remotePublishStatus?.ok
      ? remotePublishStatus.status.legacyStatus
        ? cliText(lang, "deploy_plan_cloud_legacy")
        : cliText(lang, "deploy_plan_cloud_detail", {
            version: remotePublishStatus.status.rssspoolVersion ?? "unknown",
            compatibilityDate: remotePublishStatus.status.compatibilityDate ?? "unknown",
            doSchemaVersion: remotePublishStatus.status.doSchemaVersion,
          })
      : cliText(lang, "deploy_plan_cloud_unverified", {
          detail: formatRemoteStatusFailure(remotePublishStatus, lang),
        });
    lines.push(
      cliText(lang, "deploy_plan_cloud_current", { summary: cloudSummary }),
      cliText(lang, "deploy_plan_cloud_target", {
        version,
        compatibilityDate: workerCompatibilityDate,
        targetSchemaVersion,
      })
    );
  }
  lines.push(
    "",
    cliText(lang, "deploy_cost_heading"),
    cliText(lang, "deploy_cost_body"),
    cliText(lang, "deploy_cost_refs", { urls: pricingUrls.join(" , ") })
  );
  return lines.join("\n");
}

async function createTempSecretsFile(cwd, publishToken) {
  const dir = await mkdtemp(join(cwd, ".rssspool-secrets-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    await chmod(dir, 0o700).catch(() => {});
    const filePath = join(dir, "secrets.json");
    await writeFile(filePath, `${JSON.stringify({ PUBLISH_TOKEN: publishToken })}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(filePath, 0o600).catch(() => {});
    return { filePath, cleanup };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}

async function runDeployDryRun({
  cwd,
  env,
  domain,
  version,
  lang,
  cf,
  stdout,
  stderr,
  nodeVersion = process.versions.node,
  requiredNodeRange,
}) {
  const resolvedNodeRange = requiredNodeRange ?? await readRequiredNodeRange();
  const nodeCompat = checkNodeVersionCompatibility(nodeVersion, resolvedNodeRange);
  if (!nodeCompat.ok) {
    writeLine(stderr, cliText(lang, "check_node_incompatible", nodeCompat));
    writeLine(stderr, cliText(lang, "doctor_next_step", {
      remediation: cliText(lang, "check_node_rem", { required: nodeCompat.required }),
    }));
    return 1;
  }
  let projectInputs;
  try {
    projectInputs = await loadValidatedProjectInputs(cwd);
  } catch (error) {
    writeLine(stderr, errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
    return 1;
  }
  try {
    await cf.checkInstalled();
  } catch (error) {
    writeLine(stderr, errorDetail(error, lang));
    return 1;
  }
  const stateRecord = await readDeployState(cwd);
  let hostname;
  try {
    hostname = domain ? validateHostname(domain) : stateRecord.state?.hostname ?? "podcast.example.com";
  } catch (error) {
    writeLine(stderr, formatCliError(error, lang, [], redactText));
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
    redirectsText: projectInputs.redirectsText,
    version,
  });
  try {
    await cf.deployPrebuilt({ buildDir: bundle.buildDir, accountId: null, dryRun: true });
    await cf.checkTriggersDryRun({ buildDir: bundle.buildDir, accountId: null });
    writeLine(stdout, cliText(lang, "deploy_dry_run_ok", { hostname, workerName: names.workerName, bucketName: names.bucketName }));
    writeLine(stdout, cliText(lang, "deploy_dry_run_noop"));
    return 0;
  } catch (error) {
    writeLine(stderr, cliText(lang, "deploy_dry_run_failed", {
      detail: errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]),
    }));
    return 1;
  } finally {
    await bundle.cleanup().catch(() => {});
  }
}

export async function runDeploy({
  cwd = process.cwd(),
  env = process.env,
  domain,
  yes = false,
  dryRun = false,
  allowSchemaUpgrade = false,
  rotatePublishToken = false,
  version = "1.0.0",
  lang = defaultLanguage,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cfRunner,
  fetchImpl = globalThis.fetch,
  readinessTimeoutMs = defaultReadinessTimeoutMs,
  readinessIntervalMs = defaultReadinessIntervalMs,
  sleepImpl = defaultSleep,
  nowImpl = Date.now,
  nodeVersion = process.versions.node,
  requiredNodeRange,
  targetSchemaVersion = currentDoSchemaVersion,
} = {}) {
  const cf = createCfClient({ cwd, env, runner: cfRunner });
  const interactive = Boolean(stdin?.isTTY && stdout?.isTTY && !env.CI);

  if (dryRun) {
    return runDeployDryRun({ cwd, env, domain, version, lang, cf, stdout, stderr, nodeVersion, requiredNodeRange });
  }

  const prompter = interactive ? createPrompter(stdin, stdout, lang) : null;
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
      lang,
      fetchImpl,
      nodeVersion,
      requiredNodeRange,
      targetSchemaVersion,
    });
  } catch (error) {
    prompter?.close();
    writeLine(stderr, errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
    return 1;
  }

  if (!report.ok) {
    prompter?.close();
    printPreflightReport(report, stdout, stderr, lang);
    return 1;
  }

  const existingState = report.stateRecord.status === "valid" ? report.stateRecord.state : null;
  const needsSecretRegistration = !existingState?.secretRegistered || rotatePublishToken;
  const existingToken = report.envPublishToken ?? report.localPublishToken;

  if (!needsSecretRegistration && !existingToken) {
    prompter?.close();
    writeLine(stderr, cliText(lang, "publish_token_missing_check"));
    writeLine(stderr, cliText(lang, "doctor_next_step", { remediation: cliText(lang, "publish_token_missing_rem") }));
    return 1;
  }

  const r2Action = cliText(lang, report.remote.bucket ? "deploy_action_r2_reuse" : "deploy_action_r2_create");
  const workerAction = cliText(lang, report.remote.worker ? "deploy_action_worker_update" : "deploy_action_worker_create");
  const secretAction = !needsSecretRegistration
    ? cliText(lang, "deploy_action_secret_preserve")
    : rotatePublishToken
      ? cliText(lang, report.envPublishToken ? "deploy_action_secret_rotate_env" : "deploy_action_secret_rotate_new")
      : cliText(lang, report.envPublishToken ? "deploy_action_secret_register_env" : "deploy_action_secret_register_new");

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
    isExistingWorker: Boolean(report.remote.worker),
    remotePublishStatus: report.remotePublishStatus,
    version,
    targetSchemaVersion,
    lang,
  }));
  writeLine(stdout, "");

  if (report.remote.worker) {
    const remoteStatus = report.remotePublishStatus;
    if (remoteStatus?.ok && remoteStatus.status.doSchemaVersion > targetSchemaVersion) {
      prompter?.close();
      writeLine(stderr, cliText(lang, "schema_downgrade_blocked", {
        remote: remoteStatus.status.doSchemaVersion,
        target: targetSchemaVersion,
      }));
      writeLine(stderr, cliText(lang, "doctor_next_step", {
        remediation: cliText(lang, "schema_downgrade_blocked_rem", { remote: remoteStatus.status.doSchemaVersion }),
      }));
      return 1;
    }

    const requiresSchemaGate =
      (remoteStatus?.ok && remoteStatus.status.doSchemaVersion < targetSchemaVersion) ||
      ((!remoteStatus || !remoteStatus.ok) && targetSchemaVersion > 1);

    if (requiresSchemaGate) {
      if (remoteStatus?.ok) {
        writeLine(stderr, cliText(lang, "schema_upgrade_notice", {
          remote: remoteStatus.status.doSchemaVersion,
          target: targetSchemaVersion,
        }));
      } else {
        writeLine(stderr, cliText(lang, "schema_upgrade_unverified_notice", {
          detail: formatRemoteStatusFailure(remoteStatus, lang),
          target: targetSchemaVersion,
        }));
      }
      if (!allowSchemaUpgrade) {
        if (!interactive) {
          prompter?.close();
          writeLine(stderr, cliText(lang, "schema_upgrade_requires_flag"));
          return 1;
        }
        let schemaApproved = false;
        try {
          schemaApproved = await prompter.confirm(cliText(lang, "schema_upgrade_confirm_prompt"));
        } catch (error) {
          prompter?.close();
          writeLine(stderr, formatCliError(error, lang, [], redactText));
          return 1;
        }
        if (!schemaApproved) {
          prompter?.close();
          writeLine(stderr, cliText(lang, "schema_upgrade_cancelled"));
          return 1;
        }
      }
    } else if (remoteStatus && !remoteStatus.ok) {
      writeLine(stdout, cliText(lang, "remote_status_unverified", {
        detail: formatRemoteStatusFailure(remoteStatus, lang),
      }));
    }
  }

  if (!yes) {
    if (!interactive) {
      prompter?.close();
      writeLine(stderr, cliText(lang, "deploy_requires_yes"));
      return 1;
    }
    let approved = false;
    try {
      approved = await prompter.confirm(cliText(lang, "deploy_confirm_prompt"));
    } catch (error) {
      writeLine(stderr, formatCliError(error, lang, [], redactText));
      return 1;
    } finally {
      prompter?.close();
    }
    if (!approved) {
      writeLine(stderr, cliText(lang, "deploy_cancelled"));
      return 1;
    }
  } else {
    prompter?.close();
  }

  let preWriteCheck;
  try {
    preWriteCheck = await reverifyBeforeWrite({ cf, report, lang });
  } catch (error) {
    writeLine(stderr, cliText(lang, "deploy_prewrite_failed", {
      detail: errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]),
    }));
    writeLine(stderr, cliText(lang, "deploy_dry_run_noop"));
    return 1;
  }

  if (!preWriteCheck.ok) {
    writeLine(stderr, cliText(lang, "deploy_prewrite_abort"));
    for (const issue of preWriteCheck.issues) {
      writeLine(stderr, `  - ${issue.message}`);
      writeLine(stderr, `    ${cliText(lang, "doctor_next_step", { remediation: issue.remediation })}`);
    }
    return 1;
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
    r2Created: Boolean(existingState?.r2Created && preWriteCheck.remote.bucket),
    r2CreationDate: preWriteCheck.remote.bucket?.creation_date ?? existingState?.r2CreationDate ?? null,
    workerDeployed: Boolean(existingState?.workerDeployed && preWriteCheck.remote.worker),
    workerId: preWriteCheck.remote.worker?.id ?? existingState?.workerId ?? null,
    workerCreatedOn: preWriteCheck.remote.worker?.created_on ?? existingState?.workerCreatedOn ?? null,
    customDomainId: preWriteCheck.remote.customDomain?.id ?? existingState?.customDomainId ?? null,
    buildId: existingState?.buildId ?? null,
    secretRegistered: Boolean(existingState?.secretRegistered),
    stage: "planned",
    rssspoolVersion: version,
  });

  const createdSummary = () => {
    const items = [];
    if (state.r2Created) items.push(`R2 bucket: ${state.bucketName}`);
    if (state.workerDeployed) items.push(`Worker: ${state.workerName} (https://${state.hostname})`);
    return items.length ? items.join(", ") : cliText(lang, "deploy_resources_none");
  };

  let stage = "build_worker";
  let bundle = null;
  let tempSecrets = null;
  let publishToken = existingToken;
  let generatedLocalTokenToPersist = null;
  let deployedBuildId = null;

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
      redirectsText: report.projectInputs.redirectsText,
      version,
    });
    deployedBuildId = bundle.buildId;

    stage = "ensure_r2";
    if (!preWriteCheck.remote.bucket) {
      let createdBucket = await cf.createR2Bucket(state.accountId, state.bucketName);
      if (!isNonEmptyString(createdBucket?.creation_date)) {
        createdBucket = await cf.getR2Bucket(state.accountId, state.bucketName);
      }
      if (!isNonEmptyString(createdBucket?.creation_date)) {
        throw new AppError("deploy_r2_no_creation_date", { bucketName: state.bucketName });
      }
      state = await writeDeployState(cwd, {
        ...state,
        r2Created: true,
        r2CreationDate: createdBucket.creation_date,
        stage: "r2_ready",
      });
    }

    stage = "prepare_secret";
    if (needsSecretRegistration) {
      if (report.envPublishToken) {
        publishToken = report.envPublishToken;
      } else {
        publishToken = generatePublishToken();
        generatedLocalTokenToPersist = publishToken;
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

    if (generatedLocalTokenToPersist) {
      await writeLocalPublishSecret(state, generatedLocalTokenToPersist, env);
    }

    stage = "verify_worker";
    const remoteWorker = await cf.getWorker(state.accountId, state.workerName);
    if (!remoteWorker || !isNonEmptyString(remoteWorker.id)) {
      throw new AppError("deploy_worker_no_id", { workerName: state.workerName });
    }
    const postDomainCheck = findMatchingWorkerCustomDomain(remoteWorker, state.hostname, state.zoneId, null);
    if (postDomainCheck.status !== "verified") {
      throw new AppError("deploy_worker_no_domain", { hostname: state.hostname, workerName: state.workerName });
    }

    state = await writeDeployState(cwd, {
      ...state,
      workerDeployed: true,
      workerId: remoteWorker.id,
      workerCreatedOn: isNonEmptyString(remoteWorker.created_on) ? remoteWorker.created_on : state.workerCreatedOn,
      customDomainId: isNonEmptyString(postDomainCheck.domain?.id) ? postDomainCheck.domain.id : state.customDomainId,
      buildId: deployedBuildId,
      secretRegistered: true,
      stage: "worker_deployed",
    });

    if (generatedLocalTokenToPersist) {
      await writeLocalPublishSecret(state, generatedLocalTokenToPersist, env);
    }
    await writeTrustedTarget(state, env);

    stage = "deploy_triggers";
    await cf.deployTriggers({ buildDir: bundle.buildDir, accountId: state.accountId });
  } catch (error) {
    const safeMessage = errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN, publishToken]);
    writeLine(stderr, cliText(lang, "deploy_failed_stage", { stage, detail: safeMessage }));
    writeLine(stderr, cliText(lang, "deploy_resources_summary", { summary: createdSummary() }));
    if (rotatePublishToken && stage !== "verify_worker" && stage !== "deploy_triggers") {
      writeLine(stderr, cliText(lang, "deploy_rotate_preserved"));
    }
    writeLine(stderr, cliText(lang, "deploy_previous_preserved"));
    writeLine(stderr, cliText(lang, "deploy_failed_rem"));
    return 1;
  } finally {
    if (tempSecrets) await tempSecrets.cleanup().catch(() => {});
    if (bundle) await bundle.cleanup().catch(() => {});
  }

  writeLine(stdout, cliText(lang, "deploy_verifying_propagation", { hostname: state.hostname }));
  const readiness = await waitForBuildPropagation({
    hostname: state.hostname,
    token: publishToken,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    expectedBuildId: deployedBuildId,
    lang,
    fetchImpl,
    timeoutMs: readinessTimeoutMs,
    intervalMs: readinessIntervalMs,
    sleepImpl,
    nowImpl,
    stdout,
    stderr,
  });

  if (!readiness.ok) {
    writeLine(stderr, cliText(lang, "deploy_resources_deployed", { summary: createdSummary() }));
    return 1;
  }

  writeLine(stdout, cliText(lang, "deploy_requesting_publish", { hostname: state.hostname }));
  const publishResult = await executePublishRequest({
    hostname: state.hostname,
    token: publishToken,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    expectedBuildId: deployedBuildId,
    lang,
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

  writeLine(stderr, cliText(lang, "deploy_resources_deployed", { summary: createdSummary() }));
  return 1;
}

export async function runSync({
  cwd = process.cwd(),
  env = process.env,
  domain,
  lang = defaultLanguage,
  stdout = process.stdout,
  stderr = process.stderr,
  fetchImpl = globalThis.fetch,
} = {}) {
  const stateRecord = await readDeployState(cwd);
  if (stateRecord.status === "missing") {
    writeLine(stderr, cliText(lang, "sync_no_target"));
    writeLine(stderr, cliText(lang, "sync_no_target_rem"));
    return 1;
  }
  if (stateRecord.status === "incomplete" || !stateRecord.state.workerDeployed) {
    writeLine(stderr, cliText(lang, "sync_incomplete_state"));
    writeLine(stderr, cliText(lang, "sync_incomplete_state_rem"));
    return 1;
  }

  const state = stateRecord.state;
  const trusted = await readTrustedTarget(state.projectId, env);
  if (trusted && !trustedTargetMatchesState(trusted, state)) {
    writeLine(stderr, cliText(lang, "sync_trusted_mismatch"));
    writeLine(stderr, cliText(lang, "sync_trusted_mismatch_rem"));
    return 1;
  }

  let requested = null;
  if (domain !== undefined) {
    try {
      requested = validateHostname(domain);
    } catch (error) {
      writeLine(stderr, formatCliError(error, lang, [], redactText));
      return 1;
    }
    if (requested !== state.hostname) {
      writeLine(stderr, cliText(lang, "sync_domain_mismatch", { recorded: state.hostname, requested }));
      writeLine(stderr, cliText(lang, "sync_domain_mismatch_rem"));
      return 1;
    }
  }

  let envToken;
  try {
    envToken = validateEnvPublishToken(env);
  } catch (error) {
    writeLine(stderr, formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText));
    return 1;
  }

  if (envToken) {
    if (!trusted && !requested) {
      writeLine(stderr, cliText(lang, "sync_env_token_requires_domain"));
      writeLine(stderr, cliText(lang, "sync_env_token_requires_domain_rem", { hostname: state.hostname }));
      return 1;
    }
  }

  const token = envToken ?? await readLocalPublishSecret(state, env);
  if (!token) {
    writeLine(stderr, cliText(lang, "sync_missing_local_token"));
    writeLine(stderr, cliText(lang, "sync_missing_local_token_rem"));
    return 1;
  }

  const result = await executePublishRequest({
    hostname: state.hostname,
    token,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    lang,
    fetchImpl,
    stdout,
    stderr,
  });
  return result.code;
}

export async function planProjectScaffoldSync({
  cwd = process.cwd(),
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
} = {}) {
  const pkgPath = join(cwd, "package.json");
  let rawPkg;
  try {
    rawPkg = await readFile(pkgPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new AppError("upgrade_package_missing");
    }
    throw error;
  }

  let pkg;
  try {
    pkg = JSON.parse(rawPkg);
  } catch {
    throw new AppError("upgrade_package_invalid");
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    throw new AppError("upgrade_package_invalid");
  }

  const nextPkg = { ...pkg };
  const existingDeps = isPlainObject(pkg.dependencies) ? { ...pkg.dependencies } : {};
  const existingScripts = isPlainObject(pkg.scripts) ? { ...pkg.scripts } : {};

  let cfChange = null;
  if (existingDeps.cf !== recommendedCfRange) {
    cfChange = { from: typeof existingDeps.cf === "string" ? existingDeps.cf : null, to: recommendedCfRange };
    existingDeps.cf = recommendedCfRange;
    nextPkg.dependencies = existingDeps;
  }

  const addedScripts = [];
  for (const [name, command] of Object.entries(standardScripts)) {
    if (!Object.hasOwn(existingScripts, name)) {
      existingScripts[name] = command;
      addedScripts.push(name);
    }
  }
  if (addedScripts.length > 0) {
    nextPkg.scripts = existingScripts;
  }

  const addedAllowScripts = [];
  if (isPlainObject(standardAllowScripts) && (pkg.allowScripts === undefined || isPlainObject(pkg.allowScripts))) {
    const existingAllowScripts = isPlainObject(pkg.allowScripts) ? { ...pkg.allowScripts } : {};
    for (const [pkgName, allowed] of Object.entries(standardAllowScripts)) {
      if (!hasPackageKey(existingAllowScripts, pkgName)) {
        existingAllowScripts[pkgName] = allowed;
        addedAllowScripts.push(pkgName);
      }
    }
    if (addedAllowScripts.length > 0) {
      nextPkg.allowScripts = existingAllowScripts;
    }
  }

  const addedOverrides = [];
  if (isPlainObject(standardOverrides) && (pkg.overrides === undefined || isPlainObject(pkg.overrides))) {
    const existingOverrides = isPlainObject(pkg.overrides) ? { ...pkg.overrides } : {};
    for (const [parentKey, nestedRules] of Object.entries(standardOverrides)) {
      if (!isPlainObject(nestedRules)) continue;
      const existingParent = existingOverrides[parentKey];
      if (existingParent !== undefined && !isPlainObject(existingParent)) continue;
      const nextParent = isPlainObject(existingParent) ? { ...existingParent } : {};
      let parentChanged = false;
      for (const [specKey, targetSpec] of Object.entries(nestedRules)) {
        const targetPkg = extractPackageName(specKey);
        if (targetPkg && (hasPackageKey(existingOverrides, targetPkg) || hasPackageKey(nextParent, targetPkg))) {
          continue;
        }
        nextParent[specKey] = targetSpec;
        addedOverrides.push(`${parentKey} > ${specKey}`);
        parentChanged = true;
      }
      if (parentChanged) {
        existingOverrides[parentKey] = nextParent;
      }
    }
    if (addedOverrides.length > 0) {
      nextPkg.overrides = existingOverrides;
    }
  }

  const packageChanged =
    cfChange !== null ||
    addedScripts.length > 0 ||
    addedAllowScripts.length > 0 ||
    addedOverrides.length > 0;
  const nextPkgContent = packageChanged ? `${JSON.stringify(nextPkg, null, 2)}\n` : null;

  const gitignorePath = join(cwd, ".gitignore");
  let existingGitignore = "";
  let gitignoreExists = true;
  try {
    existingGitignore = await readFile(gitignorePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      gitignoreExists = false;
    } else {
      throw error;
    }
  }
  const existingLines = new Set(existingGitignore.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const addedGitignore = gitignoreLines.filter((line) => !existingLines.has(line));
  const gitignoreChanged = addedGitignore.length > 0 || !gitignoreExists;
  let nextGitignoreContent = null;
  if (gitignoreChanged) {
    if (!existingGitignore) {
      nextGitignoreContent = `${addedGitignore.join("\n")}\n`;
    } else {
      const prefix = existingGitignore.endsWith("\n") ? existingGitignore : `${existingGitignore}\n`;
      nextGitignoreContent = `${prefix}${addedGitignore.join("\n")}\n`;
    }
  }

  return {
    pkgPath,
    packageChanged,
    cfChange,
    addedScripts,
    addedAllowScripts,
    addedOverrides,
    nextPkgContent,
    gitignorePath,
    gitignoreChanged,
    addedGitignore,
    nextGitignoreContent,
    hasChanges: packageChanged || gitignoreChanged,
  };
}

async function writeTextFileAtomic(filePath, content) {
  const dir = dirname(filePath);
  const tempPath = join(dir, `.rssspool-tmp-${randomUUID()}`);
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function runDefaultNpmInstall({ cwd, env }) {
  const npmExecPath = env?.npm_execpath ?? process.env.npm_execpath;
  if (typeof npmExecPath === "string" && /\.(?:mjs|cjs|js)$/i.test(npmExecPath)) {
    await execFileAsync(process.execPath, [npmExecPath, "install"], { cwd, env, shell: false });
    return;
  }
  if (process.platform === "win32") {
    const comspec = env?.ComSpec ?? process.env.ComSpec ?? "cmd.exe";
    await execFileAsync(comspec, ["/d", "/s", "/c", "npm.cmd install"], { cwd, env, windowsHide: true });
    return;
  }
  await execFileAsync("npm", ["install"], { cwd, env, shell: false });
}

export async function runUpgrade({
  cwd = process.cwd(),
  env = process.env,
  domain,
  yes = false,
  dryRun = false,
  allowSchemaUpgrade = false,
  rotatePublishToken = false,
  skipDeploy = false,
  version = "1.0.0",
  lang = defaultLanguage,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  cfRunner,
  npmRunner,
  fetchImpl = globalThis.fetch,
  readinessTimeoutMs = defaultReadinessTimeoutMs,
  readinessIntervalMs = defaultReadinessIntervalMs,
  sleepImpl = defaultSleep,
  nowImpl = Date.now,
  nodeVersion = process.versions.node,
  requiredNodeRange,
  targetSchemaVersion = currentDoSchemaVersion,
  standardScripts,
  standardAllowScripts,
  standardOverrides,
  gitignoreLines,
} = {}) {
  const resolvedNodeRange = requiredNodeRange ?? await readRequiredNodeRange();
  const nodeCompat = checkNodeVersionCompatibility(nodeVersion, resolvedNodeRange);
  if (!nodeCompat.ok) {
    writeLine(stderr, cliText(lang, "check_node_incompatible", nodeCompat));
    writeLine(stderr, cliText(lang, "doctor_next_step", {
      remediation: cliText(lang, "check_node_rem", { required: nodeCompat.required }),
    }));
    return 1;
  }

  let scaffold;
  try {
    scaffold = await planProjectScaffoldSync({
      cwd,
      standardScripts,
      standardAllowScripts,
      standardOverrides,
      gitignoreLines,
    });
  } catch (error) {
    writeLine(stderr, errorDetail(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
    return 1;
  }

  writeLine(stdout, cliText(lang, "upgrade_heading"));
  writeLine(stdout, `  [OK  ] ${cliText(lang, "check_node_ok", nodeCompat)}`);
  if (scaffold.hasChanges) {
    writeLine(stdout, "");
    writeLine(stdout, cliText(lang, "upgrade_scaffold_plan"));
    if (scaffold.cfChange) {
      writeLine(stdout, cliText(lang, "upgrade_scaffold_cf_change", {
        from: scaffold.cfChange.from ?? cliText(lang, "upgrade_scaffold_cf_missing"),
        to: scaffold.cfChange.to,
      }));
    }
    if (scaffold.addedScripts.length > 0) {
      writeLine(stdout, cliText(lang, "upgrade_scaffold_scripts_add", {
        scripts: scaffold.addedScripts.join(", "),
      }));
    }
    if (scaffold.addedAllowScripts.length > 0) {
      writeLine(stdout, cliText(lang, "upgrade_scaffold_allow_scripts_add", {
        packages: scaffold.addedAllowScripts.join(", "),
      }));
    }
    if (scaffold.addedOverrides.length > 0) {
      writeLine(stdout, cliText(lang, "upgrade_scaffold_overrides_add", {
        overrides: scaffold.addedOverrides.join(", "),
      }));
    }
    if (scaffold.addedGitignore.length > 0) {
      writeLine(stdout, cliText(lang, "upgrade_scaffold_gitignore_add", {
        entries: scaffold.addedGitignore.join(", "),
      }));
    }
  } else {
    writeLine(stdout, cliText(lang, "upgrade_scaffold_up_to_date"));
  }

  const stateRecord = await readDeployState(cwd);
  if (stateRecord.status === "incomplete") {
    const reason = cliText(lang, stateRecord.reasonCode);
    writeLine(stderr, cliText(lang, "check_state_incomplete", {
      path: `${stateDirectoryName}/${stateFileName}`,
      reason,
    }));
    writeLine(stderr, cliText(lang, "doctor_next_step", {
      remediation: cliText(lang, "check_state_incomplete_rem"),
    }));
    return 1;
  }

  const isDeployed = stateRecord.status === "valid" && stateRecord.state.workerDeployed === true;
  const cf = createCfClient({ cwd, env, runner: cfRunner });

  if (dryRun) {
    if (!isDeployed || skipDeploy) {
      writeLine(stdout, "");
      if (skipDeploy) {
        writeLine(stdout, cliText(lang, "upgrade_skip_deploy_done"));
      } else {
        writeLine(stdout, cliText(lang, "upgrade_not_deployed"));
        writeLine(stdout, cliText(lang, "upgrade_not_deployed_rem"));
      }
      writeLine(stdout, cliText(lang, "upgrade_dry_run_complete"));
      writeLine(stdout, cliText(lang, "upgrade_dry_run_noop"));
      return 0;
    }

    const state = stateRecord.state;
    if (domain !== undefined) {
      let requestedHost;
      try {
        requestedHost = validateHostname(domain);
      } catch (error) {
        writeLine(stderr, formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText));
        return 1;
      }
      if (requestedHost !== state.hostname) {
        writeLine(stderr, cliText(lang, "check_domain_mismatch", { recorded: state.hostname, requested: requestedHost }));
        writeLine(stderr, cliText(lang, "doctor_next_step", {
          remediation: cliText(lang, "check_domain_mismatch_rem", { recorded: state.hostname, requested: requestedHost }),
        }));
        return 1;
      }
    }
    const trusted = await readTrustedTarget(state.projectId, env);
    if (trusted && !trustedTargetMatchesState(trusted, state)) {
      writeLine(stderr, cliText(lang, "check_trusted_mismatch"));
      writeLine(stderr, cliText(lang, "doctor_next_step", {
        remediation: cliText(lang, "check_trusted_mismatch_rem"),
      }));
      return 1;
    }

    let envPublishToken = null;
    try {
      envPublishToken = validateEnvPublishToken(env);
    } catch (error) {
      writeLine(stderr, formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText));
      return 1;
    }
    const localToken = await readLocalPublishSecret(state, env);
    const tokenForStatus = envPublishToken ?? localToken;
    if (tokenForStatus && (!env.CLOUDFLARE_API_TOKEN || tokenForStatus !== env.CLOUDFLARE_API_TOKEN)) {
      const remoteStatus = await fetchRemotePublishStatus({
        hostname: state.hostname,
        token: tokenForStatus,
        apiToken: env.CLOUDFLARE_API_TOKEN,
        lang,
        fetchImpl,
      });
      if (remoteStatus.ok) {
        const st = remoteStatus.status;
        if (st.doSchemaVersion > targetSchemaVersion) {
          writeLine(stderr, cliText(lang, "schema_downgrade_blocked", {
            remote: st.doSchemaVersion,
            target: targetSchemaVersion,
          }));
          writeLine(stderr, cliText(lang, "doctor_next_step", {
            remediation: cliText(lang, "schema_downgrade_blocked_rem", { remote: st.doSchemaVersion }),
          }));
          return 1;
        }
        const summary = st.legacyStatus
          ? cliText(lang, "deploy_plan_cloud_legacy")
          : cliText(lang, "deploy_plan_cloud_detail", {
              version: st.rssspoolVersion ?? "unknown",
              compatibilityDate: st.compatibilityDate ?? "unknown",
              doSchemaVersion: st.doSchemaVersion,
            });
        writeLine(stdout, "");
        writeLine(stdout, cliText(lang, "deploy_plan_cloud_current", { summary }));
        writeLine(stdout, cliText(lang, "deploy_plan_cloud_target", {
          version,
          compatibilityDate: workerCompatibilityDate,
          targetSchemaVersion,
        }));
        if (st.doSchemaVersion < targetSchemaVersion) {
          writeLine(stderr, cliText(lang, "schema_upgrade_notice", {
            remote: st.doSchemaVersion,
            target: targetSchemaVersion,
          }));
        }
      } else {
        writeLine(stdout, cliText(lang, "remote_status_unverified", {
          detail: formatRemoteStatusFailure(remoteStatus, lang),
        }));
      }
    }

    const dryCode = await runDeployDryRun({
      cwd,
      env,
      domain: domain ?? state.hostname,
      version,
      lang,
      cf,
      stdout,
      stderr,
      nodeVersion,
      requiredNodeRange: resolvedNodeRange,
    });
    if (dryCode !== 0) return dryCode;
    writeLine(stdout, cliText(lang, "upgrade_dry_run_complete"));
    writeLine(stdout, cliText(lang, "upgrade_dry_run_noop"));
    return 0;
  }

  if (scaffold.packageChanged) {
    await writeTextFileAtomic(scaffold.pkgPath, scaffold.nextPkgContent);
  }
  if (scaffold.gitignoreChanged) {
    await writeTextFileAtomic(scaffold.gitignorePath, scaffold.nextGitignoreContent);
  }
  if (scaffold.hasChanges) {
    writeLine(stdout, cliText(lang, "upgrade_scaffold_applied"));
  }

  const interactive = Boolean(stdin?.isTTY && stdout?.isTTY && !env.CI);
  let cfReady = false;
  try {
    await cf.checkInstalled();
    cfReady = true;
  } catch (error) {
    if (!(error instanceof CfMissingError || error instanceof CfIncompatibleError)) {
      writeLine(stderr, errorDetail(error, lang));
      return 1;
    }
    writeLine(stderr, formatCliError(error, lang, [], redactText));
  }

  let ranNpmInstall = false;
  if (!cfReady) {
    let runInstall = false;
    if (interactive) {
      if (yes) {
        runInstall = true;
      } else {
        const prompter = createPrompter(stdin, stdout, lang);
        try {
          runInstall = await prompter.confirm(cliText(lang, "upgrade_npm_install_prompt", { range: recommendedCfRange }));
        } catch (error) {
          writeLine(stderr, formatCliError(error, lang, [], redactText));
          return 1;
        } finally {
          prompter.close();
        }
      }
    }

    if (!runInstall) {
      writeLine(stderr, cliText(lang, "upgrade_npm_install_required", { range: recommendedCfRange }));
      return 1;
    }

    writeLine(stdout, cliText(lang, "upgrade_npm_install_running"));
    try {
      const executeInstall = npmRunner ?? runDefaultNpmInstall;
      await executeInstall({ cwd, env });
      ranNpmInstall = true;
    } catch {
      writeLine(stderr, cliText(lang, "upgrade_npm_install_failed"));
      return 1;
    }

    try {
      await cf.checkInstalled();
    } catch (error) {
      writeLine(stderr, errorDetail(error, lang));
      return 1;
    }
  }

  if (scaffold.addedOverrides.length > 0 && !ranNpmInstall) {
    writeLine(stdout, cliText(lang, "upgrade_overrides_install_hint"));
  }

  if (skipDeploy) {
    writeLine(stdout, cliText(lang, "upgrade_skip_deploy_done"));
    return 0;
  }

  if (!isDeployed) {
    writeLine(stdout, cliText(lang, "upgrade_not_deployed"));
    writeLine(stdout, cliText(lang, "upgrade_not_deployed_rem"));
    return 0;
  }

  return runDeploy({
    cwd,
    env,
    domain,
    yes,
    dryRun: false,
    allowSchemaUpgrade,
    rotatePublishToken,
    version,
    lang,
    stdin,
    stdout,
    stderr,
    cfRunner,
    fetchImpl,
    readinessTimeoutMs,
    readinessIntervalMs,
    sleepImpl,
    nowImpl,
    nodeVersion,
    requiredNodeRange: resolvedNodeRange,
    targetSchemaVersion,
  });
}
