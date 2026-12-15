# Mimari

## Katmanlar

```
┌──────────────────────────────────────────────────────────────┐
│ src/index.ts: bootstrap (argümanlar, profil, eklenti yükleme) │
├──────────────────────────────────────────────────────────────┤
│ Eklentiler (src/plugins, .plugsh/ext, .plugsh/agents|commands|skills)│
│  ui · agent-loop · repl · context-manager · context/* ·       │
│  permissions · tools-base · loaders/* · config-fs · ...       │
├──────────────────────────────────────────────────────────────┤
│ Çekirdek (src/core): sadece arayüzler, registry'ler, LLM      │
│  config(arayüz) · tools · commands · agents · plugins · llm   │
├──────────────────────────────────────────────────────────────┤
│ Cordis v4: Context, Service, Fiber, effect, events            │
└──────────────────────────────────────────────────────────────┘
```

**Kural:** `src/core/` dosya sistemine, shell'e, ağa ya da terminale dokunmaz ve ajan döngüsü içermez. HTTP istekleri sağlayıcı eklentilerinde (`plugins/llm/*`), diske okuma/yazma `config-fs` eklentisindedir. Çekirdekte bunların yalnızca arayüzleri tanımlıdır.

## Klasör yapısı (kesin)

```text
plugsh/
├── package.json
├── tsconfig.json
├── prompt.md                    # Ana spec
├── AGENTS.md                    # Kodlama ajanları için ortak kurallar (Codex vb.)
├── CLAUDE.md                    # @AGENTS.md + Claude Code'a özel notlar
├── docs/                        # Bu belgeler
├── test/
│   ├── mock-llm.ts              # Senaryolu sahte OpenAI sunucusu
│   └── *.test.ts
└── src/
    ├── index.ts                 # Bootstrap
    ├── core/
    │   ├── types.ts             # Mesaj, araç, agent, komut tipleri + cordis Events augmentation
    │   ├── config.ts            # ConfigService arayüzü (soyut sınıf), disk erişimi yok
    │   ├── tmp.ts               # TmpService arayüzü: oturum klasörü (D-41), disk erişimi yok
    │   ├── session.ts           # SessionLog arayüzü: oturum günlüğü, kayıt tipleri (D-47), disk erişimi yok
    │   ├── secrets.ts           # SecretRegistry: bilinen gizli değerler ve maskeleme (D-52), yalnızca bellek
    │   ├── registry.ts          # ToolRegistry: kayıt (effect), politika filtresi, invoke pipeline'ı
    │   ├── commands.ts          # CommandRegistry
    │   ├── agents.ts            # AgentRegistry: agent tanımları, aktif mod
    │   ├── plugins.ts           # PluginManager: katalog, enable/disable, hata raporu
    │   └── llm.ts               # LLMService: standart mesaj formatı, sağlayıcı registry'si, model kataloğu,
    │                            #   router arayüzü, akış birleştirme, retry/timeout (HTTP yok, sağlayıcılarda)
    └── plugins/
        ├── config-fs.ts         # ConfigService, TmpService ve SessionLog'un disk uygulaması (~/.plugsh + ./.plugsh, oturum klasörü)
        ├── identity.ts          # identity.json → ctx.identity: kimlik alanları, gizli değerler, maskeleme (D-40)
        ├── memory.ts            # hafıza: memory_* araçları, indeks prompt bölümü, /memory, /remember (D-39)
        ├── watch.ts             # izleyici zamanlayıcısı: ctx.watch, /watch (D-44)
        ├── web.ts               # tek yerel web sunucusu: ctx.web (127.0.0.1 + token, D-45)
        ├── notify.ts            # bildirimler: ctx.notify (terminal, işletim sistemi, D-45)
        ├── store.ts             # kalıcı eklenti durumu: ctx.store (~/.plugsh/data/<eklenti>/, D-45)
        ├── llm/
        │   ├── lib/
        │   │   └── openai-wire.ts   # eklenti DEĞİL: OpenAI protokolü (SSE, dönüşümler, hata eşleme) ortak kodu
        │   ├── ollama.ts            # sağlayıcı (Faz 1a): Ollama /api/chat (NDJSON, num_ctx, keşif)
        │   ├── bifrost.ts           # sağlayıcı (Faz 1b): openai-wire + Bifrost'a özgü kısımlar
        │   ├── openai-compat.ts     # sağlayıcı (Faz 1b): openai-wire + yalnızca ayar (vLLM, LM Studio...)
        │   ├── openrouter.ts        # sağlayıcı (Faz 1c): openai-wire + /models'tan yetenek keşfi
        │   ├── router.ts            # yetenek kurallarıyla model seçimi, yedek model, önceki tura sadakat
        │   └── vision.ts            # görsel girdi ayrıştırma, görsel köprüsü, look_at_image, görsel budama
        ├── ui.ts                # TerminalUI: markdown stream, tema/completer kancaları, geçmiş, paneller, girdi
        ├── ui-themes.ts         # Hazır renk temaları (tokyo-night, nord, dracula, gruvbox, high-contrast, mono) + /theme (D-64)
        ├── ui-completer.ts      # Tab otomatik tamamlama: /komutlar, argümanlar, workspace dosya yolları (D-64)
        ├── context-manager.ts   # ContextService: mesaj deposu, pipeline çalıştırıcı, token hesabı, doğrulayıcı
        ├── context/
        │   ├── env-info.ts          # prompt: işletim sistemi, kabuk, cwd, tarih
        │   ├── instructions.ts      # prompt: AGENTS.md ve benzeri proje talimatları
        │   ├── secret-masker.ts     # tool-result: gizli değerleri maskeleme (order 5)
        │   ├── truncate.ts          # tool-result: baş ve son korunarak kırpma; tamamı tmp'ye
        │   ├── prune.ts             # prepare: eski büyük çıktıları özete indirme (yalnızca görünüm)
        │   ├── state-injector.ts    # prepare: dinamik prompt bölümleri → son mesaja <state> bloğu
        │   └── compact-summary.ts   # overflow: LLM ile özetleme
        ├── permissions.ts       # izin kapısı (setPermissionGate) → deny / allow / sor; zorunlu, fail closed (D-63)
        ├── agent-loop.ts        # AgentService: runLoop, ana oturum, task aracı, varsayılan modlar
        ├── repl.ts              # Etkileşimli döngü + yerleşik komutlar
        ├── tools-base.ts        # shell, read_file, write_file, edit_file, list_dir, grep, find_files
        └── loaders/
            ├── md-agents.ts     # .plugsh/agents/*.md → agents registry
            ├── md-commands.ts   # .plugsh/commands/*.md → commands registry
            ├── skills.ts        # .plugsh/skills/*/SKILL.md → skill aracı + prompt indeksi
            ├── mcp.ts           # mcp.json → stdio MCP sunucuları; araçları ctx.tools'a kaydeder
            └── ext.ts           # .plugsh/ext/*.ts → çalışma anında import edilen kod eklentileri
```

Yeni bir eklenti eklendiğinde bu ağaç da güncellenir.

## Çekirdek servisler

| Servis | Dosya | Sorumluluk | Bağımlılık |
|---|---|---|---|
| `ctx.config` | core/config.ts (arayüz), plugins/config-fs.ts (uygulama) | Eklenti başına ayarları okuma, birleştirme, varsayılanı yazma | — |
| `ctx.tmp` | core/tmp.ts (arayüz), plugins/config-fs.ts (uygulama) | Oturum klasörü, eklenti başına alt klasör, eski oturumların temizliği (D-41) | config |
| `ctx.session` | core/session.ts (arayüz), plugins/config-fs.ts (uygulama) | Oturum günlüğüne yazma, günlüğü okuma, oturumları listeleme (D-47) | config |
| `ctx.secrets` | core/secrets.ts | Bilinen gizli değerlerin registry'si, maskeleme (D-52) | — |
| `ctx.i18n` | core/i18n.ts, core/locales/ | Dil paketi registry'si, yerleşik tr/en sözlükleri, `{var}` yerelleştirme ve sıcak-kapatma (D-91, D-94) | — |
| `ctx.plugins` | core/plugins.ts | Eklenti kataloğu, aç/kapat, yükleme hatalarını raporlama | — |
| `ctx.tools` | core/registry.ts | Araç kaydı, profil/mod politikası, `invoke` (doğrulama → `tool:before` → çalıştırma → `tool:after`) | — |
| `ctx.commands` | core/commands.ts | Slash komut kaydı ve çözümleme | — |
| `ctx.agents` | core/agents.ts | Agent tanımları (primary/subagent), aktif mod | — |
| `ctx.llm` | core/llm.ts | Standart format, sağlayıcı registry'si, model kataloğu, router arayüzü, akış birleştirme, yeniden deneme (bkz. `llm.md`) | config |

## Temel eklentiler

| Eklenti | Sağladığı servis | Not |
|---|---|---|
| `config-fs` | `config`, `tmp`, `session` | İlk yüklenir; oturum klasörünü ve günlüğünü oluşturur |
| `identity` | `identity` | `identity.json`'u yalnızca global'den okur; gizli değerleri eklenti başına izinle verir |
| `memory` | — | Hafıza araçları, indeks prompt bölümü, `/memory` ve `/remember` komutları |
| `watch` | `watch` | İzleyicilerin zamanlaması, duraklatma, hata geri çekilmesi, `/watch` (`watchers.md`) |
| `web` | `web` | Tek yerel HTTP sunucusu; eklentiler kendi yollarını bağlar |
| `notify` | `notify` | Bildirim kanalları, tekrar bastırma, sessiz saatler; terminal bildirimlerini tur aralarına erteler |
| `store` | `store` | Eklenti başına kalıcı durum |
| `ollama`, `bifrost`, `openrouter`, `openai-compat` | — | Her biri ayrı eklenti. `ctx.llm.registerProvider` ile sağlayıcı kaydeder, modelleri keşfeder. OpenAI protokolünü konuşanlar `llm/lib/openai-wire.ts` kodunu paylaşır. |
| `router` | — | `ctx.llm.setRouter` ile model seçicisini kaydeder |
| `vision` | — | Görsel girdi ayrıştırıcısı, `prepare` adımları, `look_at_image` aracı |
| `ui` | `ui` | Terminal girdisinin tek sahibi |
| `context-manager` | `context` | Pipeline çalıştırıcısı; stratejiler `context/*` eklentilerinde |
| `agent-loop` | `agent` | `runLoop` ve `task` aracı; `plan`/`build` modlarını kaydeder |
| `repl` | `repl` | Etkileşimli döngü ve yerleşik komutlar |
| `permissions` | — | İzin kapısı; zorunlu, kapatılamaz. Yüklenemezse yazma, shell ve ağ araçları reddedilir (D-63) |
| `tools-base` | — | Temel dosya ve shell araçları |
| `loaders/*` | — | Markdown içeriğini, harici eklentileri ve MCP sunucularının araçlarını yükler |

## Açılış sırası

1. Argümanlar parse edilir (`--profile`, `--mode`, `-p`, `--yes`, `--cwd`, `--model`, `--resume`). `--model` bir model id'sini sabitler.
2. `new Context()` ile kök context oluşturulur, ardından `secrets` (`core/secrets.ts`) ve `config-fs` yüklenir.
3. `config.load('harness')` okunur ve profil çözülür (profil yoksa hata verip mevcut profiller listelenir).
4. Kalan çekirdek servisler yüklenir: `plugins`, `tools`, `commands`, `agents`. Profilin araç politikası `tools` servisine verilir.
5. `ui` yüklenir. Proje kökünde `./.plugsh` varsa güven kontrolü yapılır ve `config.setProjectTrust(...)` çağrılır (`config.md` "Proje güveni"). Profil bu noktadan önce yalnızca global `harness.json`'dan çözülür. Proje güvenilirse `harness.json` yeniden okunur; proje profili değiştirirse yeni profil kullanılır ve `tools` politikası güncellenir. Ardından oturum, geçici dosya ve LLM servisleri oluşturulur. Oturum temizliği ve LLM zaman aşımı ilk açılışta onaylanan ayarlarla çalışır.
6. Profildeki diğer eklentiler sırayla `plugins.enable(name)` ile yüklenir. `identity` sağlayıcılardan önce, sağlayıcılar ve router `agent-loop`'tan önce gelir. Model keşfi arka planda yapılır ve açılışı bekletmez; ilk `route()` çağrısı en fazla `discoveryTimeoutMs` kadar bekler (`llm.md` §4). Hata veren eklenti raporlanır ama açılış durmaz. Ancak `ui`, `agent-loop` ya da `repl` (etkileşimli modda) yüklenemezse program çıkar.
7. `--resume` verildiyse `context-manager` geçmişi günlükten yeniden kurar (`context-engineering.md` "Oturum günlüğü").
8. `-p "..."` verildiyse tek seferlik çalışılır ve çıkış kodu döner. Verilmediyse `repl.start()` çağrılır. CLI her iki modun sonunda kök fiberı kapatır ve eklenti temizliklerini bekler.

## Yaşam döngüsü ve hot-unload

- Her eklenti bir cordis `Fiber`'ıdır. `await ctx.use(plugin)` eklenti hata verirse exception fırlatır; bu durumda fiber durumu `FAILED` olur.
- Eklentilerin yaptığı tüm kayıtlar (araç, komut, agent, widget, prompt bölümü, pipeline adımı) servis içinde `this.ctx.effect(...)` ile yapılır. Servis içindeki `this.ctx`, çağıran eklentinin bağlamına bağlıdır. Böylece eklenti kapatılınca kayıtları otomatik silinir.
- `/plugins off <ad>` komutu `fiber.dispose()` çağırır; `/plugins on <ad>` eklentiyi yeniden yükler. Çekirdek ve zorunlu eklentiler kapatılamaz.
- `PluginManager` eklentileri **kök context** üzerine yükler. Komutu hangi eklenti çalıştırmış olursa olsun, yüklenen eklenti o eklentiye bağlı kalmaz.
