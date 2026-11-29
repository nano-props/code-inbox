import { createI18n } from 'vue-i18n'
import { AppError } from '#/shared/errors.ts'
import { en } from '#/web/i18n/en.ts'
import type { MessageKey } from '#/web/i18n/en.ts'
import { ja } from '#/web/i18n/ja.ts'
import { ko } from '#/web/i18n/ko.ts'
import { zh } from '#/web/i18n/zh.ts'

const messages = { en, zh, ja, ko }
export type Locale = keyof typeof messages

export const languages = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '简体中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
] as const

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && Object.hasOwn(messages, value)
}

export function browserLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const language = tag.toLowerCase().split('-')[0]
    if (isLocale(language)) return language
  }
  return 'en'
}

export const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  messages,
})

export function t(key: MessageKey, values?: Record<string, string | number>) {
  return values ? i18n.global.t(key, values) : i18n.global.t(key)
}

export function asError(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause))
}

export function displayError(error: Error) {
  return error instanceof AppError ? t(error.code) : error.message
}
