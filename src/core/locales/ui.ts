import type { MessagePairs } from './index.ts'

// Terminal UI service and shared words.
export const uiMessages: MessagePairs = {
  'common.none': ['(yok)', '(none)'],
  'common.yes': ['Evet', 'Yes'],
  'common.no': ['Hayır', 'No'],
  'common.yes.key': ['e', 'y'],
  'common.no.key': ['h', 'n'],
  'common.warning_prefix': ['uyarı: {message}', 'warning: {message}'],
  'common.error_prefix': ['Hata: {message}', 'Error: {message}'],
  'ui.ctrl_c_again': ['Çıkmak için 1,5 saniye içinde tekrar Ctrl+C basın.', 'Press Ctrl+C again within 1.5 seconds to exit.'],
  'ui.invalid_choice': ['Geçersiz seçim, tekrar deneyin.', 'Invalid choice, try again.'],
  'ui.theme.unknown': ["Bilinmeyen tema: '{name}'. Mevcut temalar: {available}", "Unknown theme: '{name}'. Available themes: {available}"],
}
