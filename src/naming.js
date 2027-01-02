import { AppError } from "./i18n.js";

export const episodeUrlVariables = ["id", "year", "month", "day", "episode", "season", "slug"];

export const listPathPattern = /^page-(?:[2-9]|[1-9]\d+)\.html$/;
export const hiddenKeyPattern = /^[0-9a-f]{32}$/;
export const legacyHiddenPathPattern = /^episodes\/([0-9a-f]{32})\.html$/;
export const legacyEpisodePathPattern = /^episodes\/[0-9a-f]{32}\.html$/;

export function listPath(page) {
  return page === 1 ? "index.html" : `page-${page}.html`;
}

const episodeUrlVariablePattern = /\{([a-z]+)\}/g;
const episodeSegmentPattern = /^[\p{L}\p{N}._-]+$/u;
const unsafeRedirectPathPattern = /[\p{Cc}\\%?#\s]/u;
const maxSlugLength = 80;
const maxEpisodeNumberLength = 15;
const maxSegmentBytes = 255;
const maxPathBytes = 1024;
const maxRedirects = 10000;
const pathPlaceholder = "\uE000";
const reservedEpisodePaths = new Set([
  ".rssspool",
  "index.html",
  "style.css",
  "manifest.json",
  "redirects.txt",
  "current",
  "publish",
]);

const encoder = new TextEncoder();

function byteLength(value) {
  return encoder.encode(value).length;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

const months = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const timeZones = {
  ut: 0, utc: 0, gmt: 0, z: 0,
  edt: -240, est: -300, cdt: -300, cst: -360,
  mdt: -360, mst: -420, pdt: -420, pst: -480,
};

const rfc822DatePattern = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)\s*,\s*)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(ut|utc|gmt|z|est|edt|cst|cdt|mst|mdt|pst|pdt|[+-]\d{2}:?\d{2})$/i;
const iso8601DatePattern = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})$/i;

function parseOffsetMinutes(zone) {
  const named = timeZones[zone.toLowerCase()];
  if (named !== undefined) return named;
  const sign = zone[0] === "-" ? -1 : 1;
  const digits = zone.slice(1).replace(":", "");
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4));
  if (hours > 23 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

function toUtcTimestamp(year, month, day, hour, minute, second, millisecond, offsetMinutes) {
  if (hour > 23 || minute > 59 || second > 59 || day < 1 || day > 31) return null;
  const localAsUtc = Date.UTC(year, month, day, hour, minute, second, millisecond);
  const check = new Date(localAsUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) {
    return null;
  }
  return localAsUtc - offsetMinutes * 60_000;
}

function parseTimestamp(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const rfc822 = rfc822DatePattern.exec(trimmed);
  if (rfc822) {
    const [, rawDay, rawMonth, rawYear, rawHour, rawMinute, rawSecond = "0", zone] = rfc822;
    const offset = parseOffsetMinutes(zone);
    if (offset === null) return null;
    const numericYear = Number(rawYear);
    const year = rawYear.length === 2 ? (numericYear < 50 ? 2000 + numericYear : 1900 + numericYear) : numericYear;
    return toUtcTimestamp(
      year,
      months[rawMonth.toLowerCase()],
      Number(rawDay),
      Number(rawHour),
      Number(rawMinute),
      Number(rawSecond),
      0,
      offset
    );
  }
  const iso8601 = iso8601DatePattern.exec(trimmed);
  if (!iso8601) return null;
  const [, rawYear, rawMonth, rawDay, rawHour, rawMinute, rawSecond = "0", rawMs = "0", zone] = iso8601;
  const offset = parseOffsetMinutes(zone);
  if (offset === null) return null;
  const millisecond = Number(rawMs.padEnd(3, "0").slice(0, 3));
  return toUtcTimestamp(
    Number(rawYear),
    Number(rawMonth) - 1,
    Number(rawDay),
    Number(rawHour),
    Number(rawMinute),
    Number(rawSecond),
    millisecond,
    offset
  );
}

const maxFutureSkewMs = 15 * 60 * 1000;

export function parseBuildDate(value, now = Date.now()) {
  const timestamp = parseTimestamp(value);
  if (timestamp === null || !Number.isFinite(now) || timestamp > now + maxFutureSkewMs) return null;
  return timestamp;
}

export function normalizeEpisodeNumber(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const normalized = trimmed.replace(/^0+(?=\d)/, "");
  if (normalized === "0" || normalized.length > maxEpisodeNumberLength) return null;
  return normalized;
}

export function slugifyTitle(title) {
  if (typeof title !== "string") return null;
  const cleaned = title.normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const slug = Array.from(cleaned).slice(0, maxSlugLength).join("").replace(/-+$/g, "");
  return slug || null;
}

export async function identifierKey(id) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(id));
  return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function normalizeHiddenEntries(values) {
  const keys = [];
  for (const value of values) {
    if (typeof value !== "string") return null;
    if (value.startsWith("id:")) {
      if (!hiddenKeyPattern.test(value.slice(3))) return null;
      keys.push(value);
      continue;
    }
    const legacy = legacyHiddenPathPattern.exec(value);
    if (!legacy) return null;
    keys.push(`id:${legacy[1]}`);
  }
  return [...new Set(keys)].sort();
}

const listNamespacePattern = /^page-\d+\.html$/;

export function isReservedEpisodePath(path) {
  const root = path.split("/", 1)[0];
  return reservedEpisodePaths.has(root) || listNamespacePattern.test(root);
}

export function isValidEpisodePath(path) {
  if (typeof path !== "string" || !path.endsWith(".html") || path === ".html") return false;
  if (path.length > maxPathBytes || byteLength(path) > maxPathBytes) return false;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !episodeSegmentPattern.test(segment))) {
    return false;
  }
  return segments.every((segment) => byteLength(segment) <= maxSegmentBytes);
}

function patternVariables(pattern) {
  const names = new Set();
  for (const [, name] of pattern.matchAll(episodeUrlVariablePattern)) names.add(name);
  return names;
}

function validatePatternShape(pattern) {
  if (typeof pattern !== "string" || pattern.length < 8 || !pattern.startsWith("/") || !pattern.endsWith(".html")) {
    throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
  }
  if (/[\p{Cc}\\%?#\s]/u.test(pattern) || pattern.includes(pathPlaceholder)) {
    throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
  }
  const names = [...patternVariables(pattern)];
  if (!names.length || names.some((name) => !episodeUrlVariables.includes(name))) {
    throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
  }
  const masked = pattern.replace(episodeUrlVariablePattern, pathPlaceholder);
  if (/[{}]/.test(masked) || isReservedEpisodePath(masked.slice(1))) {
    throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
  }
  for (const segment of masked.slice(1).split("/")) {
    if (!segment || segment === "." || segment === "..") {
      throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
    }
    if (!episodeSegmentPattern.test(segment.replaceAll(pathPlaceholder, "x"))) {
      throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
    }
    if (byteLength(segment.replaceAll(pathPlaceholder, "9".repeat(maxEpisodeNumberLength))) > maxSegmentBytes) {
      throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
    }
  }
  if (byteLength(masked.replaceAll(pathPlaceholder, "9".repeat(maxEpisodeNumberLength))) > maxPathBytes) {
    throw new AppError("config_invalid_episode_url_pattern", { field: "episodeUrlPattern" });
  }
  return pattern;
}

export function validateEpisodeUrlPattern(value) {
  if (value === undefined) return undefined;
  return validatePatternShape(value);
}

export function episodeNamingValues(episode) {
  const timestamp = parseTimestamp(episode.date);
  const id = typeof episode.key === "string" ? episode.key.slice(0, 12) : null;
  return {
    id,
    year: timestamp !== null ? String(new Date(timestamp).getUTCFullYear()) : null,
    month: timestamp !== null ? pad2(new Date(timestamp).getUTCMonth() + 1) : null,
    day: timestamp !== null ? pad2(new Date(timestamp).getUTCDate()) : null,
    episode: normalizeEpisodeNumber(episode.episode),
    season: normalizeEpisodeNumber(episode.season),
    slug: slugifyTitle(episode.title),
  };
}

export function episodeCandidatePath(pattern, values) {
  if (pattern === undefined) {
    const stem = values.episode ?? values.id;
    if (!stem) return null;
    const prefix = values.season ? `s${values.season}-` : "";
    return values.episode ? `${prefix}ep${values.episode}.html` : `${prefix}${values.id}.html`;
  }
  for (const name of patternVariables(pattern)) {
    if (!values[name]) return `${values.id}.html`;
  }
  return pattern.slice(1).replace(episodeUrlVariablePattern, (_, name) => values[name]);
}

async function namingFingerprint(pattern, values) {
  const used = pattern === undefined ? ["season", "episode"] : [...patternVariables(pattern)];
  return sha256Hex(JSON.stringify([pattern ?? "", ...used.map((name) => values[name] ?? null)]));
}

function withPathSuffix(path, shortId) {
  const index = path.lastIndexOf(".html");
  return `${path.slice(0, index)}-${shortId}.html`;
}

function compareUtf8(a, b) {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return left.length - right.length;
}

export function validateEpisodePath(path) {
  if (!isValidEpisodePath(path)) throw new AppError("naming_invalid_path", { path });
  if (isReservedEpisodePath(path)) throw new AppError("naming_reserved_path", { path });
}

export async function assignEpisodePaths(episodes, pattern, previous = new Map()) {
  validateEpisodeUrlPattern(pattern);
  const computed = new Map();
  for (const episode of episodes) {
    if (!hiddenKeyPattern.test(episode.key ?? "")) {
      if (typeof episode.id !== "string" || !episode.id) throw new AppError("naming_missing_identifier");
      episode.key = await identifierKey(episode.id);
    }
    const values = episodeNamingValues(episode);
    const path = episodeCandidatePath(pattern, values);
    if (!path) throw new AppError("naming_missing_identifier");
    validateEpisodePath(path);
    computed.set(episode.id, { path, fingerprint: await namingFingerprint(pattern, values) });
  }
  const assignments = new Map();
  const used = new Set();
  for (const episode of episodes) {
    const previousRow = previous.get(episode.id);
    const next = computed.get(episode.id);
    if (previousRow && previousRow.fingerprint === next.fingerprint) {
      assignments.set(episode.id, previousRow.path);
      used.add(previousRow.path);
    }
  }
  const pending = episodes
    .filter(({ id }) => !assignments.has(id))
    .sort((a, b) => compareUtf8(a.id, b.id));
  for (const episode of pending) {
    const { path } = computed.get(episode.id);
    let candidate = used.has(path) ? withPathSuffix(path, episode.key.slice(0, 12)) : path;
    if (used.has(candidate)) throw new AppError("naming_path_conflict", { path: candidate });
    validateEpisodePath(candidate);
    assignments.set(episode.id, candidate);
    used.add(candidate);
  }
  assertNoFileDirectoryConflicts(assignments);
  let renamed = false;
  let rekeyed = false;
  let changed = assignments.size !== previous.size;
  const rows = [];
  for (const [id, path] of assignments) {
    const previousRow = previous.get(id);
    const fingerprint = computed.get(id).fingerprint;
    rows.push([id, path, fingerprint]);
    if (!previousRow || previousRow.path !== path || previousRow.fingerprint !== fingerprint) changed = true;
    if (previousRow && previousRow.path !== path) renamed = true;
    if (previousRow && previousRow.fingerprint !== fingerprint) rekeyed = true;
  }
  for (const episode of episodes) episode.path = assignments.get(episode.id);
  return { rows, renamed, rekeyed, changed };
}

export function assertNoFileDirectoryConflicts(assignments) {
  const paths = assignments instanceof Map ? [...assignments.values()] : assignments;
  const pathSet = new Set(paths);
  for (const path of paths) {
    let index = path.indexOf("/");
    while (index !== -1) {
      const prefix = path.slice(0, index);
      if (pathSet.has(prefix)) throw new AppError("naming_dir_conflict", { path: prefix });
      index = path.indexOf("/", index + 1);
    }
  }
}

export function encodeEpisodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function decodeSitePath(pathname) {
  if (pathname === "/") return "index.html";
  if (!pathname.startsWith("/") || pathname.length < 2 || pathname.endsWith("/")) return null;
  const segments = [];
  for (const raw of pathname.slice(1).split("/")) {
    if (!raw) return null;
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (encodeURIComponent(decoded) !== raw) return null;
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\") || /\p{Cc}/u.test(decoded)) {
      return null;
    }
    segments.push(decoded);
  }
  return segments.join("/");
}

function validateRedirectPath(value, { allowRoot }) {
  if (typeof value !== "string") return false;
  if (value === "/") return allowRoot;
  if (!value.startsWith("/") || value.endsWith("/") || value.includes("//")) return false;
  if (value.length > maxPathBytes || byteLength(value) > maxPathBytes) return false;
  if (unsafeRedirectPathPattern.test(value)) return false;
  return value.slice(1).split("/").every((segment) => {
    if (!segment || segment === "." || segment === ".." || byteLength(segment) > maxSegmentBytes) return false;
    return episodeSegmentPattern.test(segment);
  });
}

function parseRedirectLine(line, lineNumber) {
  const parts = line.split(" -> ");
  if (parts.length !== 2 || !validateRedirectPath(parts[0], { allowRoot: false }) || !validateRedirectPath(parts[1], { allowRoot: true })) {
    throw new AppError("config_redirects_format", { line: lineNumber });
  }
  return { from: parts[0], to: parts[1] };
}

export function parseRedirectsText(text) {
  if (typeof text !== "string" || /[\p{Cc}]/u.test(text.replace(/\r?\n/g, ""))) {
    throw new AppError("config_redirects_format", { line: 0 });
  }
  const rules = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    rules.push(parseRedirectLine(line, i + 1));
  }
  return rules;
}

const managedRedirectPaths = new Set(["current", "manifest.json", "redirects.txt", "publish"]);

function redirectRelative(path) {
  return path === "/" ? "index.html" : path.slice(1);
}

function isManagedRedirectPath(relative) {
  return managedRedirectPaths.has(relative) || relative.startsWith("publish/");
}

export function validateRedirects(rules, generatedPaths) {
  if (rules.length > maxRedirects) {
    throw new AppError("config_redirects_limit", { max: maxRedirects });
  }
  const generated = generatedPaths instanceof Set ? generatedPaths : new Set(generatedPaths);
  const sources = new Set();
  for (const { from, to } of rules) {
    if (sources.has(from)) throw new AppError("config_redirects_duplicate", { path: from });
    sources.add(from);
    const source = redirectRelative(from);
    const target = redirectRelative(to);
    if (isManagedRedirectPath(source)) throw new AppError("config_redirects_admin_path", { path: from });
    if (isReservedEpisodePath(source) || generated.has(source)) {
      throw new AppError("config_redirects_page_conflict", { path: from });
    }
    if (to !== "/") {
      if (isManagedRedirectPath(target)) throw new AppError("config_redirects_admin_path", { path: to });
      if (!target.endsWith(".html")) throw new AppError("config_redirects_target", { path: to });
    }
  }
  for (const { from, to } of rules) {
    if (sources.has(to)) throw new AppError("config_redirects_chain", { path: from });
  }
}

export function generatedRedirectPaths(episodes) {
  return ["index.html", "style.css", ...episodes.map(({ path }) => path)];
}

export function redirectsEqual(a, b) {
  return JSON.stringify(sortRedirects(a)) === JSON.stringify(sortRedirects(b));
}

function sortRedirects(redirects) {
  return Object.keys(redirects ?? {}).sort().map((key) => [key, redirects[key]]);
}
