import { resolveLocaleSelection, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { getNativeLocales } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

export const savedLanguageLocales = (
  language: string | undefined,
  systemLocales: ReadonlyArray<string> = getNativeLocales(),
) =>
  resolveLocaleSelection(
    language ?? SYSTEM_LANGUAGE,
    systemLocales,
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
