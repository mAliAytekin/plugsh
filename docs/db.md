# Veritabanı servisi (`db`): taslak

> **Durum:** Taslak. Roadmap'te "Sonra" bölümünde; `sql-analyzer` gibi DB eklentilerinden önce yazılır. Mimari kararlar D-42 ve D-43'te, genel kural `concepts.md` "Paylaşılan kaynaklar" bölümünde.

## Amaç

Birden çok eklenti (örneğin `sql-analyzer`, `schema-docs`, `migration-help`) ve bunların agent'ları aynı veritabanına erişir. Bağlantı bilgisi, şifre ve güvenlik kuralları her eklentinin kendi ayar dosyasında tekrarlanmaz. Hepsi tek bir sağlayıcı eklentide, `db`'de durur. Tüketici eklentiler bağlantıya yalnızca adıyla başvurur.

Bu yapı LLM tarafındakinin aynısıdır: `llm` servisi ve sağlayıcı eklentileri (D-34) gibi, burada da `db` servisi ve sürücü eklentileri vardır. Farkı şu: `db` çekirdekte değildir, bir eklenti servisidir.

## Yapı

```
                ┌────────────────────────────────────────────┐
                │  db  (servis: bağlantılar, havuz, güvenlik) │ ← db.json (tek yer)
                │   ├─ db-postgres   (sürücü eklentisi)      │
                │   └─ db-oracle     (sürücü eklentisi)      │
                └───────▲──────────────▲──────────────▲──────┘
           inject: [db] │              │              │
          ┌─────────────┴──┐  ┌────────┴───────┐  ┌───┴────────────┐
          │ sql-analyzer   │  │ schema-docs    │  │ migration-help │
          │ connection:erp │  │ connection:erp │  │ connection:erp │
          └────────────────┘  └────────────────┘  └────────────────┘
          sql-analyzer.json   schema-docs.json    migration-help.json
          (yalnızca kendi ayarları: maxRows, kurallar, çıktı klasörü…)
```

Planlanan dosyalar:

```
src/plugins/db/
├── db.ts            # servis: bağlantı registry'si, havuzlar, güvenlik kuralları, şema önbelleği, isteğe bağlı araçlar
├── postgres.ts      # sürücü eklentisi: ctx.db.registerDriver('postgres', …)
└── oracle.ts        # sürücü eklentisi: ctx.db.registerDriver('oracle', …)
```

## Servis arayüzü (`ctx.db`)

```ts
interface DbService {
  query(conn: string, sql: string, params?: unknown[], opts?: QueryOptions): Promise<QueryResult>
  schema(conn: string, opts?: { refresh?: boolean }): Promise<SchemaInfo>   // önbellekli
  connections(): { name: string; driver: string; readOnly: boolean }[]      // çağıran eklentinin izinli olduğu bağlantılar
  registerDriver(name: string, driver: DbDriver): Disposable               // yalnızca sürücü eklentileri
}
interface QueryOptions { signal?: AbortSignal; maxRows?: number; timeoutMs?: number }
interface QueryResult { columns: { name: string; type: string }[]; rows: unknown[][]; rowCount: number; truncated: boolean }

interface DbDriver {
  connect(cfg: ResolvedConnection, signal: AbortSignal): Promise<DbPool>
}
interface DbPool {
  query(sql: string, params: unknown[], opts: { readOnly: boolean; maxRows: number; timeoutMs: number; signal: AbortSignal }): Promise<QueryResult>
  schema(): Promise<SchemaInfo>
  close(): Promise<void>
}
```

- **Çağıranı tanıma:** Servis içindeki `this.ctx` çağıran eklentiye bağlıdır (cordis, doğrulandı). `query` ve `schema`, bağlantının `allow` listesine bu eklenti adına göre bakar.
- **Havuz:** İlk sorguda açılır, `db` eklentisinde `ctx.effect` ile kayıtlıdır. `db` kapatılınca havuzlar kapanır. Tüketici eklentiler `inject: ['db']` dediği için cordis'in onları askıya alıp `db` geri gelince yeniden yüklemesi bekleniyor (doğrulanmadı, `tech-notes.md`).
- **Şema önbelleği:** `schema()` sonucu oturum boyunca bellekte tutulur ve `ctx.tmp` ile `db/schema-<bağlantı>.json` dosyasına da yazılır. Üç eklenti aynı şemayı üç kez çekmez.
- **İptal:** `signal` sürücüye iletilir. Ctrl+C sorguyu iptal etmeye çalışır.

## Ayarlar

```jsonc
// ~/.dev-shell-harness/plugins/db.json: bağlantılar yalnızca burada tanımlanır
{
  "connections": {
    "erp-test": {
      "driver": "postgres",
      "host": "db-test.kurum.local", "port": 5432, "database": "erp",
      "user":     { "identity": "usercode" },
      "password": { "identity": "erpPassword" },   // identity.json'da bu alan: secret, allow: ["db"]
      "readOnly": true,
      "allow": ["sql-analyzer", "schema-docs", "migration-help"]
    },
    "erp-prod": {
      "driver": "oracle",
      "connectString": "db-prod.kurum.local:1521/ERP",
      "user":     { "identity": "usercode" },
      "password": { "identity": "erpProdPassword" },
      "readOnly": true,
      "confirm": true,                              // her sorgudan önce onay sorulur
      "allow": ["sql-analyzer"]
    }
  },
  "default": "erp-test",
  "statementTimeoutMs": 30000,
  "maxRows": 500
}
```

```jsonc
// ~/.dev-shell-harness/plugins/sql-analyzer.json: tüketici eklenti, yalnızca kendi ayarları
{ "connection": "erp-test", "auditRules": ["no-select-star", "missing-index"] }
```

- **Şifre:** `db.json`'da şifre bulunmaz; `{ "identity": "<alan>" }` ile `identity.json`'daki bir alana başvurulur (D-40). O alanı yalnızca `db` eklentisi alabilir (`allow: ["db"]`). Tüketici eklentiler şifreyi hiçbir zaman görmez.
- **`allow`:** Bağlantıyı hangi eklentilerin kullanabileceği. Yoksa hiçbir eklenti kullanamaz.
- **`default`:** Tüketici eklenti kendi ayarında `connection` vermezse kullanılır.

## Güvenlik kuralları

Her biri `db` içinde bir kez uygulanır; tüketici eklentiler bunları yeniden yazmaz.

| Kural | Uygulama |
|---|---|
| **Salt-okunur** (`readOnly: true`, varsayılan) | Sürücü oturumu ya da işlemi salt-okunur açar (Postgres'te `default_transaction_read_only`, Oracle'da `SET TRANSACTION READ ONLY`). En güçlü önlem yine de yalnızca okuma yetkisi olan bir DB kullanıcısıdır; belgelerde bu önerilir. |
| **Zaman aşımı** | `statementTimeoutMs` (bağlantı başına değiştirilebilir). |
| **Satır sınırı** | `maxRows`. Sorgu metni yeniden yazılmaz; sürücü en fazla `maxRows` satır çeker ve `truncated: true` döner. |
| **Prod onayı** | `confirm: true` olan bağlantıda her sorgu, SQL metni gösterilerek kullanıcıya sorulur (`ctx.ui.confirm`). Etkileşimsiz modda reddedilir. |
| **Eklenti izni** | `allow` listesi (yukarıda). |
| **Gizli bilgi** | Bağlantı hataları modele dönmeden önce `secret-masker`'dan geçer; bağlantı metninde şifre bulunmaz. |

**Proje güveni (D-26, D-54):** Proje kendi `db.json` dosyasıyla yalnızca `default` bağlantıyı seçebilir ve `identity` alanı kullanmayan **yeni** bağlantılar tanımlayabilir. Global bağlantıların hiçbir alanını değiştiremez: `db` bağlantıları deep merge ile değil, global listeyi `scope: 'global'` ile okuyup projeden yalnızca izin verilen alanları ekleyerek kurar. `identity` şifresine başvuran bir bağlantıyı yalnızca global `db.json` tanımlayabilir. Proje `db.json` dosyası ayrıca hash ile onaylanır (D-57). Aksi halde güvenilmeyen bir repo, `host` değerini kendi sunucusuna yönlendirip şifreyi oraya göndertebilirdi.

## Araçlar

`db` isteğe bağlı olarak genel araçlar da kaydeder (`db.json` → `"tools": { "enabled": true, "connections": ["erp-test"] }`). Bu araçları `db` eklentisinin kendisi kaydettiği için tüketici eklentilerin `allow` listesi burada işe yaramaz; araçların erişebileceği bağlantılar `tools.connections` listesinde açıkça yazılır, varsayılan liste boştur (D-54). Tüketici eklentiler kendi özel araçlarını yazar (örneğin `sql-analyzer`'ın `deep_sql_audit` aracı).

| Araç | Etiketler | Not |
|---|---|---|
| `db_query(connection, sql)` | `[read]` | `connection` parametresi `tools.connections` içindeki **salt-okunur** bağlantıların enum'udur. İzin konusu (subject) `<bağlantı>:<sql>`; örneğin `db_query:erp-test:SELECT*` deseni. |
| `db_execute(connection, sql)` | `[read, write]` | Yalnızca `tools.connections` içinde yazılabilir bir bağlantı varsa kaydedilir; `connection` bu bağlantıların enum'udur. Her çağrıda onay ister (allow kuralı yazılmadıkça). |
| `db_schema(connection, table?)` | `[read]` | Önbellekten döner. |

Araç etiketleri statiktir, bağlantıya göre değişemez; bu yüzden okuma ve yazma iki ayrı araçtır (D-58).

Markdown agent'lar servise doğrudan erişemez; bu araçları ya da tüketici eklentilerin araçlarını kullanır.

## Sürücüler

Native modül eklenmez (binary kuralı). Bu yüzden sürücüler saf JS olmalı ya da Bun'ın kendi desteğini kullanmalı.

| Sürücü | Aday | Durum |
|---|---|---|
| `postgres` | Bun'ın dahili `Bun.sql` Postgres istemcisi; olmazsa saf JS `postgres` paketi | Doğrulanmadı |
| `oracle` | `oracledb` paketinin "thin" modu (Oracle Instant Client gerektirmez) | Doğrulanmadı. Bun'da ve derlenmiş binary'de çalışıp çalışmadığı denenecek. |

İlk iş, iki sürücüyü de derlenmiş binary'de bir test veritabanına bağlanıp sorgu çalıştırarak denemek ve sonucu `tech-notes.md`'ye yazmaktır.

## Test

- Testler gerçek veritabanı kullanmaz; `test/mock-db-driver.ts` sahte bir sürücü kaydeder.
- Kabul kriterleri (eklenti yazılırken roadmap'e taşınır):
  - İki tüketici eklenti aynı bağlantıyı kullanınca tek havuz açılır.
  - `allow` listesinde olmayan eklentinin sorgusu hata verir.
  - Tüketici eklenti şifreye hiçbir yoldan erişemez.
  - `readOnly` bağlantıda yazma sorgusu reddedilir (sürücü testi, gerçek DB ile elle doğrulanacak).
  - `confirm` bağlantısında etkileşimsiz modda sorgu reddedilir.
  - `db` kapatılınca tüketici eklentiler askıya alınır, açılınca geri gelir (önce cordis davranışı doğrulanacak).
  - Proje `db.json`'ı global bir bağlantının `host` alanını değiştirmeye çalışırsa bu alan yok sayılır ve uyarı basılır.
  - `tools.connections`'ta olmayan bir bağlantı `db_query` aracında seçilemez.
  - Yazılabilir bir bağlantı `db_query`'de görünmez; yalnızca `db_execute`'ta görünür ve her çağrıda onay istenir.
  - Proje `db.json`'ı `identity` şifresine başvuran bir bağlantı tanımlarsa bağlantı yok sayılır ve uyarı basılır.
