import { execFile, spawn } from "node:child_process";
import { access, constants, lstat, open, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { AppError, defaultLanguage, formatCfDetail } from "./i18n.js";

const execFileAsync = promisify(execFile);

export const pinnedCfVersion = "1.4.0";
export const recommendedCfRange = "~1.4.0";
export const supportedCfConstraint = Object.freeze({ major: 1, minor: 4, minPatch: 0 });
export const recommendedNodeRange = ">=24";

const semverPattern = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseSemver(value) {
  if (typeof value !== "string") return null;
  const match = value.trim().match(semverPattern);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch, prerelease: match[4] ?? null };
}

export function compareSemver(a, b) {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB || parsedA.prerelease !== null || parsedB.prerelease !== null) {
    return null;
  }
  if (parsedA.major !== parsedB.major) return parsedA.major > parsedB.major ? 1 : -1;
  if (parsedA.minor !== parsedB.minor) return parsedA.minor > parsedB.minor ? 1 : -1;
  if (parsedA.patch !== parsedB.patch) return parsedA.patch > parsedB.patch ? 1 : -1;
  return 0;
}

export function getSemverUpdateType(currentVersion, latestVersion) {
  const parsedCurrent = parseSemver(currentVersion);
  const parsedLatest = parseSemver(latestVersion);
  if (!parsedCurrent || !parsedLatest || parsedCurrent.prerelease !== null || parsedLatest.prerelease !== null) {
    return null;
  }
  const cmp = compareSemver(latestVersion, currentVersion);
  if (cmp === null || cmp <= 0) return null;
  if (parsedLatest.major > parsedCurrent.major) return "major";
  if (parsedLatest.minor > parsedCurrent.minor) return "minor";
  return "patch";
}

function satisfiesMinNodeRange(parsed, range) {
  const rangeMatch = typeof range === "string"
    ? range.trim().match(/^>=\s*v?(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?$/)
    : null;
  if (!rangeMatch) return null;
  const reqMajor = Number(rangeMatch[1]);
  const reqMinor = rangeMatch[2] !== undefined ? Number(rangeMatch[2]) : 0;
  const reqPatch = rangeMatch[3] !== undefined ? Number(rangeMatch[3]) : 0;
  return (
    parsed.major > reqMajor ||
    (parsed.major === reqMajor && parsed.minor > reqMinor) ||
    (parsed.major === reqMajor && parsed.minor === reqMinor && parsed.patch >= reqPatch)
  );
}

export function checkCfVersionCompatibility(version) {
  const parsed = parseSemver(version);
  if (!parsed || parsed.prerelease !== null) {
    return {
      ok: false,
      parsed,
      version: typeof version === "string" && version.trim() ? version.trim() : "unknown",
      range: recommendedCfRange,
    };
  }
  const ok =
    parsed.major === supportedCfConstraint.major &&
    parsed.minor === supportedCfConstraint.minor &&
    parsed.patch >= supportedCfConstraint.minPatch;
  return {
    ok,
    parsed,
    version: `${parsed.major}.${parsed.minor}.${parsed.patch}`,
    range: recommendedCfRange,
  };
}

export function checkNodeVersionCompatibility(
  nodeVersion = process.versions.node,
  requiredRange = ">=24",
  { recommendedRange = recommendedNodeRange } = {}
) {
  const parsed = parseSemver(nodeVersion);
  const reqString = String(requiredRange ?? ">=24").trim();
  const recString = String(recommendedRange ?? recommendedNodeRange).trim();
  if (!parsed) {
    return {
      ok: false,
      current: String(nodeVersion ?? "unknown"),
      required: reqString,
      recommended: recString,
      atMinimumWarning: false,
    };
  }
  const ok = satisfiesMinNodeRange(parsed, reqString);
  if (ok === null) {
    return {
      ok: false,
      current: String(nodeVersion ?? "unknown"),
      required: reqString,
      recommended: recString,
      atMinimumWarning: false,
    };
  }
  const meetsRecommended = satisfiesMinNodeRange(parsed, recString);
  return {
    ok,
    current: `${parsed.major}.${parsed.minor}.${parsed.patch}`,
    required: reqString,
    recommended: recString,
    atMinimumWarning: ok && meetsRecommended === false,
  };
}

export class CfMissingError extends AppError {
  constructor(code = "cf_missing", params = { range: recommendedCfRange }) {
    super(code, params);
    this.name = "CfMissingError";
  }
}

export class CfIncompatibleError extends AppError {
  constructor({ version = "unknown", range = recommendedCfRange } = {}) {
    super("cf_incompatible", { version, range });
    this.name = "CfIncompatibleError";
    this.installedVersion = version;
    this.supportedRange = range;
  }
}

export class CfCommandError extends AppError {
  constructor({ code, statusCode, apiCode, kind, command, category, errorCode = "cf_command_failed", params } = {}) {
    const resolvedParams = params ?? {
      detail: formatCfDetail({ command, statusCode, apiCode, exitCode: code ?? 1 }, defaultLanguage),
      command,
    };
    super(errorCode, resolvedParams);
    this.name = "CfCommandError";
    this.exitCode = code ?? 1;
    this.statusCode = statusCode;
    this.apiCode = apiCode;
    this.kind = kind;
    this.command = command;
    this.category = category;
  }
}

export function redactText(text, extraSecrets = []) {
  let output = String(text ?? "");
  const orderedSecrets = [...extraSecrets]
    .filter((secret) => typeof secret === "string" && secret.length >= 6)
    .sort((a, b) => b.length - a.length);
  for (const secret of orderedSecrets) {
    output = output.split(secret).join("[REDACTED]");
  }
  output = output.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s?#]*@)/gi, "$1[REDACTED]@");
  output = output.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
  output = output.replace(/(CLOUDFLARE_API_TOKEN\s*=\s*)(\S+)/gi, "$1[REDACTED]");
  output = output.replace(/(RSSSPOOL_PUBLISH_TOKEN\s*=\s*)(\S+)/gi, "$1[REDACTED]");
  output = output.replace(/(PUBLISH_TOKEN["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, "$1[REDACTED]");
  return output;
}

function isPathInside(parent, candidate) {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function isNodeScript(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  let handle;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(256);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/, 1)[0] ?? "";
    return firstLine.startsWith("#!") && /\bnode\b/.test(firstLine);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function resolveLocalCf(cwd = process.cwd()) {
  const nodeModulesDir = resolve(cwd, "node_modules");
  const cfPkgDir = join(nodeModulesDir, "cf");
  const cfPkgPath = join(cfPkgDir, "package.json");
  let declaredVersion = null;

  try {
    const pkgRaw = await readFile(cfPkgPath, "utf8");
    const pkg = JSON.parse(pkgRaw);
    declaredVersion = typeof pkg.version === "string" ? pkg.version : null;
    const binField = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.cf;
    if (typeof binField === "string" && binField) {
      const candidate = resolve(cfPkgDir, binField);
      if (isPathInside(cfPkgDir, candidate)) {
        const real = await realpath(candidate);
        const realNodeModules = await realpath(nodeModulesDir);
        if (isPathInside(realNodeModules, real)) {
          return {
            binPath: real,
            useNode: await isNodeScript(real),
            version: declaredVersion,
          };
        }
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") {
      throw new CfMissingError("cf_unreadable", { range: recommendedCfRange });
    }
  }

  const dotBinCandidates = process.platform === "win32"
    ? [join(nodeModulesDir, ".bin", "cf"), join(nodeModulesDir, ".bin", "cf.cmd")]
    : [join(nodeModulesDir, ".bin", "cf")];

  for (const candidate of dotBinCandidates) {
    try {
      await lstat(candidate);
      await access(candidate, constants.R_OK);
      const real = await realpath(candidate);
      const realNodeModules = await realpath(nodeModulesDir);
      if (!isPathInside(realNodeModules, real)) continue;
      return {
        binPath: real,
        useNode: await isNodeScript(real),
        version: declaredVersion,
      };
    } catch {
      continue;
    }
  }

  throw new CfMissingError("cf_missing", { range: recommendedCfRange });
}

function classifyRawCfError({ statusCode, apiCode, message }) {
  const text = String(message ?? "");
  if (apiCode === 10042 || /enable r2|r2 is not enabled|r2 subscription/i.test(text)) {
    return "r2_not_enabled";
  }
  if (statusCode === 404 || apiCode === 10006 || apiCode === 10007 || apiCode === 10003 || /not found|does not exist|no such bucket/i.test(text)) {
    return "not_found";
  }
  if (statusCode === 401 || /not logged in|invalid.*token|authentication error|unable to authenticate|token.*expired|token.*disabled/i.test(text)) {
    return "unauthenticated";
  }
  if (statusCode === 403 || apiCode === 9109 || apiCode === 10000 || /permission|unauthorized|forbidden|not authorized|access denied/i.test(text)) {
    return "forbidden";
  }
  return "error";
}

function parseStructuredError(stderr, stdout, extraSecrets) {
  const lines = `${stderr ?? ""}\n${stdout ?? ""}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed?.error && typeof parsed.error === "object") {
        const message = redactText(parsed.error.message ?? "", extraSecrets);
        const statusCode = typeof parsed.error.statusCode === "number" ? parsed.error.statusCode
          : typeof parsed.error.status === "number" ? parsed.error.status
          : undefined;
        const apiCode = typeof parsed.error.code === "number" ? parsed.error.code : undefined;
        const kind = typeof parsed.error.kind === "string" ? parsed.error.kind : undefined;
        return {
          statusCode,
          apiCode,
          kind,
          category: classifyRawCfError({ statusCode, apiCode, message }),
        };
      }
    } catch {
      continue;
    }
  }
  const fallback = lines.at(-1) ?? "";
  const statusMatch = fallback.match(/\b(401|403|404|409|422|500|502|503)\b/);
  const codeMatch = fallback.match(/\[code:\s*(\d+)\]/i) ?? fallback.match(/\bcode\s*[:=]\s*(\d+)\b/i);
  const statusCode = statusMatch ? Number(statusMatch[1]) : undefined;
  const apiCode = codeMatch ? Number(codeMatch[1]) : undefined;
  const message = redactText(fallback, extraSecrets);
  return {
    statusCode,
    apiCode,
    kind: undefined,
    category: classifyRawCfError({ statusCode, apiCode, message }),
  };
}

export function classifyCfError(error) {
  if (error?.category) return error.category;
  return classifyRawCfError({
    statusCode: error?.statusCode,
    apiCode: error?.apiCode,
    message: error?.message,
  });
}

function parseJsonPayload(stdout, commandLabel) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const startObj = trimmed.indexOf("{");
    const startArr = trimmed.indexOf("[");
    const start = startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
    if (start !== -1) {
      try {
        return JSON.parse(trimmed.slice(start));
      } catch {
        throw new CfCommandError({ errorCode: "cf_invalid_json", params: { command: commandLabel }, command: commandLabel });
      }
    }
    throw new CfCommandError({ errorCode: "cf_invalid_json", params: { command: commandLabel }, command: commandLabel });
  }
}

function extractResultList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.result)) return payload.result;
  if (Array.isArray(payload?.buckets)) return payload.buckets;
  if (Array.isArray(payload?.result?.buckets)) return payload.result.buckets;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

function extractResultObject(payload, commandLabel) {
  const candidate = payload && typeof payload === "object" && !Array.isArray(payload) && "result" in payload
    ? payload.result
    : payload;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new CfCommandError({ errorCode: "cf_unexpected_response", params: { command: commandLabel }, command: commandLabel });
  }
  return candidate;
}

export function createCfClient({ cwd = process.cwd(), env = process.env, runner } = {}) {
  const extraSecrets = [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN].filter(Boolean);

  async function execCf(args, { runCwd = cwd, accountId, interactive = false, onOutputLine } = {}) {
    const childEnv = {
      ...env,
      NO_COLOR: "1",
      CF_NO_OSC_PROGRESS: "1",
    };
    if (accountId) {
      childEnv.CLOUDFLARE_ACCOUNT_ID = accountId;
    } else if (accountId === null) {
      delete childEnv.CLOUDFLARE_ACCOUNT_ID;
    }
    if (!interactive) {
      childEnv.CI = "1";
    }

    if (runner) {
      const response = await runner(args, { cwd: runCwd, env: childEnv, interactive });
      if (response.code !== 0) {
        const parsed = parseStructuredError(response.stderr, response.stdout, extraSecrets);
        const statusCode = response.statusCode ?? parsed.statusCode;
        const apiCode = response.apiCode ?? parsed.apiCode;
        throw new CfCommandError({
          code: response.code,
          statusCode,
          apiCode,
          kind: parsed.kind,
          command: args[0],
          category: parsed.category !== "error" ? parsed.category : classifyRawCfError({ statusCode, apiCode, message: "" }),
        });
      }
      return { stdout: response.stdout ?? "", stderr: response.stderr ?? "" };
    }

    const resolved = await resolveLocalCf(cwd);
    if (resolved.version !== null) {
      const compat = checkCfVersionCompatibility(resolved.version);
      if (!compat.ok) {
        throw new CfIncompatibleError({ version: compat.version, range: compat.range });
      }
    }
    const command = resolved.useNode ? process.execPath : resolved.binPath;
    const commandArgs = resolved.useNode ? [resolved.binPath, ...args] : args;

    if (interactive) {
      return new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(command, commandArgs, {
          cwd: runCwd,
          env: childEnv,
          shell: false,
          stdio: ["inherit", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        const pending = { out: "", err: "" };
        const emitLine = (rawLine) => {
          if (!onOutputLine) return;
          const cleaned = redactText(rawLine.trim(), extraSecrets);
          if (cleaned && !cleaned.startsWith("🍊") && !/^─+$/.test(cleaned)) {
            onOutputLine(cleaned);
          }
        };
        const forward = (chunk, isErr) => {
          const text = chunk.toString();
          if (isErr) stderr += text;
          else stdout += text;
          if (onOutputLine) {
            const key = isErr ? "err" : "out";
            const parts = (pending[key] + text).split(/\r?\n/);
            pending[key] = parts.pop() ?? "";
            for (const line of parts) emitLine(line);
          }
        };
        child.stdout.on("data", (chunk) => forward(chunk, false));
        child.stderr.on("data", (chunk) => forward(chunk, true));
        child.on("error", rejectPromise);
        child.on("close", (code) => {
          if (pending.out) emitLine(pending.out);
          if (pending.err) emitLine(pending.err);
          if (code !== 0) {
            const parsed = parseStructuredError(stderr, stdout, extraSecrets);
            rejectPromise(new CfCommandError({
              code: code ?? 1,
              statusCode: parsed.statusCode,
              apiCode: parsed.apiCode,
              kind: parsed.kind,
              command: args[0],
              category: parsed.category,
            }));
            return;
          }
          resolvePromise({ stdout, stderr });
        });
      });
    }

    try {
      const { stdout, stderr } = await execFileAsync(command, commandArgs, {
        cwd: runCwd,
        env: childEnv,
        shell: false,
        maxBuffer: 10 * 1024 * 1024,
      });
      return { stdout, stderr };
    } catch (error) {
      const parsed = parseStructuredError(error.stderr, error.stdout, extraSecrets);
      throw new CfCommandError({
        code: typeof error.code === "number" ? error.code : 1,
        statusCode: parsed.statusCode,
        apiCode: parsed.apiCode,
        kind: parsed.kind,
        command: args[0],
        category: parsed.category,
      });
    }
  }

  return {
    async checkInstalled() {
      if (runner) {
        const res = await execCf(["--version", "-q"]);
        const match = res.stdout.trim().match(/v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/);
        const version = match ? match[0] : res.stdout.trim() || pinnedCfVersion;
        const compat = checkCfVersionCompatibility(version);
        if (!compat.ok) {
          throw new CfIncompatibleError({ version: compat.version, range: compat.range });
        }
        return { version: compat.version, binPath: "mock" };
      }
      const resolved = await resolveLocalCf(cwd);
      if (resolved.version !== null) {
        const pkgCompat = checkCfVersionCompatibility(resolved.version);
        if (!pkgCompat.ok) {
          throw new CfIncompatibleError({ version: pkgCompat.version, range: pkgCompat.range });
        }
      }
      const res = await execCf(["--version", "-q"]);
      const match = res.stdout.trim().match(/v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/);
      const reported = match ? match[0] : resolved.version ?? "unknown";
      const compat = checkCfVersionCompatibility(reported);
      if (!compat.ok) {
        throw new CfIncompatibleError({ version: compat.version, range: compat.range });
      }
      return { version: compat.version, binPath: resolved.binPath };
    },

    async whoami() {
      const { stdout } = await execCf(["auth", "whoami", "--json", "-q"]);
      return parseJsonPayload(stdout, "auth whoami") ?? { authenticated: false };
    },

    async login({ onOutputLine } = {}) {
      await execCf(["auth", "login"], { interactive: true, onOutputLine });
    },

    async listAccounts() {
      const { stdout } = await execCf(["accounts", "list", "--per-page", "50", "-q"]);
      return extractResultList(parseJsonPayload(stdout, "accounts list"));
    },

    async listZones(accountId) {
      const args = ["zones", "list", "--per-page", "50", "-q"];
      if (accountId) args.push("--account-id", accountId);
      const { stdout } = await execCf(args, { accountId });
      return extractResultList(parseJsonPayload(stdout, "zones list"));
    },

    async listDnsRecords(zoneId, hostname, accountId) {
      const { stdout } = await execCf(
        ["dns", "records", "list", "-z", zoneId, "--name-exact", hostname, "--per-page", "100", "-q"],
        { accountId }
      );
      return extractResultList(parseJsonPayload(stdout, "dns records list"));
    },

    async listWorkers(accountId) {
      const { stdout } = await execCf(["workers", "list", "--per-page", "50", "-q"], { accountId });
      return extractResultList(parseJsonPayload(stdout, "workers list"));
    },

    async getWorker(accountId, workerName) {
      try {
        const { stdout } = await execCf(["workers", "get", workerName, "-q"], { accountId });
        return extractResultObject(parseJsonPayload(stdout, "workers get"), "workers get");
      } catch (error) {
        if (classifyCfError(error) === "not_found") return null;
        throw error;
      }
    },

    async listR2Buckets(accountId) {
      const { stdout } = await execCf(["r2", "buckets", "list", "--per-page", "100", "-q"], { accountId });
      const parsed = parseJsonPayload(stdout, "r2 buckets list");
      if (
        !Array.isArray(parsed) &&
        !Array.isArray(parsed?.result) &&
        !Array.isArray(parsed?.buckets) &&
        !Array.isArray(parsed?.result?.buckets)
      ) {
        throw new CfCommandError({ errorCode: "cf_unexpected_response", params: { command: "r2 buckets list" }, command: "r2 buckets list" });
      }
      return extractResultList(parsed);
    },

    async getR2Bucket(accountId, bucketName) {
      try {
        const { stdout } = await execCf(["r2", "buckets", "get", bucketName, "-q"], { accountId });
        return extractResultObject(parseJsonPayload(stdout, "r2 buckets get"), "r2 buckets get");
      } catch (error) {
        if (classifyCfError(error) === "not_found") return null;
        throw error;
      }
    },

    async createR2Bucket(accountId, bucketName) {
      const { stdout } = await execCf(["r2", "buckets", "create", "--name", bucketName, "-q"], { accountId });
      return extractResultObject(parseJsonPayload(stdout, "r2 buckets create"), "r2 buckets create");
    },

    async getR2ManagedDomain(accountId, bucketName) {
      const { stdout } = await execCf(["r2", "buckets", "domains", "managed", "get", bucketName, "-q"], { accountId });
      const parsed = extractResultObject(
        parseJsonPayload(stdout, "r2 buckets domains managed get"),
        "r2 buckets domains managed get"
      );
      if (typeof parsed.enabled !== "boolean") {
        throw new CfCommandError({ errorCode: "cf_unexpected_response", params: { command: "r2 buckets domains managed get" }, command: "r2 buckets domains managed get" });
      }
      return parsed;
    },

    async listR2CustomDomains(accountId, bucketName) {
      const { stdout } = await execCf(
        ["r2", "buckets", "domains", "custom", "list", "--bucket-name", bucketName, "-q"],
        { accountId }
      );
      const parsed = parseJsonPayload(stdout, "r2 buckets domains custom list");
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed?.domains)) return parsed.domains;
      if (Array.isArray(parsed?.result?.domains)) return parsed.result.domains;
      if (Array.isArray(parsed?.result)) return parsed.result;
      throw new CfCommandError({ errorCode: "cf_unexpected_response", params: { command: "r2 buckets domains custom list" }, command: "r2 buckets domains custom list" });
    },

    async listDurableObjectNamespaces(accountId) {
      const { stdout } = await execCf(["durable-objects", "namespaces", "list", "--per-page", "100", "-q"], { accountId });
      return extractResultList(parseJsonPayload(stdout, "durable-objects namespaces list"));
    },

    async deployPrebuilt({ buildDir, accountId, secretsFile, dryRun = false }) {
      const args = ["deploy", "--prebuilt", "--provision=false", "-q"];
      if (dryRun) args.push("--dry-run");
      if (secretsFile) args.push("--secrets-file", secretsFile);
      return execCf(args, { runCwd: buildDir, accountId: accountId ?? null });
    },

    async checkTriggersDryRun({ buildDir, accountId }) {
      const args = ["workers", "triggers", "deploy", "--prebuilt", "--dry-run", "-q"];
      return execCf(args, { runCwd: buildDir, accountId: accountId ?? null });
    },

    async deployTriggers({ buildDir, accountId }) {
      const args = ["workers", "triggers", "deploy", "--prebuilt", "-q"];
      return execCf(args, { runCwd: buildDir, accountId: accountId ?? null });
    },
  };
}
