import { expect, it } from "vite-plus/test";

import { savedLanguageLocales } from "./savedLanguage";

it("follows the device when no language was saved and respects an explicit choice", () => {
  const device = ["zh-Hant-TW"];
  expect(savedLanguageLocales(undefined, device)).toEqual({
    catalogLocale: "zh-TW",
    formattingLocale: "zh-Hant-TW",
  });
  expect(savedLanguageLocales("en", device).catalogLocale).toBe("en");
});
