import type { MessagePairs } from './index.ts'

// Built-in tools: ToolResult.display texts.
export const toolMessages: MessagePairs = {
  'tools.not_found.file': ['Dosya bulunamadı: {path}', 'File not found: {path}'],
  'tools.not_found.dir': ['Dizin bulunamadı: {path}', 'Directory not found: {path}'],
  'tools.not_found.path': ['Yol bulunamadı: {path}', 'Path not found: {path}'],
  'tools.shell.spawn_failed': ['Kabuk komutu başlatılamadı: {error}', 'Could not start the shell command: {error}'],
  'tools.shell.timeout': ['zaman aşımı: {ms} ms', 'timed out: {ms} ms'],
  'tools.shell.exit_code': ['çıkış kodu {code}{output}', 'exit code {code}{output}'],
  'tools.edit.empty': ['old_text boş', 'old_text is empty'],
  'tools.edit.not_found': ['Aranan metin dosyada bulunamadı.', 'The text to replace was not found in the file.'],
  'tools.edit.ambiguous': ['Aranan metin dosyada birden fazla kez geçiyor.', 'The text to replace occurs more than once in the file.'],
  'tools.not_a_file': ['Bu yol bir dosya değil: {path}', 'This path is not a file: {path}'],
  'tools.not_a_dir': ['Bu yol bir dizin değil: {path}', 'This path is not a directory: {path}'],
  'tools.read_denied': ['Dosya okuma izni reddedildi.', 'Reading this file is not permitted.'],
  'tools.write_failed': ['Dosya yazılamadı ({code}): {path}', 'Could not write the file ({code}): {path}'],
  'tools.written': ['Dosya yazıldı: {path}', 'File written: {path}'],
  'tools.edited': ['Dosya düzenlendi: {path}', 'File edited: {path}'],
  'tools.bad_regex': ['Geçersiz düzenli ifade: {error}', 'Invalid regular expression: {error}'],
}
