export type TranslateFn = (key: string, args?: Record<string, string | number>) => string

export function createTranslator(i18n: Pick<I18nService, "T">): TranslateFn {
  return (key, args) => i18n.T(key, args)
}

export function formatShortTimestamp(i18n: Pick<I18nService, "Date">, ms: number): string {
  try {
    return i18n.Date(ms, "time")
  } catch {
    const date = new Date(ms)
    const hh = String(date.getHours()).padStart(2, "0")
    const mm = String(date.getMinutes()).padStart(2, "0")
    const ss = String(date.getSeconds()).padStart(2, "0")
    return `${hh}:${mm}:${ss}`
  }
}

export function formatDateTime(i18n: Pick<I18nService, "Date">, ms: number): string {
  try {
    return i18n.Date(ms, "monthDayTime")
  } catch {
    return new Date(ms).toISOString().replace("T", " ").slice(0, 19)
  }
}
