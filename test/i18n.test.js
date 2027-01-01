import test from "node:test";
import assert from "node:assert/strict";
import {
  AppError,
  cliMessages,
  formatCliError,
  parseFeedLanguage,
  parseLocaleLanguage,
  resolveCliLanguage,
  resolveSiteLanguage,
  siteMessages,
} from "../src/i18n.js";
import { redactText } from "../src/cloudflare.js";

function placeholders(template) {
  return [...String(template).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort();
}

test("英語正本と日本語の辞書は同じキーと差し込み項目を持つ", () => {
  for (const [name, table] of [["siteMessages", siteMessages], ["cliMessages", cliMessages]]) {
    const enKeys = Object.keys(table.en).sort();
    const jaKeys = Object.keys(table.ja).sort();
    assert.deepEqual(jaKeys, enKeys, `${name} keys mismatch`);
    for (const key of enKeys) {
      assert.equal(typeof table.en[key], "string", `${name}.en.${key}`);
      assert.equal(typeof table.ja[key], "string", `${name}.ja.${key}`);
      assert.ok(table.en[key].length > 0, `${name}.en.${key} is empty`);
      assert.ok(table.ja[key].length > 0, `${name}.ja.${key} is empty`);
      assert.deepEqual(
        placeholders(table.ja[key]),
        placeholders(table.en[key]),
        `${name}.${key} placeholders mismatch`
      );
    }
  }
});

test("サイトの表示言語は設定、RSS の channel/language、英語の順で決定する", () => {
  assert.equal(parseFeedLanguage("ja"), "ja");
  assert.equal(parseFeedLanguage("JA-jp"), "ja");
  assert.equal(parseFeedLanguage("  ja-JP  "), "ja");
  assert.equal(parseFeedLanguage("en-US"), "en");
  assert.equal(parseFeedLanguage("fr"), "fr");
  assert.equal(parseFeedLanguage("zh-Hant-TW"), "zh");
  for (const invalid of [
    "", "   ", null, undefined, 123, "ja_JP", "ja JP", "ja-", "-ja", "ja--JP", "123",
    "japanese", "a", "<ja>", "ja-1", "ja-x", "ja-1x", "ja-x-", "ja-u-", "ja-JP-x-", "ja-a-b", "ja-JP-JP",
  ]) {
    assert.equal(parseFeedLanguage(invalid), null, String(invalid));
  }

  assert.equal(resolveSiteLanguage("en", "ja-JP"), "en");
  assert.equal(resolveSiteLanguage("ja", "en-US"), "ja");
  assert.equal(resolveSiteLanguage("ja", undefined), "ja");
  assert.equal(resolveSiteLanguage(undefined, "JA-jp"), "ja");
  assert.equal(resolveSiteLanguage(undefined, "ja-JP"), "ja");
  assert.equal(resolveSiteLanguage(undefined, "  ja  "), "ja");
  assert.equal(resolveSiteLanguage(undefined, "ja-x-custom"), "ja");
  assert.equal(resolveSiteLanguage(undefined, "ja-Latn-JP"), "ja");
  assert.equal(resolveSiteLanguage(undefined, "ja-1"), "en");
  assert.equal(resolveSiteLanguage(undefined, "ja-x"), "en");
  assert.equal(resolveSiteLanguage(undefined, "ja-JP-JP"), "en");
  assert.equal(resolveSiteLanguage(undefined, "en-US"), "en");
  assert.equal(resolveSiteLanguage(undefined, "fr"), "en");
  assert.equal(resolveSiteLanguage(undefined, "fr-FR"), "en");
  assert.equal(resolveSiteLanguage(undefined, ""), "en");
  assert.equal(resolveSiteLanguage(undefined, undefined), "en");
  assert.equal(resolveSiteLanguage(undefined, "ja_JP"), "en");
  assert.equal(resolveSiteLanguage(undefined, "ja-"), "en");
  assert.equal(resolveSiteLanguage("fr", "ja"), "ja");
});

test("CLI の操作言語は --lang、RSSSPOOL_LANG、OS ロケール、英語の順で決定する", () => {
  assert.equal(parseLocaleLanguage("ja"), "ja");
  assert.equal(parseLocaleLanguage("JA-jp"), "ja");
  assert.equal(parseLocaleLanguage("ja_JP.UTF-8"), "ja");
  assert.equal(parseLocaleLanguage("ja_JP.eucJP@mod"), "ja");
  assert.equal(parseLocaleLanguage("en"), "en");
  assert.equal(parseLocaleLanguage("en_US.UTF-8"), "en");
  for (const unsupported of ["", "   ", "C", "C.UTF-8", "POSIX", "fr", "fr_FR.UTF-8", "invalid!", "ja-1", "ja-x", null, undefined]) {
    assert.equal(parseLocaleLanguage(unsupported), null, String(unsupported));
  }

  assert.equal(resolveCliLanguage({ lang: "ja", env: { RSSSPOOL_LANG: "en", LANG: "en_US.UTF-8" } }), "ja");
  assert.equal(resolveCliLanguage({ lang: "en", env: { RSSSPOOL_LANG: "ja", LANG: "ja_JP.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "en", LANG: "ja_JP.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "ja-JP", LANG: "en_US.UTF-8" } }), "ja");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "fr", LANG: "ja_JP.UTF-8" } }), "ja");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "fr", LC_ALL: "ja_JP.UTF-8", LANG: "en_US.UTF-8" } }), "ja");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "fr", LC_ALL: "", LC_MESSAGES: "ja_JP.UTF-8", LANG: "en_US.UTF-8" } }), "ja");
  assert.equal(resolveCliLanguage({ env: { LC_ALL: "C", LANG: "ja_JP.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: { LC_ALL: "POSIX", LANG: "ja_JP.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: { LC_ALL: "fr_FR.UTF-8", LANG: "ja_JP.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: { RSSSPOOL_LANG: "fr", LANG: "de_DE.UTF-8" } }), "en");
  assert.equal(resolveCliLanguage({ env: {}, systemLocale: "ja-JP" }), "ja");
  assert.equal(resolveCliLanguage({ env: {}, systemLocale: "fr-FR" }), "en");
  assert.equal(resolveCliLanguage({ env: {} }), "en");
});

test("AppError は構造化識別子で英日に翻訳し、秘密情報をマスクする", () => {
  const err = new AppError("config_invalid_language", { field: "language" });
  assert.equal(err.code, "config_invalid_language");
  assert.equal(err.params.field, "language");
  assert.match(formatCliError(err, "en", [], redactText), /language.*"en".*"ja"/);
  assert.match(formatCliError(err, "ja", [], redactText), /language.*"en".*"ja"/);

  const secret = "super-secret-token-12345";
  const leaked = new Error(`Failed with Bearer ${secret}`);
  assert.equal(formatCliError(leaked, "en", [secret], redactText), "Unexpected error.");
  assert.equal(formatCliError(leaked, "ja", [secret], redactText), "予期しないエラーが発生しました。");
  assert.ok(!formatCliError(leaked, "en", [secret], redactText).includes(secret));
  assert.ok(!formatCliError(leaked, "ja", [secret], redactText).includes(secret));

  const fsDenied = Object.assign(new Error(`/secret/path/${secret}`), { code: "EACCES" });
  const fsDeniedJa = formatCliError(fsDenied, "ja", [secret], redactText);
  assert.match(fsDeniedJa, /アクセス権限.*EACCES/);
  assert.ok(!fsDeniedJa.includes(secret));
  assert.ok(!fsDeniedJa.includes("/secret/path"));

  const netCause = new TypeError("fetch failed", { cause: Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" }) });
  assert.match(formatCliError(netCause, "ja", [], redactText), /ECONNREFUSED/);
  assert.match(formatCliError(netCause, "en", [], redactText), /ECONNREFUSED/);
  assert.ok(!formatCliError(netCause, "ja", [], redactText).includes("fetch failed"));

  const timeoutErr = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  assert.match(formatCliError(timeoutErr, "ja", [], redactText), /タイムアウト/);
  assert.match(formatCliError(timeoutErr, "en", [], redactText), /timed out/i);
});
