import { DurableObject } from "cloudflare:workers";
import { requestFeed, mergeEpisodes } from "./feed.js";
import { AppError, resolveSiteLanguage } from "./i18n.js";
import {
  assignEpisodePaths,
  decodeSitePath,
  encodeEpisodePath,
  generatedRedirectPaths,
  legacyEpisodePathPattern,
  parseRedirectsText,
  validateRedirects,
} from "./naming.js";
import {
  currentDoSchemaVersion,
  currentR2Format,
  formatCurrent,
  htmlFormat,
  isOwnedKey,
  isPublicPath,
  parseCurrent,
  parseManifest,
  planGarbageCollection,
  planPublication,
  R2WriteError,
  resolveManifestKey,
  retryR2Write,
} from "./publication.js";
import { appearance, episodePage, listPage, visibleEpisodes } from "./site.js";

const batchSize = 20;
const parserVersion = 5;
export { currentDoSchemaVersion, currentR2Format };

function readSchemaVersion(sql) {
  const tableExists = sql.exec(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'"
  ).toArray().length > 0;
  if (!tableExists) return 0;
  const row = sql.exec("SELECT version FROM schema_version WHERE id = 1").toArray()[0];
  const value = Number(row?.version ?? 0);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("invalid_schema_version");
  }
  return value;
}

function setSchemaVersion(sql, version) {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("invalid_schema_version");
  }
  sql.exec("CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)");
  sql.exec("INSERT OR REPLACE INTO schema_version VALUES (1, ?)", version);
}

function initializeV1Schema(sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS episodes (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS episode_paths (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS feed (id INTEGER PRIMARY KEY, data TEXT NOT NULL, validators TEXT NOT NULL, pending INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS published_style (id INTEGER PRIMARY KEY, hash BLOB NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS versions (version TEXT PRIMARY KEY, format INTEGER NOT NULL, role TEXT NOT NULL, manifest TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS published_files (path TEXT PRIMARY KEY, owner_version TEXT NOT NULL, fingerprint TEXT NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS owned_keys (key TEXT PRIMARY KEY, version TEXT NOT NULL)");
  const columns = sql.exec("PRAGMA table_info(publication)").toArray().map(column => column.name);
  if (columns.length && !columns.includes("plan")) {
    sql.exec("DROP TABLE IF EXISTS legacy_publication");
    sql.exec("ALTER TABLE publication RENAME TO legacy_publication");
  }
  sql.exec(`CREATE TABLE IF NOT EXISTS publication (
    id INTEGER PRIMARY KEY, version TEXT NOT NULL, phase TEXT NOT NULL,
    position INTEGER NOT NULL, total INTEGER NOT NULL, hash BLOB NOT NULL,
    format INTEGER NOT NULL, url TEXT NOT NULL, base_version TEXT, plan TEXT NOT NULL)`);
}

export const defaultSchemaMigrations = Object.freeze({
  1: initializeV1Schema,
});

function logPublication(event, job, stage, extra = {}) {
  const { version, position, total } = job ?? {};
  const message = JSON.stringify({ event, version, stage, position, total, ...extra });
  if (event === "publication_failed" || event === "invalid_site_settings") console.error(message);
  else console.log(message);
}

function logGc(event, version, stage, extra = {}) {
  const message = JSON.stringify({ event, version, stage, ...extra });
  if (event === "gc_failed") console.error(message);
  else console.log(message);
}

export function createPublisher({
  config,
  custom,
  css,
  redirects = "",
  buildId = null,
  rssspoolVersion = null,
  compatibilityDate = null,
  targetSchemaVersion = currentDoSchemaVersion,
  schemaMigrations = defaultSchemaMigrations,
}) {
  if (!Number.isSafeInteger(targetSchemaVersion) || targetSchemaVersion < 1) {
    throw new Error("invalid_target_schema_version");
  }
  const migrations = { ...defaultSchemaMigrations, ...schemaMigrations };

  return class Publisher extends DurableObject {
    publishing = false;
    config = config;
    custom = custom;
    redirects = redirects;
    buildId = buildId;
    rssspoolVersion = rssspoolVersion;
    compatibilityDate = compatibilityDate;
    format = currentR2Format;
    htmlFormat = htmlFormat;
    targetSchemaVersion = targetSchemaVersion;
    url = this.env.RSS_URL;
    gcBatchSize = 500;
    gcChunkSize = 100;
    #schemaError = null;

    constructor(ctx, env) {
      super(ctx, env);
      ctx.blockConcurrencyWhile(async () => {
        this.#initializeSchema();
      });
    }

    #initializeSchema() {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const current = readSchemaVersion(sql);
      if (current > this.targetSchemaVersion) {
        this.#schemaError = { current, target: this.targetSchemaVersion };
        console.error(JSON.stringify({
          event: "schema_downgrade_rejected",
          currentSchemaVersion: current,
          targetSchemaVersion: this.targetSchemaVersion,
        }));
        return;
      }
      for (let next = current + 1; next <= this.targetSchemaVersion; next++) {
        const step = migrations[next];
        if (typeof step !== "function") {
          throw new Error(`missing_schema_migration_${next}`);
        }
        storage.transactionSync(() => {
          step(sql);
          setSchemaVersion(sql, next);
        });
      }
    }

    #checkSchemaCompatible() {
      const current = readSchemaVersion(this.ctx.storage.sql);
      if (current > this.targetSchemaVersion) {
        this.#schemaError = { current, target: this.targetSchemaVersion };
        console.error(JSON.stringify({
          event: "schema_downgrade_rejected",
          currentSchemaVersion: current,
          targetSchemaVersion: this.targetSchemaVersion,
        }));
        return false;
      }
      return this.#schemaError === null;
    }

    async #adoptLegacyVersion(version, role) {
      const keys = [];
      const paths = [];
      const prefix = `${version}/`;
      let cursor;
      do {
        const page = await this.env.SITE.list({ prefix, cursor });
        for (const object of page.objects) {
          if (!isOwnedKey(object.key, version)) continue;
          keys.push(object.key);
          const path = object.key.slice(prefix.length);
          if (isPublicPath(path)) paths.push(path);
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      const storage = this.ctx.storage;
      const sql = storage.sql;
      storage.transactionSync(() => {
        for (const key of keys) {
          sql.exec("INSERT OR IGNORE INTO owned_keys VALUES (?, ?)", key, version);
        }
        if (role) {
          sql.exec("INSERT OR REPLACE INTO versions VALUES (?, 1, ?, ?)", version, role, JSON.stringify(paths.sort()));
        }
      });
    }

    async #migrateLegacy() {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const hasLegacyTable = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'legacy_publication'").toArray().length > 0;
      const legacyJob = hasLegacyTable ? sql.exec("SELECT * FROM legacy_publication").toArray()[0] : null;
      const currentRow = sql.exec("SELECT * FROM versions WHERE role = 'current'").toArray()[0];
      if (!hasLegacyTable && currentRow) return;

      const currentR2 = parseCurrent(await (await this.env.SITE.get("current"))?.text());
      if (legacyJob) {
        if (legacyJob.phase === "switch" && currentR2?.format === 1 && currentR2.version === legacyJob.version) {
          await this.#adoptLegacyVersion(legacyJob.version, "current");
          storage.transactionSync(() => {
            sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", legacyJob.hash);
            sql.exec("UPDATE feed SET pending = 0 WHERE id = 1");
            sql.exec("DROP TABLE legacy_publication");
          });
          return;
        }
        await this.#adoptLegacyVersion(legacyJob.version, null);
        if (currentR2?.format === 1 && !currentRow) {
          await this.#adoptLegacyVersion(currentR2.version, "current");
        }
        storage.transactionSync(() => {
          sql.exec("UPDATE feed SET pending = 1 WHERE id = 1");
          sql.exec("DROP TABLE legacy_publication");
        });
        return;
      }

      if (!currentRow && currentR2?.format === 1) {
        await this.#adoptLegacyVersion(currentR2.version, "current");
      }
      if (hasLegacyTable) sql.exec("DROP TABLE legacy_publication");
    }

    #loadArchive() {
      const sql = this.ctx.storage.sql;
      const feedRow = sql.exec("SELECT data FROM feed WHERE id = 1").one();
      const { info, order } = JSON.parse(feedRow.data);
      const saved = new Map(sql.exec("SELECT id, data FROM episodes").toArray().map(row => [row.id, row.data]));
      return { ...info, episodes: order.map(id => JSON.parse(saved.get(id))) };
    }

    #loadPublishedBaseline() {
      const sql = this.ctx.storage.sql;
      const currentRow = sql.exec("SELECT version, format, manifest FROM versions WHERE role = 'current'").toArray()[0];
      if (!currentRow || currentRow.format !== 2) {
        return { baseVersion: null, publishedFiles: new Map(), publishedRedirects: {} };
      }
      const publishedFiles = new Map(
        sql.exec("SELECT path, owner_version, fingerprint FROM published_files")
          .toArray()
          .map(row => [row.path, row])
      );
      const publishedRedirects = parseManifest(currentRow.manifest, currentRow.version)?.redirects ?? {};
      return { baseVersion: currentRow.version, publishedFiles, publishedRedirects };
    }

    #loadPreviousAssignments() {
      return new Map(this.ctx.storage.sql
        .exec("SELECT id, path, fingerprint FROM episode_paths")
        .toArray()
        .map(row => [row.id, row]));
    }

    #applyAssignments(allocation) {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM episode_paths");
      for (const [id, path, fingerprint] of allocation.rows) {
        sql.exec("INSERT INTO episode_paths VALUES (?, ?, ?)", id, path, fingerprint);
      }
    }

    #changedEpisodeValues(episodes, saved) {
      const changed = [];
      for (const episode of episodes) {
        const value = JSON.stringify(episode);
        if (saved.get(episode.id) !== value) changed.push([episode.id, value]);
      }
      return changed;
    }

    #persistPlanning(changedEpisodes, allocation) {
      const sql = this.ctx.storage.sql;
      for (const [id, value] of changedEpisodes) {
        sql.exec("INSERT OR REPLACE INTO episodes VALUES (?, ?)", id, value);
      }
      if (allocation.changed) this.#applyAssignments(allocation);
    }

    async #replanFromArchive(show, saved, styleHash, theme, redirectRules, force, { updateStyle = true, clearPending = true, markPending = false } = {}) {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const allocation = await assignEpisodePaths(show.episodes, theme.episodeUrlPattern, this.#loadPreviousAssignments());
      const changedEpisodes = this.#changedEpisodeValues(show.episodes, saved);
      const planned = await this.#planFromShow(show, theme, redirectRules, force, allocation);
      if (planned.noop) {
        storage.transactionSync(() => {
          this.#persistPlanning(changedEpisodes, allocation);
          sql.exec("DELETE FROM versions WHERE role = 'staging'");
          sql.exec("DELETE FROM publication");
          if (updateStyle) sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", styleHash);
          if (clearPending) sql.exec("UPDATE feed SET pending = 0 WHERE id = 1");
        });
        return null;
      }
      const job = storage.transactionSync(() => {
        this.#persistPlanning(changedEpisodes, allocation);
        if (markPending) sql.exec("UPDATE feed SET pending = 1 WHERE id = 1");
        return this.#startFromPlan(planned.plan, styleHash, planned.baseVersion, planned.version);
      });
      return { job, show };
    }

    async #planFromShow(show, theme, redirectRules, force, allocation) {
      const version = crypto.randomUUID();
      const { baseVersion, publishedFiles, publishedRedirects } = this.#loadPublishedBaseline();
      const { episodes: _, ...info } = show;
      validateRedirects(redirectRules, generatedRedirectPaths(show.episodes));
      const redirects = Object.fromEntries(redirectRules.map(({ from, to }) => [from, to]));
      const plan = await planPublication({
        version,
        format: this.format,
        htmlFormat: this.htmlFormat,
        info,
        episodes: show.episodes,
        theme,
        baseVersion,
        publishedFiles,
        redirects,
        previousRedirects: publishedRedirects,
        regenerateAll: allocation.renamed || allocation.rekeyed,
      });
      const noop = !force && Boolean(baseVersion) && !plan.changed;
      return { version, baseVersion, plan, noop, allocation };
    }

    #startFromPlan(plan, hash, baseVersion, version) {
      const sql = this.ctx.storage.sql;
      const phase = plan.dirtyLists.length
        ? "lists"
        : plan.css.dirty
          ? "css"
          : plan.dirtyEpisodes.length > 0
            ? "episodes"
            : "manifest";
      sql.exec("DELETE FROM versions WHERE role = 'staging'");
      sql.exec("INSERT INTO versions VALUES (?, 2, 'staging', ?)", version, plan.manifest);
      return sql.exec(
        "INSERT OR REPLACE INTO publication VALUES (1, ?, ?, 0, ?, ?, ?, ?, ?, ?) RETURNING *",
        version,
        phase,
        plan.dirtyLists.length + plan.dirtyEpisodes.length,
        hash,
        this.format,
        this.url,
        baseVersion,
        JSON.stringify(plan)
      ).one();
    }

    async #sync(force, styleHash, theme, redirectRules) {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const previous = sql.exec("SELECT * FROM feed WHERE id = 1").toArray()[0];
      const styleChanged = !sql.exec("SELECT 1 FROM published_style WHERE id = 1 AND hash = ?", styleHash).toArray().length;
      const validators = previous && JSON.parse(previous.validators);
      const url = this.url;
      const migrating = validators?.parserVersion !== parserVersion;
      const sameUrl = validators?.url === url;
      const baselineDate = sameUrl && Number.isFinite(validators.lastBuildDate) ? validators.lastBuildDate : null;
      const result = await requestFeed(url, !force && !migrating && sameUrl ? validators : undefined);
      const stale = Boolean(result && baselineDate !== null && result.lastBuildDate !== null && result.lastBuildDate < baselineDate);
      const accepted = stale ? null : result;
      if (!accepted && !force && !previous?.pending && !styleChanged) return null;

      const saved = new Map(sql.exec("SELECT id, data FROM episodes").toArray().map(row => [row.id, row.data]));
      const archive = previous ? JSON.parse(previous.data) : { order: [] };
      const history = archive.order.map(id => JSON.parse(saved.get(id)));
      if (!accepted) {
        const show = { ...archive.info, episodes: history };
        return this.#replanFromArchive(show, saved, styleHash, theme, redirectRules, force && !stale, {
          updateStyle: styleChanged,
          clearPending: Boolean(previous?.pending),
          markPending: true,
        });
      }

      const { episodes, ...info } = accepted.show;
      const merged = mergeEpisodes(episodes, history);
      const show = { ...info, episodes: merged };
      const allocation = await assignEpisodePaths(show.episodes, theme.episodeUrlPattern, this.#loadPreviousAssignments());
      const data = JSON.stringify({ info, order: merged.map(({ id }) => id) });
      const nextBuildDate = accepted.lastBuildDate ?? baselineDate;
      const checks = JSON.stringify({
        ...accepted.validators,
        ...(nextBuildDate !== null ? { lastBuildDate: nextBuildDate } : {}),
        parserVersion,
      });
      const changedEpisodes = this.#changedEpisodeValues(merged, saved);
      const pending = force || migrating || styleChanged || Boolean(previous?.pending) || previous?.data !== data || changedEpisodes.length > 0;
      if (!pending) {
        if (checks !== previous.validators) {
          sql.exec("INSERT OR REPLACE INTO feed VALUES (1, ?, ?, 0)", data, checks);
        }
        if (allocation.changed) {
          storage.transactionSync(() => this.#applyAssignments(allocation));
        }
        return null;
      }

      const planned = await this.#planFromShow(show, theme, redirectRules, force, allocation);
      return storage.transactionSync(() => {
        this.#persistPlanning(changedEpisodes, allocation);
        if (planned.noop) {
          sql.exec("DELETE FROM versions WHERE role = 'staging'");
          sql.exec("DELETE FROM publication");
          sql.exec("INSERT OR REPLACE INTO feed VALUES (1, ?, ?, 0)", data, checks);
          sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", styleHash);
          return null;
        }
        sql.exec("INSERT OR REPLACE INTO feed VALUES (1, ?, ?, 1)", data, checks);
        return {
          job: this.#startFromPlan(planned.plan, styleHash, planned.baseVersion, planned.version),
          show,
        };
      });
    }

    #finish(job) {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const plan = JSON.parse(job.plan);
      storage.transactionSync(() => {
        if (!job.base_version) {
          sql.exec("DELETE FROM published_files");
        }
        if (plan.css.dirty) {
          sql.exec(
            "INSERT OR REPLACE INTO published_files VALUES ('style.css', ?, ?)",
            plan.css.ownerVersion,
            plan.css.fingerprint
          );
        }
        for (const item of [...plan.dirtyLists, ...plan.dirtyEpisodes]) {
          sql.exec(
            "INSERT OR REPLACE INTO published_files VALUES (?, ?, ?)",
            item.path,
            job.version,
            item.fingerprint
          );
        }
        for (const path of plan.removedPaths) {
          sql.exec("DELETE FROM published_files WHERE path = ?", path);
        }
        sql.exec("DELETE FROM versions WHERE role = 'previous'");
        sql.exec("UPDATE versions SET role = 'previous' WHERE role = 'current'");
        sql.exec("UPDATE versions SET role = 'current' WHERE version = ? AND role = 'staging'", job.version);
        sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", job.hash);
        sql.exec("UPDATE feed SET pending = 0 WHERE id = 1");
        sql.exec("DELETE FROM publication");
      });
      logPublication("publication_completed", job, "complete");
      return 200;
    }

    #put(job, key, value) {
      return retryR2Write(() => this.env.SITE.put(key, value), {
        onRetry: (details) => {
          logPublication("publication_retry", job, job.phase, details);
        },
      });
    }

    async #putOwned(job, key, value) {
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO owned_keys VALUES (?, ?)", key, job.version);
      await this.#put(job, key, value);
    }

    async #save(job, show, theme) {
      const sql = this.ctx.storage.sql;
      const { version } = job;
      const plan = JSON.parse(job.plan);
      const { info, order } = JSON.parse(sql.exec("SELECT data FROM feed WHERE id = 1").one().data);
      const siteTheme = { ...theme, language: resolveSiteLanguage(theme.language, info.language) };
      const readEpisode = id => JSON.parse(sql.exec("SELECT data FROM episodes WHERE id = ?", id).one().data);
      const showById = show ? new Map(show.episodes.map(episode => [episode.id, episode])) : null;
      const advance = (phase) => {
        job.phase = phase;
        sql.exec("UPDATE publication SET position = ?, phase = ?", job.position, phase);
      };

      if (job.phase === "lists") {
        const end = Math.min(job.position + batchSize, plan.dirtyLists.length);
        for (let i = job.position; i < end; i++) {
          const item = plan.dirtyLists[i];
          const episodes = show ? show.episodes.slice(item.start, item.end) : order.slice(item.start, item.end).map(readEpisode);
          const page = listPage({ ...info, episodes: visibleEpisodes(episodes, theme.hiddenEpisodes) }, item, siteTheme);
          await this.#putOwned(job, `${version}/${page.path}`, page.content);
        }
        job.position = end;
        if (end < plan.dirtyLists.length) return advance("lists");
        advance(plan.css.dirty ? "css" : plan.dirtyEpisodes.length > 0 ? "episodes" : "manifest");
      }

      if (job.phase === "css") {
        if (plan.css.dirty) {
          await this.#putOwned(job, `${version}/style.css`, theme.css);
        }
        advance(plan.dirtyEpisodes.length > 0 ? "episodes" : "manifest");
      }

      if (job.phase === "episodes") {
        const base = plan.dirtyLists.length;
        const total = base + plan.dirtyEpisodes.length;
        const end = Math.min(job.position + batchSize, total);
        for (let i = job.position; i < end; i++) {
          const item = plan.dirtyEpisodes[i - base];
          const episode = showById ? showById.get(item.id) : readEpisode(item.id);
          const page = episodePage(info, episode, siteTheme);
          await this.#putOwned(job, `${version}/${page.path}`, page.content);
        }
        job.position = end;
        if (end < total) return advance("episodes");
        advance("manifest");
      }

      if (job.phase === "manifest") {
        await this.#putOwned(job, `${version}/manifest.json`, plan.manifest);
        advance("switch");
      }
    }

    getBuildId() {
      return this.buildId;
    }

    getStatus() {
      const doSchemaVersion = readSchemaVersion(this.ctx.storage.sql);
      return {
        buildId: this.buildId,
        rssspoolVersion: this.rssspoolVersion,
        compatibilityDate: this.compatibilityDate,
        doSchemaVersion,
        targetSchemaVersion: this.targetSchemaVersion,
        r2Format: this.format,
        schemaCompatible: doSchemaVersion <= this.targetSchemaVersion && this.#schemaError === null,
      };
    }

    publish(force = true, options = {}) {
      if (!this.#checkSchemaCompatible()) return 426;
      if (options?.expectedBuildId && this.buildId !== options.expectedBuildId) return 412;
      return this.#run(force ? "manual" : "cron");
    }

    async alarm() {
      if (!this.#checkSchemaCompatible()) return;
      await this.#run("alarm");
    }

    async #cleanup() {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      const currentRow = sql.exec("SELECT version, format FROM versions WHERE role = 'current'").toArray()[0];
      let stage = "verify";
      let deleted = 0;
      let remaining = 0;
      try {
        const currentRaw = await (await this.env.SITE.get("current"))?.text();
        const currentR2 = parseCurrent(currentRaw);
        const versions = sql.exec("SELECT version, format, role, manifest FROM versions").toArray();
        const ownedKeys = sql.exec("SELECT key, version FROM owned_keys").toArray();
        const plan = planGarbageCollection({ currentR2, versions, ownedKeys });
        if (!plan.ok) {
          logGc("gc_failed", currentRow?.version, stage, { reason: plan.reason, deleted, remaining });
          return;
        }
        if (!plan.candidates.length) return;
        const batch = plan.candidates.slice(0, this.gcBatchSize);
        remaining = plan.candidates.length;
        stage = "delete";
        for (let i = 0; i < batch.length; i += this.gcChunkSize) {
          const chunk = batch.slice(i, i + this.gcChunkSize);
          await this.env.SITE.delete(chunk);
          storage.transactionSync(() => {
            for (const key of chunk) sql.exec("DELETE FROM owned_keys WHERE key = ?", key);
          });
          deleted += chunk.length;
          remaining -= chunk.length;
        }
        logGc("gc_completed", currentRow?.version, "complete", { deleted, remaining });
      } catch {
        logGc("gc_failed", currentRow?.version, stage, { deleted, remaining });
      }
    }

    async #run(trigger) {
      if (!this.#checkSchemaCompatible()) return 426;
      if (this.publishing) return 409;
      this.publishing = true;
      try {
        const result = await this.#publishStep(trigger);
        if (trigger === "cron" && (result === 200 || result === 204)) {
          await this.#cleanup();
        }
        return result;
      } finally {
        this.publishing = false;
      }
    }

    async #publishStep(trigger) {
      let job;
      let stage = "load";
      try {
        const storage = this.ctx.storage;
        const sql = storage.sql;
        stage = "migrate";
        await this.#migrateLegacy();
        job = sql.exec("SELECT * FROM publication").toArray()[0];
        if (!job && trigger === "alarm") return 204;
        if (trigger !== "alarm" && await storage.getAlarm() !== null) await storage.deleteAlarm();
        stage = "current_read";
        if (job?.phase === "switch") {
          const current = parseCurrent(await (await this.env.SITE.get("current"))?.text());
          if (current?.format === 2 && current.version === job.version) return this.#finish(job);
        }
        let theme;
        let redirectRules;
        try {
          theme = appearance(this.config, css, this.custom);
          redirectRules = parseRedirectsText(this.redirects ?? "");
        } catch (error) {
          const field = error.code === "config_unknown_key" ? "unknown"
            : error.code?.startsWith("config_redirects") ? "redirects.txt"
              : error.params?.field ?? error.message;
          logPublication("invalid_site_settings", job, "settings", { field });
          return 422;
        }
        const hash = await digest(JSON.stringify({ ...theme, htmlFormat: this.htmlFormat, redirects: redirectRules }));
        let show;
        stage = "sync";
        const previous = job;
        const jobOutdated = job && (job.format !== this.format || !hashesEqual(job.hash, hash));
        const feedRow = jobOutdated ? sql.exec("SELECT validators FROM feed WHERE id = 1").toArray()[0] : null;
        const needsReparse = Boolean(jobOutdated && (!feedRow || JSON.parse(feedRow.validators).parserVersion !== parserVersion));
        const planOutdated = job && !Array.isArray(JSON.parse(job.plan).dirtyLists);
        if (!job || planOutdated || needsReparse || job.url !== this.url || job.phase === "obsolete") {
          if (job) {
            storage.transactionSync(() => {
              sql.exec("UPDATE publication SET phase = 'obsolete'");
              sql.exec("DELETE FROM versions WHERE role = 'staging'");
            });
          }
          const synced = await this.#sync(trigger === "manual" || !!job, hash, theme, redirectRules);
          if (!synced) return 204;
          ({ show, job } = synced);
        } else if (job.format !== this.format || !hashesEqual(job.hash, hash)) {
          show = this.#loadArchive();
          const savedData = new Map(sql.exec("SELECT id, data FROM episodes").toArray().map(row => [row.id, row.data]));
          const replanned = await this.#replanFromArchive(show, savedData, hash, theme, redirectRules, trigger === "manual");
          if (!replanned) return 204;
          ({ show, job } = replanned);
        }
        if (previous && previous.version !== job.version) {
          logPublication("publication_restarted", job, job.phase, {
            previous: previous.version,
            reason: planOutdated ? "plan"
              : previous.url !== this.url || previous.phase === "obsolete" ? "source"
              : previous.format !== this.format || needsReparse ? "format" : "appearance",
          });
        }
        stage = "save";
        if (job.phase !== "switch") {
          await this.#save(job, show, theme);
          if (job.phase !== "switch") {
            stage = "alarm";
            await storage.setAlarm(Date.now() + 1000);
            logPublication("publication_accepted", job, job.phase);
            return { status: 202, version: job.version };
          }
        }
        stage = "switch";
        await storage.sync();
        await this.#put(job, "current", formatCurrent(job.version));
        return this.#finish(job);
      } catch (error) {
        if (error instanceof AppError && (error.code.startsWith("config_") || error.code.startsWith("naming_"))) {
          logPublication("invalid_site_settings", job, "settings", { field: error.code });
          return 422;
        }
        const extra = error instanceof R2WriteError ? error.details : {};
        logPublication("publication_failed", job, stage === "save" ? job.phase : stage, extra);
        return 502;
      }
    }
  };
}

function digest(value) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

function hashesEqual(a, b) {
  return Boolean(a && b && a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b));
}

function reply(status, body, extraHeaders = {}) {
  return new Response(body, { status, headers: { "cache-control": "no-store", ...extraHeaders } });
}

async function resolveFromCurrent(bucket, current, path) {
  if (current.format === 1) {
    if (path !== "index.html" && path !== "style.css" && !legacyEpisodePathPattern.test(path)) {
      return { file: null, retryable: false };
    }
    const file = await bucket.get(`${current.version}/${path}`);
    return { file, retryable: !file };
  }
  const manifestObject = await bucket.get(`${current.version}/manifest.json`);
  if (!manifestObject) return { file: null, retryable: true };
  const manifest = parseManifest(await manifestObject.text(), current.version);
  if (!manifest) return { file: null, retryable: true };
  const key = resolveManifestKey(manifest, path);
  if (key) {
    const file = await bucket.get(key);
    return { file, retryable: !file };
  }
  const redirectKey = `/${path}`;
  const target = manifest.redirects && Object.hasOwn(manifest.redirects, redirectKey) ? manifest.redirects[redirectKey] : null;
  if (!target) return { file: null, retryable: false };
  const targetPath = target === "/" ? "index.html" : target.slice(1);
  if (!resolveManifestKey(manifest, targetPath)) return { file: null, retryable: false };
  return { file: null, retryable: false, redirect: target };
}

async function serve(request, bucket, pathname) {
  const path = decodeSitePath(pathname);
  if (!path) return reply(404, "Not Found");
  const firstRaw = await (await bucket.get("current"))?.text();
  const first = parseCurrent(firstRaw);
  if (!first) return reply(404, "Not Found");
  let { file, retryable, redirect } = await resolveFromCurrent(bucket, first, path);
  if (!file && retryable) {
    const secondRaw = await (await bucket.get("current"))?.text();
    const second = secondRaw !== firstRaw ? parseCurrent(secondRaw) : null;
    if (second) ({ file, redirect } = await resolveFromCurrent(bucket, second, path));
  }
  if (!file && redirect) {
    const search = new URL(request.url).search;
    const location = `${redirect === "/" ? "/" : encodeEpisodePath(redirect)}${search}`;
    return new Response(null, { status: 301, headers: { location, "cache-control": "no-store" } });
  }
  if (!file) return reply(404, "Not Found");
  if (request.method === "HEAD") {
    await file.body?.cancel?.().catch(() => {});
  }
  return new Response(request.method === "HEAD" ? null : file.body, {
    headers: {
      "content-type": path === "style.css" ? "text/css; charset=utf-8" : "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function verifyPublishAuth(request, env) {
  if (!env.PUBLISH_TOKEN) return reply(503, "公開用トークンが未設定です。");
  const supplied = await digest(request.headers.get("authorization") ?? "");
  const expected = await digest(`Bearer ${env.PUBLISH_TOKEN}`);
  if (!crypto.subtle.timingSafeEqual(supplied, expected)) return reply(401, "認証に失敗しました。");
  return null;
}

export function createWorker({
  buildId = null,
  rssspoolVersion = null,
  compatibilityDate = null,
} = {}) {
  async function publishStatus(request, env) {
    const authError = await verifyPublishAuth(request, env);
    if (authError) return authError;
    try {
      const stub = env.PUBLISHER.getByName("show");
      let status = null;
      try {
        status = await stub.getStatus();
      } catch {
        const publisherBuildId = await stub.getBuildId();
        return reply(
          200,
          JSON.stringify({ workerBuildId: buildId, publisherBuildId }),
          { "content-type": "application/json; charset=utf-8" }
        );
      }
      return reply(
        200,
        JSON.stringify({
          workerBuildId: buildId,
          publisherBuildId: status.buildId,
          rssspoolVersion: status.rssspoolVersion ?? rssspoolVersion,
          compatibilityDate: status.compatibilityDate ?? compatibilityDate,
          doSchemaVersion: status.doSchemaVersion,
          targetSchemaVersion: status.targetSchemaVersion,
          r2Format: status.r2Format,
          schemaCompatible: status.schemaCompatible,
        }),
        { "content-type": "application/json; charset=utf-8" }
      );
    } catch {
      console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
    }
    return reply(502, "公開状態の確認に失敗しました。");
  }

  async function publish(request, env) {
    const authError = await verifyPublishAuth(request, env);
    if (authError) return authError;
    const expectedBuildId = request.headers.get("x-rssspool-build-id");
    if (expectedBuildId !== null && (!buildId || buildId !== expectedBuildId)) {
      return reply(412, "新しいビルドの反映待ちです。しばらく待ってから npm run sync を実行してください。");
    }
    try {
      const stub = env.PUBLISHER.getByName("show");
      const status = expectedBuildId !== null
        ? await stub.publish(true, { expectedBuildId })
        : await stub.publish();
      const buildHeaders = buildId ? { "x-rssspool-build-id": buildId } : {};
      if (status === 426) {
        return reply(426, "Durable Object のスキーマ版が Worker より新しいため公開を拒否しました。新しい版の RssSpool へアップグレードしてください。");
      }
      if (status === 412) {
        return reply(412, "新しいビルドの反映待ちです。しばらく待ってから npm run sync を実行してください。");
      }
      if (status.status === 202) {
        return reply(
          202,
          `公開処理中です。公開サイトと Worker のログで完了を確認してください。照合用 ID: ${status.version}`,
          buildHeaders
        );
      }
      if (status === 409) return reply(409, "公開処理中です。");
      if (status === 422) return reply(422, "rssspool.json の設定が不正です。Worker のログを確認してください。");
      if (status === 200 || status === 204) return reply(200, "公開しました。", buildHeaders);
    } catch {
      console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
    }
    return reply(502, "公開に失敗しました。");
  }

  return {
    async scheduled(controller, env) {
      try {
        const status = await env.PUBLISHER.getByName("show").publish(false);
        if (status === 200 || status.status === 202 || status === 204 || status === 409) return;
      } catch {
        console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
      }
      throw new Error("scheduled_publication_failed");
    },

    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === "/publish" && request.method === "POST") return publish(request, env);
      if (pathname === "/publish" && request.method === "GET" && request.headers.has("authorization")) {
        return publishStatus(request, env);
      }
      if (request.method === "GET" || request.method === "HEAD") return serve(request, env.SITE, pathname);
      return reply(404, "Not Found");
    },
  };
}

export const worker = createWorker();
