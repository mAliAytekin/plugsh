# İzleyiciler (watchers)

> Kararlar: D-44 (izleyici modeli), D-45 (`web`, `notify`, `store` servisleri), D-46 (router'da zorunlu etiket). Uygulama Faz 6'da; arka plan süreci "Sonra" bölümünde.

## Nedir?

İzleyici, sen bir şey sormadan **arka planda periyodik iş yapan** bir eklentidir. Örnekler:

- Grafana'daki metrikleri ya da alarmları takip eder, eşik aşılınca haber verir, durumu küçük bir web sayfasında gösterir.
- Bir gelen kutusunu takip eder, mailleri konulara göre gruplar, bir konuda birikme olunca haber verir.

Tool, agent ve komut kullanıcının ya da modelin tetiklediği şeylerdir. İzleyiciyi ise kendi zamanlayıcısı tetikler. Ajan döngüsünün **dışında** çalışır, konuşmanın context'ine hiçbir şey eklemez.

## İzleyici bir mod değildir

| | Mod (`plan`, `build`) | İzleyici |
|---|---|---|
| Ne değiştirir? | Ajanın gördüğünü: prompt, araç alt kümesi, model | Hiçbir şeyi; kendi işini yapar |
| Aynı anda kaç tane? | Bir | İstendiği kadar |
| Kim tetikler? | Kullanıcı (`/mode`) | Zamanlayıcı |
| Mod değişince | Değişir | **Etkilenmez** |

İzleyiciler mod olsaydı, `build`'e geçildiği an dururlardı. Bu yüzden izleyiciler normal oturumun içinde, moddan bağımsız çalışan eklentilerdir. Kullanıcı `plan` ya da `build` modunda çalışmaya devam eder, izleyiciler arkada döner.

## Yapı

```
oturum (plan / build modunda çalışmaya devam eder)
 ├─ watch    zamanlayıcı servisi: kayıt, çalışma sırası, duraklatma, hata geri çekilmesi, /watch
 ├─ web      tek yerel sunucu: 127.0.0.1 + token → /grafana-watch/…  /mail-digest/…
 ├─ notify   bildirim: terminal satırı, işletim sistemi bildirimi; tekrar bastırma, sessiz saatler
 ├─ store    kalıcı durum: ~/.dev-shell-harness/data/<eklenti>/
 │
 ├─ grafana-watch   inject: watch, web, notify, store, identity
 └─ mail-digest     inject: watch, web, notify, store, identity, llm
```

`web`, `notify` ve `store` paylaşılan kaynaklardır (D-42): her izleyici kendi sunucusunu, kendi bildirim kodunu ya da kendi dosya düzenini yazmaz.

Bir izleyici eklentisi genellikle dört şey kaydeder:

| Parça | Ne işe yarar? |
|---|---|
| İzleyici (`ctx.watch.register`) | Periyodik kontrol: veriyi çeker, kuralları değerlendirir, `store`'a yazar, gerekirse `notify` çağırır |
| Web sayfası (`ctx.web.route`) | Durumun küçük bir görselleştirmesi |
| Araçlar (`ctx.tools.register`) | Sohbetten soru sorabilmek: "CPU alarmı ne zamandır açık?" → `grafana_alerts`. `store`'dan okur, `read` etiketlidir, bu yüzden `plan` modunda da kullanılabilir. |
| Ayar dosyası (`grafana-watch.json`) | Kendi kuralları: hangi sorgular, eşikler, aralık |

Web sayfası, bildirim ve sohbet aynı veriden (`store`) beslenir.

## Terminalde

```
❯ /watch
  grafana-watch  ● çalışıyor      30 sn'de bir · son kontrol 12 sn önce · 1 açık alarm
  mail-digest    ⏸ duraklatıldı    14:30'a kadar

❯ /mode plan
  mod: plan

  ⚠ grafana-watch  api-latency p95 820 ms > 500 ms (5 dk) · http://127.0.0.1:4545/grafana-watch/

❯ /watch pause grafana-watch 1h
❯ /watch off mail-digest           # bu oturum için durdurur
❯ /watch off mail-digest --save    # kalıcı olarak durdurur (watch.json → disabled)
❯ /watch on mail-digest
```

- **`/watch`:** İzleyicilerin durumu: çalışıyor, duraklatıldı, kapalı ya da hata (son hata mesajıyla); aralık, son kontrol, açık uyarı sayısı, web sayfasının adresi.
- **`/watch pause <id> [süre]`:** Kontrolleri durdurur; süre verilirse sonunda kendiliğinden devam eder.
- **`/watch off <id>`:** İzleyiciyi durdurur. Eklentinin araçları ve web sayfası yerinde kalır, son bilinen veriyi gösterir; sayfada "kapalı" yazar. `--save` kararı `watch.json`'a yazar, sonraki oturumlarda da kapalı başlar.
- **Eklentiyi tamamen kaldırmak:** `/plugins off <eklenti>`. Zamanlayıcı, web sayfası ve araçlar birlikte düşer, çünkü hepsi `ctx.effect` ile kaydedilmiştir.

## Çalışma kuralları

### Zamanlama (`watch` servisi)

- İzleyici kendi zamanlayıcısını açmaz; `ctx.watch.register` ile kaydolur (AGENTS.md kuralı). Zamanlamayı servis yönetir.
- **Üst üste binme yok:** Önceki çalışma bitmediyse sıradaki atlanır.
- **İlk çalışma:** Açılıştan birkaç saniye sonra, izleyiciler arasında küçük rastgele kaydırmayla. Böylece hepsi aynı anda istek atmaz.
- **Hata:** Çalışma hata verirse aralık katlanarak uzar (en fazla 10 dakika), `/watch` son hatayı gösterir. Hata asla ajan döngüsünü etkilemez.
- **En kısa aralık:** 10 saniye.
- **İptal:** Her çalışma bir `AbortSignal` alır. Duraklatma, kapatma ve dsh'tan çıkış çalışan işi iptal eder.

### Bildirimler (`notify` servisi)

- **Kanallar:** `terminal` (açık oturumda bir satır) ve `os` (macOS'ta `osascript`, Linux'ta `notify-send`, Windows'ta Windows PowerShell 5.1 (`powershell.exe`) ile toast bildirimi; hepsi alt süreçle, native modül yok). Başlık ve metin betiğe eklenmez: macOS'ta `osascript` argümanı, Linux'ta `--` sonrasındaki argüman, Windows'ta ortam değişkeni olarak geçer. Teams/Slack webhook'u sonraya.
- **Tur sırasında araya girmez:** Model yazarken ya da araç çalışırken terminal bildirimi sıraya alınır; tur bitince ya da prompt beklenirken basılır. Terminali `ui` yönetir.
- **Tekrar bastırma:** Her bildirimin bir `key`'i vardır. Aynı `key` `cooldownMinutes` (varsayılan 15) dolmadan tekrar gönderilmez. Durum düzelince bir "düzeldi" bildirimi gider.
- **Sessiz saatler:** Bu aralıkta yalnızca `critical` seviyesindeki bildirimler işletim sistemine gider; diğerleri yalnızca `/watch` ve web sayfasında görünür.

### Ajan döngüsüyle ilişki

- **Mod değişimi izleyicileri etkilemez.**
- **İzleyicinin LLM çağrıları ana konuşmaya karışmaz.** Örneğin mailleri gruplamak için yapılan çağrı geçmişe ve context'e girmez. Router'a `previous` verilmediği için "önceki tura sadakat" kuralını da etkilemez.
- **İzleyici ajanı kendiliğinden başlatmaz.** Varsayılan davranış yalnızca haber vermektir. "Alarm gelince araştırma başlat" gibi bir davranış "Sonra" bölümünde; eklenirse açıkça açılan bir ayar olur ve yalnızca okuma yapabilen bir modda çalışır.

### Dış veri güvenilmeyen girdidir

İzleyicilerin işlediği veri (mailler, alarm açıklamaları, web içerikleri) başkaları tarafından yazılmıştır ve modeli yönlendirmeye çalışan talimatlar içerebilir.

- Bu veriyi işleyen LLM çağrıları **araçsız** yapılır (`tools` verilmez); yalnızca sınıflandırma ve özetleme yapar.
- Hassas veri (kurumsal mail gibi) yalnızca **yerel modele** gönderilir: `require: ['local']` (D-46). Uygun yerel model yoksa çağrı yapılmaz, izleyici hata durumuna geçer; veri harici bir sağlayıcıya gitmez.

## Servis arayüzleri

İmzalar `plugin-api.md`'de: `ctx.watch`, `ctx.web`, `ctx.notify`, `ctx.store`.

## Örnek: `grafana-watch`

```jsonc
// ~/.dev-shell-harness/plugins/grafana-watch.json
{
  "baseUrl": "https://grafana.kurum.local",
  "token": { "identity": "grafanaToken" },   // identity.json'da: secret, allow: ["grafana-watch"]
  "intervalSeconds": 30,
  "sources": {
    "alerts": true,                           // Grafana'nın kendi alarm kurallarında tetiklenmiş olanlar
    "queries": [                              // isteğe bağlı kendi eşiklerimiz
      { "id": "api-latency", "datasource": "prometheus",
        "expr": "histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))",
        "above": 0.5, "for": "5m", "level": "warn" }
    ]
  }
}
```

- **Önce Grafana'nın kendi alarmları:** Eşik mantığı Grafana'da zaten tanımlıysa yeniden yazılmaz; tetiklenmiş alarmlar periyodik olarak çekilir. Grafana'dan bize webhook gelemez, çünkü sunucumuz yalnızca `127.0.0.1`'de dinler.
- **Kendi eşikler:** `queries` ile tanımlanır, Grafana'nın sorgu API'siyle değerlendirilir. `for` süresi boyunca eşiğin üstünde kalırsa bildirim gider.
- **Web sayfası:** Açık alarmlar, her sorgunun son değerleri ve küçük bir zaman grafiği (`store`'daki geçmişten).
- **Araçlar:** `grafana_alerts()`, `grafana_metric(id, range)`.
- Kullanılacak Grafana API yolları kendi kurulumunda doğrulanacak (`tech-notes.md`).

## Terminal kapalıyken (Sonra)

Yukarıdaki model yalnızca dsh açıkken çalışır. Sürekli takip için aynı eklentiler, **kodları değişmeden**, ayrı bir arka plan sürecinde çalıştırılabilir:

- `dsh --profile=watch --daemon`: REPL ve ajan döngüsü yüklenmez; yalnızca `watch`, `web`, `notify`, `store`, gerekli LLM sağlayıcıları ve izleyiciler.
- Açılışta başlatma: macOS'ta launchd, Linux'ta systemd kullanıcı servisi, Windows'ta Görev Zamanlayıcı.
- Etkileşimli oturumdaki `/watch` komutu arka plan sürecine yerel `web` servisi üzerinden bağlanır.
- Aynı izleyicinin iki süreçte birden çalışmaması için `store`'da kilit dosyası kullanılır. Kilidi alamayan süreç izleyiciyi çalıştırmaz, yalnızca araçları ve sayfayı `store`'dan sunar.

## Test

- Gerçek Grafana ya da posta sunucusu kullanılmaz; testlerde sahte bir HTTP sunucusu kullanılır.
- Zamanlama testleri sahte saatle çalışır.
