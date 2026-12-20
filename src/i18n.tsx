import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type Language = 'en' | 'gu' | 'hi'
export type Translations = Record<string, { gu: string; hi: string }>

const locales: Record<Language, string> = { en: 'en-IN', gu: 'gu-IN', hi: 'hi-IN' }
const languageKey = 'jug-ledger-language'
const LanguageContext = createContext({ language: 'en' as Language, setLanguage: (_language: Language) => {} })

function supported(language: string | null): language is Language {
  return language === 'en' || language === 'gu' || language === 'hi'
}

function initialLanguage(): Language {
  try {
    const stored = localStorage.getItem(languageKey)
    if (supported(stored)) return stored
  } catch {
    // A browser may deny storage, while the selector can still work on this page.
  }
  const preferredLanguage = navigator.language.toLowerCase().split('-')[0]
  return supported(preferredLanguage) ? preferredLanguage : 'en'
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(initialLanguage)

  useEffect(() => {
    document.documentElement.lang = language
    try {
      localStorage.setItem(languageKey, language)
    } catch {
      // The active language still applies to this visit.
    }
  }, [language])

  return <LanguageContext.Provider value={{ language, setLanguage }}>{children}</LanguageContext.Provider>
}

export function useI18n(dictionary?: Translations) {
  const { language } = useContext(LanguageContext)
  const locale = locales[language]

  return {
    language,
    t(source: string, values?: Record<string, string | number>): string {
      const translation = language === 'en' ? source : dictionary?.[source]?.[language] ?? source
      return values ? translation.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match)) : translation
    },
    number(value: number): string {
      return new Intl.NumberFormat(locale).format(value)
    },
    date(value: Date | string, options?: Intl.DateTimeFormatOptions): string {
      const parsed = value instanceof Date ? value : new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value)
      return Number.isNaN(parsed.valueOf()) ? String(value) : new Intl.DateTimeFormat(locale, options).format(parsed)
    },
  }
}

const languageLabels = { en: 'Language', gu: 'ભાષા', hi: 'भाषा' }

export function LanguagePicker() {
  const { language, setLanguage } = useContext(LanguageContext)

  return (
    <select className="language-picker" value={language} aria-label={languageLabels[language]} onChange={(event) => {
      if (supported(event.target.value)) setLanguage(event.target.value)
    }}>
      <option value="en" lang="en">English</option>
      <option value="gu" lang="gu">ગુજરાતી</option>
      <option value="hi" lang="hi">हिन्दी</option>
    </select>
  )
}
