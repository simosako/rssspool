import { execFile, spawn } from "node:child_process";
import { access, constants, lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const pinnedCfVersion = "1.4.0";

export class CfMissingError extends Error {
  constructor(message) {
    super(message);
    this.name = "CfMissingError";
  }
}

export class CfCommandError extends Error {
  constructor(message, { code, statusCode, apiCode, kind, command } = {}) {
    super(message);
    this.name = "CfCommandError";
    this.exitCode = code ?? 1;
    this.statusCode = statusCode;
    this.apiCode = apiCode;
    this.kind = kind;
    this.command = command;
  }
}

export function redactText(text, extraSecrets = []) {
  let output = String(text ?? "");
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.length >= 6) {
      output = output.split(secret).join("[REDACTED]");
    }
  }
  output = output.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]*@)/gi, "$1[REDACTED]@");
  output = output.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
  output = output.replace(/(CLOUDFLARE_API_TOKEN\s*=\s*)(\S+)/gi, "$1[REDACTED]");
  output = output.replace(/(RSSSPOOL_PUBLISH_TOKEN\s*=\s*)(\S+)/gi, "$1[REDACTED]");
  output = output.replace(/(PUBLISH_TOKEN["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, "$1[REDACTED]");
  return output;
}

function isPathInside(parent, candidate) {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
}

async function isNodeScript(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  try {
    const content = await readFile(filePath, "utf8");
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    return firstLine.startsWith("#!") && /\bnode\b/.test(firstLine);
  } catch {
    return false;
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
      throw new CfMissingError(
        `Local Cloudflare CLI (cf) in node_modules could not be read. Reinstall project dependencies with "npm install".`
      );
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

  throw new CfMissingError(
    `Local Cloudflare CLI (cf) was not found in node_modules. Run "npm install" in this project directory to install the required cf@${pinnedCfVersion} dependency (global cf on PATH is intentionally not used).`
  );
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
        return {
          message: redactText(parsed.error.message ?? "Cloudflare CLI command failed.", extraSecrets),
          statusCode: typeof parsed.error.statusCode === "number" ? parsed.error.statusCode
            : typeof parsed.error.status === "number" ? parsed.error.status
            : undefined,
          apiCode: typeof parsed.error.code === "number" ? parsed.error.code : undefined,
          kind: typeof parsed.error.kind === "string" ? parsed.error.kind : undefined,
        };
      }
    } catch {
      continue;
    }
  }
  const fallback = lines.at(-1) ?? "Cloudflare CLI command failed.";
  const statusMatch = fallback.match(/\b(401|403|404|409|422|500|502|503)\b/);
  const codeMatch = fallback.match(/\[code:\s*(\d+)\]/i) ?? fallback.match(/\bcode\s*[:=]\s*(\d+)\b/i);
  return {
    message: redactText(fallback, extraSecrets),
    statusCode: statusMatch ? Number(statusMatch[1]) : undefined,
    apiCode: codeMatch ? Number(codeMatch[1]) : undefined,
    kind: undefined,
  };
}

export function classifyCfError(error) {
  const statusCode = error?.statusCode;
  const apiCode = error?.apiCode;
  const message = String(error?.message ?? "");
  if (apiCode === 10042 || /enable r2|r2 is not enabled|r2 subscription/i.test(message)) {
    return "r2_not_enabled";
  }
  if (statusCode === 404 || apiCode === 10006 || apiCode === 10007 || apiCode === 10003 || /not found|does not exist|no such bucket/i.test(message)) {
    return "not_found";
  }
  if (statusCode === 401 || /not logged in|invalid.*token|authentication error|unable to authenticate|token.*expired|token.*disabled/i.test(message)) {
    return "unauthenticated";
  }
  if (statusCode === 403 || apiCode === 9109 || apiCode === 10000 || /permission|unauthorized|forbidden|not authorized|access denied/i.test(message)) {
    return "forbidden";
  }
  return "error";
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
        throw new CfCommandError(`Failed to parse JSON output from cf ${commandLabel}.`);
      }
    }
    throw new CfCommandError(`Failed to parse JSON output from cf ${commandLabel}.`);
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
    throw new CfCommandError(`Unexpected JSON object response from cf ${commandLabel}.`);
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
        throw new CfCommandError(parsed.message, {
          code: response.code,
          statusCode: response.statusCode ?? parsed.statusCode,
          apiCode: response.apiCode ?? parsed.apiCode,
          kind: parsed.kind,
          command: args[0],
        });
      }
      return { stdout: response.stdout ?? "", stderr: response.stderr ?? "" };
    }

    const resolved = await resolveLocalCf(cwd);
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
        const forward = (chunk, isErr) => {
          const text = chunk.toString();
          if (isErr) stderr += text;
          else stdout += text;
          if (onOutputLine) {
            for (const line of text.split(/\r?\n/)) {
              const cleaned = redactText(line.trim(), extraSecrets);
              if (cleaned && !cleaned.startsWith("🍊") && !/^─+$/.test(cleaned)) {
                onOutputLine(cleaned);
              }
            }
          }
        };
        child.stdout.on("data", (chunk) => forward(chunk, false));
        child.stderr.on("data", (chunk) => forward(chunk, true));
        child.on("error", rejectPromise);
        child.on("close", (code) => {
          if (code !== 0) {
            const parsed = parseStructuredError(stderr, stdout, extraSecrets);
            rejectPromise(new CfCommandError(parsed.message, {
              code: code ?? 1,
              statusCode: parsed.statusCode,
              apiCode: parsed.apiCode,
              kind: parsed.kind,
              command: args[0],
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
      throw new CfCommandError(parsed.message, {
        code: typeof error.code === "number" ? error.code : 1,
        statusCode: parsed.statusCode,
        apiCode: parsed.apiCode,
        kind: parsed.kind,
        command: args[0],
      });
    }
  }

  return {
    async checkInstalled() {
      if (runner) {
        const res = await execCf(["--version", "-q"]);
        const match = res.stdout.trim().match(/\d+\.\d+\.\d+/);
        return { version: match ? match[0] : res.stdout.trim() || pinnedCfVersion, binPath: "mock" };
      }
      const resolved = await resolveLocalCf(cwd);
      const res = await execCf(["--version", "-q"]);
      const match = res.stdout.trim().match(/\d+\.\d+\.\d+/);
      return { version: match ? match[0] : resolved.version ?? "unknown", binPath: resolved.binPath };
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
        throw new CfCommandError("Unexpected JSON response from cf r2 buckets list.");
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
        throw new CfCommandError("Unexpected JSON response from cf r2 buckets domains managed get.");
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
      throw new CfCommandError("Unexpected JSON response from cf r2 buckets domains custom list.");
    },

    async listDurableObjectNamespaces(accountId) {
      const { stdout } = await execCf(["durable-objects", "namespaces", "list", "--per-page", "100", "-q"], { accountId });
      return extractResultList(parseJsonPayload(stdout, "durable-objects namespaces list"));
    },

    async listWorkerSecrets(accountId, workerName) {
      try {
        const { stdout } = await execCf(["workers", "secrets", "list", "--worker", workerName, "-q"], { accountId });
        return extractResultList(parseJsonPayload(stdout, "workers secrets list"));
      } catch (error) {
        if (classifyCfError(error) === "not_found") return [];
        throw error;
      }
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
  };
}
