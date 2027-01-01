import { resolveSiteLanguage } from "./i18n.js";
import { isReservedEpisodePath, isValidEpisodePath, listPath, listPathPattern, redirectsEqual } from "./naming.js";
import { defaultPodcastLabel, episodeSocialImage, paginate, visibleEpisodes } from "./site.js";

export const htmlFormat = 4;

const versionIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function isVersionId(value) {
  return typeof value === "string" && versionIdPattern.test(value);
}

export function isPublicPath(path) {
  return path === "index.html" || path === "style.css" ||
    (typeof path === "string" && (listPathPattern.test(path) || (isValidEpisodePath(path) && !isReservedEpisodePath(path))));
}

export function isOwnedKey(key, version) {
  if (!isVersionId(version) || typeof key !== "string") return false;
  const prefix = `${version}/`;
  if (!key.startsWith(prefix)) return false;
  const suffix = key.slice(prefix.length);
  return suffix === "manifest.json" || isPublicPath(suffix);
}

export function formatCurrent(version) {
  if (!isVersionId(version)) throw new Error("Invalid version identifier");
  return JSON.stringify({ format: 2, version });
}

export function parseCurrent(raw) {
  if (typeof raw !== "string" || !raw) return null;
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.format === 2 && isVersionId(parsed.version)) {
        return { format: 2, version: parsed.version };
      }
    } catch {}
    return null;
  }
  if (isVersionId(raw)) return { format: 1, version: raw };
  return null;
}

function validateManifestRedirects(redirects) {
  if (!redirects || typeof redirects !== "object" || Array.isArray(redirects)) return null;
  const entries = Object.entries(redirects);
  if (entries.length > 10000) return null;
  for (const [from, to] of entries) {
    if (typeof to !== "string" || !from.startsWith("/") || !to.startsWith("/")) return null;
    if (from.includes("//") || to.includes("//")) return null;
    if (/[\p{Cc}\\%?#\s]/u.test(from) || /[\p{Cc}\\%?#\s]/u.test(to)) return null;
  }
  return { ...redirects };
}

export function buildManifest(version, fileOwners, redirects = {}) {
  if (!isVersionId(version)) throw new Error("Invalid version identifier");
  const versionIndex = new Map();
  const versions = [];
  const entries = [...fileOwners].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const files = {};
  for (const [path, owner] of entries) {
    if (!isPublicPath(path) || !isVersionId(owner)) {
      throw new Error(`Invalid manifest entry: ${path}`);
    }
    let index = versionIndex.get(owner);
    if (index === undefined) {
      index = versions.length;
      versionIndex.set(owner, index);
      versions.push(owner);
    }
    files[path] = index;
  }
  const manifest = { format: 2, version, versions, files };
  if (Object.keys(redirects).length) {
    if (!validateManifestRedirects(redirects)) throw new Error("Invalid manifest redirects");
    manifest.redirects = redirects;
  }
  return manifest;
}

export function parseManifest(raw, expectedVersion) {
  if (typeof raw !== "string" || !raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (parsed.format !== 2 || !isVersionId(parsed.version)) return null;
  if (expectedVersion !== undefined && parsed.version !== expectedVersion) return null;
  if (!Array.isArray(parsed.versions) || !parsed.versions.every(isVersionId)) return null;
  if (!parsed.files || typeof parsed.files !== "object" || Array.isArray(parsed.files)) return null;
  for (const [path, index] of Object.entries(parsed.files)) {
    if (!isPublicPath(path) || !Number.isInteger(index) || index < 0 || index >= parsed.versions.length) {
      return null;
    }
  }
  if (parsed.redirects !== undefined && !validateManifestRedirects(parsed.redirects)) return null;
  return parsed;
}

export function resolveManifestKey(manifest, path) {
  if (!manifest || !isPublicPath(path) || !Object.hasOwn(manifest.files, path)) return null;
  const index = manifest.files[path];
  if (!Number.isInteger(index) || index < 0 || index >= manifest.versions.length) return null;
  const owner = manifest.versions[index];
  if (!isVersionId(owner)) return null;
  return `${owner}/${path}`;
}

export function resolveManifestPath(raw, expectedVersion, path) {
  if (typeof raw !== "string" || !raw || !isPublicPath(path)) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (parsed.format !== 2 || parsed.version !== expectedVersion || !isVersionId(parsed.version)) return null;
  if (!Array.isArray(parsed.versions) || !parsed.files || typeof parsed.files !== "object" || Array.isArray(parsed.files)) {
    return null;
  }
  return resolveManifestKey(parsed, path);
}

export function manifestKeys(manifest) {
  const keys = [`${manifest.version}/manifest.json`];
  for (const [path, index] of Object.entries(manifest.files)) {
    keys.push(`${manifest.versions[index]}/${path}`);
  }
  return keys;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function indexFingerprint(format, info, episodes, theme, html = htmlFormat) {
  const input = [
    "index",
    format,
    html,
    resolveSiteLanguage(theme.language, info.language),
    theme.title ?? info.title,
    theme.siteUrl ?? null,
    info.cover ?? null,
    info.author ?? "",
    info.description ?? "",
    episodes.map((episode) => [episode.path, episode.title, episode.date]),
  ];
  if (theme.podcastLabel !== undefined && theme.podcastLabel !== defaultPodcastLabel) {
    input.push(theme.podcastLabel);
  }
  return sha256Hex(JSON.stringify(input));
}

export function cssFingerprint(format, theme) {
  return sha256Hex(JSON.stringify(["css", format, theme.css]));
}

export function listFingerprint(format, info, episodes, theme, list, html = htmlFormat) {
  const { page, pages, start, end } = list;
  if (pages === 1) return indexFingerprint(format, info, episodes, theme, html);
  const input = [
    "list",
    format,
    html,
    resolveSiteLanguage(theme.language, info.language),
    theme.title ?? info.title,
    theme.siteUrl ?? null,
    info.cover ?? null,
    info.description ?? "",
    page,
    pages,
    episodes.slice(start, end).map((episode) => [episode.path, episode.title, episode.date]),
  ];
  if (page === 1) {
    input.push(info.author ?? "", episodes.length);
    if (theme.podcastLabel !== undefined && theme.podcastLabel !== defaultPodcastLabel) {
      input.push(theme.podcastLabel);
    }
  }
  return sha256Hex(JSON.stringify(input));
}

export function episodeFingerprint(format, info, episode, theme, html = htmlFormat) {
  return sha256Hex(JSON.stringify([
    "episode",
    format,
    html,
    resolveSiteLanguage(theme.language, info.language),
    theme.title ?? info.title,
    theme.siteUrl ?? null,
    info.cover ?? null,
    episodeSocialImage(info, episode) ?? null,
    episode.path,
    episode.title,
    episode.date,
    episode.audio ?? null,
    episode.description,
    episode.links ?? [],
  ]));
}

export async function planPublication({ version, format, htmlFormat: html = htmlFormat, info, episodes, theme, baseVersion, publishedFiles, redirects = {}, previousRedirects = {}, regenerateAll = false }) {
  const canReuse = isVersionId(baseVersion) && publishedFiles instanceof Map;
  const visible = visibleEpisodes(episodes, theme.hiddenEpisodes);
  const positionOf = new Map(episodes.map((episode, index) => [episode, index]));
  const cssFp = await cssFingerprint(format, theme);
  const reuseOwner = (path, fingerprint) => {
    if (!canReuse) return null;
    if (regenerateAll && path.endsWith(".html")) return null;
    const entry = publishedFiles.get(path);
    if (entry && isVersionId(entry.owner_version) && entry.fingerprint === fingerprint) {
      return entry.owner_version;
    }
    return null;
  };
  const fileOwners = new Map();
  const dirtyLists = [];
  for (const list of paginate(visible.length, theme.episodesPerPage)) {
    const path = listPath(list.page);
    const fingerprint = await listFingerprint(format, info, visible, theme, list, html);
    const owner = reuseOwner(path, fingerprint);
    fileOwners.set(path, owner ?? version);
    if (owner) continue;
    const first = list.end > list.start ? positionOf.get(visible[list.start]) : episodes.length;
    const last = list.end > list.start ? positionOf.get(visible[list.end - 1]) + 1 : first;
    dirtyLists.push({ page: list.page, pages: list.pages, total: list.total, path, start: first, end: last, fingerprint });
  }

  const reusedCssOwner = reuseOwner("style.css", cssFp);
  const css = {
    dirty: !reusedCssOwner,
    fingerprint: cssFp,
    ownerVersion: reusedCssOwner ?? version,
  };
  fileOwners.set("style.css", css.ownerVersion);

  const dirtyEpisodes = [];
  const chunkSize = 64;
  for (let i = 0; i < visible.length; i += chunkSize) {
    const slice = visible.slice(i, i + chunkSize);
    const fingerprints = await Promise.all(
      slice.map((episode) => episodeFingerprint(format, info, episode, theme, html))
    );
    for (let j = 0; j < slice.length; j++) {
      const episode = slice[j];
      const fingerprint = fingerprints[j];
      const owner = reuseOwner(episode.path, fingerprint);
      if (owner) {
        fileOwners.set(episode.path, owner);
      } else {
        fileOwners.set(episode.path, version);
        dirtyEpisodes.push({ id: episode.id, path: episode.path, fingerprint });
      }
    }
  }

  const removedPaths = [];
  if (canReuse) {
    for (const path of publishedFiles.keys()) {
      if (!fileOwners.has(path)) removedPaths.push(path);
    }
  }

  const manifest = JSON.stringify(buildManifest(version, fileOwners, redirects));
  const redirectsChanged = !redirectsEqual(redirects, previousRedirects);
  const changed = dirtyLists.length > 0 || css.dirty || dirtyEpisodes.length > 0 || removedPaths.length > 0 || redirectsChanged;
  return {
    changed,
    dirtyLists,
    css,
    dirtyEpisodes,
    removedPaths,
    manifest,
  };
}

export function planGarbageCollection({ currentR2, versions, ownedKeys, bucketKeys }) {
  const currentRows = versions.filter((row) => row.role === "current");
  if (currentR2) {
    if (currentRows.length !== 1 || currentRows[0].version !== currentR2.version || currentRows[0].format !== currentR2.format) {
      return { ok: false, reason: "current_mismatch", candidates: [], protectedKeys: new Set(), unmanaged: [] };
    }
  } else if (currentRows.length > 0) {
    return { ok: false, reason: "current_mismatch", candidates: [], protectedKeys: new Set(), unmanaged: [] };
  }

  const protectedKeys = new Set();
  for (const row of versions) {
    if (!isVersionId(row.version)) {
      return { ok: false, reason: "invalid_version", candidates: [], protectedKeys: new Set(), unmanaged: [] };
    }
    if (row.format === 2) {
      const manifest = parseManifest(row.manifest, row.version);
      if (!manifest) {
        return { ok: false, reason: "invalid_manifest", candidates: [], protectedKeys: new Set(), unmanaged: [] };
      }
      for (const key of manifestKeys(manifest)) protectedKeys.add(key);
      if (row.role === "staging") {
        for (const entry of ownedKeys) {
          if (entry.version === row.version) protectedKeys.add(entry.key);
        }
      }
    } else if (row.format === 1) {
      for (const entry of ownedKeys) {
        if (entry.version === row.version) protectedKeys.add(entry.key);
      }
      if (row.manifest) {
        let paths;
        try {
          paths = JSON.parse(row.manifest);
        } catch {
          return { ok: false, reason: "invalid_manifest", candidates: [], protectedKeys: new Set(), unmanaged: [] };
        }
        if (!Array.isArray(paths) || !paths.every(isPublicPath)) {
          return { ok: false, reason: "invalid_manifest", candidates: [], protectedKeys: new Set(), unmanaged: [] };
        }
        for (const path of paths) protectedKeys.add(`${row.version}/${path}`);
      }
    } else {
      return { ok: false, reason: "invalid_format", candidates: [], protectedKeys: new Set(), unmanaged: [] };
    }
  }

  const candidates = [];
  const ownedSet = new Set();
  const unmanagedSet = new Set();
  for (const entry of ownedKeys) {
    if (!isOwnedKey(entry.key, entry.version)) {
      unmanagedSet.add(entry.key);
      continue;
    }
    ownedSet.add(entry.key);
    if (!protectedKeys.has(entry.key)) {
      candidates.push(entry.key);
    }
  }
  if (bucketKeys) {
    for (const key of bucketKeys) {
      if (key !== "current" && !ownedSet.has(key)) {
        unmanagedSet.add(key);
      }
    }
  }

  return {
    ok: true,
    candidates: candidates.sort(),
    protectedKeys,
    unmanaged: [...unmanagedSet].sort(),
  };
}

const r2InternalErrorCode = 10001;
const r2WriteRetryDelays = [200, 500, 1000];

const r2InternalErrorPattern = /\S \(10001\)$/;

export function isR2InternalError(error) {
  return error instanceof Error && typeof error.message === "string" && r2InternalErrorPattern.test(error.message);
}

export class R2WriteError extends Error {
  constructor(details, cause) {
    super("r2_put_failed", { cause });
    this.details = details;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryR2Write(write, { wait = sleep, onRetry } = {}) {
  let retries = 0;
  while (true) {
    try {
      return await write();
    } catch (error) {
      const code = isR2InternalError(error) ? r2InternalErrorCode : undefined;
      if (code && retries < r2WriteRetryDelays.length) {
        const delayMs = r2WriteRetryDelays[retries];
        retries++;
        onRetry?.({ operation: "r2_put", retries, code });
        await wait(delayMs);
        continue;
      }
      throw new R2WriteError({ operation: "r2_put", retries, ...(code ? { code } : {}) }, error);
    }
  }
}
