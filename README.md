# `dsh` — Eklenti Tabanlı CLI Kodlama Ajanı (Harness)

**"Everything is a plugin."**  
TypeScript + Bun üzerinde **Cordis v4** (`4.0.0-rc.15`) mikro-çekirdeği ile geliştirilmiş, tek dosyalık binary olarak paketlenebilen çapraz platform (macOS / Linux / Windows) CLI kodlama ajanı.

## Özellikler

- **İzole Çekirdek & Hot-Unload:** `src/core/` sıfır I/O içerir; tüm eklenti kayıtları `ctx.effect` ile yönetilir (`/plugins off <ad>` ile anında kapanır).
- **Üç Katmanlı Yetki:** `Profil` (başlangıç sınırı) → `Mod` (`plan` / `build`, Shift+Tab ile geçiş) → `İzin` (fail-closed `permissions` kapısı, `deny > tmp > autoApproveTags > allow > --yes > sor`).
- **Çoklu LLM Sağlayıcı & Yetenek Tabanlı Router:**
  - Sağlayıcı eklentileri: `ollama` (yerel `/api/chat` NDJSON), `bifrost`, `openrouter`, `openai-compat` (vLLM, LM Studio vb.).
  - Kod somut model adı bilmez; `needs` / `prefer` / `require` bildirir. Akış öncesi hatalarda otomatik yedek modele geçer; `require: ['local']` ile hassas verinin harici buluta çıkmasını engeller.
- **Context Engineering Pipeline:** `prompt` (static/dynamic + prompt cache koruması), `tool-result` (`secret-masker` → `truncate` + `ctx.tmp`), `prepare` (`prune`, `state-injector`, `vision`, `task-state`), `overflow` (`compact-summary` + `/compact undo`).
- **Ajan döngüsü korumaları:** Tur defteri ve tur kancaları (`ctx.agent.registerTurnHook`); `loop-guard` kanıtlanmış özdeş tekrarları not eder ve üçüncüsünü çalıştırmaz, `completion-gate` kaynak kod değişip kontrol çalıştırılmadan bitirilmek istendiğinde bir kez hatırlatır, salt-okunur araçlar paralel çalışır, araç hataları bir sonraki adımı söyler. İsteğe bağlı: takılmada model yükseltme ve otomatik inceleme (`explorer`, `reviewer`, `test-investigator` alt-ajanları).
- **Dayanıklı Oturum Günlüğü:** `~/.dsh/sessions/<id>/log.jsonl` append-only günlük, kesintiden sonra `dsh --resume [id]` ile kaldığı yerden devam.
- **Alt-Ajanlar, Kalıcı Hafıza ve Görsel Köprüsü:** Paralel `task` alt-ajanları, oturumlar arası `memory` notları, vision desteklemeyen modeller için görsel köprüsü ve `look_at_image`.
- **Genişletilebilirlik:**
  - Kodsuz içerik: `.dsh/agents/*.md`, `.dsh/commands/*.md`, `.dsh/skills/*/SKILL.md`
  - Çalışma anında harici eklentiler: `.dsh/ext/*.ts` (derlenmiş binary'de bile yeniden derlemeden yüklenir)
  - Stdio **MCP köprüsü** (`mcp.json`) + araç görselleri (`D-38`)
  - Kurumsal kimlik & gizli bilgi servisi (`identity.json`, `ctx.secrets`)
  - Arka plan **izleyicileri** (`ctx.watch`, `ctx.web`, `ctx.notify`, `ctx.store`)

## Kurulum ve Çalıştırma

```sh
npm install
npm run typecheck
npm test

# Geliştirme modunda etkileşimli başlat
npm run dev

# Belirli bir model veya salt-okunur profille başlat
npm run dev -- --model=qwen2.5:7b
npm run dev -- --profile=review

# Tek seferlik (etkileşimsiz) çalıştırma
npm run dev -- -p "src/core altındaki dosyaları özetle"

# Önceki oturuma devam et
npm run dev -- --resume
```

Gerçek `~/.dsh` klasörünüze dokunmadan denemek için `DSH_HOME` kullanabilirsiniz:

```sh
DSH_HOME=/tmp/dsh-test npm run dev
```

## Tek Dosyalık Binary Derleme

```sh
npm run build:darwin-arm64    # macOS Apple Silicon → dist/dsh-darwin-arm64
npm run build:darwin-x64      # macOS Intel         → dist/dsh-darwin-x64
npm run build:linux-x64       # Linux x64           → dist/dsh-linux-x64
npm run build:linux-x64-musl  # Alpine x64          → dist/dsh-linux-x64-musl
npm run build:linux-arm64     # Linux arm64         → dist/dsh-linux-arm64
npm run build:windows-x64     # Windows x64         → dist/dsh-windows-x64.exe
npm run build:all             # Tüm hedefleri derler
```

Alpine x64 üzerinde musl binary’si sistemde `libstdc++` gerektirir. Platformunuzun binary’sini dosya okuma ve harici eklenti yükleme testiyle doğrulamak için `npm run smoke:binary -- <binary-yolu>` çalıştırabilirsiniz. Test geçici bir çalışma alanı ve yerel sahte Ollama sunucusu kullanır.

## Temel Slash Komutları

| Komut | Açıklama |
|---|---|
| `/help` | Tüm komutları listeler |
| `/mode [plan \| build]` | Çalışma modunu değiştirir (kısayol: **Shift+Tab**) |
| `/model [id \| auto]` | Model kataloğunu listeler veya model sabitler |
| `/tools` | Aktif profildeki araçları listeler |
| `/plugins [on \| off <ad>]` | Eklentileri çalışma anında açar/kapatır |
| `/context [pipeline \| dump]` | Token dağılımı, pipeline adımları ve son istek dökümü |
| `/compact [odak \| undo]` | Geçmişi özetler veya son özetlemeyi geri alır |
| `/sessions` | Oturumları listeler (`dsh --resume <id>`) |
| `/memory` · `/remember <not>` | Kalıcı hafıza notlarını yönetir |
| `/mcp [restart <ad>]` | MCP sunucularını gösterir / yeniden başlatır |
| `/watch [pause \| off \| on]` | Arka plan izleyicilerini yönetir |
| `/dashboard [open \| url]` | Yerel web kontrol panelini açar (`plugins`, `config`, `skills`, `commands`, `agents`, `tools`) |
| `/skills [new \| add \| show \| remove \| reload]` | Skill'leri listeler, oluşturur, ekler ve yeniler |
| `/theme [ad [--save] \| preview]` | Terminal temasını anında değiştirir |
| `/whoami` · `/trust [revoke]` | Kimlik alanları ve proje güven durumu |
| `/clear [screen]` · `/retry` · `/tmp` · `/exit` | Ekran/oturum kontrolü |

## Harici Eklenti Yazmak (`.dsh/ext/*.ts`)

Binary'yi yeniden derlemeden `~/.dsh/ext/` (global) veya `./.dsh/ext/` (proje, hash onaylı) altına bir `.ts` dosyası bırakarak yeni araç, komut, widget, prompt bölümü veya izleyici ekleyebilirsiniz:

```ts
export default {
  name: 'hello-ext',
  inject: ['tools', 'commands', 'ui'],
  apply(ctx: any) {
    ctx.tools.register({
      name: 'hello_world',
      description: 'Örnek araç',
      parameters: { type: 'object', properties: {} },
      tags: ['read'],
      execute: () => 'Merhaba dsh!',
    })
    ctx.commands.register({
      name: 'hello',
      description: 'Selam verir',
      run: () => ctx.ui.success('Merhaba!'),
    })
  },
}
```

Hazır örnekler:
- [examples/git-info.ts](examples/git-info.ts): Header widget, dinamik prompt bölümü ve `/git` komutu.
- [examples/grafana-watch.ts](examples/grafana-watch.ts): Periyodik Grafana alarm/metrik izleyicisi, yerel web dashboard'u ve `grafana_alerts` / `grafana_metric` araçları.
- [examples/my-tasks.ts](examples/my-tasks.ts): JSON tabanlı görev takip web uygulaması (`ctx.web` + SSE), `/tasks` CLI komutu ve AI araçları.

## Dizin Yapısı ve Yapılandırma Kaynakları

Tüm global (`~/.dsh` veya `$DSH_HOME`) ve proje (`.dsh/`) dizin yolları tek merkezde, [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`ConfigFsService`) içinde belirlenir; diğer tüm eklentiler yolları `ctx.config.paths` üzerinden alır:

- **Global dizin önceliği:** `options.globalDir` → `process.env.DSH_HOME` → `~/.dsh`
- **Proje dizini:** `<workspace>/.dsh` *(yalnızca proje güven onayı verildikten sonra aktif olur; aynı addaki ayar ve içeriklerde proje globali ezer)*

| Alt dizin / dosya | Kod kaynağı | Ne zaman oluşur? |
|---|---|---|
| `plugins/<ad>.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`load`) | Herhangi bir eklenti `ctx.config.load(ad, defaults)` çağırdığında dosya yoksa otomatik yaratılır (`harness.json` varsayılanı [`src/index.ts`](src/index.ts)) |
| `sessions/` · `tmp/` · `trust.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) | Oturum başladığında ve proje güven onayı kaydedildiğinde |
| `data/<eklenti>/*.json` | [`src/plugins/store.ts`](src/plugins/store.ts) | Bir eklenti `ctx.store` ile veri kaydettiğinde |
| `history` | [`src/plugins/ui.ts`](src/plugins/ui.ts) | Etkileşimli REPL'de komut girildiğinde (gizli değerler maskelenerek) |
| `AGENTS.md` | [`src/plugins/context/instructions.ts`](src/plugins/context/instructions.ts) · [`src/plugins/dashboard.ts`](src/plugins/dashboard.ts) | Global `~/.dsh/AGENTS.md` + proje `AGENTS.md` (`CLAUDE.md`) elle veya Dashboard → **AGENTS.md** sekmesinden kaydedildiğinde |
| `skills/` · `commands/` · `agents/` · `ext/` | [`src/plugins/loaders/`](src/plugins/loaders/) | `/skills new\|add`, Dashboard veya dosya ekleme ile |
| `memory.md` · `identity.json` | [`src/plugins/memory.ts`](src/plugins/memory.ts) · [`src/plugins/identity.ts`](src/plugins/identity.ts) | `/remember` kullanıldığında ve global kimlik dosyası oluşturulduğunda |

## Belgeler

- AI ajanları (Codex, Claude, Cursor vb.) ve geliştiriciler için mimari özet: [`project_definition.md`](project_definition.md)
- Pratik kullanım, kavramlar tablosu ve adım adım genişletme rehberi: [`tutorial.md`](tutorial.md)
- AI ile vibecoding plugin geliştirme prompt şablonu: [`plugin-dev-prompt.md`](plugin-dev-prompt.md)
- Tüm mimari belgeler, karar kaydı ve yol haritası: [`docs/README.md`](docs/README.md)
