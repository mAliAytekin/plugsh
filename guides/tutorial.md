# `dsh` Kullanım ve Genişletme Rehberi (`tutorial.md`)

Bu rehber, **`dsh`** kodlama ajanını günlük işlerinde kullanman ve **binary'yi yeniden derlemeden** kendi **skill**, **command**, **agent**, **MCP** ve **plugin**'lerini kolayca eklemen için hazırlanmıştır.

---

## 1. Hızlı Başlangıç

```sh
# Geliştirme modunda başlat
npm run dev

# Belirli bir modelle başlat (örn. yerel Ollama)
npm run dev -- --model=qwen2.5:7b

# Derlenmiş tek dosyalık binary ile başlat
./dist/dsh-darwin-arm64 --model=qwen2.5:7b
```

Gerçek `~/.dev-shell-harness` klasörüne dokunmadan temiz bir deneme ortamı açmak için `DEV_SHELL_HOME` kullanabilirsin:

```sh
DEV_SHELL_HOME=/tmp/dsh-deneme ./dist/dsh-darwin-arm64 --model=qwen2.5:7b
```

### Derleme (tek dosyalık binary)

Bun sisteme kurulu olmak zorunda değil; projede npm devDependency olarak gelir. İlk kurulum:
```sh
npm install
```

Derlemeden önce doğrulama (önerilir):
```sh
npm run typecheck     # tsc --noEmit
npm test              # bun test
```

Hedef platforma göre derle (çıktı `dist/` altına yazılır):

| Komut | Hedef | Çıktı |
|---|---|---|
| `npm run build:darwin-arm64` | macOS Apple Silicon (M1/M2/M3…) | `dist/dsh-darwin-arm64` |
| `npm run build:darwin-x64` | macOS Intel | `dist/dsh-darwin-x64` |
| `npm run build:linux-x64` | Linux x64 (glibc: RHEL, Ubuntu, standart OpenShift imajları) | `dist/dsh-linux-x64` |
| `npm run build:linux-x64-musl` | Linux x64 (musl: Alpine / minimal container, `libstdc++` gerekir) | `dist/dsh-linux-x64-musl` |
| `npm run build:linux-arm64` | Linux arm64 | `dist/dsh-linux-arm64` |
| `npm run build:windows-x64` | Windows x64 | `dist/dsh-windows-x64.exe` |
| `npm run build:all` | Altı hedefin tamamı | `dist/*` |

Hepsi aynı komutun farklı `--target` değerleridir:
```sh
npx bun build src/index.ts --compile --target=bun-darwin-arm64 --outfile dist/dsh-darwin-arm64
```

> [!NOTE]
> Cross-compile desteklenir: macOS'tan Linux/Windows binary'si üretebilirsin. İlk derlemede Bun hedef runtime'ı indirdiği için internet gerekir; sonrasında önbellekten çalışır.

### Linux / OpenShift AI sunucularında
```sh
npm run build:linux-x64        # Standart Linux sunucular (glibc)
npm run build:linux-x64-musl   # Alpine / minimal OpenShift container imajları

scp dist/dsh-linux-x64 kullanici@sunucu:~/bin/dsh
ssh kullanici@sunucu 'chmod +x ~/bin/dsh && ~/bin/dsh --version'
```
Sunucuda Node/Bun kurulu olması gerekmez. Harici eklentiler (`~/.dev-shell-harness/ext/*.ts`), skill'ler ve komutlar derlenmiş binary'de de yeniden derlemeden çalışır.

### Her yerden `dsh` komutuyla açmak (macOS)
```sh
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/dsh-darwin-arm64" ~/.local/bin/dsh
# PATH'te değilse: echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
dsh
```
Symlink kullandığın için yeniden derlediğinde `dsh` otomatik olarak yeni sürümü açar.

---

## 2. Tüm Kavramlar Tablosu

`dsh`'ın temel felsefesi **"Everything is a plugin"**dir. Aşağıdaki tüm genişletme noktaları iki dizinde aranır ve aynı adda olanlarda **proje klasörü globali ezer** *(proje içi `.dsh/` dosyaları ilk açılışta güvenlik onayı ister)*:
- **Global:** `~/.dev-shell-harness/` *(veya `$DEV_SHELL_HOME/`)*
- **Proje özel:** `<proje-kökü>/.dsh/`

| Kavram | Kim tetikler? | Nerede tanımlanır? | CLI Komutu | Ne zaman tanımlanmalı / kullanılmalı? |
|---|---|---|---|---|
| **Plugin** | Başlangıçta otomatik / kullanıcı | **Harici:** `ext/<ad>.ts`<br>**Yerleşik:** `src/plugins/` | `/plugins`<br>`/plugins on\|off <ad>` | Gerçek TypeScript kodu gerektiren her şey: yeni tool, web UI, DB/API bağlantısı, tema, izleyici, header widget. Diğer her şeyin taşıyıcısıdır. |
| **Tool (Araç)** | Model (ajan döngüsü içinde) | Eklenti içinde `ctx.tools.register(...)`<br>*(yerleşikler: `src/plugins/tools-base.ts`)* | `/tools` | Kısa, deterministik ve tek adımlı işlemler: dosya oku/düzenle, DB sorgusu, API çağrısı, görev ekle. Sonucu doğrudan ana konuşmaya girer. |
| **MCP Sunucusu** | Model (normal araç gibi) | `plugins/mcp.json` | `/mcp`<br>`/mcp restart <ad>` | Hazır dış stdio MCP sunucularındaki araçları (GitHub, Jira, Postgres, Playwright vb.) eklenti kodu yazmadan `dsh`'a bağlamak için. |
| **Agent (Primary = Mod)** | Kullanıcı | Yerleşik (`plan`, `build`) veya<br>`agents/<ad>.md` (`mode: primary`)<br>veya `ctx.agents.register` | `/mode [ad]`<br>**Shift+Tab** | Ana konuşmanın çalışma biçimini (prompt + araç izinleri + model tercihi) değiştirmek istediğinde. Örn: salt-okunur `plan` → uygulamalı `build` → `security-audit`. |
| **Agent (Subagent)** | Model (`task` aracı, paralel) veya `/komut` (`subagent:`) | `agents/<ad>.md` (`mode: subagent`)<br>veya `ctx.agents.register` | *(Model `task` aracıyla veya `commands/*.md` içinde `subagent:` ile çağırır)* | Çok adımlı, çok dosya okuyan, ana bağlamı şişirecek işler (PR inceleme, büyük kod tarama, test analizi). İzole context'te çalışır, ana ajana yalnızca rapor döner. |
| **Skill** | Model (`skill` aracıyla, gerektiğinde) | `skills/<ad>/SKILL.md`<br>veya `plugins/skills.json` (`extraDirs`) | `/skills [list\|new\|add\|show\|remove\|reload]` | Kod çalıştırmayan **bilgi / rehber / standartlar**: deploy checklist'i, SQL stil kuralları, OpenShift sorun giderme adımları. Prompt'ta sadece adı/özeti durur; gövde gerektiğinde yüklenir. |
| **Command** | Kullanıcı (`/ad`) | **Kodsuz:** `commands/<ad>.md`<br>**Kodlu:** eklentide `ctx.commands.register` | `/help` + `/<ad>` | Sık kullandığın iş akışlarına tek kelimelik kısayol: şablon prompt (`/pr-ozet`), alt-ajan başlatma (`/review`) veya kodlu yardımcı (`/tasks`, `/theme`, `/clear`). |
| **Watcher (İzleyici)** | Zamanlayıcı (arka planda) | Eklentide `ctx.watch.register(...)`<br>*(örnek: `examples/grafana-watch.ts`)* | `/watch [pause\|off\|on]` | Sen sormadan periyodik kontrol + bildirim + web dashboard gereken işler (Grafana alarm, CI/CD durumu, kuyruk birikmesi). Mod değişiminden etkilenmez. |
| **Memory** | Kullanıcı veya model (`memory_save`) | `memory.md` (global + proje) | `/memory [show\|delete]`<br>`/remember <not>` | Oturumlar arası unutulmaması gereken kısa kişisel/proje tercihleri ("testleri bun ile koş"). Gizli bilgi kabul etmez. |
| **Identity & Secrets** | Eklentiler (`ctx.identity`, `ctx.secrets`) | **Yalnızca global:** `~/.dev-shell-harness/identity.json` | `/whoami` | Kurumsal e-posta, usercode, DB şifresi, API token'ı. Değerler modele, loglara, geçmişe ve `tmp` dosyalarına sızmaz; otomatik maskelenir. |

---

## 3. Hızlı Karar Rehberi: Hangisini Seçmeliyim?

1. **"Sadece kural, standart veya prosedür öğreteceğim"** → **Skill** (`skills/<ad>/SKILL.md` veya `/skills new`)
2. **"Sık yazdığım uzun bir prompt'a tek kelimelik kısayol istiyorum"** → **Command** (`commands/<ad>.md`)
3. **"Ana sohbet şişmesin; ayrı bir uzman 30 dosyayı okuyup özet rapor getirsin"** → **Subagent** (`agents/<ad>.md`)
4. **"Modelin dış bir sisteme/DB'ye/API'ye erişmesi veya yerel Web UI / JSON / izleyici lazım"** → **Plugin** (`ext/<ad>.ts`)
5. **"Zaten hazır bir MCP sunucusu var"** → **MCP** (`plugins/mcp.json`)

---

## 4. Klasör Yapısı

### Çalışma Zamanı (`~/.dev-shell-harness/` ve `<proje>/.dsh/`)
```text
~/.dev-shell-harness/           # Global (veya $DEV_SHELL_HOME)
├── ext/                        # Harici TypeScript/JS eklentileri (*.ts)
│   └── my-tasks.ts
├── skills/                     # Skill klasörleri
│   └── openshift-deploy/
│       └── SKILL.md
├── agents/                     # Kodsuz agent/mod tanımları (*.md)
│   └── reviewer.md
├── commands/                   # Kodsuz slash komutları (*.md)
│   └── pr-ozet.md
├── plugins/                    # Her eklentinin kendi JSON ayarı
│   ├── harness.json
│   ├── router.json
│   ├── ollama.json
│   ├── permissions.json
│   ├── mcp.json
│   ├── skills.json
│   └── ui.json
├── data/                       # ctx.store eklenti verileri (örn. data/my-tasks/tasks.json)
├── sessions/                   # Oturum log.jsonl kayıtları (--resume için)
├── identity.json               # Yalnızca global kimlik/gizli bilgiler
├── AGENTS.md                   # Tüm projelerde dsh'ı yöneten global talimatlar (D-66)
├── memory.md                   # Global kalıcı hafıza
└── history                     # Maskelenmiş REPL komut geçmişi
```

### Kaynak Kod (Yerleşik Eklenti Geliştirmek İçin)
- `src/core/`: Yalnızca arayüzler ve registry'ler (sıfır I/O, izole çekirdek).
- `src/plugins/`: Tüm yerleşik eklentiler (`tools-base.ts`, `llm/*`, `context/*`, `loaders/*`, `ui*.ts`, `web.ts`, `store.ts`, `watch.ts`, `permissions.ts`, `agent-loop.ts`, `repl.ts`).
- `src/index.ts`: Yerleşik eklenti kataloğu (`buildBuiltinCatalog`) ve varsayılan profil (`DEFAULT_PROFILE_PLUGINS`).
- `examples/`: Hazır harici eklenti örnekleri (`git-info.ts`, `my-tasks.ts`, `grafana-watch.ts`).

---

## 5. Adım Adım Örnekler

### A. Skill Ekleme & Yönetme
CLI içinden anında oluşturup kullanabilirsin (yeniden başlatma gerekmez):

```text
/skills new openshift-deploy --desc "OpenShift AI güvenli deploy adımları"
/skills show openshift-deploy
/skills add ~/ekip-skills          # Çoklu skill klasörünü extraDirs'e bağlar
/skills add ./notlarim.md          # Tek .md dosyasını skill olarak içe aktarır
/skills reload                     # Dosya düzenledikten sonra canlı yeniler
/skills remove openshift-deploy
```

Elle oluşturulan örnek `~/.dev-shell-harness/skills/openshift-deploy/SKILL.md`:
```markdown
---
name: openshift-deploy
description: OpenShift AI cluster'a güvenli deploy adımları
---
# OpenShift Deploy Rehberi
1. Önce `oc project` ile aktif namespace'i doğrula.
2. Dry-run çıktısını kontrol etmeden `apply` çalıştırma.
3. Rollout tamamlanınca pod loglarını kontrol et.
```

---

### B. Kodsuz Slash Komutu Yazma (`commands/<ad>.md`)

#### 1) Şablon komut (ana konuşmaya prompt gönderir)
Dosya: `~/.dev-shell-harness/commands/pr-ozet.md` → Kullanım: `/pr-ozet main`
```markdown
---
description: Belirtilen dala göre PR özeti hazırlar
usage: /pr-ozet <dal>
aliases: [pr]
agent: plan
---
`$ARGUMENTS` dalına göre mevcut git farklarını incele ve kısa bir PR özeti çıkar.
```

#### 2) Alt-ajan başlatan komut (izole context'te çalışır)
Dosya: `~/.dev-shell-harness/commands/review.md` → Kullanım: `/review src/plugins/`
```markdown
---
description: Reviewer alt-ajanı ile kod incelemesi yapar
subagent: reviewer
---
Şu dosyaları hata, güvenlik ve okunabilirlik açısından incele: $ARGUMENTS
```

---

### C. Özel Agent / Alt-Ajan Tanımlama (`agents/<ad>.md`)

Dosya: `~/.dev-shell-harness/agents/reviewer.md`
```markdown
---
description: Değişiklikleri salt-okunur inceleyen kod denetçisi
mode: subagent
tools: { tags: [read] }
prefer: [reasoning]
maxSteps: 12
---
You are a strict code reviewer. Inspect files using read-only tools and report concrete bugs, security risks, and maintainability issues with file paths and line numbers. Respond in the user's language.
```

- `mode: subagent`: Model `task` aracıyla çağırabilir (birden fazla `task` paralel çalışır) veya `/review` gibi bir komut tetikleyebilir.
- `mode: primary`: `/mode <ad>` ve `Shift+Tab` listesine yeni çalışma modu olarak eklenir.
- `expose: tool` (veya `both`): Alt-ajanı `task` dışında kendi doğrudan aracı olarak da modele sunar.

---

### D. Harici Plugin Yazma (`ext/<ad>.ts`)

**Binary'yi yeniden derlemeye gerek yoktur.** Dosyayı `~/.dev-shell-harness/ext/<ad>.ts` (global) veya `.dsh/ext/<ad>.ts` (proje) içine bırakman yeterlidir.

#### En sade eklenti şablonu
```ts
export default {
  name: 'hello-plugin',
  inject: ['tools', 'commands', 'ui'],
  apply(ctx: any) {
    ctx.tools.register({
      name: 'hello_check',
      description: 'Örnek kontrol aracı',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
      },
      tags: ['read'],
      execute({ target }: { target: string }) {
        return `${target} hazır.`
      },
    })

    ctx.commands.register({
      name: 'hello',
      description: 'Selamlama komutu',
      run(args: string) {
        ctx.ui.success(`Merhaba ${args || 'dsh'}!`)
      },
    })
  },
}
```

#### `inject` ile kullanılabilen hazır servisler
*(Tam API imzaları için `docs/plugin-api.md` dosyasına bakabilirsin.)*

| Servis | Ne sağlar? |
|---|---|
| `tools` | Modele araç ekler (`ctx.tools.register`) |
| `commands` | Yeni `/komut` ekler (`ctx.commands.register`) |
| `ui` | Panel, renk/tema, header widget, `Tab` tamamlama, `readLine`/`confirm`/`choose` |
| `web` | Tek paylaşılan yerel sunucu (`127.0.0.1:4545`), token koruması ve canlı SSE (`ctx.web.route`, `ctx.web.sse`, `ctx.web.url`) |
| `store` | Eklentiye özel atomik JSON deposu (`~/.dev-shell-harness/data/<plugin>/`, `ctx.store.get`/`set`/`delete`) |
| `config` | `~/.dev-shell-harness/plugins/<plugin>.json` ayarını otomatik yükler/oluşturur (`ctx.config.load`, `ctx.config.save`) |
| `watch` / `notify` | Periyodik arka plan görevi ve akıllı bildirimler |
| `identity` / `secrets` | `~/.dev-shell-harness/identity.json`'dan gizli bilgi okuma ve tüm çıktılarda otomatik maskeleme |
| `context` / `agents` | System prompt bölümü (`static`/`dynamic`), pipeline adımı veya agent kaydı |

> **Önemli:** Tüm kayıtlar servisler içinde otomatik temizlenecek şekilde (`ctx.effect`) yapılır; `/plugins off <ad>` dediğinde eklentinin araçları, komutları, web route'ları ve zamanlayıcıları anında kapanır.

---

### E. Web App + JSON Örneği: `my-tasks`

Hazır örnek eklenti `examples/my-tasks.ts`, tek bir harici eklentiyle **Web App + SSE + JSON + CLI + AI araçları** birleşimini gösterir:

```sh
mkdir -p ~/.dev-shell-harness/ext
cp examples/my-tasks.ts ~/.dev-shell-harness/ext/my-tasks.ts
```

`dsh` açıldığında:
- `/tasks open` → yerel Web App'i tarayıcıda açar (`http://127.0.0.1:4545/my-tasks/?t=...`).
- `/tasks add OpenShift deploy testi --high --tags openshift` → CLI'dan görev ekler, açık tarayıcıya SSE ile anında yansır.
- `/tasks start T-1`, `/tasks done T-1`, `/tasks delete T-1` → durum günceller/siler (`Tab` ile ID tamamlar).
- Sohbette modele *"yüksek öncelikli 'Log kontrolü' görevi ekle"* dediğinde `tasks_add` aracını kullanır.
- Veriler `~/.dev-shell-harness/data/my-tasks/tasks.json` dosyasına kaydedilir.
- Uzak sunucuda çalıştırıyorsan SSH tüneliyle yerel tarayıcından erişebilirsin:
  ```sh
  ssh -L 4545:127.0.0.1:4545 kullanici@sunucu
  ```

---

### F. MCP Sunucusu Bağlama (`plugins/mcp.json`)

Kod yazmadan harici bir stdio MCP sunucusunun tüm araçlarını eklemek için `~/.dev-shell-harness/plugins/mcp.json` (veya proje `.dsh/plugins/mcp.json`):

```json
{
  "servers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "${env:GITHUB_TOKEN}" },
      "tags": ["read", "net"]
    }
  }
}
```
Durum görmek ve yeniden başlatmak için: `/mcp` ve `/mcp restart github`.

---

## 6. Sık Kullanılan Slash Komutları

| Komut | Ne yapar? |
|---|---|
| `/help` | Tüm aktif komutları listeler |
| `/mode [plan \| build]` | Modu gösterir/değiştirir (**Shift+Tab** ile hızlı geçiş) |
| `/model [id \| auto]` | Model kataloğunu listeler veya sabitler |
| `/theme [ad [--save] \| preview]` | Terminal temasını anında değiştirir (`tokyo-night`, `nord`, `dracula`, `gruvbox`, `sunset`, `high-contrast`, `mono`) |
| `/dashboard [open \| url]` | Yerel web kontrol panelini açar (plugin aç/kapat, JSON config, skill/command/agent/ext editörü ve diğer web eklenti linkleri) |
| `/skills [list \| new \| add \| show \| remove \| reload]` | Skill yönetimi |
| `/plugins [on \| off <ad>]` | Eklentileri çalışma anında açar/kapatır |
| `/tools` · `/mcp` · `/watch` | Araçları, MCP sunucularını ve izleyicileri yönetir |
| `/context [pipeline \| dump]` · `/compact [undo]` | Token kullanımı ve geçmiş sıkıştırma |
| `/memory` · `/remember <not>` | Kalıcı hafıza |
| `/clear` · `/clear screen` | Ekran + geçmişi temizler (`/clear screen` geçmişi korur) |
| `/sessions` · `/retry` · `/tmp` · `/whoami` · `/trust` · `/exit` | Oturum, kimlik ve güven yönetimi |
