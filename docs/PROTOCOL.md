# Protokol Komunikasi — Stepper PI Control v1.0.0

Dokumen ini adalah spesifikasi lengkap antarmuka antara dashboard (`web/`) dan firmware ESP32 (`StepperPI/`), serta simulator pengembangan (`tools/simulator.js`) yang meniru firmware.

## 1. Transport

| Layanan | Alamat | Keterangan |
|---|---|---|
| HTTP statis | `http://<host>:80/` | Menyajikan `web/` (`/` → `/index.html`) dari file LittleFS bila ada, jika tidak dari salinan gzip tertanam di firmware (`StepperPI/embedded/web_assets.h`, header `Content-Encoding: gzip`). `Cache-Control: no-store` untuk HTML, `no-cache` untuk lainnya. |
| HTTP health | `http://<host>:80/api/telemetry` | Mengembalikan JSON telemetri terbaru (sama dengan pesan `telemetry`), `Cache-Control: no-store`. |
| WebSocket | `ws://<host>:81/` | Protokol JSON di bawah. Teks frame, satu objek JSON per frame. Heartbeat: ping 4 s, pong timeout 2 s, 2 miss → klien diputus. |
| mDNS | `http://stepper.local/` | Hanya berguna saat mode STA dan klien mendukung mDNS. |

- `<host>` adalah IP ESP32 (`192.168.4.1` pada mode AP) atau hostname halaman yang menyajikan dashboard.
- Frontend memakai `ws://<location.hostname>:81/` (atau `wss:` bila halaman HTTPS), dapat dioverride dengan query `?ws=` atau `window.STEPPER_WS_URL` (lihat README).
- Pesan adalah objek JSON (bukan array). Field `type` wajib ada (string).

### Urutan saat klien WebSocket terhubung
Server langsung mengirim empat pesan ke klien baru, berurutan:
1. `hello`
2. `config`
3. `calibration`
4. `telemetry`

Setelah itu server menyiarkan `telemetry` setiap 100 ms (±10 Hz) selama minimal satu klien terhubung, menyiarkan `event` saat terjadi kejadian, dan membalas perintah klien dengan `ack` (hanya ke pengirim) atau `error`.

Field `id` (number/string, opsional) pada pesan klien akan disalin ke `ack` yang bersesuaian sehingga klien dapat mencocokkan balasan. Dashboard selalu mengirim `id` dan menunggu `ack` maksimal 3 detik.

## 2. Klien → Server

### 2.1 Set point
```json
{"type":"setpoint","angle":135.0,"id":7}
```
| Field | Tipe | Keterangan |
|---|---|---|
| `angle` | number | 45 ≤ angle ≤ 220 (derajat, frame terkalibrasi). |

Validasi firmware (berurutan): harus angka finite (`invalid_setpoint`), range (`out_of_range`), sensor OK dan bacaan terakhir valid (`sensor_fault`), tidak sedang kalibrasi (`calibration_active`), sudah terkalibrasi (`uncalibrated`).

Bila sukses: set point disimpan, integrator di-reset, driver dienergisasi, state menjadi `TRACKING`; event `setpoint_changed` dikirim bila nilai berubah (> 0,001°), event `motor_started` dikirim bila sebelumnya tidak armed (`IDLE`/`STOPPED`/dll). Perintah ini juga berfungsi sebagai **re-arm** dari state `STOPPED`. Setelah `ack`, server menyiarkan `telemetry`.

### 2.2 Konfigurasi PI
```json
{"type":"pi_config","kp":12.5,"ki":3,"deadband":0.8,"max_speed":500,"integral_limit":200,"id":8}
```
Semua field angka opsional (partial update): firmware menggabungkan field yang ada dengan konfigurasi berjalan, lalu memvalidasi keseluruhan hasil gabungan. Minimal satu field harus ada. Tidak ada field yang dikirim berarti `invalid_parameter`.

| Field | Rentang | Default | Satuan |
|---|---|---|---|
| `kp` | 0 – 200 | 10 | half-steps/s per ° |
| `ki` | 0 – 50 | 2 | half-steps/s per °·s |
| `deadband` | 0.1 – 10 | 1.0 | ° |
| `max_speed` | 100 – 1200 | 600 | half-steps/s |
| `integral_limit` | 0 – 600, **≤ `max_speed`** | 150 | half-steps/s |

Bila sukses: konfigurasi disimpan ke NVS, integrator di-reset, event `pi_updated` disiarkan, lalu seluruh klien menerima pesan `config` terbaru. Bila gagal: `ack.ok = false`, `error = invalid_parameter`, `message` berisi alasan spesifik.

### 2.3 Perintah
```json
{"type":"command","action":"stop","id":9}
```

| `action` | Field tambahan | Efek |
|---|---|---|
| `stop` | — | Prioritas tertinggi: driver dilepas (coil off), PI di-reset, kecepatan/output nol. Jika sensor fault, state tetap `SENSOR_ERROR`. Jika belum terkalibrasi → `UNCALIBRATED`. Jika sudah `STOPPED`, tidak ada perubahan/event. Selain itu → `STOPPED` terkunci dan event `motor_stopped`. Dari `CALIBRATING` membatalkan kalibrasi dengan event `motor_stopped`. `ack.action` = `"stop"`. |
| `calibration_begin` | — | Memerlukan sensor OK (`sensor_fault`) dan tidak sedang kalibrasi (`already_calibrating`). Melepas driver, state → `CALIBRATING`, event `calibration_started`. |
| `calibration_commit` | `limits` (opsional): `{"travel_min":0,"travel_max":240}` | Hanya saat `CALIBRATING` (`not_calibrating`). `offset = raw_angle` saat ini, posisi aktual menjadi 0. Validasi limits (`invalid_limits`): `0 ≤ travel_min ≤ 45`, `220 ≤ travel_max ≤ 360`, `travel_min < travel_max`; kedua field harus angka. Jika `limits` tidak dikirim, batas tersimpan saat ini dipakai. Menyimpan offset, travel_min, travel_max, lalu `cal_ok` ke NVS; state → `IDLE`; event `calibrated`; server menyiarkan `calibration` dan `telemetry`. |
| `calibration_cancel` | — | Hanya saat `CALIBRATING` (`not_calibrating`). State → `IDLE` (bila sudah pernah terkalibrasi) atau `UNCALIBRATED`; offset lama tidak berubah; event `calibration_cancelled`. |

Action lain → `ack.ok = false`, `error = "unknown_action"`.

## 3. Server → Klien

### 3.1 `hello`
```json
{"type":"hello","device":"esp32-devkit-v1","firmware":"1.0.0","ip":"192.168.1.50",
 "wifi_mode":"STA","http_port":80,"ws_port":81,"telemetry_hz":10,"control_hz":100,
 "setpoint_min":45,"setpoint_max":220,"step_rate_unit":"half-steps/s","steps_per_rev":4096}
```
`wifi_mode` = `"STA"` atau `"AP"`. `steps_per_rev` (4096) hanya informasi untuk konversi tampilan RPM.

### 3.2 `config`
```json
{"type":"config","kp":10,"ki":2,"deadband":1,"max_speed":600,"integral_limit":150,"min_speed":60}
```
`min_speed` adalah floor kecepatan non-nol (`MIN_SPEED_STEPS = 60`, dibatasi `max_speed`).

### 3.3 `calibration`
```json
{"type":"calibration","calibrated":true,"offset":47.30,"travel_min":0,"travel_max":240}
```
`offset` dalam derajat (frame mentah AS5600, 0–360). `calibrated=false` berarti belum ada referensi nol yang valid.

### 3.4 `telemetry`
```json
{"type":"telemetry","setpoint":135.00,"actual":134.21,"error":0.79,"raw_angle":181.51,
 "direction":"CW","speed":60.0,"speed_rpm":0.88,"sensor_ok":true,"motor_active":true,
 "moving":true,"in_position":false,"wifi_connected":true,"wifi_rssi":-52,
 "state":"TRACKING","calibrated":true,"uptime_ms":48120}
```
| Field | Tipe | Keterangan |
|---|---|---|
| `setpoint` | number | Set point aktif (derajat, 2 desimal). |
| `actual` | number | Posisi aktual (derajat, 2 desimal): `wrap360(raw_angle − offset)` bila terkalibrasi, selain itu `raw_angle`. |
| `error` | number | Error posisi bertanda (derajat): `constrainedError(...)`, lihat §5. Selalu 0 saat belum terkalibrasi. |
| `raw_angle` | number | Sudut mentah AS5600 0–360° (untuk tampilan live saat kalibrasi). |
| `direction` | string | `"CW"` (sudut bertambah / positif) atau `"CCW"` (berkurang). Nilai arah terakhir yang digerakkan; saat diam tetap berisi arah terakhir. |
| `speed` | number | Besar kecepatan perintah saat ini (half-steps/s, ≥ 0). |
| `speed_rpm` | number | `speed / 4096 × 60` (hanya tampilan). |
| `sensor_ok` | boolean | True jika sensor sehat (bukan fault terkunci). |
| `motor_active` | boolean | True saat driver berenergi = state `TRACKING`, `IN_POSITION`, atau `LIMIT`. |
| `moving` | boolean | True saat pulsa langkah sedang dikeluarkan (`motor_active && speed != 0`). |
| `in_position` | boolean | True saat state `IN_POSITION`. |
| `wifi_connected` | boolean | True pada STA yang terhubung atau AP yang aktif. |
| `wifi_rssi` | number | RSSI STA dalam dBm (0 saat mode AP). |
| `state` | string | Lihat tabel state §4. |
| `calibrated` | boolean | Sama dengan `calibration.calibrated`. |
| `uptime_ms` | number | `millis()` ESP32 (ms sejak boot). |

Catatan: `telemetry` tidak memiliki field `ts`; waktu di grafik memakai timestamp penerimaan di browser (waktu lokal) karena `uptime_ms` bukan jam dinding.

### 3.5 `event`
```json
{"type":"event","ts":48120,"level":"info","code":"setpoint_changed","message":"Set point set to 135.0 deg"}
```
`ts` = `millis()` saat event terjadi. `level` = `"info" | "warn" | "error"`.

| `code` | `level` | Kapan |
|---|---|---|
| `setpoint_changed` | info | Set point berubah lewat `setpoint`. |
| `motor_started` | info | Axis di-arm dari state tidak armed (setelah `setpoint`). |
| `motor_stopped` | info / warn | Operator STOP, pembatalan kalibrasi, atau `warn` untuk link lost / fault sensor. |
| `pi_updated` | info | Parameter PI diterima dan disimpan. |
| `limit_reached` | warn | Transisi ke state `LIMIT` (soft limit menghambat arah). |
| `sensor_error` | error | AS5600 fault (I²C gagal atau magnet tidak terdeteksi). |
| `sensor_recovered` | info | Sensor kembali sehat (state `STOPPED`/`UNCALIBRATED`, tidak auto-start). |
| `calibration_started` | info | `calibration_begin` berhasil. |
| `calibrated` | info | Offset & limits tersimpan. |
| `calibration_cancelled` | info | `calibration_cancel` berhasil. |

### 3.6 `ack`
```json
{"type":"ack","id":7,"action":"setpoint","ok":true}
{"type":"ack","id":8,"action":"pi_config","ok":false,"error":"invalid_parameter","message":"integral_limit must not exceed max_speed"}
```
`action` mengikuti perintah: `"setpoint"`, `"pi_config"`, `"stop"`, `"calibration_begin"`, `"calibration_commit"`, `"calibration_cancel"`, atau `"command"` untuk action tak dikenal. `id` hanya disertakan bila klien mengirim `id`.

### 3.7 `error`
Untuk kesalahan tingkat pesan (tanpa id, tidak ada ack):
```json
{"type":"error","error":"invalid_json","message":"message is not valid JSON"}
{"type":"error","error":"invalid_json","message":"message must be a JSON object"}
{"type":"error","error":"unknown_type","message":"unsupported message type"}
```

### 3.8 Kode error

| Kode | Arti |
|---|---|
| `invalid_json` | Payload bukan JSON valid atau bukan objek. |
| `unknown_type` | `type` tidak dikenal. |
| `invalid_setpoint` | `angle` tidak ada / bukan angka. |
| `out_of_range` | `angle` di luar 45–220°. |
| `sensor_fault` | AS5600 tidak siap / fault. |
| `calibration_active` | `setpoint` dikirim saat `CALIBRATING`. |
| `uncalibrated` | `setpoint` dikirim sebelum kalibrasi nol. |
| `invalid_parameter` | Parameter PI salah tipe/rentang, tidak ada field, atau `integral_limit > max_speed`. |
| `invalid_limits` | `limits` bukan objek / field bukan angka / melanggar rentang. |
| `not_calibrating` | `calibration_commit`/`calibration_cancel` tanpa `calibration_begin`. |
| `already_calibrating` | `calibration_begin` saat sudah `CALIBRATING`. |
| `unknown_action` | `action` pada pesan `command` tidak dikenal. |

## 4. State machine

| State | Arti | Driver | `motor_active` |
|---|---|---|---|
| `UNCALIBRATED` | Sensor OK, belum ada zero referensi | dilepas | false |
| `IDLE` | Terkalibrasi, siap menerima set point | dilepas | false |
| `TRACKING` | PI menggerakkan motor menuju set point | berenergi | true |
| `IN_POSITION` | \|error\| ≤ deadband, menahan posisi | berenergi (holding) | true |
| `STOPPED` | Stop terkunci (operator/link lost/pasca fault) | dilepas | false |
| `CALIBRATING` | Kalibrasi nol, poros diputar manual | dilepas | false |
| `SENSOR_ERROR` | Sensor fault terkunci | dilepas | false |
| `LIMIT` | Arah yang diminta melanggar soft limit; drive diinhibisi | berenergi, speed 0 | true |

Transisi utama:
- Boot → `UNCALIBRATED` (atau `IDLE` bila NVS berisi kalibrasi valid). Tidak ada gerakan saat boot.
- `setpoint` (valid, terkalibrasi, sensor OK) → `TRACKING` dari state apa pun kecuali `CALIBRATING`/`SENSOR_ERROR`; tick berikutnya menjadi `IN_POSITION`, `LIMIT`, atau tetap `TRACKING`.
- `stop` → `STOPPED` (atau `UNCALIBRATED` bila belum terkalibrasi; `SENSOR_ERROR` tetap bila fault).
- Kegagalan sensor → `SENSOR_ERROR`; pemulihan → `STOPPED` (bila terkalibrasi) atau `UNCALIBRATED`.
- Link lost (lihat §6) → `STOPPED`.
- `calibration_begin` → `CALIBRATING`; `calibration_commit` → `IDLE`; `calibration_cancel` → `IDLE`/`UNCALIBRATED`.

## 5. Model sudut & error

- `actual = wrap360(raw − offset)` dalam `[0, 360)`.
- Jendela travel sah `[travelMin, travelMax]`, dengan `0 ≤ travelMin ≤ 45`, `220 ≤ travelMax ≤ 360`, `travelMin < travelMax`; tidak wrap di dalam jendela.
- `wrap360(x) = ((x mod 360) + 360) mod 360`.
- Error yang dikirim ke PI dan ke `telemetry.error`:

```
Jika travelMin ≤ actual ≤ travelMax:
    error = setpoint − actual
Selain itu (actual di busur terlarang antara travelMax dan travelMin melewati 0/360):
    cwToMin  = wrap360(travelMin − actual)     // jarak CW ke tepi bawah
    ccwToMax = wrap360(actual − travelMax)     // jarak CCW ke tepi atas
    jika cwToMin ≤ ccwToMax:  error = +(cwToMin + (setpoint − travelMin))   // pulih CW
    selain itu:              error = −(ccwToMax + (travelMax − setpoint))   // pulih CCW
```

Contoh untuk jendela `[0, 240]` dan set point 45: `actual = 355` → `error = +50` (pulih CW melewati 360/0 lalu ke 45); `actual = 250`, set point 220 → `error = −30`. Detail dan contoh lain di [CALIBRATION.md](CALIBRATION.md).

## 6. Aturan keselamatan & timing

| Parameter | Nilai | Perilaku |
|---|---|---|
| Periode kontrol | 10 ms (100 Hz) | Tick PI periode tetap; `dt` nominal 0,01 s. Bila loop tertunda > 50 ms, jadwal disinkronkan ulang tanpa ledakan tick. |
| Periode telemetri | 100 ms (10 Hz) | Disiarkan selama ada klien WebSocket. |
| Batas link loss | 5000 ms | Bila **tidak ada klien WebSocket** selama > 5 s saat state armed → `stop("link_lost")`: motor berhenti, event `motor_stopped` level warn, state `STOPPED` terkunci. Reconnect tidak me-restart. `CALIBRATING` tidak terpengaruh (drive sudah dilepas). |
| Ambang fault sensor | 5 bacaan buruk berturut-turut (50 ms) | Masuk `SENSOR_ERROR`, driver dilepas segera, event `sensor_error`. |
| Ambang pulih sensor | 3 bacaan baik berturut-turut (30 ms) | `sensor_ok` kembali true, event `sensor_recovered`, state `STOPPED`/`UNCALIBRATED`. |
| Bacaan sensor buruk sesaat | 1 tick | Kecepatan di-nol-kan untuk tick itu; motor tidak pernah digerakkan tanpa bacaan sensor valid. |
| Deadband | `deadband` (default 1,0°) | `|error| ≤ deadband` → output 0, integrator = 0, state `IN_POSITION`, driver tetap berenergi (holding). |
| Floor kecepatan | `min(60, max_speed)` half-steps/s | Setiap output PI non-nol minimal sebesar floor ini (agar 28BYJ-48 dapat berputar). |
| Batas kecepatan | `max_speed` | Output PI di-clamp ke ±`max_speed`; kecepatan perintah tidak pernah melebihinya. |
| Anti-windup | Clamp `|Ki·I| ≤ integral_limit` + conditional integration | Integrasi tidak ditambah bila output sudah saturasi searah error. |

Supervisi link dilakukan di `WebInterface::update()` berdasarkan jumlah klien WebSocket aktif (`connectedClients()`), sehingga klien yang koneksinya setengah mati diputus oleh heartbeat dan ikut memicu aturan link loss.

## 7. Penyimpanan NVS

Namespace `stepperpi`: `cal_ok` (bool), `offset`, `tmin`, `tmax`, `kp`, `ki`, `db`, `vmax`, `ilim` (float). Saat menyimpan kalibrasi, `offset`/`tmin`/`tmax` ditulis lebih dulu dan `cal_ok` terakhir, sehingga kehilangan daya di tengah penulisan tidak menghasilkan kalibrasi setengah jadi.

## 8. Kompatibilitas

Perubahan yang tidak kompatibel pada protokol harus menaikkan `firmware` di `hello`. Dashboard saat ini mengabaikan field yang tidak dikenal dan tidak bergantung pada urutan field JSON.
