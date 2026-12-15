/** Tiny JSON-driven i18n. No framework - one hook, three locale files.

All Hindi and Odia strings are marked NEEDS NATIVE SPEAKER REVIEW
(working rule 7); see the __meta__ block in hi.json / or.json.
*/
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import en from "../i18n/en.json";
import hi from "../i18n/hi.json";
import or from "../i18n/or.json";

export type Locale = "en" | "hi" | "or";

// Casts: locale files also carry a __meta__ review-status block (rule 7).
const CATALOGS = {
  en: en as unknown as Record<string, string>,
  hi: hi as unknown as Record<string, string>,
  or: or as unknown as Record<string, string>,
};
const STORAGE_KEY = "crop-evidence-locale";

export const LOCALE_LABELS: Record<Locale, string> = {
  en: "English",
  hi: "हिंदी",
  or: "ଓଡ଼ିଆ",
};

interface I18nCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string) => string;
}

const Ctx = createContext<I18nCtx | null>(null);

function initialLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "en" || saved === "hi" || saved === "or") return saved;
  const nav = navigator.language.slice(0, 2);
  return nav === "hi" || nav === "or" ? nav : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  const setLocale = useCallback((l: Locale) => {
    localStorage.setItem(STORAGE_KEY, l);
    setLocaleState(l);
  }, []);

  const t = useCallback(
    (key: string) => CATALOGS[locale][key] ?? CATALOGS.en[key] ?? key,
    [locale],
  );

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return createElement(Ctx.Provider, { value }, children);
}

export function useI18n(): I18nCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useI18n outside I18nProvider");
  return ctx;
}
