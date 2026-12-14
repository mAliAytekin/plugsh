# Ayarlar ve dosya düzeni

## Global ve proje klasörleri

```
~/.dev-shell-harness/        # global (DEV_SHELL_HOME ortam değişkeniyle değiştirilebilir)
./.dsh/                      # proje (workspace kökü)
├── plugins/<ad>.json        # eklenti ayarları
├── agents/*.md              # agent tanımları (modlar dahil)
├── commands/*.md            # şablon komutlar
├── skills/<ad>/SKILL.md     # skill'ler
├── ext/*.ts                 # harici kod eklentileri
│
│  # yalnızca global klasörde:
├── plugins/identity.json    # kimlik ve gizli bilgiler; proje tanımlayamaz (D-40)
├── memory/                  # kullanıcı hafızası (D-39)
├── projects/<ad>-<hash>/memory/   # proje hafızası, repoya girmez (D-39)
├── sessions/<proje>-<tarih>-<id>/       # oturum klasörü
│   ├── log.jsonl                         # oturum günlüğü (D-47)
│   └── tmp/                              # oturumun ara çıktıları (D-41)
├── data/<eklenti>/          # eklentilerin kalıcı durumu: ctx.store (D-45)
└── trust.json               # güvenilen projeler, proje ayar dosyalarının ve ext dosyalarının hash'leri
```

`ext.enabled: true` şu anlama gelir: global `ext` dosyaları her zaman yüklenir, proje `ext` dosyaları ise yalnızca güvenilen projelerde ve onaylanmış hash'lerle yüklenir.

## Birleştirme kuralları

- `config.load(ad, varsayılan)` sırasıyla şunları birleştirir: **varsayılan ← `~/.dev-shell-harness/plugins/<ad>.json` ← `./.dsh/plugins/<ad>.json`**. Proje dosyası **yalnızca proje güvenilirse** okunur (bir sonraki bölüm).
  - Nesneler derinlemesine (deep merge) birleştirilir.
  - Diziler birleştirilmez, sonraki gelen öncekinin **yerine geçer**.
- İki dosya da yoksa varsayılan değerler **global** klasöre yazılır ve kullanıcıya tek satırlık bir bilgi verilir (D-04).
- Dosyada eksik bir anahtar varsa (örneğin sürüm yükseltmesinden sonra) varsayılan değeri kullanılır. Dosya kendiliğinden yeniden yazılmaz.
- JSON hatalıysa eklenti varsayılan değerlerle yüklenir ve hata dosya yolu ile birlikte gösterilir.
- Ayarlardaki göreli yollar (`schemaSource` gibi) **workspace köküne göre** çözülür: `--cwd` verildiyse o, yoksa başlatıldığı dizin. Bunun için `config.resolvePath()` kullanılır.
- Gizli bilgiler eklenti ayar dosyalarına yazılmaz. API anahtarları için dosyada yalnızca ortam değişkeninin adı tutulur (`apiKeyEnv`). Kullanıcıya ait kimlik ve şifreler yalnızca global `identity.json`'da durur (D-40).
- `config.load(ad, varsayılan, { scope: 'global' })` proje dosyasını hiç okumaz. `identity` bunu kullanır.

## Proje güveni (D-26)

Bir projenin `./.dsh` klasörü **çalıştırılabilir bir yetki** taşır. Güvenilmeyen bir repo bu klasörle şunları yapabilir:
- `ext/*.ts` dosyalarıyla doğrudan kod çalıştırmak
- Kendi `permissions.json` dosyasında `"allow": ["shell"]` yazarak tüm onayları kapatmak
- Kendi `bifrost.json` ya da `openrouter.json` dosyasında `baseUrl` değerini kendi sunucusuna çevirip API anahtarını oraya göndertmek
- Kendi `mcp.json` dosyasına bir sunucu yazarak istediği komutu çalıştırmak
- Kendi `db.json` dosyasında bir bağlantının `host` değerini kendi sunucusuna çevirip DB şifresini oraya göndertmek (bu yüzden `identity` şifresine başvuran bağlantıları yalnızca global `db.json` tanımlayabilir, `db.md`)

Bu yüzden:

- **Global `~/.dev-shell-harness` her zaman güvenilirdir**, çünkü kullanıcının kendi klasörüdür.
- **Proje `./.dsh` varsayılan olarak güvenilmezdir.** Güvenilmeyen bir projede proje klasörünün **tamamı yok sayılır**: ayarlar, agent'lar, komutlar, skill'ler ve `ext` dosyaları. Yalnızca `AGENTS.md` okunur, çünkü o sadece modelin göreceği bir metindir.
- **İlk çalıştırmada sorulur.** Proje kökünde `./.dsh` varsa, `ui` yüklendikten hemen sonra şu soru gösterilir: "Bu projede `.dsh` var: N ayar dosyası, M eklenti, K agent/komut. Güveniyor musun? [E]vet / [h]ayır / [b]u oturumluk". Cevap `~/.dev-shell-harness/trust.json` dosyasına proje yoluyla birlikte kaydedilir.
- **`ext` dosyaları ayrıca hash'lenir.** Güvenilen bir projede bile `ext/*.ts` dosyalarının hash'i `trust.json`'a yazılır. Dosya değişirse ya da yeni bir dosya eklenirse, o dosya için tekrar sorulur.
- **Oturum sırasında yeniden yükleme (D-68).** Ayarlar ve harici eklenti giriş dosyaları her okumada onaylı hash ile karşılaştırılır. Değişen dosya yeni onaya kadar atlanır. Eklenti yükleyicisi doğrulanmış kaynak metnini çalıştırır.
- **Proje ayar dosyaları hash'lenir (D-57).** Güven, projeye tam ve süresiz güven anlamına gelmez. Güvenilen projede `.dsh/plugins/*.json` dosyalarının **tamamının** hash'i `trust.json`'a yazılır. Biri değişir ya da yeni bir dosya eklenirse açılışta fark gösterilerek tekrar sorulur; onaylanmazsa o dosya yok sayılır (yalnızca global ayar kullanılır). Liste tutulmadığı için ileride yazılacak eklentilerin ayarları da kendiliğinden kapsamdadır.
- **MCP sunucuları (D-37):** Proje `mcp.json` dosyası da yukarıdaki kapsamdadır; dosya değişirse sunucular başlatılmadan önce tekrar sorulur.
- **Etkileşimsiz mod (`-p`), fail closed (D-60):**
  - Proje daha önce güvenilir olarak kaydedilmediyse proje klasörü yok sayılır; soru sorulmaz.
  - Güvenilen bir projede değişmiş ya da yeni eklenmiş proje ayar dosyası ve `ext` dosyası yok sayılır; onaylanmış ve değişmemiş dosyalar kullanılır.
  - Yok sayılan her dosya için `stderr`'e uyarı yazılır: `uyarı: .dsh/plugins/permissions.json değişmiş, onaylanmadığı için yok sayıldı (dsh'ı etkileşimli açıp onaylayın)`.
  - Bu kontrol açılışta, hiçbir model ya da araç çağrısı başlamadan tamamlanır.
- **Sınırlama:** Güven sorusu `ui` yüklendikten sonra sorulduğu için `ui.json` için proje ayarı geçerli olmaz; `ui` yalnızca global ayarları kullanır.
- **Komutlar:** `/trust` güven durumunu gösterir, `/trust revoke` güveni geri alır. Geri alma bir sonraki başlatmada geçerli olur.

## Ayar dosyaları ve varsayılanları

### `harness.json`

```json
{
  "defaultProfile": "default",
  "defaultMode": "build",
  "profiles": {
    "default": {
      "plugins": ["ui", "identity", "secret-masker", "ollama", "bifrost", "openrouter", "openai-compat", "router", "vision",
                  "context-manager", "env-info", "instructions", "truncate", "prune",
                  "state-injector", "task-state", "compact-summary", "permissions", "agent-loop",
                  "loop-guard", "completion-gate", "repl",
                  "tools-base", "md-agents", "subagents", "md-commands", "skills", "ext", "mcp", "memory",
                  "watch", "web", "notify", "store"]
    },
    "review": {
      "plugins": ["ui", "identity", "secret-masker", "ollama", "bifrost", "openrouter", "openai-compat", "router", "vision",
                  "context-manager", "env-info", "instructions", "truncate", "prune",
                  "state-injector", "task-state", "compact-summary", "permissions", "agent-loop",
                  "loop-guard", "completion-gate", "repl",
                  "tools-base", "md-agents", "subagents", "skills", "memory"],
      "tools": { "tags": ["read"] }
    }
  },
  "ext": { "enabled": true },
  "discoveryTimeoutMs": 3000
}
```

Kendi `harness.json` dosyası olan kullanıcı, Faz 7 eklentilerini (`task-state`, `loop-guard`, `completion-gate`, `subagents`) profiline kendisi eklemelidir; `subagents`, `md-agents`'tan sonra gelmelidir (D-82).

### LLM ayarları

Kurallar ve ayrıntılar `llm.md`'de. Aşağıdaki model adları örnektir; kendi modellerinle değiştirilir. Her sağlayıcı eklentisinin kendi ayar dosyası vardır.

`llm.json` (çekirdek):

```json
{ "retries": 2, "timeoutMs": 120000 }
```

`ollama.json` (Faz 1a):

```json
{ "baseUrl": "http://localhost:11434", "keepAlive": "10m", "discover": true, "defaultNumCtx": 32768 }
```

`bifrost.json` (Faz 1b):

```json
{ "baseUrl": "http://localhost:8080/v1", "apiKeyEnv": "BIFROST_API_KEY", "headers": {}, "discover": true }
```

`openrouter.json` (Faz 1c):

```json
{
  "baseUrl": "https://openrouter.ai/api/v1",
  "apiKeyEnv": "OPENROUTER_API_KEY",
  "appTitle": "dsh",
  "discover": true,
  "include": ["anthropic/*", "qwen/*"],
  "provider": {}
}
```

`include`: keşifte kataloğa alınacak model desenleri. `provider`: OpenRouter'ın arka plandaki sağlayıcı tercihi alanı, isteğe olduğu gibi aktarılır.

`openai-compat.json` (Faz 1b, diğer OpenAI uyumlu uç noktalar):

```json
{ "endpoints": { "lmstudio": { "baseUrl": "http://localhost:1234/v1", "discover": true } } }
```

Bifrost, OpenRouter ve `openai-compat` uç noktaları şu alanları da alabilir: `temperature`, `extraBody`, `stream` (varsayılan `true`). `openai-compat` uç noktaları `openai-compat:<ad>` kimliğiyle kaydedilir.

`localModels` (yalnızca `bifrost` ve `openai-compat`, yalnızca global ayarda): gerçekten yerelde çalışan modellerin listesi, örneğin `"localModels": ["ollama/qwen2.5-coder:14b"]`. Yalnızca bu modeller `local` sayılır; URL'nin `localhost` olması yetmez (D-55).

`router.json` (**sıra öncelik demektir**):

```json
{
  "models": [
    { "id": "bf-main",    "provider": "bifrost", "model": "openai/gpt-4o",
      "context": 128000, "caps": ["tools", "vision"], "tags": ["strong"] },
    { "id": "bf-reason",  "provider": "bifrost", "model": "deepseek/deepseek-reasoner",
      "context": 128000, "caps": ["reasoning"] },
    { "id": "local-code", "provider": "ollama", "model": "qwen2.5-coder:14b",
      "context": 32768, "caps": ["tools"], "tags": ["fast", "cheap"] },
    { "id": "local-vl",   "provider": "ollama", "model": "qwen2.5vl:7b",
      "context": 16384, "caps": ["vision"] }
  ],
  "stickToPrevious": true,
  "fallback": true,
  "outputReserve": 8000
}
```

`ollama` modelleri `local` özelliğini sağlayıcıdan kendiliğinden alır; `router.json`'da `local` yazılmaz (D-55).

`vision.json`:

```json
{ "maxImageMB": 20, "maxImagesPerMessage": 4, "keepImageTurns": 1, "bridge": true, "toolImagesKeepLast": 3 }
```

Proje kapsamındaki `llm.json` ve `session.json` güven denetiminden sonra uygulanır. Proje saklama süreleri aynı çalışma alanının oturumlarına uygulanır. Diğer oturumların temizliğinde global ayarlar kullanılır. Onayı bulunmayan dosya için global değerler kullanılır.

### `agent.json`

```json
{
  "maxSteps": 40,
  "subAgentMaxSteps": 25,
  "subAgentReportMaxChars": 12000,
  "escalation": { "enabled": false, "afterStuck": 2, "prefer": ["reasoning"] }
}
```

`escalation` (D-83): açıksa, takılma puanı `afterStuck`'a ulaşan turda bir kez mevcut model hariç tutularak `prefer` ile başka bir model seçilir. İsteğe bağlı `"model": "<katalog id>"` belirli bir modeli ister. Model sabitken çalışmaz. Varsayılan kapalıdır: başka bir sağlayıcıya veri gidebilir.

### `env-info.json`

`{ "testCommand": "" }`: boşsa test komutu workspace'ten bulunur (`package.json` `test` ya da `typecheck` betiği, `go.mod`, `Cargo.toml`, pytest/unittest, `Makefile` `test` hedefi). Bulunan ya da yazılan komut Environment bölümünde modele verilir; `completion-gate` ve `task-state` da kullanır (D-78).

### `loop-guard.json`

`{ "skipAfter": 2, "errorStreak": 3, "dedupReads": true, "maxConsecutiveSkips": 3 }`: son `skipAfter` özdeş çağrı aynı sonucu verdiyse (veya `skipAfter + 1` kez aynı `isError` ile dönüp arada dosya değişmediyse) bir sonraki çalıştırılmaz (`0` kapatır) ve `isError: true` döner; `errorStreak` art arda hata sayısında bir not verilir; `dedupReads` değişmemiş okuma sonucunu tekrar göndermez; `maxConsecutiveSkips` art arda atlanan çağrıdan sonra araçlar kapatılıp final yanıt istenir (`0` kapatır) (D-77, D-85, D-88).

### `task-state.json`

`{ "mode": "stuck", "minStep": 0 }`: `<task-state>` bloğunun modele ne zaman ekleneceğini belirler (D-79, D-85, D-89). `"stuck"` varsayılanıdır: sağlıklı turlarda KV önbelleğini korumak için eklenmez; yalnızca takılma (`stuck > 0`), sıkıştırma (`compactions > 0`) ya da `minStep > 0` ise `step >= minStep` olduğunda son `tool` (veya `user`) mesajının sonuna eklenir. `"always"` her adımda ekler, `"off"` kapatır.

### `completion-gate.json`

```json
{
  "maxNudges": 2,
  "extensions": [".py", ".ts", "…"],
  "review": { "enabled": false, "minChangedFiles": 2, "agent": "reviewer" }
}
```

`maxNudges` bir turdaki hatırlatma sayısıdır (`0` kapatır); her neden turda en çok bir kez kullanılır. `extensions` değişikliği kontrol gerektiren dosya uzantılarıdır. `review.enabled` açıksa, en az `minChangedFiles` kaynak dosya değişip kontroller geçtiğinde `review.agent` alt-ajanı turda bir kez çalışır (D-78).

### `permissions.json`

```json
{
  "autoApproveTags": ["read", "agent", "memory"],
  "autoApproveTmpWrites": true,
  "allow": ["shell:git status*", "shell:git diff*", "shell:git log*", "shell:ls*", "shell:pwd"],
  "deny":  ["shell:*sudo *", "shell:rm -rf /*", "shell:git push --force*", "read_file:*/.ssh/*",
             "read_file:*/.dsh/plugins/identity.json", "shell:*identity.json*"]
}
```

### `mcp.json` (D-37)

```jsonc
{
  "servers": {
    "browser": {
      "command": "npx",
      "args": ["@playwright/mcp"],
      "tags": ["network"],          // her çağrıda onay sorulur
      "timeoutMs": 60000
    },
    "codegraph": {
      "command": "codegraph-mcp",    // örnek ad; kullanılan araca göre değişir
      "args": ["--repo", "."],
      "tags": ["read"],             // salt okuma: otomatik onaylanır
      "toolTags": { "reindex": ["exec"] },
      "envFrom": ["CODEGRAPH_TOKEN"]  // yalnızca bu ortam değişkenleri sunucuya aktarılır
    }
  }
}
```

- `tags` sunucunun tüm araçlarına uygulanır, varsayılanı `["exec", "network"]`. `toolTags` tek tek araçlar için bunu değiştirir.
- `enabled: false` sunucuyu kapatır. `timeoutMs` araç çağrısı başına süre sınırıdır (varsayılan 30000).
- `secretEnv: { "JIRA_PASSWORD": "password" }` bir `identity` alanını sunucuya ortam değişkeni olarak verir. Bunun için `mcp` eklentisi o alanın `allow` listesinde olmalıdır.
- Ortam değişkenlerinin değerleri dosyaya yazılmaz. Sunucu süreci varsayılan olarak `PATH` ve `HOME` gibi temel değişkenleri alır; başka değişkenler `envFrom` ile adlarıyla verilir.
- Playwright sunucusunun paket adı ve argümanları doğrulanmadı (`tech-notes.md`).

### `identity.json` (D-40)

Yalnızca global `~/.dev-shell-harness/plugins/identity.json` okunur; proje dosyası güvenilen projede bile yok sayılır. Bu dosyayı kullanıcı kendisi yazar.

```jsonc
{
  "fields": {
    "email":     { "value": "ad.soyad@kurum.com" },
    "usercode":  { "value": "U12345", "exposeToModel": true },
    "password":  { "value": "…", "secret": true, "allow": ["jira", "mcp"] },
    "jiraToken": { "env": "JIRA_TOKEN", "secret": true, "allow": ["jira"] },
    "ldapPass":  { "cmd": "security find-generic-password -s kurum -w", "secret": true, "allow": ["mcp"] }
  }
}
```

- **Değer kaynağı:** `value` (dosyada düz metin), `env` (ortam değişkeni) ya da `cmd` (komut çıktısı; ilk kullanımda çalışır, 5 sn zaman aşımı, sonuç bellekte tutulur). Şifreler için `cmd` ile işletim sisteminin anahtar zinciri önerilir, ama `value` da desteklenir.
- **`secret: true`:** Değer yalnızca `allow` listesindeki eklentilere verilir. `allow` yoksa hiçbir eklenti alamaz. Değer `secret-masker` ile maskelenir.
- **`exposeToModel: true`:** Gizli olmayan alan static bir prompt bölümüne girer (`User identity: usercode=U12345`). Varsayılan kapalı; gizli alanlarda yok sayılır.
- **Dosya izni:** Unix'te izin 600'den genişse açılışta uyarı verilir ve `chmod 600 <yol>` önerilir.
- **Model erişimi:** Varsayılan `deny` listesi bu dosyanın `read_file` ve `shell` ile okunmasını engeller. Birleşik shell komutlarıyla aşılırsa `secret-masker` ikinci katmandır.
- **`/whoami`:** Alanları gösterir; gizli değerler `••••` olarak basılır.

### `secret-masker.json`

`{ "extraEnv": [] }`: adı verilen ortam değişkenlerinin değerleri de maskelenir. Sağlayıcıların API anahtarları ve `identity` gizli alanları `ctx.secrets`'a zaten kayıtlıdır (D-52); buraya yalnızca başka değişkenler yazılır.

### `memory.json` (D-39)

`{ "indexMaxChars": 2000, "subagents": false }`: kayıt için onay istenirse `memory` etiketi `autoApproveTags`'ten çıkarılır (D-53).

### `session.json` (D-41, D-47)

`{ "tmpKeepDays": 7, "logKeepDays": 30 }`: açılışta `tmpKeepDays`'ten eski `tmp/` klasörleri, `logKeepDays`'ten eski oturumlar (günlükle birlikte) silinir. `/tmp` komutu bu oturumun tmp klasörünü gösterir.

### `db.json` ve tüketici eklentilerin ayarları (D-42, D-43)

Bağlantılar yalnızca `db.json`'da tanımlanır; tüketici eklentilerin ayar dosyalarında yalnızca bağlantının adı (`connection`) bulunur. Örnekler ve kurallar `db.md`'de.

### İzleyici servisleri: `watch.json`, `web.json`, `notify.json` (D-44, D-45)

```jsonc
// watch.json
{ "disabled": ["mail-digest"] }              // /watch off --save buraya yazar

// web.json: yalnızca global okunur
{ "port": 4545, "maxBodyBytes": 1048576 }    // maxBodyBytes: istek gövdesi sınırı, aşan istek 413 alır (D-74)

// notify.json: yalnızca global okunur
{
  "channels": ["terminal", "os"],
  "cooldownMinutes": 15,
  "quietHours": { "from": "22:00", "to": "08:00" }   // bu aralıkta yalnızca critical işletim sistemine gider
}
```

İzleyici eklentilerinin kendi ayarları (`grafana-watch.json` gibi) `watchers.md`'de.

### `ui.json`

`{ "showReasoning": false, "markdown": "block", "maxWidth": 100, "theme": "default", "colors": {}, "historySize": 500 }`

- `theme`: aktif tema adı (`default`, veya `ui-themes` / harici tema eklentilerinin kaydettiği herhangi bir tema).
- `colors`: aktif temanın tekil renk rollerini (`accent`, `border`, `prompt`, `muted`, `info`, `success`, `warn`, `error`, `diffAdd`, `diffDel`, `diffHunk`, `planBadge`, `buildBadge`, `barFill`, `barEmpty`) HEX koduyla (`#7aa2f7` vb.) ezmek için isteğe bağlı tablo.
- `historySize`: `~/.dev-shell-harness/history` dosyasında saklanacak en fazla girdi satırı sayısı (`0` ile kapatılabilir).

### `context.json`, `truncate.json`, `prune.json`, `compact-summary.json`

Bkz. `context-engineering.md`. `truncate.json`: `{ "maxChars": 8000, "headRatio": 0.6, "perTool": {}, "perToolHeadRatio": { "shell": 0.3 } }`.

## CLI

```
dsh [mesaj]                 etkileşimli başlar; mesaj verilirse ilk mesaj olarak gönderilir
dsh -p "mesaj"              tek seferlik, etkileşimsiz; çıktı stdout'a yazılır, çıkış kodu döner
  --profile=<ad>            varsayılan: harness.defaultProfile
  --mode=<ad>               başlangıç modu (birincil agent)
  --model=<id>              model sabitle (router.json'daki id)
  --cwd=<yol>               workspace kökü
  --yes                     izin sorularını otomatik onayla (deny listesi yine uygulanır)
  --resume [id]             önceki oturuma devam et; id verilmezse bu workspace'in en son oturumu (D-47)
  --help, --version
```

## Ortam değişkenleri

| Değişken | Anlamı |
|---|---|
| `DEV_SHELL_HOME` | Global klasörün yeri (varsayılan `~/.dev-shell-harness`) |
| `<apiKeyEnv>` | Uç nokta ayarında adı verilen API anahtarı, örneğin `BIFROST_API_KEY` |
| `NO_COLOR` | Renkleri kapatır |
