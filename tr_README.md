# `plugsh` — Eklenti Tabanlı CLI Kodlama Ajanı (Harness)

[English](README.md) · **Türkçe**

**"Everything is a plugin."**  
**DeepSeek Harness**'ın eklenti tabanlı Cordis mimarisinden esinlenerek sıfırdan geliştirilmiş, terminal odaklı kişisel bir CLI kodlama ajanı (harness). TypeScript + Bun üzerinde **Cordis v4** (`4.0.0-rc.15`) mikro-çekirdeği ile çalışır ve macOS / Linux / Windows için tek dosyalık binary olarak paketlenir.

> [!NOTE]
> `plugsh` kendi komut adını (`plugsh`), global klasörünü (`~/.plugsh`, `PLUGSH_HOME` ile değiştirilebilir) ve proje klasörünü (`.plugsh/`) kullanır; böylece DeepSeek Harness (`dsh`, `~/.dsh`, `DSH_HOME`) ile aynı makinede çakışmadan birlikte çalışır.

## Özellikler

- **İzole Çekirdek & Hot-Unload:** `src/core/` sıfır I/O içerir; tüm eklenti kayıtları `ctx.effect` ile yönetilir (`/plugins off <ad>` ile anında kapanır).
- **Üç Katmanlı Yetki:** `Profil` (başlangıç sınırı) → `Mod` (`plan` / `build`, Shift+Tab ile geçiş) → `İzin` (fail-closed `permissions` kapısı, `deny > tmp > autoApproveTags > allow > --yes > sor`).
- **Çoklu LLM Sağlayıcı & Yetenek Tabanlı Router:**
  - Sağlayıcı eklentileri: `ollama` (yerel `/api/chat` NDJSON), `bifrost`, `openrouter`, `openai-compat` (vLLM, LM Studio vb.).
  - Kod somut model adı bilmez; `needs` / `prefer` / `require` bildirir. Akış öncesi hatalarda otomatik yedek modele geçer; `require: ['local']` ile hassas verinin harici buluta çıkmasını engeller.
- **Context Engineering Pipeline:** `prompt` (static/dynamic + prompt cache koruması), `tool-result` (`secret-masker` → `truncate` + `ctx.tmp`), `prepare` (`prune`, `state-injector`, `vision`, `task-state`), `overflow` (`compact-summary` + `/compact undo`).
- **Ajan döngüsü korumaları:** Tur defteri ve tur kancaları (`ctx.agent.registerTurnHook`); `loop-guard` kanıtlanmış özdeş tekrarları not eder ve üçüncüsünü çalıştırmaz, `completion-gate` kaynak kod değişip kontrol çalıştırılmadan bitirilmek istendiğinde bir kez hatırlatır, salt-okunur araçlar paralel çalışır, araç hataları bir sonraki adımı söyler. İsteğe bağlı: takılmada model yükseltme ve otomatik inceleme (`explorer`, `reviewer`, `test-investigator` alt-ajanları).
- **Dayanıklı Oturum Günlüğü:** `~/.plugsh/sessions/<id>/log.jsonl` append-only günlük, kesintiden sonra `plugsh --resume [id]` ile kaldığı yerden devam.
- **Alt-Ajanlar, Kalıcı Hafıza ve Görsel Köprüsü:** Paralel `task` alt-ajanları, oturumlar arası `memory` notları, vision desteklemeyen modeller için görsel köprüsü ve `look_at_image`.
- **Genişletilebilirlik:**
  - Kodsuz içerik: `.plugsh/agents/*.md`, `.plugsh/commands/*.md`, `.plugsh/skills/*/SKILL.md`
  - Çalışma anında harici eklentiler: `.plugsh/ext/*.ts` (derlenmiş binary'de bile yeniden derlemeden yüklenir)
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

Gerçek `~/.plugsh` klasörünüze dokunmadan denemek için `PLUGSH_HOME` kullanabilirsiniz:

```sh
PLUGSH_HOME=/tmp/plugsh-test npm run dev
```

## Tek Dosyalık Binary Derleme

```sh
npm run build:darwin-arm64    # macOS Apple Silicon → dist/plugsh-darwin-arm64
npm run build:darwin-x64      # macOS Intel         → dist/plugsh-darwin-x64
npm run build:linux-x64       # Linux x64           → dist/plugsh-linux-x64
npm run build:linux-x64-musl  # Alpine x64          → dist/plugsh-linux-x64-musl
npm run build:linux-arm64     # Linux arm64         → dist/plugsh-linux-arm64
npm run build:windows-x64     # Windows x64         → dist/plugsh-windows-x64.exe
npm run build:all             # Tüm hedefleri derler
```

Alpine x64 üzerinde musl binary’si sistemde `libstdc++` gerektirir. Platformunuzun binary’sini dosya okuma ve harici eklenti yükleme testiyle doğrulamak için `npm run smoke:binary -- <binary-yolu>` çalıştırabilirsiniz. Test geçici bir çalışma alanı ve yerel sahte Ollama sunucusu kullanır.

### İlk Açılış ve LLM Kurulumu (Hazır Binary)

**GitHub Releases** üzerinden indirilen hazır binary'ler için **Node.js veya Bun kurulu olması gerekmez**:

```sh
chmod +x plugsh-darwin-arm64
./plugsh-darwin-arm64
# macOS (tarayıcıdan indirilen imzasız binary için ilk seferde gerekirse):
# xattr -d com.apple.quarantine ./plugsh-darwin-arm64
```

İlk açılışta `plugsh`, `~/.plugsh/plugins/*.json` varsayılan ayar dosyalarını otomatik oluşturur:
- **Yerel Ollama (sıfır ayar):** Ollama `http://127.0.0.1:11434` üzerinde çalışıyorsa `plugsh` modelleri otomatik keşfeder ve hemen kullanıma hazır olur.
- **Bulut / OpenAI uyumlu API'ler** (DeepSeek, OpenRouter, vLLM, Bifrost vb.): API anahtarını ortam değişkeni olarak verin (örn. `export OPENROUTER_API_KEY=...` veya `DEEPSEEK_API_KEY=...`) ve uç noktayı `~/.plugsh/plugins/openrouter.json` veya `openai-compat.json` (ve `router.json`) içine yazın — ya da `dsh` içinde `/dashboard` açıp tarayıcıdan düzenleyin.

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
| `/sessions` | Oturumları listeler (`plugsh --resume <id>`) |
| `/memory` · `/remember <not>` | Kalıcı hafıza notlarını yönetir |
| `/mcp [restart <ad>]` | MCP sunucularını gösterir / yeniden başlatır |
| `/watch [pause \| off \| on]` | Arka plan izleyicilerini yönetir |
| `/dashboard [open \| url]` | Yerel web kontrol panelini açar (`plugins`, `config`, `skills`, `commands`, `agents`, `tools`) |
| `/skills [new \| add \| show \| remove \| reload]` | Skill'leri listeler, oluşturur, ekler ve yeniler |
| `/theme [ad [--save] \| preview]` | Terminal temasını anında değiştirir |
| `/whoami` · `/trust [revoke]` | Kimlik alanları ve proje güven durumu |
| `/clear [screen]` · `/retry` · `/tmp` · `/exit` | Ekran/oturum kontrolü |

## Harici Eklenti Yazmak (`.plugsh/ext/*.ts`)

Binary'yi yeniden derlemeden `~/.plugsh/ext/` (global) veya `./.plugsh/ext/` (proje, hash onaylı) altına bir `.ts` dosyası bırakarak yeni araç, komut, widget, prompt bölümü veya izleyici ekleyebilirsiniz:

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
      execute: () => 'Merhaba plugsh!',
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

Tüm global (`~/.plugsh` veya `$PLUGSH_HOME`) ve proje (`.plugsh/`) dizin yolları tek merkezde, [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`ConfigFsService`) içinde belirlenir; diğer tüm eklentiler yolları `ctx.config.paths` üzerinden alır:

- **Global dizin önceliği:** `options.globalDir` → `process.env.PLUGSH_HOME` → `~/.plugsh`
- **Proje dizini:** `<workspace>/.plugsh` *(yalnızca proje güven onayı verildikten sonra aktif olur; aynı addaki ayar ve içeriklerde proje globali ezer)*

| Alt dizin / dosya | Kod kaynağı | Ne zaman oluşur? |
|---|---|---|
| `plugins/<ad>.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) (`load`) | Herhangi bir eklenti `ctx.config.load(ad, defaults)` çağırdığında dosya yoksa otomatik yaratılır (`harness.json` varsayılanı [`src/index.ts`](src/index.ts)) |
| `sessions/` · `tmp/` · `trust.json` | [`src/plugins/config-fs.ts`](src/plugins/config-fs.ts) | Oturum başladığında ve proje güven onayı kaydedildiğinde |
| `data/<eklenti>/*.json` | [`src/plugins/store.ts`](src/plugins/store.ts) | Bir eklenti `ctx.store` ile veri kaydettiğinde |
| `history` | [`src/plugins/ui.ts`](src/plugins/ui.ts) | Etkileşimli REPL'de komut girildiğinde (gizli değerler maskelenerek) |
| `AGENTS.md` | [`src/plugins/context/instructions.ts`](src/plugins/context/instructions.ts) · [`src/plugins/dashboard.ts`](src/plugins/dashboard.ts) | Global `~/.plugsh/AGENTS.md` + proje `AGENTS.md` (`CLAUDE.md`) elle veya Dashboard → **AGENTS.md** sekmesinden kaydedildiğinde |
| `skills/` · `commands/` · `agents/` · `ext/` | [`src/plugins/loaders/`](src/plugins/loaders/) | `/skills new\|add`, Dashboard veya dosya ekleme ile |
| `memory.md` · `identity.json` | [`src/plugins/memory.ts`](src/plugins/memory.ts) · [`src/plugins/identity.ts`](src/plugins/identity.ts) | `/remember` kullanıldığında ve global kimlik dosyası oluşturulduğunda |

## Benchmark & Terminal-Bench 2.1

Resmi **Terminal-Bench 2.1 (`terminal-bench/terminal-bench-2-1`, 89 görev, `pass@1`)** benchmark'ında aynı model (`deepseek-flash`, `reasoning_effort=max`) ile `plugsh` ve yayınlanan diğer harness sonuçları:

| Harness | Skor (`pass@1`) | Başarı Oranı | KV Cache Hit | Kaynak |
|---|---:|---:|---:|---|
| **Codex CLI** | 73 / 89 | **%82,0** | — | Yayınlanan 9-harness raporu (Apache Maka) |
| **Apache Maka** | 69 / 89 | **%77,5** | — | Yayınlanan 9-harness raporu |
| **Pi** | 66 / 89 | **%74,2** | — | Yayınlanan 9-harness raporu |
| **`plugsh` (bu repo)** | **65 / 89** | **%73,03** | **%98,51** | [`benchmark/terminal-bench-2.1.md`](benchmark/terminal-bench-2.1.md) |
| **DeepSeek Harness** (`@deepseek-ai/dsh`) | 65 / 89 | **%73,0** | — | Yayınlanan 9-harness raporu |
| **OpenCode** | 58 / 89 | **%65,2** | — | Yayınlanan 9-harness raporu |

- 89 görevlik tam Terminal-Bench 2.1 raporu: [`benchmark/terminal-bench-2.1.md`](benchmark/terminal-bench-2.1.md) ([EN](benchmark/en_terminal-bench-2.1.md))
- Tüm sentetik + çoklu model benchmark özeti (`pilot`, `complex`, `hard`, `perf`): [`benchmark/all_benchmark.md`](benchmark/all_benchmark.md) ([EN](benchmark/en_all_benchmark.md))

## Belgeler

- Etkileşimli HTML rehber & sesli mimari videosu: [`tutorial/index.html`](tutorial/index.html) ([EN](en_tutorial/index.html))
- Pratik kullanım, kavramlar tablosu ve adım adım genişletme rehberi: [`guides/tutorial.md`](guides/tutorial.md) ([EN](guides/en_tutorial.md))
- AI ajanları (Codex, Claude, Cursor vb.) ve geliştiriciler için İngilizce mimari özet: [`guides/project_definition.md`](guides/project_definition.md)
- AI ile vibecoding plugin geliştirme prompt şablonu: [`guides/plugin-dev-prompt.md`](guides/plugin-dev-prompt.md) ([EN](guides/en_plugin-dev-prompt.md))
- Tüm iç tasarım belgeleri, karar kaydı (`D-01`–`D-90`) ve yol haritası: [`docs/README.md`](docs/README.md)

## Geliştirme Süreci

- **Mimari & Tasarım:** Mehmet Ali Aytekin + Claude Opus 5.5
- **Kod & Mimari İnceleme (Review):** Mehmet Ali Aytekin + Kimi 3.1 Pro
- **Geliştirme, Hata Ayıklama, Benchmark & Dokümantasyon:** Gemini 4 Neon
