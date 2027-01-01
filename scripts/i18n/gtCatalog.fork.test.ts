// oxlint-disable effecttsgo/node-builtin-import -- Compares the generator's output with the committed files.
import * as NodeFS from "node:fs";

import { assert, expect, it } from "vite-plus/test";

import { catalogFile } from "./extract.ts";
import { buildGtCatalogs, collectStrings, gtPendingFile } from "./gtCatalog.ts";
import { avoidedWording } from "./zhTwWording.ts";

// Fails after a sync in which upstream wrapped more text in gt-react: add the Chinese to
// `gtTranslations.json` or the catalog, then run `node scripts/i18n/gtCatalog.ts`.
it("gt-react's zh-TW catalogs cover every upstream string and are up to date", () => {
  for (const { file, contents, missing } of buildGtCatalogs()) {
    expect(missing, file).toEqual([]);
    expect(JSON.parse(NodeFS.readFileSync(file, "utf8")), file).toEqual(JSON.parse(contents));
  }
});

// Mobile cannot import a catalog by name at run time, so `initializeI18n.ts` lists each one. On
// 2026-11-12 zh-TW was a locale with a catalog file the list lacked, and its text stayed English.
it("the mobile provider loads the zh-TW catalog", () => {
  const provider = NodeFS.readFileSync(
    new URL("../../apps/mobile/src/i18n/initializeI18n.ts", import.meta.url),
    "utf8",
  );
  expect(provider).toContain('"zh-TW": () => require("./translations/zh-TW.json"),');
});

it("mobile Settings shows the system language when none is saved", () => {
  const provider = NodeFS.readFileSync(
    new URL("../../apps/mobile/src/i18n/I18nProvider.tsx", import.meta.url),
    "utf8",
  );
  expect(provider).toContain("preferences.value.language ?? SYSTEM_LANGUAGE");
});

it("the mobile link warning identifies the pairing code and its destination", () => {
  const directory = new URL("../../apps/mobile/src/i18n/translations/", import.meta.url);
  const read = (locale: string) =>
    JSON.parse(NodeFS.readFileSync(new URL(`${locale}.json`, directory), "utf8")) as Record<
      string,
      unknown
    >;
  const english = JSON.stringify([
    "The code is sent to ",
    ["destination"],
    ". Check that it's your machine.",
  ]);
  const warning = Object.entries(read("en")).find(([, entry]) => JSON.stringify(entry) === english);
  assert.isDefined(warning);
  const translated = read("zh-TW")[warning[0]];
  expect(translated).toContainEqual(["destination"]);
  const text: string[] = [];
  collectStrings(translated, text);
  expect(text.join("")).toContain("配對碼");
});

// Until 2026-11-23 the desktop main process had no zh-TW catalog, so its dialogs and menus
// stayed English under Traditional Chinese.
it("the desktop main process loads the zh-TW catalog", () => {
  const messages = NodeFS.readFileSync(
    new URL("../../apps/desktop/src/i18n/messages.ts", import.meta.url),
    "utf8",
  );
  expect(messages).toContain('"zh-TW": () => import("./translations/zh-TW.json"');
});

// A plural or branch element keeps its text in `d.b`, not `c`. `--fill` skipped it, so the
// mobile catalog shipped 已打开 1 个标签页 in Simplified script.
it("--fill converts the text inside plural branches", () => {
  const strings: string[] = [];
  collectStrings(
    {
      t: "Plural",
      i: 1,
      d: {
        b: {
          singular: "已打开 1 个标签页",
          other: { t: "C2", i: 2, c: [{ i: 3, k: "_gt_value_3", v: "v" }, " 个标签页"] },
        },
        t: "p",
      },
    },
    strings,
  );
  expect(strings).toEqual(["已打开 1 个标签页", " 个标签页"]);
});

// On 2026-11-20 `--fill` wrote 5,331 unreviewed OpenCC drafts into the shipped translations, and
// 不可用, 批准, 當前 and the like reached upstream. Drafts wait in the pending file.
it("no machine draft is left unreviewed", () => {
  expect(NodeFS.existsSync(gtPendingFile)).toBe(false);
});

it("shipped zh-TW text uses Taiwan wording", () => {
  const sources = [
    new URL("gtTranslations.json", import.meta.url),
    new URL("gtTranslationsByHash.json", import.meta.url),
    new URL(catalogFile, "file://"),
    ...["web", "mobile", "desktop"].map(
      (app) => new URL(`../../apps/${app}/src/i18n/translations/zh-TW.json`, import.meta.url),
    ),
  ];
  const found: string[] = [];
  for (const source of sources) {
    const catalog = JSON.parse(NodeFS.readFileSync(source, "utf8")) as Record<string, unknown>;
    for (const [key, entry] of Object.entries(catalog)) {
      const strings: string[] = [];
      collectStrings(entry, strings);
      const words = avoidedWording(strings.join("\n"));
      if (words.length > 0)
        found.push(`${source.pathname.split("/").slice(-3).join("/")} ${key}: ${words.join(", ")}`);
    }
  }
  for (const file of [
    "packages/shared/src/t3McpToolText.ts",
    "packages/client-runtime/src/providerSetupMessages.ts",
    "packages/client-runtime/src/providerStatusMessages.ts",
    "packages/client-runtime/src/state/backgroundWorkText.ts",
    "packages/client-runtime/src/changeRequestTermText.ts",
  ]) {
    const words = avoidedWording(
      NodeFS.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"),
    );
    if (words.length > 0) found.push(`${file}: ${words.join(", ")}`);
  }
  expect(found).toEqual([]);
});
