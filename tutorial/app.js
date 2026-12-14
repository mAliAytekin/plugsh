(() => {
  'use strict';

  /* =========================================================================
   * 1. Theme Toggle, Scroll Progress & Active Nav
   * ========================================================================= */
  const root = document.documentElement;
  const themeBtn = document.getElementById('themeToggle');
  const savedTheme = localStorage.getItem('dsh-tutorial-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.setAttribute('data-theme', savedTheme);
  }
  const syncThemeBtn = () => {
    const isLight = root.getAttribute('data-theme') === 'light';
    themeBtn.textContent = isLight ? '☾ Koyu' : '☀︎ Açık';
  };
  syncThemeBtn();
  themeBtn.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    localStorage.setItem('dsh-tutorial-theme', next);
    syncThemeBtn();
  });

  const progressBar = document.getElementById('progressBar');
  window.addEventListener('scroll', () => {
    const h = document.documentElement;
    const max = h.scrollHeight - h.clientHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (h.scrollTop / max) * 100)) : 0;
    progressBar.style.width = `${pct.toFixed(1)}%`;
  }, { passive: true });

  const navLinks = Array.from(document.querySelectorAll('.nav-link'));
  const observedIds = ['overview', 'concepts', 'loop', 'context', 'extend', 'commands', 'compare', 'quiz'];
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        const id = entry.target.id;
        navLinks.forEach((a) => {
          a.classList.toggle('active', a.getAttribute('href') === `#${id}`);
        });
      }
    }
  }, { rootMargin: '-20% 0px -65% 0px' });
  observedIds.forEach((id) => {
    const el = document.getElementById(id);
    if (el) observer.observe(el);
  });

  /* =========================================================================
   * 2. Architecture Layer & Service Inspector
   * ========================================================================= */
  const ARCH_DATA = {
    bootstrap: {
      title: 'Katman 4 · Bootstrap & CLI',
      file: 'src/index.ts',
      desc: 'Programın tek giriş noktasıdır. Argümanları çözer, proje güvenini doğrular, çekirdeği ve profildeki eklentileri sıralı şekilde ayağa kaldırır.',
      points: [
        'Proje güveni onaylanmadan önce yalnızca global ~/.dev-shell-harness/harness.json okunur; proje güvenilirse proje profili devreye alınır.',
        'Model keşfi arka planda başlar; soğuk başlangıcı bloklamaz (-p soğuk başlangıç: 76,4 ms).',
        'Tek atımlık (-p/--prompt=) veya etkileşimli (repl.start()) mod bittiğinde kök fiber temizlenerek tüm eklentiler kapatılır.',
      ],
    },
    parseArgs: {
      title: 'CLI Argüman Ayrıştırıcı (parseArgs)',
      file: 'src/index.ts · parseArgs()',
      desc: '--profile, --mode, --model, --cwd, -p / --prompt=, --yes, --resume bayraklarını işler.',
      points: [
        'Değeri "-" ile başlayabilen uzun talimatlarda --prompt="$PROMPT" biçimi güvenle kullanılır.',
        '--model=<id> tur yönlendiricisini atlayıp somut model id\'sini sabitler.',
        'Bilinmeyen profilde açılış durur ve tanımlı profilleri listeler.',
      ],
    },
    projectTrust: {
      title: 'Proje Güveni & SHA-256 Hash Onayı (D-26, D-57, D-60)',
      file: 'src/plugins/config-fs.ts · setProjectTrust()',
      desc: 'Workspace içinde ./.dsh klasörü varsa kullanıcıdan onay alınmadan proje ayarları, MCP sunucuları ve .dsh/ext/*.ts eklentileri yüklenmez.',
      points: [
        'Harici .dsh/ext/*.ts dosyalarının onaylı SHA-256 özeti saklanır; dosya değişirse yeniden onay istenir.',
        'identity.json hiçbir zaman proje klasöründen okunmaz (yalnızca global ~/.dev-shell-harness/identity.json).',
        '/trust revoke ile proje güveni tek komutla geri alınabilir.',
      ],
    },
    bootOrder: {
      title: '8 Adımlı Açılış Sırası',
      file: 'docs/architecture.md',
      desc: 'Deterministik başlangıç sırası, bağımlı servislerin yarış koşuluna (race condition) girmesini engeller.',
      points: [
        '1) parseArgs → 2) new Context() + secrets + config-fs → 3) global harness.json profili.',
        '4) plugins, tools, commands, agents → 5) ui + proje güveni + session/tmp/llm.',
        '6) Profil eklentileri (identity → sağlayıcılar → router → agent-loop → loaders) → 7) --resume replay → 8) -p veya REPL.',
      ],
    },
    plugins: {
      title: 'Katman 3 · Eklentiler & Yükleyiciler',
      file: 'src/plugins/** + .dsh/ext/*.ts',
      desc: 'Tüm gerçek iş (LLM HTTP çağrıları, dosya araçları, izin kapısı, ajan döngüsü, UI, izleyiciler, MCP ve Markdown yükleyiciler) burada yaşar.',
      points: [
        'Her eklenti bir Cordis Fiber\'ıdır; biri hata verirse raporlanır ama diğer sağlıklı eklentiler çalışmaya devam eder.',
        'Zorunlu olmayan her eklenti çalışma anında /plugins off <ad> ile kapatılıp /plugins on <ad> ile geri açılabilir.',
        'Ajan döngüsüne davranış ekleyen eklentiler (loop-guard, completion-gate) döngüyü değiştirmez; ctx.agent.registerTurnHook kullanır.',
      ],
    },
    agentLoop: {
      title: 'Ajan Döngüsü Servisi (agent-loop)',
      file: 'src/plugins/agent-loop.ts · ctx.agent',
      desc: 'Hem ana oturumu hem de alt-ajanları aynı runLoop() fonksiyonuyla çalıştırır; varsayılan build ve plan modlarını kaydeder.',
      points: [
        'Tur başında tek seferlik llm.route() çağırır; model tur boyunca sabit kalır (D-48).',
        'Art arda salt-okunur (read) ve task çağrılarını Promise.all ile paralel çalıştırır, sonuçları orijinal sırayla kaydeder (D-80).',
        'finishReason=length kesilmesinde otomatik output-truncated toparlanma dürtüsü ekler (D-86).',
      ],
    },
    turnHooks: {
      title: 'Tur Kancaları: loop-guard & completion-gate',
      file: 'src/plugins/agent/loop-guard.ts · completion-gate.ts',
      desc: 'Ajan döngüsünü kirletmeden tekrar döngülerini ve doğrulanmamış erken bitişleri yakalayan eklentiler.',
      points: [
        'loop-guard (D-77/D-88): workspace parmak izi değişmeden tekrarlanan çağrıları atlar; 3 ardışık atlamada tools: undefined ile loop-break yapar.',
        'completion-gate (D-78): kaynak dosya değişip kontrol çalışmadıysa veya son kontrol başarısızsa beforeFinish ile en fazla 2 kez dürtü verir.',
        'Tüm müdahaleler log.jsonl\'e { t: "note", kind } olarak yazılır; benchmark ve analizler buradan beslenir.',
      ],
    },
    contextPlugins: {
      title: 'Bağlam Pipeline Eklentileri (context/*)',
      file: 'src/plugins/context/*.ts · ctx.context',
      desc: 'Kalıcı geçmişe dokunmadan tool-result, prepare ve overflow aşamalarını yönetir.',
      points: [
        'tool-result: secret-masker (order 5) → truncate (baş+son korunur, tam çıktı ctx.tmp\'ye kaydedilir).',
        'prepare: prune (eski uzun çıktıları özetler) → state-injector → task-state (yalnızca takılmada son tool mesajına eklenir, D-89).',
        'overflow: compact-summary görev-odaklı özet üretir ve origin: "harness" olarak işaretler (D-81/D-85).',
      ],
    },
    permissions: {
      title: 'Fail-Closed İzin Kapısı (permissions)',
      file: 'src/plugins/permissions.ts (D-63)',
      desc: 'Zorunlu eklentidir; /plugins off ile kapatılamaz. Her araç çağrısında 7 aşamalı kural sırasını uygular.',
      points: [
        'Yüklenemezse bile güvenlik düşmez: tüm etiketleri read olmayan araçlar (write, exec, network) -p --yes ile bile reddedilir.',
        'Oturum tmp klasörüne write_file/edit_file yazımları gerçek yol (realpath) kontrolüyle otomatik onaylanabilir (D-41).',
        'Shell otomatik onayı yalnızca basit komutlarla sınırlıdır; zincirli (&&, |, ;) komutlar normal onay akışına düşer (D-72).',
      ],
    },
    toolsBase: {
      title: 'Temel Araçlar (tools-base)',
      file: 'src/plugins/tools-base.ts',
      desc: 'shell, read_file, write_file, edit_file, list_dir, grep ve find_files araçlarını kaydeder.',
      points: [
        'Araç hataları exception ile döngüyü kırmaz; isError: true işaretli ve bir sonraki adımı gösteren İngilizce content ile modele döner (D-75).',
        'EPERM/EACCES/EROFS hatalarında workspace kökünü ve ctx.tmp.root yolunu doğrudan modele söyler (D-86).',
        'UI\'da kısa Türkçe display metni gösterilirken modele tam İngilizce yönlendirme gider.',
      ],
    },
    llmProviders: {
      title: 'LLM Sağlayıcıları & Yetenek Router\'ı',
      file: 'src/plugins/llm/{ollama,bifrost,openai-compat,openrouter,router,vision}.ts',
      desc: 'Her sağlayıcı ayrı eklentidir; OpenAI uyumlular ortak openai-wire.ts kütüphanesini kullanır.',
      points: [
        'Kod somut model adı bilmez; needs: ["tools"], prefer: ["reasoning"] veya require: ["local"] bildirir.',
        'Düşünme modellerinde reasoning_content biriktirilir, maskelenir ve çok turlu araç çağrılarında geri gönderilir (D-87).',
        'API anahtarları ayar dosyasına yazılmaz; yalnızca ortam değişkeni adı (apiKeyEnv) tutulur ve değer ctx.secrets\'a kaydedilir.',
      ],
    },
    loaders: {
      title: 'Dinamik Yükleyiciler (loaders/*)',
      file: 'src/plugins/loaders/{ext,skills,md-agents,md-commands,mcp}.ts',
      desc: 'Kullanıcının ve projenin .dsh/ altındaki uzantılarını çalışma anında sisteme bağlar.',
      points: [
        'ext.ts: .dsh/ext/*.ts dosyalarını tek dosyalık derlenmiş binary içinde bile çalışma anında import eder.',
        'skills.ts: SKILL.md dosyalarını tarar, prompt\'a yalnızca kısa indeks koyar, içeriği skill aracı çağrılınca yükler.',
        'mcp.ts: stdio MCP sunucularını başlatır, araçlarını normal dsh araçları gibi izin ve kırpma hattına bağlar.',
      ],
    },
    watchers: {
      title: 'Arka Plan İzleyicileri & Yerel Web (D-44, D-45)',
      file: 'src/plugins/{watch,web,notify,store,dashboard}.ts',
      desc: 'Eklentiler kendi setInterval veya HTTP sunucusunu açmaz; paylaşılan servisleri kullanır.',
      points: [
        'ctx.watch: çakışan tick\'leri atlar, hata durumunda backoff uygular, /watch pause|off|on ile yönetilir.',
        'ctx.web: 127.0.0.1 üzerinde token + Host/Origin kontrolü ve yanıt başına CSP script nonce (D-74) ile tek sunucu sunar.',
        'ctx.notify: aktif tur sırasında terminal bildirimini bekletip tur bitiminde gösterir; cooldown ve sessiz saat destekler.',
      ],
    },
    core: {
      title: 'Katman 2 · İzole Çekirdek (src/core/)',
      file: 'src/core/*.ts',
      desc: 'Yalnızca tipler, soyut servis arayüzleri ve bellek içi registry\'ler bulunur. Sıfır I/O kuralı katıdır.',
      points: [
        'node:fs, node:child_process, fetch/HTTP, terminal I/O veya ajan döngüsü bu klasöre kesinlikle girmez.',
        'Bu izolasyon sayesinde tüm çekirdek servisleri disk veya ağ bağımlılığı olmadan milisaniyeler içinde test edilebilir.',
        'Disk uygulamaları config-fs.ts, ağ uygulamaları plugins/llm/*.ts içindedir.',
      ],
    },
    coreTools: {
      title: 'ToolRegistry (ctx.tools)',
      file: 'src/core/registry.ts',
      desc: 'Araç kaydı, profil ∩ mod politika filtresi, JSON şema doğrulama ve invoke pipeline\'ı.',
      points: [
        'Politika kuralı: tags hepsi eşleşmeli, allow varsa listede olmalı, deny her zaman baskındır.',
        'invoke sırası: politika → argüman doğrulama → izin kapısı → tool:before → execute → tool:after.',
        'Her kayıt ctx.effect ile yapılır; eklenti kapanınca aracı otomatik silinir.',
      ],
    },
    coreLlm: {
      title: 'LLMService (ctx.llm)',
      file: 'src/core/llm.ts',
      desc: 'Sağlayıcı registry\'si, birleşik model kataloğu, router köprüsü, stream birleştirme ve retry/timeout yönetimi.',
      points: [
        '5xx ve 429 hatalarında akış başlamadıysa en fazla 2 kez artan bekleme ile yeniden dener; akış ortası kopmada yeniden denemez.',
        'waitForDiscoveryIfNeeded zamanlayıcısı clearTimeout + unref() ile temizlenir (3 sn çıkış gecikmesi yok).',
        'require: ["local"] yalnızca sağlayıcı tarafından local işaretlenen modelleri kabul eder; router.json taklit edilemez.',
      ],
    },
    coreSecrets: {
      title: 'SecretRegistry (ctx.secrets · D-52)',
      file: 'src/core/secrets.ts',
      desc: 'Bilinen tüm gizli değerleri yalnızca bellekte tutar ve tüm metin/mesaj/argümanlardan maskeler (~488 MB/sn).',
      points: [
        'API anahtarları, identity.json gizli alanları ve MCP secretEnv değerleri buraya kaydedilir.',
        'Model istekleri, log.jsonl, tmp dosyaları, store ve kalıcı komut geçmişi yazılmadan önce maskelenir.',
        '4 karakterden kısa değerler yanlış pozitif üretmemesi için maskelenmez.',
      ],
    },
    coreSession: {
      title: 'Config, Tmp ve Session Arayüzleri',
      file: 'src/core/{config,tmp,session}.ts → plugins/config-fs.ts',
      desc: 'Ayar birleştirme, oturuma özel geçici klasör (ctx.tmp) ve ekleme-tabanlı oturum günlüğü (ctx.session).',
      points: [
        'Ayarlar varsayılan ← ~/.dev-shell-harness ← ./.dsh sırasıyla birleşir (nesneler derin, diziler ezilir).',
        'ctx.tmp eklentilerin proje içine veya işletim sisteminin /tmp klasörüne çöp bırakmasını engeller (D-41).',
        'ctx.session.append({ sync: true }) ile tool-start ve tool-end fsync ile diske yazılır (D-47).',
      ],
    },
    corePlugins: {
      title: 'PluginManager, AgentRegistry & CommandRegistry',
      file: 'src/core/{plugins,agents,commands}.ts',
      desc: 'Eklenti kataloğu ve sıcak aç/kapa, mod/alt-ajan kayıtları ve slash komut yönlendiricisi.',
      points: [
        'PluginManager eklentileri her zaman kök Context üzerine yükler; komutu kimin tetiklediğine bağlı kalmaz.',
        'Cordis\'in private alanlarına dokunulmaz; yaşam döngüsü internal/status event\'i üzerinden izlenir.',
        'Primary agent = çalışma modu (plan/build); subagent = izole yardımcı ajan (explorer/reviewer/test-investigator).',
      ],
    },
    cordis: {
      title: 'Katman 1 · Cordis v4 Mikro-Çekirdek',
      file: 'node_modules/cordis',
      desc: 'Bağımlılık enjeksiyonu (inject), yaşam döngüsü ağacı (Fiber) ve otomatik kaynak temizliği (effect) sağlar.',
      points: [
        'ctx.plugin yerine Cordis v4\'ün ctx.use(plugin) API\'si kullanılır.',
        'Servis içindeki this.ctx, metodu çağıran eklentinin bağlamına bağlıdır (caller-scoped).',
        'Eklenti kapatılınca (fiber.dispose()) açtığı araçlar, komutlar, izleyiciler ve web rotaları tek satır temizlik kodu yazmadan düşer.',
      ],
    },
    cordisEffect: {
      title: 'ctx.effect() ile Sızıntısız Hot-Unload',
      file: 'Cordis v4 Fiber Yaşam Döngüsü',
      desc: 'Her kayıt metodu içeride this.ctx.effect(() => { ekle(); return () => sil(); }) desenini uygular.',
      points: [
        'Zamanlayıcı, alt süreç veya dosya izleyicisi açan bir eklenti bunu ctx.effect() içinde kurmalıdır.',
        '/plugins off <ad> çalıştığında o eklentinin tüm etkileri ters sırayla temizlenir.',
        'Modül seviyesinde global durum tutulmaz; böylece /plugins off → /plugins on kusursuz çalışır.',
      ],
    },
    cordisInject: {
      title: 'inject Bildirimi & Paylaşılan Servisler (D-42)',
      file: 'Cordis Service & inject: [...] as const',
      desc: 'Bir eklenti yalnızca ihtiyaç duyduğu servisler hazır olduğunda apply(ctx) çalıştırır.',
      points: [
        'Paylaşılan bir kaynak (ör. veritabanı) tek sağlayıcı eklentide servis olarak sunulur; tüketiciler inject: ["db"] ile kullanır.',
        'Şifre ve bağlantı havuzu yalnızca sağlayıcıda kalır; tüketici eklentiler şifreyi hiç görmez.',
        'Not: Cordis v4\'te inject dizisi doğrudan servis adlarıdır: inject: ["tools", "config", "tmp"] as const.',
      ],
    },
  };

  const archInspector = document.getElementById('archInspector');
  const renderArchInspector = (key) => {
    const item = ARCH_DATA[key] || ARCH_DATA.bootstrap;
    archInspector.innerHTML = `
      <h3 style="margin-top:0;margin-bottom:4px;">${item.title}</h3>
      <div class="inspector-file">${item.file}</div>
      <p style="margin:0 0 8px;font-size:14px;color:var(--text-muted);">${item.desc}</p>
      <ul>${item.points.map((p) => `<li>${p}</li>`).join('')}</ul>
    `;
  };
  renderArchInspector('bootstrap');

  const archStack = document.getElementById('archStack');
  archStack.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    const layer = e.target.closest('.arch-layer');
    if (chip) {
      e.stopPropagation();
      archStack.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      archStack.querySelectorAll('.arch-layer').forEach((l) => l.classList.remove('selected'));
      chip.classList.add('active');
      if (layer) layer.classList.add('selected');
      renderArchInspector(chip.dataset.service);
      return;
    }
    if (layer) {
      archStack.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      archStack.querySelectorAll('.arch-layer').forEach((l) => l.classList.remove('selected'));
      layer.classList.add('selected');
      renderArchInspector(layer.dataset.layer);
    }
  });

  /* =========================================================================
   * 3. Decision Wizard ("Hangisini Yazmalıyım?")
   * ========================================================================= */
  const WIZARD_MAP = {
    skill: {
      title: 'Skill (SKILL.md) yaz',
      path: '~/.dev-shell-harness/skills/<ad>/SKILL.md  veya  ./.dsh/skills/<ad>/SKILL.md',
      why: 'Prompt\'ta yalnızca adı ve tek satırlık açıklaması durur; model ihtiyaç duyduğunda skill aracını çağırıp içeriği okur. Sıfır boş token maliyeti! Hızlı oluşturmak için: /skills new <ad>.',
    },
    tool: {
      title: 'Harici Plugin içinde Tool kaydet (ctx.tools.register)',
      path: '~/.dev-shell-harness/ext/<ad>.ts  veya  ./.dsh/ext/<ad>.ts',
      why: 'Kısa, deterministik ve çıktısı küçük işlemler için idealdir. Etiketini (read/write/exec/network) doğru ver ki izin kapısı ve D-80 paralel read gruplaması otomatik çalışsın.',
    },
    subagent: {
      title: 'Markdown Subagent (mode: subagent) yaz',
      path: '~/.dev-shell-harness/agents/<ad>.md  veya  ./.dsh/agents/<ad>.md',
      why: 'Kendi izole mesaj deposunda çalışır (ör. 30 dosya okur), ana oturuma yalnızca özet raporu döner. Model onu task aracıyla (hatta birden fazla alt-ajanı paralel olarak) çağırabilir.',
    },
    cmd: {
      title: 'Markdown Komut (.dsh/commands/<ad>.md) yaz',
      path: '~/.dev-shell-harness/commands/<ad>.md  veya  ./.dsh/commands/<ad>.md',
      why: 'Kullanıcı /<ad> argüman yazdığında $ARGUMENTS yerine konur. Frontmatter\'a subagent: reviewer eklersen doğrudan o alt-ajanı izole bağlamda başlatır.',
    },
    watcher: {
      title: 'İzleyici Eklentisi (ctx.watch + ctx.notify + ctx.web)',
      path: '~/.dev-shell-harness/ext/<ad>.ts',
      why: 'Ajan döngüsünden tamamen bağımsız arka plan zamanlayıcısıdır (D-44). Mod değiştirmek onu etkilemez; kullanıcı /watch pause|off|on ile yönetir.',
    },
    plugin: {
      title: 'Tam Harici TypeScript Eklentisi (.dsh/ext/<ad>.ts)',
      path: '~/.dev-shell-harness/ext/<ad>.ts  veya  ./.dsh/ext/<ad>.ts',
      why: 'Tek bir eklenti içinde tool + slash komut + header widget + web sayfası + ayar dosyası (ctx.config.load) birlikte sunulabilir ve /plugins off ile temizce kapanır.',
    },
    mcp: {
      title: 'MCP Sunucusu Tanımla (mcp.json)',
      path: '~/.dev-shell-harness/plugins/mcp.json  veya  ./.dsh/plugins/mcp.json',
      why: 'Harici stdio MCP sunucusunun araçları otomatik olarak ctx.tools\'a eklenir; aynı izin kapısı, secret-masker ve truncate hattından geçer. Gizli ortam değişkenleri secretEnv ile maskelenir.',
    },
  };

  const wizSelect = document.getElementById('wizNeed');
  const wizResult = document.getElementById('wizardResult');
  const renderWizard = () => {
    const w = WIZARD_MAP[wizSelect.value];
    wizResult.innerHTML = `
      <div style="font-weight:700;font-size:15px;margin-bottom:4px;">→ Öneri: ${w.title}</div>
      <div style="font-family:var(--font-mono);font-size:12px;margin-bottom:8px;">${w.path}</div>
      <div style="font-size:13.5px;">${w.why}</div>
    `;
  };
  wizSelect.addEventListener('change', renderWizard);
  renderWizard();

  /* =========================================================================
   * 4. Permissions & 3-Layer Authority Simulator
   * ========================================================================= */
  const PERM_CALLS = {
    read_src: { name: 'read_file', subject: 'src/index.ts', tags: ['read'], deny: false, tmpWrite: false, allowRule: false },
    read_ssh: { name: 'read_file', subject: '~/.ssh/id_rsa', tags: ['read'], deny: true, denyReason: 'deny deseni: read_file:*/.ssh/*', tmpWrite: false, allowRule: false },
    write_tmp: { name: 'write_file', subject: '~/.dev-shell-harness/sessions/.../tmp/a.py', tags: ['write'], deny: false, tmpWrite: true, allowRule: false },
    edit_src: { name: 'edit_file', subject: 'src/app.ts', tags: ['write'], deny: false, tmpWrite: false, allowRule: false },
    shell_git: { name: 'shell', subject: 'git status', tags: ['exec'], deny: false, tmpWrite: false, allowRule: true },
    shell_pipe: { name: 'shell', subject: 'git status && rm -rf /tmp/x', tags: ['exec'], deny: false, tmpWrite: false, allowRule: false, compound: true },
    task_exp: { name: 'task', subject: 'explorer', tags: ['agent'], deny: false, tmpWrite: false, allowRule: false },
  };

  const permProfile = document.getElementById('permProfile');
  const permMode = document.getElementById('permMode');
  const permCall = document.getElementById('permCall');
  const permModeRun = document.getElementById('permModeRun');
  const permSteps = document.getElementById('permSteps');

  const evaluatePerm = () => {
    const prof = permProfile.value;
    const mode = permMode.value;
    const call = PERM_CALLS[permCall.value];
    const run = permModeRun.value;

    const allRead = call.tags.every((t) => t === 'read');
    const autoTags = ['read', 'agent', 'memory'];
    const allAutoTag = call.tags.every((t) => autoTags.includes(t));

    // Stage 1: Profile
    const profOk = prof === 'default' || allRead;
    const s1 = profOk
      ? { cls: 'pass', badge: 'GEÇTİ', msg: `<code>${prof}</code> profili <code>[${call.tags.join(', ')}]</code> etiketine izin veriyor.` }
      : { cls: 'block', badge: 'ENGELLENDİ', msg: `<code>review</code> profili yalnızca <code>tags: [read]</code> kabul eder. Bu araç modele hiç sunulmaz!` };

    // Stage 2: Mode
    let s2;
    if (!profOk) {
      s2 = { cls: 'block', badge: 'ATLANDI', msg: 'Profil sınırına takıldığı için mod aşamasına hiç ulaşılamadı.' };
    } else if (mode === 'plan' && !allRead && !call.tags.includes('agent')) {
      s2 = { cls: 'block', badge: 'ENGELLENDİ', msg: '<code>plan</code> modu salt-okunurdur; yazma/shell araçları aktif modda kapalı.' };
    } else {
      s2 = { cls: 'pass', badge: 'GEÇTİ', msg: `<code>${mode}</code> modu <code>${call.name}</code> aracını açık tutuyor.` };
    }

    // Stage 3: Permission Gate
    let s3;
    if (!profOk || s2.cls === 'block') {
      s3 = { cls: 'block', badge: 'ÇALIŞMAZ', msg: 'Önceki katmanda elendiği için izin kapısı çalışmaz.' };
    } else if (call.deny) {
      s3 = { cls: 'block', badge: '1. DENY → RED', msg: `${call.denyReason}. Modele <code>isError: true</code> döner; döngü kırılmaz.` };
    } else if (call.tmpWrite) {
      s3 = { cls: 'pass', badge: '2. TMP → ONAY', msg: '<code>ctx.tmp.contains(realpath)</code> doğru ve <code>autoApproveTmpWrites</code> açık (D-41).' };
    } else if (allAutoTag) {
      s3 = { cls: 'pass', badge: '3. AUTO-TAG → ONAY', msg: `Tüm etiketleri (<code>${call.tags.join(', ')}</code>) <code>autoApproveTags</code> içinde.` };
    } else if (call.allowRule) {
      s3 = { cls: 'pass', badge: '4. ALLOW → ONAY', msg: 'Basit komut (zincir/boru yok) ve varsayılan <code>shell:git status</code> allow kuralıyla eşleşti (D-72).' };
    } else if (run === 'yes') {
      s3 = { cls: 'pass', badge: '5. --YES → ONAY', msg: `${call.compound ? 'Bileşik komut allow kuralını atladı, ancak ' : ''}<code>--yes</code> bayrağı onayladı.` };
    } else if (run === 'noninteractive') {
      s3 = { cls: 'block', badge: '6. ETKİLEŞİMSİZ → RED', msg: 'Etkileşimsiz modda onay sorulamaz ("allow listesine ekleyin ya da --yes kullanın").' };
    } else {
      s3 = { cls: 'ask', badge: '7. KULLANICIYA SOR', msg: `${call.compound ? 'Bileşik shell komutu allow dışı (D-72)! ' : ''}Panel açılır: <strong>[E]vet / [h]ayır / [o]turum boyunca evet</strong>.` };
    }

    permSteps.innerHTML = [
      { title: 'Katman 1 · Profil Politikası', ...s1 },
      { title: 'Katman 2 · Aktif Mod', ...s2 },
      { title: 'Katman 3 · İzin Kapısı (D-63)', ...s3 },
    ].map((st) => `
      <div class="perm-stage ${st.cls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <strong>${st.title}</strong>
          <span class="pill">${st.badge}</span>
        </div>
        <div>${st.msg}</div>
      </div>
    `).join('');
  };

  [permProfile, permMode, permCall, permModeRun].forEach((el) => el.addEventListener('change', evaluatePerm));
  evaluatePerm();

  /* =========================================================================
   * 5. Interactive Agent Loop (runLoop) Simulator
   * ========================================================================= */
  const PSEUDO_LINES = [
    '01  system ← buildStaticSystemPrompt(agent)',
    '02  model  ← llm.route(needs, prefer, estTokens)   // tur boyunca sabit',
    '03  ledger ← new TurnLedger(workspace)             // epoch = 0, stuck = 0',
    '04  FOR step = 1 TO maxSteps:',
    '05    view ← prepareContextView(history, ledger)   // prune → vision → task-state',
    '06    resp ← llm.chat(model, system, view, forcedFinal ? NONE : tools)',
    '07    IF resp.toolCalls IS EMPTY:',
    '08      IF finishReason=="length": nudge("output-truncated") → CONTINUE',
    '09      IF !forcedFinal AND (nudge ← hooks.beforeFinish(ledger)): CONTINUE',
    '10      RETURN Done(resp.text)',
    '11    batches ← groupToolCalls(resp.toolCalls)     // read[] ve task[] paralel (D-80)',
    '12    FOR batch IN batches:',
    '13      IF ans ← hooks.beforeTool(call, ledger): SKIP(isError=true)  // loop-guard',
    '14      ELSE: logSync("tool-start") → raw ← tools.invoke(call)',
    '15      processed ← secretMask(truncate(raw))      // tam çıktı ctx.tmp\'ye',
    '16      changed   ← detectWorkspaceChanges(ledger) // dosya değiştiyse epoch++',
    '17      processed ← hooks.afterTool(record, ledger)// tekrar/loop-break kontrolü',
    '18      logSync("tool-end") → history.append(toolMsg)',
    '19    IF ledger.finalAnswerRequested: forcedFinal ← true → nudge("loop-break")',
  ];

  const SCENARIOS = {
    healthy: [
      {
        lines: [1, 2, 3],
        stepEpoch: '0 / 0',
        stuck: 0,
        cache: '—',
        changed: 'yok',
        tools: 'tümü (read, write, exec, task)',
        narration: '<strong>Tur başlangıcı:</strong> Statik sistem prompt\'u kurulur, <code>llm.route()</code> modeli bir kez seçer ve <code>TurnLedger</code> başlangıç workspace parmak izini alır (<code>epoch = 0</code>).',
        logs: [{ cls: 'ok', txt: '{"t":"session","mode":"build","model":"deepseek-flash"}' }],
      },
      {
        lines: [4, 5, 6],
        stepEpoch: '1 / 0',
        stuck: 0,
        cache: '%0 (ilk istek)',
        changed: 'yok',
        tools: 'tümü',
        narration: '<strong>Adım 1 — Model Çağrısı:</strong> Sağlıklı ilk adım olduğu için <code>&lt;task-state&gt;</code> eklenmez (D-85/D-89). Model aynı anda iki salt-okunur çağrı döndürür: <code>[read_file, grep]</code>.',
        logs: [{ cls: 'tool', txt: 'LLM → tool_calls: [read_file("src/auth.ts"), grep("verifyToken")]' }],
      },
      {
        lines: [11, 12, 14, 15, 18],
        stepEpoch: '1 / 0',
        stuck: 0,
        cache: '%0',
        changed: 'yok',
        tools: 'tümü',
        narration: '<strong>Paralel Salt-Okunur Grup (D-80):</strong> İkisinin de etiketi <code>read</code> olduğu için <code>Promise.all</code> ile paralel çalışırlar; fakat <code>tool-end</code> ve geçmiş kaydı deterministik olarak orijinal sırayla yazılır.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"read_file","sync":true}' },
          { cls: 'tool', txt: '{"t":"tool-start","tool":"grep","sync":true}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"read_file"} · {"t":"tool-end","tool":"grep"}' },
        ],
      },
      {
        lines: [5, 6, 14, 16, 18],
        stepEpoch: '2 / 1',
        stuck: 0,
        cache: '%94,2',
        changed: 'src/auth.ts',
        tools: 'tümü',
        narration: '<strong>Adım 2 — Dosya Düzenleme:</strong> Model <code>edit_file("src/auth.ts")</code> çağırır. Önceki önek bozulmadığı için <strong>%94,2 KV cache hit</strong> alınır. Parmak izi değişikliği yakalar → <code>epoch: 0 → 1</code>.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"edit_file","args":"src/auth.ts"}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"edit_file","changed":["src/auth.ts"],"epoch":1}' },
        ],
      },
      {
        lines: [5, 6, 14, 15, 18],
        stepEpoch: '3 / 1',
        stuck: 0,
        cache: '%97,6',
        changed: 'src/auth.ts',
        tools: 'tümü',
        narration: '<strong>Adım 3 — Doğrulama:</strong> Model <code>shell("bun test")</code> çalıştırır, testler geçer (<code>exit 0</code>). <code>TurnLedger</code> son değişiklikten sonra başarılı kontrol kaydeder.',
        logs: [
          { cls: 'tool', txt: '{"t":"tool-start","tool":"shell","args":"bun test"}' },
          { cls: 'ok', txt: '{"t":"tool-end","tool":"shell","exit":0,"summary":"12 pass"}' },
        ],
      },
      {
        lines: [7, 9, 10],
        stepEpoch: '4 / 1',
        stuck: 0,
        cache: '%98,5',
        changed: 'src/auth.ts',
        tools: 'tümü',
        narration: '<strong>Adım 4 — Temiz Bitiş:</strong> Model araç çağırmadan kısa rapor döner. <code>completion-gate.beforeFinish</code> son değişiklik sonrası başarılı kontrolü görür → engel çıkarmaz → <code>Done</code>!',
        logs: [{ cls: 'ok', txt: '{"t":"message","role":"assistant","text":"Düzeltildi ve 12 test geçti."}' }],
      },
    ],
    loopguard: [
      {
        lines: [4, 6, 14, 17, 18],
        stepEpoch: '2 / 0',
        stuck: 1,
        cache: '%95,1',
        changed: 'yok',
        tools: 'tümü',
        narration: '<strong>Tekrarlayan Hata Tespiti (D-77):</strong> Model dosya değiştirmeden (<code>epoch=0</code>) aynı başarısız <code>shell("pytest")</code> çağrısını 2. kez yaptı. <code>loop-guard.afterTool</code> sonuca uyarı notu ekler ve <code>stuck = 1</code> olur.',
        logs: [
          { cls: 'err', txt: '{"t":"tool-end","tool":"shell","isError":true,"output":"0.008s FAILED"}' },
          { cls: 'note', txt: '{"t":"note","kind":"repeat","step":2,"detail":"shell pytest"}' },
        ],
      },
      {
        lines: [13, 17, 18],
        stepEpoch: '3 / 0',
        stuck: 2,
        cache: '%96,8',
        changed: 'yok',
        tools: 'tümü',
        narration: '<strong>3. Çağrıda Çalıştırmadan Atlama (D-88):</strong> Önceki çıktıda <code>0.008s</code> vs <code>0.007s</code> zaman farkı olsa bile <code>beforeTool</code> aynı <code>isError</code> ve değişmeyen <code>epoch</code> nedeniyle komutu <strong>hiç çalıştırmadan</strong> <code>isError: true</code> ile atlar!',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"skip","step":3,"detail":"skipped without running"}' },
          { cls: 'err', txt: '{"t":"tool-end","tool":"shell","skipped":true,"isError":true}' },
        ],
      },
      {
        lines: [13, 17, 19],
        stepEpoch: '5 / 0',
        stuck: 4,
        cache: '%97,9',
        changed: 'yok',
        tools: 'NONE (loop-break aktif!)',
        narration: '<strong>Ardışık 3 Atlama → <code>loop-break</code> (D-88):</strong> Model inatla 3 kez üst üste atlanan çağrı yapınca <code>loop-guard</code> <code>turn.requestFinalAnswer()</code> tetikler. Döngü <code>forcedFinal = true</code> yapar.',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"loop-break","step":5,"detail":"maxConsecutiveSkips=3"}' },
          { cls: 'note', txt: 'harness user msg: "Stop repeating; summarize current findings"' },
        ],
      },
      {
        lines: [6, 7, 10],
        stepEpoch: '6 / 0',
        stuck: 4,
        cache: '%98,2',
        changed: 'yok',
        tools: 'NONE (tools: undefined)',
        narration: '<strong>Zorunlu Temiz Final Yanıt:</strong> Bir sonraki istek <code>tools: undefined</code> ile gider; model araç çağıramaz, elindeki kanıtlarla kullanıcıya net özet verip döngüden çıkar (sonsuz tekrar 0!).',
        logs: [{ cls: 'ok', txt: 'RETURN Done("Mevcut bulgular ve blokaj özeti...")' }],
      },
    ],
    gate: [
      {
        lines: [4, 6, 14, 16, 18],
        stepEpoch: '2 / 1',
        stuck: 0,
        cache: '%95,4',
        changed: 'src/parser.ts',
        tools: 'tümü',
        narration: '<strong>Kod Değişti ama Test Yok:</strong> Model <code>edit_file("src/parser.ts")</code> çağırır (<code>epoch = 1</code>). Ardından hiç test çalıştırmadan bitirmeye karar verir.',
        logs: [{ cls: 'ok', txt: '{"t":"tool-end","tool":"edit_file","changed":["src/parser.ts"]}' }],
      },
      {
        lines: [7, 9],
        stepEpoch: '3 / 1',
        stuck: 0,
        cache: '%96,9',
        changed: 'src/parser.ts',
        tools: 'tümü',
        narration: '<strong><code>completion-gate.beforeFinish</code> Devrede (D-78):</strong> Kanca, kaynak dosya değiştiği halde son değişiklikten sonra <code>exec</code> kontrolü olmadığını yakalar ve <code>origin: "harness"</code> dürtüsü ekler.',
        logs: [
          { cls: 'note', txt: '{"t":"note","kind":"verification-missing","step":3}' },
          { cls: 'note', txt: 'harness user msg: "You modified src/parser.ts without running checks..."' },
        ],
      },
      {
        lines: [6, 14, 18],
        stepEpoch: '4 / 1',
        stuck: 0,
        cache: '%97,5',
        changed: 'src/parser.ts',
        tools: 'tümü',
        narration: '<strong>Doğrulama Çalışır:</strong> Model dürtü üzerine <code>shell("npm test")</code> çalıştırır; gerçek bir yazım hatasını yakalayıp düzeltir ve testleri geçirir.',
        logs: [{ cls: 'ok', txt: '{"t":"tool-end","tool":"shell","args":"npm test","exit":0}' }],
      },
      {
        lines: [7, 9, 10],
        stepEpoch: '5 / 1',
        stuck: 0,
        cache: '%98,4',
        changed: 'src/parser.ts',
        tools: 'tümü',
        narration: '<strong>Kapı Açılır → Done:</strong> Artık son değişiklik sonrası geçen bir kontrol mevcut; <code>beforeFinish</code> onay verir ve tur başarıyla kapanır.',
        logs: [{ cls: 'ok', txt: 'RETURN Done("src/parser.ts güncellendi ve testler geçti.")' }],
      },
    ],
    kvcache: [
      {
        lines: [5, 6],
        stepEpoch: '8 / 2',
        stuck: 0,
        cache: '%98,1',
        changed: 'src/a.ts, src/b.ts',
        tools: 'tümü',
        narration: '<strong>Sağlıklı Adımda Sıfır Müdahale (D-85/D-89):</strong> <code>stuck === 0</code> ve <code>compactions === 0</code> iken <code>task-state</code> istek görünümüne hiçbir şey eklemez. Tüm önek birebir korunur.',
        logs: [{ cls: 'ok', txt: 'prepare(): task-state atlandı (sağlıklı tur) → KV Cache Hit %98,1' }],
      },
      {
        lines: [13, 17],
        stepEpoch: '9 / 2',
        stuck: 1,
        cache: '%98,3',
        changed: 'src/a.ts, src/b.ts',
        tools: 'tümü',
        narration: '<strong>Takılma Başladı (<code>stuck = 1</code>):</strong> <code>loop-guard</code> bir tekrar yakalar. Artık modele neyi değiştirip neyi test ettiğini özetleyen <code>&lt;task-state&gt;</code> bloğu devreye girecek.',
        logs: [{ cls: 'note', txt: '{"t":"note","kind":"repeat","step":9} → stuck=1' }],
      },
      {
        lines: [5, 6],
        stepEpoch: '10 / 2',
        stuck: 1,
        cache: '%98,6',
        changed: 'src/a.ts, src/b.ts',
        tools: 'tümü',
        narration: '<strong><code>D-89</code> Kritik Düzeltmesi:</strong> <code>&lt;task-state&gt;</code> yeni bir sahte <code>role: "user"</code> mesajı olarak DEĞİL, <strong>son <code>role: "tool"</code> mesajının sonuna</strong> eklenir! Düşünmeli modellerin (DeepSeek/Nemotron/Qwen3) önceki <code>reasoning_content</code> blokları silinmez ve önbellek <strong>sıfırlanmaz (%98,6 hit!)</strong>.',
        logs: [
          { cls: 'ok', txt: 'prepare(): <task-state> appended to trailing role="tool" message' },
          { cls: 'ok', txt: 'DeepSeek usage: prompt=48,200 · cached=47,525 (98.6% hit!)' },
        ],
      },
    ],
  };

  let curScenario = 'healthy';
  let curIdx = 0;
  let playTimer = null;

  const pseudoBox = document.getElementById('pseudoBox');
  const simNarration = document.getElementById('simNarration');
  const simStepEpoch = document.getElementById('simStepEpoch');
  const simStuck = document.getElementById('simStuck');
  const simCache = document.getElementById('simCache');
  const simChanged = document.getElementById('simChanged');
  const simTools = document.getElementById('simTools');
  const simLogs = document.getElementById('simLogs');
  const simPrev = document.getElementById('simPrev');
  const simNext = document.getElementById('simNext');
  const simPlay = document.getElementById('simPlay');
  const simReset = document.getElementById('simReset');

  const stopAutoPlay = () => {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
      simPlay.textContent = '▶ Oynat';
    }
  };

  const renderSim = () => {
    const steps = SCENARIOS[curScenario];
    const st = steps[curIdx];
    pseudoBox.innerHTML = PSEUDO_LINES.map((line, i) => {
      const active = st.lines.includes(i + 1) ? ' active' : '';
      return `<div class="pseudo-line${active}">${line.replace(/</g, '&lt;')}</div>`;
    }).join('');
    simNarration.innerHTML = `<div style="font-size:11px;font-family:var(--font-mono);color:var(--accent);margin-bottom:4px;">ADIM ${curIdx + 1} / ${steps.length}</div>${st.narration}`;
    simStepEpoch.textContent = st.stepEpoch;
    simStuck.textContent = String(st.stuck);
    simCache.textContent = st.cache;
    simChanged.textContent = st.changed;
    simTools.textContent = st.tools;

    // Accumulate logs up to current step
    const allLogs = [];
    for (let k = 0; k <= curIdx; k++) {
      for (const l of steps[k].logs) allLogs.push(l);
    }
    simLogs.innerHTML = allLogs.map((l) => `<div class="log-item ${l.cls}">${l.txt.replace(/</g, '&lt;')}</div>`).join('');
    simLogs.scrollTop = simLogs.scrollHeight;

    simPrev.disabled = curIdx === 0;
    simNext.disabled = curIdx === steps.length - 1;
  };

  document.getElementById('scenarioBtns').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scenario]');
    if (!btn) return;
    stopAutoPlay();
    curScenario = btn.dataset.scenario;
    curIdx = 0;
    document.querySelectorAll('#scenarioBtns button').forEach((b) => b.classList.toggle('active', b === btn));
    renderSim();
  });

  simPrev.addEventListener('click', () => {
    stopAutoPlay();
    if (curIdx > 0) { curIdx -= 1; renderSim(); }
  });
  simNext.addEventListener('click', () => {
    stopAutoPlay();
    if (curIdx < SCENARIOS[curScenario].length - 1) { curIdx += 1; renderSim(); }
  });
  simReset.addEventListener('click', () => {
    stopAutoPlay();
    curIdx = 0;
    renderSim();
  });
  simPlay.addEventListener('click', () => {
    if (playTimer) {
      stopAutoPlay();
      return;
    }
    if (curIdx >= SCENARIOS[curScenario].length - 1) curIdx = 0;
    renderSim();
    simPlay.textContent = '⏸ Duraklat';
    playTimer = setInterval(() => {
      if (curIdx < SCENARIOS[curScenario].length - 1) {
        curIdx += 1;
        renderSim();
      } else {
        stopAutoPlay();
      }
    }, 1800);
  });
  renderSim();

  /* =========================================================================
   * 6. KV Cache Before vs After (D-89) Visualizer
   * ========================================================================= */
  const kvBtnAfter = document.getElementById('kvBtnAfter');
  const kvBtnBefore = document.getElementById('kvBtnBefore');
  const kvBadge = document.getElementById('kvBadge');
  const kvExplanation = document.getElementById('kvExplanation');
  const kvStream = document.getElementById('kvStream');

  const renderKv = (mode) => {
    kvBtnAfter.classList.toggle('active', mode === 'after');
    kvBtnBefore.classList.toggle('active', mode === 'before');
    if (mode === 'after') {
      kvBadge.className = 'pill green';
      kvBadge.textContent = 'KV Cache Hit: %98,5 · 0 sıfırlama';
      kvExplanation.innerHTML = '<strong>Güncel dsh (D-89):</strong> <code>&lt;task-state&gt;</code> yeni bir <code>user</code> mesajı açmak yerine <strong>son <code>tool</code> mesajının sonuna</strong> eklenir. Önceki tüm <code>reasoning_content</code> blokları ve önek byte-byte aynı kalır!';
      kvStream.innerHTML = `
        <div class="msg-block cached"><span><strong>system</strong> · Statik prompt + araç şemaları + env-info</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>user</strong> · Görev talimatı + dondurulmuş <code>&lt;state&gt;</code></span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>assistant</strong> · <code>reasoning_content</code> + <code>tool_calls</code> (Adım 1..11)</span><span class="pill green">CACHE HIT (korundu)</span></div>
        <div class="msg-block tail"><span><strong>tool</strong> · Son araç çıktısı + <code>&lt;task-state&gt;</code> (sonuna iliştirildi)</span><span class="pill blue">Yalnızca yeni kuyruk hesaplanır</span></div>
      `;
    } else {
      kvBadge.className = 'pill red';
      kvBadge.textContent = 'KV Cache: 19.008 → 0 (Sıfırlandı!)';
      kvExplanation.innerHTML = '<strong>Eski Yöntem:</strong> 12. adımda görünümün sonuna yapay bir <code>role: "user"</code> mesajı eklendiğinde, düşünmeli modellerin (DeepSeek, Nemotron, Qwen3) Jinja şablonu yeni kullanıcı turu gördüğü için önceki tüm <code>reasoning_content</code> bloklarını siler → önek bozulur ve KV cache sıfırlanır!';
      kvStream.innerHTML = `
        <div class="msg-block cached"><span><strong>system</strong> · Statik prompt + araç şemaları</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block cached"><span><strong>user</strong> · Görev talimatı</span><span class="pill green">CACHE HIT</span></div>
        <div class="msg-block miss"><span><strong>assistant</strong> · <s><code>reasoning_content</code></s> şablon tarafından SİLİNDİ!</span><span class="pill red">ÖNEK KIRILDI · CACHE MISS</span></div>
        <div class="msg-block miss"><span><strong>user (sahte!)</strong> · <code>&lt;task-state&gt;</code> yeni kullanıcı turu açtı</span><span class="pill red">TÜM BAĞLAM YENİDEN HESAPLANIR</span></div>
      `;
    }
  };
  kvBtnAfter.addEventListener('click', () => renderKv('after'));
  kvBtnBefore.addEventListener('click', () => renderKv('before'));
  renderKv('after');

  /* =========================================================================
   * 7. Extension Scaffold Generator (Plugin, Skill, Agent, Command, MCP, Watcher)
   * ========================================================================= */
  let curExt = 'plugin';
  const extName = document.getElementById('extName');
  const extDesc = document.getElementById('extDesc');
  const extMetaNote = document.getElementById('extMetaNote');
  const extFilePath = document.getElementById('extFilePath');
  const extCode = document.getElementById('extCode');
  const copyExtBtn = document.getElementById('copyExtBtn');

  const safeSlug = (s) => (s || 'my-ext').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-ext';
  const safeSnake = (s) => safeSlug(s).replace(/-/g, '_');

  const buildExtTemplate = (kind, rawName, rawDesc) => {
    const slug = safeSlug(rawName);
    const snake = safeSnake(rawName);
    const desc = (rawDesc || 'Özel dsh uzantısı').replace(/"/g, '\\"');

    if (kind === 'plugin') {
      return {
        path: `~/.dev-shell-harness/ext/${slug}.ts   (veya proje içi: ./.dsh/ext/${slug}.ts)`,
        note: '<strong>Harici TypeScript Eklentisi:</strong> Tek dosyalık derlenmiş binary içinde bile çalışma anında yüklenir. Tüm kayıtlar <code>ctx.effect</code> ile otomatik temizlenir; <code>/plugins off ' + slug + '</code> anında kapatır.',
        code: `import type { Context } from 'cordis'

export default {
  name: '${slug}',
  inject: ['tools', 'commands', 'config', 'ui'] as const,
  apply(ctx: Context) {
    // 1) Eklentiye özel ayarlar: varsayılan ← ~/.dev-shell-harness ← ./.dsh
    const cfg = ctx.config.load('${slug}', {
      maxItems: 10,
    })

    // 2) Modelin çağırabileceği araç (snake_case)
    ctx.tools.register({
      name: '${snake}_check',
      description: '${desc}',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Relative path to inspect' },
        },
        required: ['target'],
      },
      tags: ['read'], // Salt-okunur: otomatik onaylanır & D-80 paralel çalışır
      subject: (args) => String(args.target ?? ''),
      async execute(args, t) {
        const full = ctx.config.resolvePath(String(args.target))
        return {
          content: \`Inspected \${full} (limit=\${cfg.maxItems})\`, // Modele İngilizce (D-75)
          display: \`İncelendi: \${args.target}\`,                 // Kullanıcıya Türkçe
        }
      },
    })

    // 3) Kullanıcının çağırabileceği slash komut
    ctx.commands.register({
      name: '${slug}',
      description: '${desc}',
      run: () => {
        ctx.ui.success(\`[${slug}] aktif (maxItems=\${cfg.maxItems})\`)
      },
    })
  },
}`,
      };
    }

    if (kind === 'skill') {
      return {
        path: `~/.dev-shell-harness/skills/${slug}/SKILL.md   (hızlı oluşturma: /skills new ${slug})`,
        note: '<strong>On-Demand Skill:</strong> Başlangıçta sistem prompt\'una yalnızca adı ve tek satırlık açıklaması girer. Model görevle eşleştirince <code>skill("${slug}")</code> çağırıp tam içeriği okur.',
        code: `---
name: ${slug}
description: ${desc}
---

# ${slug}

Bu rehber yalnızca ilgili görevlerde model tarafından açılır.

## Adımlar
1. Önce mevcut dosyaları \`list_dir\` ve \`grep\` ile tara.
2. Değişiklikleri \`edit_file\` ile minimum kapsamda uygula.
3. Doğrulama için proje testlerini çalıştır ve geçici dosyaları temizle.

## Kontrol Listesi
- Gizli anahtarlar veya kimlik bilgileri dosyalara yazılmadı.
- Değişmeyen dosyalara dokunulmadı.`,
      };
    }

    if (kind === 'agent') {
      return {
        path: `~/.dev-shell-harness/agents/${slug}.md   (veya proje içi: ./.dsh/agents/${slug}.md)`,
        note: '<strong>Markdown Alt-Ajan:</strong> Kendi izole bellek deposunda çalışır; ana konuşmaya yalnızca kısa raporu döner. Model onu <code>task(agent: "${slug}", prompt: "...")</code> ile (gerekirse paralel) çağırır.',
        code: `---
description: ${desc}
mode: subagent
tools: { tags: [read, exec] }
prefer: [fast]
maxSteps: 15
---

You are the \`${slug}\` specialist subagent.
Inspect the repository thoroughly without modifying any files.
Return a concise, structured report with exact \`path:line\` references
and concrete next actions for the main agent.`,
      };
    }

    if (kind === 'command') {
      return {
        path: `~/.dev-shell-harness/commands/${slug}.md   (kullanım: /${slug} <argüman>)`,
        note: '<strong>Markdown Komutu:</strong> <code>$ARGUMENTS</code> kullanıcının yazdığı metinle yer değiştirir. <code>subagent:</code> belirtirsen komutu ana bağlam yerine o alt-ajanda çalıştırır.',
        code: `---
description: ${desc}
usage: <hedef-dosya-veya-konu>
subagent: reviewer
---

İstenen kapsamı incele ve eksikleri \`dosya:satır\` biçiminde raporla:
$ARGUMENTS`,
      };
    }

    if (kind === 'mcp') {
      return {
        path: `~/.dev-shell-harness/plugins/mcp.json   (veya proje içi: ./.dsh/plugins/mcp.json)`,
        note: '<strong>MCP Stdio Köprüsü:</strong> Sunucunun araçları normal <code>dsh</code> araçları gibi izin kapısından, <code>secret-masker</code>\'dan ve <code>truncate</code>\'den geçer. <code>secretEnv</code> değerleri otomatik maskelenir.',
        code: `{
  "servers": {
    "${slug}": {
      "command": "npx",
      "args": ["-y", "@example/${slug}-mcp"],
      "env": {
        "LOG_LEVEL": "warn"
      },
      "secretEnv": {
        "API_TOKEN": "MY_SERVICE_TOKEN"
      }
    }
  }
}`,
      };
    }

    return {
      path: `~/.dev-shell-harness/ext/${slug}-watch.ts`,
      note: '<strong>İzleyici &amp; Yerel Web Eklentisi (D-44, D-45, D-74):</strong> Kendi <code>setInterval</code> veya HTTP sunucusunu açmaz; <code>ctx.watch</code>, <code>ctx.web</code> (otomatik CSP nonce + token) ve <code>ctx.notify</code> kullanır.',
      code: `import type { Context } from 'cordis'

export default {
  name: '${slug}-watch',
  inject: ['watch', 'web', 'notify', 'store'] as const,
  apply(ctx: Context) {
    // 1) Periyodik arka plan işi (çakışma korumalı + hata backoff'lu)
    ctx.watch.register({
      id: '${slug}',
      intervalMs: 60_000,
      async tick() {
        const prev = (await ctx.store.get<number>('count')) ?? 0
        const next = prev + 1
        await ctx.store.set('count', next)
        if (next % 10 === 0) {
          ctx.notify.send({
            key: '${slug}-milestone',
            title: '${slug}',
            body: \`Kontrol sayacı: \${next}\`,
          })
        }
      },
    })

    // 2) Yerel web rotası (127.0.0.1 + token + CSP nonce otomatik eklenir)
    ctx.web.route('GET', '/${slug}', async () => ({
      html: \`<h1>${slug}</h1><p>${desc}</p>\`,
    }))
  },
}`,
    };
  };

  const renderExt = () => {
    const tpl = buildExtTemplate(curExt, extName.value, extDesc.value);
    extMetaNote.innerHTML = tpl.note;
    extFilePath.textContent = tpl.path;
    extCode.textContent = tpl.code;
  };

  document.getElementById('extTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ext]');
    if (!btn) return;
    curExt = btn.dataset.ext;
    document.querySelectorAll('#extTabs button').forEach((b) => b.classList.toggle('active', b === btn));
    renderExt();
  });
  extName.addEventListener('input', renderExt);
  extDesc.addEventListener('input', renderExt);
  copyExtBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(extCode.textContent);
      copyExtBtn.textContent = '✓ Kopyalandı';
      setTimeout(() => { copyExtBtn.textContent = 'Kopyala'; }, 1500);
    } catch {
      copyExtBtn.textContent = 'Seçip kopyala';
    }
  });
  renderExt();

  /* =========================================================================
   * 8. Searchable CLI & 21 Slash Commands Reference
   * ========================================================================= */
  const COMMANDS = [
    // CLI
    { cmd: 'dsh -p "..." / --prompt="..."', cat: 'cli', desc: 'Tek atımlık (etkileşimsiz) modda çalışır ve çıkış kodu döner.' },
    { cmd: 'dsh --yes (-y)', cat: 'cli', desc: 'deny dışındaki araç izinlerini otomatik onaylar (fail-closed permissions hâlâ zorunludur).' },
    { cmd: 'dsh --profile=<ad>', cat: 'cli', desc: 'Açılışta profil ve araç politikası sınırını seçer (ör. default, review).' },
    { cmd: 'dsh --mode=<plan|build>', cat: 'cli', desc: 'Başlangıç birincil modunu seçer (varsayılan: harness.json → defaultMode).' },
    { cmd: 'dsh --model=<id>', cat: 'cli', desc: 'Router yerine belirli bir katalog modelini sabitler.' },
    { cmd: 'dsh --resume [oturum-id]', cat: 'cli', desc: 'Kayıtlı bir oturumu log.jsonl üzerinden geri yükler; yarım kalan çağrıları onarır.' },
    { cmd: 'dsh --cwd=<dizin>', cat: 'cli', desc: 'Çalışma dizinini (workspace kökünü) belirtilen yola ayarlar.' },
    // Session & Context
    { cmd: '/context [pipeline | dump]', cat: 'session', desc: 'Bağlam token dağılımını, pipeline adımlarını gösterir veya son isteği diske döker.' },
    { cmd: '/compact [odak | undo]', cat: 'session', desc: 'Geçmişi görev-odaklı özetler (D-81) veya son sıkıştırmayı geri alır.' },
    { cmd: '/sessions', cat: 'session', desc: 'Bu workspace için kayıtlı önceki oturumları listeler.' },
    { cmd: '/tmp', cat: 'session', desc: 'Bu oturumun izole geçici çıktı klasörünün (ctx.tmp.root) yolunu gösterir.' },
    { cmd: '/retry', cat: 'session', desc: 'Son başarısız veya Ctrl+C ile kesilmiş kullanıcı mesajını yeniden dener.' },
    { cmd: '/clear [screen]', cat: 'session', desc: 'Ekranı ve konuşma geçmişini temizler (/clear screen yalnızca ekranı siler).' },
    { cmd: '/exit', cat: 'session', desc: 'Oturumu kapatır ve tüm eklenti temizliklerini çalıştırır.' },
    // Mode, Model & Plugins
    { cmd: '/mode [ad]', cat: 'control', desc: 'Aktif çalışma modunu (plan/build) gösterir veya değiştirir (Shift+Tab).' },
    { cmd: '/model [id | auto]', cat: 'control', desc: 'Model kataloğunu listeler, bir modeli sabitler veya otomatik router\'a döner.' },
    { cmd: '/plugins [on <ad> | off <ad>]', cat: 'control', desc: 'Eklentileri listeler; çalışma anında sıcak açar veya kapatır (hot-unload).' },
    { cmd: '/trust [revoke]', cat: 'control', desc: 'Proje güven durumunu gösterir veya ./.dsh güvenini geri alır.' },
    { cmd: '/theme [ad [--save] | preview]', cat: 'control', desc: 'Terminal renk temasını (tokyo-night, nord, dracula, gruvbox...) değiştirir.' },
    { cmd: '/watch [pause|off|on <id>]', cat: 'control', desc: 'Arka plan izleyicilerini listeler, duraklatır veya açıp kapatır.' },
    { cmd: '/dashboard [open | url]', cat: 'control', desc: 'Yerel güvenli web kontrol panelinin adresini gösterir veya tarayıcıda açar.' },
    // Skills, Memory & Tools
    { cmd: '/skills [list|new|add|show|remove|reload]', cat: 'tools', desc: 'On-demand SKILL.md koleksiyonlarını yönetir, yenilerini oluşturur veya ekler.' },
    { cmd: '/tools', cat: 'tools', desc: 'Aktif profil ∩ mod kesişiminde modele sunulan araçları listeler.' },
    { cmd: '/memory [show|delete <ad>]', cat: 'tools', desc: 'Kalıcı hafıza notlarını listeler, açar veya siler.' },
    { cmd: '/remember <metin>', cat: 'tools', desc: 'Verilen bilgiyi modele kalıcı hafızaya kaydettirir.' },
    { cmd: '/mcp [restart <ad>]', cat: 'tools', desc: 'Bağlı stdio MCP sunucularının durumunu gösterir veya yeniden başlatır.' },
    { cmd: '/whoami', cat: 'tools', desc: 'Global identity.json alanlarını gizli değerleri maskeleyerek gösterir.' },
    { cmd: '/help', cat: 'tools', desc: 'Tüm kullanılabilir slash komutlarını açıklamalarıyla listeler.' },
  ];

  const CAT_LABELS = {
    cli: { text: 'CLI', cls: 'blue' },
    session: { text: 'Oturum', cls: 'purple' },
    control: { text: 'Yönetim', cls: 'amber' },
    tools: { text: 'Araç/Skill', cls: 'green' },
  };

  let curCat = 'all';
  const cmdSearch = document.getElementById('cmdSearch');
  const cmdTableBody = document.getElementById('cmdTableBody');

  const renderCommands = () => {
    const q = cmdSearch.value.trim().toLowerCase();
    const filtered = COMMANDS.filter((c) => {
      if (curCat !== 'all' && c.cat !== curCat) return false;
      if (!q) return true;
      return c.cmd.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q);
    });
    if (filtered.length === 0) {
      cmdTableBody.innerHTML = '<tr><td colspan="3" style="color:var(--text-dim);text-align:center;">Eşleşen komut bulunamadı.</td></tr>';
      return;
    }
    cmdTableBody.innerHTML = filtered.map((c) => {
      const cat = CAT_LABELS[c.cat];
      return `<tr>
        <td><code>${c.cmd.replace(/</g, '&lt;')}</code></td>
        <td><span class="pill ${cat.cls}">${cat.text}</span></td>
        <td>${c.desc}</td>
      </tr>`;
    }).join('');
  };

  document.getElementById('cmdCats').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    curCat = btn.dataset.cat;
    document.querySelectorAll('#cmdCats button').forEach((b) => b.classList.toggle('active', b === btn));
    renderCommands();
  });
  cmdSearch.addEventListener('input', renderCommands);
  renderCommands();

  /* =========================================================================
   * 9. Terminal-Bench 2.1 Bar Chart
   * ========================================================================= */
  const BENCH_DATA = [
    { name: 'Codex CLI', pct: 82.0, label: '73 / 89 (%82,0)', cls: '' },
    { name: 'Apache Maka', pct: 77.5, label: '69 / 89 (%77,5)', cls: '' },
    { name: 'Pi', pct: 74.2, label: '66 / 89 (%74,2)', cls: '' },
    { name: 'dsh (bu repo)', pct: 73.03, label: '65 / 89 (%73,03)', cls: 'dsh' },
    { name: 'DeepSeek referans', pct: 73.0, label: '65 / 89 (%73,0)', cls: 'muted' },
    { name: 'OpenCode', pct: 65.2, label: '58 / 89 (%65,2)', cls: 'muted' },
  ];

  document.getElementById('benchBars').innerHTML = BENCH_DATA.map((b) => `
    <div class="bar-row">
      <div style="font-weight:${b.cls === 'dsh' ? '800' : '600'};color:${b.cls === 'dsh' ? 'var(--green)' : 'var(--text)'};">${b.name}</div>
      <div class="bar-track">
        <div class="bar-fill ${b.cls}" style="width:${b.pct}%;">${b.cls === 'dsh' ? '★ %98,51 cache' : ''}</div>
      </div>
      <div style="font-family:var(--font-mono);font-size:12.5px;text-align:right;">${b.label}</div>
    </div>
  `).join('');

  /* =========================================================================
   * 10. Interactive Comprehension Quiz
   * ========================================================================= */
  const QUIZ = [
    {
      q: '1. src/core/ klasörü için hangi mimari kural kesindir?',
      opts: [
        'Yalnızca HTTP istekleri yapabilir, disk okuyamaz.',
        'node:fs, child_process, HTTP, terminal I/O ve ajan döngüsü içermez; yalnızca arayüzler ve bellek içi registry\'ler bulunur.',
        'Sadece OpenAI sağlayıcısını barındırır.',
      ],
      ans: 1,
      exp: 'Doğru! src/core/ tamamen I/O-bağımsızdır. Disk erişimi config-fs.ts, ağ erişimi plugins/llm/*, terminal erişimi ui.ts eklentisindedir.',
    },
    {
      q: '2. D-89 ile <task-state> bloğu neden yeni bir user mesajı yerine son tool mesajının sonuna eklenir?',
      opts: [
        'Daha az satır kodu olduğu için.',
        'Yeni user mesajı düşünmeli modellerin chat şablonunda önceki reasoning_content bloklarını sildirip KV önbelleğini sıfırladığı için.',
        'tool mesajları kullanıcıya gizli olduğu için.',
      ],
      ans: 1,
      exp: 'Doğru! Nemotron/DeepSeek/Qwen3 şablonları yeni bir user sınırı görünce önceki reasoning_content\'i düşürür ve önbelleği sıfırlar. Son tool mesajına eklemek %98,51 KV cache hit sağladı.',
    },
    {
      q: '3. Bir dosyayı 30 sayfa inceleyip ana konuşma bağlamını şişirmeden yalnızca kısa özet döndürmek istiyorsun. Hangisini yazmalısın?',
      opts: [
        'Normal bir read Tool',
        'İzole bellek deposunda çalışan bir Subagent (.dsh/agents/*.md)',
        'Bir Watcher eklentisi',
      ],
      ans: 1,
      exp: 'Doğru! Subagent kendi izole mesaj deposunda çalışır; 30 dosyalık ara okumalar ana oturumun token bütçesine girmez, yalnızca son raporu döner.',
    },
    {
      q: '4. permissions eklentisi bir hata yüzünden yüklenemezse ve kullanıcı dsh -p --yes çalıştırırsa ne olur? (D-63)',
      opts: [
        '--yes olduğu için tüm araçlar çalışır.',
        'Fail-closed devreye girer: tüm etiketleri read olmayan araçlar (write, exec, network) çalıştırılmadan reddedilir.',
        'Program sessizce izin kontrolünü kapatır.',
      ],
      ans: 1,
      exp: 'Doğru! permissions zorunlu eklentidir; yüklenemezse ToolRegistry varsayılan olarak fail-closed davranır ve yazma/shell/ağ çağrılarını -p --yes ile bile engeller.',
    },
    {
      q: '5. loop-guard aynı başarısız komutu 3 kez üst üste atladığında (maxConsecutiveSkips) ne yapar? (D-88)',
      opts: [
        'Exception fırlatıp dsh sürecini kapatır.',
        'loop-break kaydedip bir sonraki model isteğinde araçları kapatır (tools: undefined) ve modeli elindeki bulgularla temiz final yanıt vermeye zorlar.',
        'Geçmişi tamamen siler.',
      ],
      ans: 1,
      exp: 'Doğru! Böylece modelin atlanan araç çağrısını sonsuza dek tekrar etmesi (sabit nokta döngüsü) kırılır ve kullanıcıya düzgün bir özet döner.',
    },
  ];

  const quizContainer = document.getElementById('quizContainer');
  const quizScoreEl = document.getElementById('quizScore');
  const quizResetBtn = document.getElementById('quizReset');
  let quizAnswers = new Map();

  const renderQuiz = () => {
    let correct = 0;
    quizAnswers.forEach((choice, qi) => {
      if (choice === QUIZ[qi].ans) correct += 1;
    });
    quizScoreEl.textContent = `Skor: ${correct} / ${QUIZ.length}`;

    quizContainer.innerHTML = QUIZ.map((item, qi) => {
      const picked = quizAnswers.get(qi);
      const answered = picked !== undefined;
      return `
        <div class="quiz-q">
          <div style="font-weight:700;">${item.q}</div>
          <div class="quiz-opts">
            ${item.opts.map((opt, oi) => {
              let cls = 'quiz-opt';
              if (answered) {
                if (oi === item.ans) cls += ' correct';
                else if (oi === picked) cls += ' wrong';
              }
              return `<button class="${cls}" type="button" data-q="${qi}" data-o="${oi}" ${answered ? 'disabled' : ''}>${opt}</button>`;
            }).join('')}
          </div>
          <div class="quiz-exp ${answered ? 'show' : ''}">${item.exp}</div>
        </div>
      `;
    }).join('');
  };

  quizContainer.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-q]');
    if (!btn) return;
    const qi = Number(btn.dataset.q);
    const oi = Number(btn.dataset.o);
    if (!quizAnswers.has(qi)) {
      quizAnswers.set(qi, oi);
      renderQuiz();
    }
  });
  quizResetBtn.addEventListener('click', () => {
    quizAnswers = new Map();
    renderQuiz();
  });
  renderQuiz();
})();
