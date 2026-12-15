import type { MessagePairs } from './index.ts'

// Config, project trust and session storage.
export const configMessages: MessagePairs = {
  'config.ext_changed': ['Proje eklentisi değişmiş, yeni onay gerekiyor: {path}', 'Project plugin changed and needs approval again: {path}'],
  'config.trust_unreadable': ['trust.json okunamadı: {error}', 'Could not read trust.json: {error}'],
  'config.untrusted_ignored': [
    'güvenilmeyen proje (.plugsh) etkileşimsiz modda yok sayıldı',
    'untrusted project (.plugsh) ignored in non-interactive mode',
  ],
  'config.file_new_ignored': [
    "{path} yeni eklenmiş, onaylanmadığı için yok sayıldı (plugsh'ı etkileşimli açıp onaylayın)",
    '{path} was added and is ignored until approved (start plugsh interactively to approve it)',
  ],
  'config.file_changed_ignored': [
    "{path} değişmiş, onaylanmadığı için yok sayıldı (plugsh'ı etkileşimli açıp onaylayın)",
    '{path} changed and is ignored until approved (start plugsh interactively to approve it)',
  ],
  'config.diff.approved': ['onaylı', 'approved'],
  'config.diff.new': ['yeni', 'new'],
  'config.project_changed': ['Proje ayarı değişmiş, yeni onay gerekiyor: {path}', 'Project config changed and needs approval again: {path}'],
  'config.unreadable': ['Ayar dosyası okunamadı ({path}): {error}', 'Could not read config file ({path}): {error}'],
  'config.default_created': ['Varsayılan ayar dosyası oluşturuldu: {path}', 'Created default config file: {path}'],
  'config.not_object_global': [
    'Ayar dosyası JSON nesnesi olmalı ({path}); varsayılanlar kullanılıyor',
    'Config file must be a JSON object ({path}); using defaults',
  ],
  'config.not_object_project': [
    'Ayar dosyası JSON nesnesi olmalı ({path}); proje ayarı yok sayıldı',
    'Config file must be a JSON object ({path}); project config ignored',
  ],
  'config.save_untrusted': ['Güvenilmeyen proje klasörüne ayar kaydedilemez', 'Cannot save config into an untrusted project folder'],
  'config.session_log_missing': ['Oturum günlüğü bulunamadı: {id}', 'Session log not found: {id}'],
}
