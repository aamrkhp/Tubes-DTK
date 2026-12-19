# Stepper Motor PI Position Control — ESP32 Dashboard

Dashboard web industri (dark mode) + firmware ESP32 untuk kontrol posisi tertutup (closed-loop) stepper motor **28BYJ-48 (ULN2003)** dengan umpan balik **AS5600** (encoder magnetik I²C 12-bit, single-turn).

- **Frontend**: HTML5, CSS3, vanilla JavaScript, Chart.js 4.4.7 (lokal), font self-hosted, WebSocket JSON.
- **Firmware**: satu source yang bisa di-upload lewat **Arduino IDE** (paling mudah — dashboard sudah tertanam di firmware, sekali klik Upload) **atau PlatformIO** (folder `StepperPI/`), ESP32 DevKit V1, kontrol PI periode tetap 100 Hz, WebSocket server port 81, HTTP server port 80.
- **Protokol**: satu protokol JSON untuk semua perintah dan telemetri — lihat [docs/PROTOCOL.md](docs/PROTOCOL.md).

**Screenshoot** :

**Tampilan ATAS**

<img width="1920" height="1080" alt="Screenshot From 2026-12-19 19-20-40" src="https://github.com/user-attachments/assets/43e4c482-3abd-4f1f-8b47-e22304537f13" />

**Tampilan BAWAH**

<img width="1920" height="1080" alt="Screenshot From 2026-12-19 19-20-44" src="https://github.com/user-attachments/assets/f46a5118-648c-4793-95d6-cad70f965ad9" />


## Mulai dari sini

Repository ini berisi dashboard web, firmware ESP32, dokumentasi hardware/protokol, dan tes logika. Untuk menemukan bagian utama:


- [Dashboard web](web/index.html) — kontrol posisi, monitoring, grafik, konfigurasi PI, kalibrasi, dan event log.
- [Firmware ESP32](StepperPI/StepperPI.ino) — buka di Arduino IDE; konfigurasi Wi-Fi dan pin ada di [StepperPI/config.h](StepperPI/config.h).
- [Protokol JSON](docs/PROTOCOL.md) · [Panduan kalibrasi](docs/CALIBRATION.md) · [Peta pin dan upload](#3-kebutuhan-hardware).

Untuk mencoba UI tanpa board, dari root repository jalankan `cd tools && npm ci && npm start`, lalu buka `http://localhost:8080/`. Simulator ini hanya untuk demo/pengembangan dan tidak mengendalikan hardware nyata. Untuk upload ke ESP32 dan catatan keselamatan, lanjut ke [instalasi firmware](#4-instalasi--upload-firmware).

> **Status pengujian**
>
> | Lapisan | Status |
> |---|---|
> | Kompilasi Arduino IDE (via `arduino-cli`, board `esp32:esp32:esp32`, core 2.0.17) | ✅ sukses — 1.120.745 B (85% partisi default 1,2 MB), RAM 14% |
> | Build firmware PlatformIO (`pio run`) | ✅ sukses untuk `esp32dev` — Flash 54,6%, RAM 14,9% |
> | Unit test logika kontrol di host (angle math + PI) | ✅ 2.564 check, 0 gagal |
> | Test aset web tertanam (`web_assets.h` = isi `web/`) | ✅ 134 check, 0 gagal |
> | End-to-end UI (Playwright + simulator protokol) | ✅ 124 check; desktop, tablet, HP |
> | Pengujian di **hardware fisik** (upload USB nyata, motor, AS5600, Wi-Fi nyata, NVS setelah reboot, timing step) | ❌ **belum dilakukan** — tidak ada perangkat di lingkungan pengembangan ini |
>
> Semua perilaku firmware di bawah ini ditulis untuk dan diverifikasi pada level logika/simulasi/kompilasi. Sebelum dipakai di mesin nyata, lakukan uji meja (motor dilepas dari beban) dan verifikasi wiring.

---

## 1. Fitur

**Kontrol & monitoring**
- Set point 45°–220°: slider, input numerik manual (0,5° step, validasi ketat), preset 45 / 90 / 135 / 180 / 220, tombol **APPLY SETPOINT**.
- **STOP MOTOR** prioritas tertinggi (selalu melepas coil dan mengunci state `STOPPED`), juga tersedia di quick bar bawah pada HP.
- **RESET POSITION**: membuka prosedur kalibrasi zero (drive dilepas, putar poros manual, simpan offset + batas travel ke NVS).
- Monitoring real-time: Actual Angle, Target Angle, Position Error, Direction (CW/CCW), Speed (half-steps/s + RPM), status PI, status AS5600, gauge rotary SVG.
- Grafik Chart.js real-time: Set Point, Actual Position, Position Error terhadap waktu; riwayat sesi (hingga 2400 sampel ≈ 4 menit @10 Hz); **CLEAR GRAPH**.
- Konfigurasi PI: Kp, Ki, Deadband, Max Motor Speed, Integral Limit + **APPLY PARAMETERS** (dikirim ke firmware dan benar-benar dipakai; tersimpan di NVS), tombol REVERT.
- System Information: koneksi ESP32, IP Wi-Fi, status AS5600, status driver motor, mode kontrol, uptime, waktu update terakhir.
- Event Log: connected, disconnected, reconnecting, setpoint changed, PI updated, motor started/stopped, sensor error/recovered, calibration, limit, dll.

**Keamanan firmware**
- Kontrol PI periode tetap 100 Hz dengan batas kecepatan maksimum, deadband, anti-windup (clamping + conditional integration).
- Tidak ada gerakan saat boot; driver selalu dalam keadaan de-energi sebelum sensor terdeteksi dan terkalibrasi.
- Sensor gagal (5 tick buruk berturut-turut = 50 ms) → motor langsung dilepas, state `SENSOR_ERROR` dikunci; pulih setelah 3 tick baik dan tetap `STOPPED` (tidak restart otomatis).
- Koneksi WebSocket putus > 5 detik saat motor aktif → motor dihentikan dan dikunci (`motor_stopped` alasan link lost); reconnect **tidak** menyalakan motor otomatis.
- Batas lunak travel `[travel_min, travel_max]` mencegah gerakan keluar jendela mekanis; pemulihan selalu lewat tepi terdekat.
- Posisi **hanya** berasal dari AS5600 (single-turn, tidak ada estimasi berbasis hitungan langkah; 4096 half-step/rev hanya untuk tampilan RPM).
- Semua perintah divalidasi ulang di firmware; UI tidak dipercaya.

**UI**
- Tema gelap biru-hitam/charcoal dengan aksen cyan, hijau untuk aktif/OK, merah untuk error/stop, amber untuk perhatian; tipografi Inter + Rajdhani + JetBrains Mono; responsif desktop/tablet/HP.
- Tanpa data palsu: saat ESP32 terputus semua bacaan menjadi `--`, status `OFFLINE/DISCONNECTED`, tombol dinonaktifkan, dan ada overlay pada grafik.
- Reconnect otomatis WebSocket dengan backoff 1 → 8 detik dan watchdog data (5 detik tanpa pesan dianggap putus).
- 100% aset lokal (tidak ada request CDN). Dashboard disajikan langsung oleh ESP32: salinan gzip tertanam di firmware (`web_assets.h`, aktif tanpa perlu upload filesystem) dan opsional file LittleFS (meng-override aset tertanam bila di-upload lewat `uploadfs`).

---

## 2. Struktur proyek

```
Tubes-DTK/
├── README.md                  ← dokumen ini
├── docs/
│   ├── PROTOCOL.md            ← spesifikasi protokol JSON WebSocket + HTTP
│   └── CALIBRATION.md         ← prosedur & matematika kalibrasi / soft limit
├── web/                       ← sumber dashboard (diedit di sini)
│   ├── index.html
│   ├── favicon.svg
│   ├── css/style.css
│   ├── js/{app.js,websocket.js,chart.js,gauge.js,controls.js}
│   ├── vendor/chart.umd.min.js        (Chart.js 4.4.7, MIT)
│   └── fonts/*.woff2                  (Inter, JetBrains Mono, Rajdhani — OFL)
├── StepperPI/                 ← SKETCH ARDUINO IDE + proyek PlatformIO
│   ├── StepperPI.ino          ← buka file ini di Arduino IDE; berisi setup()/loop()
│   ├── config.h               ← tab Wi-Fi & pin: SEMUA konfigurasi ada di sini
│   ├── angle_math.h
│   ├── web_interface.{h,cpp}  ← HTTP + WebSocket + penyaji web
│   ├── system_controller.{h,cpp}, pi_controller.{h,cpp},
│   │   as5600.{h,cpp}, stepper_driver.{h,cpp}
│   ├── embedded/web_assets.h  ← generated: salinan gzip web/ (bukan tab, ±1,1 MB)
│   ├── platformio.ini         ← untuk PlatformIO (opsional)
│   └── partitions.csv         ← app 1,94 MB + LittleFS 2 MB (khusus PlatformIO)
├── tests/
│   ├── logic/                 ← unit test host angle math + PI (g++, tanpa hardware)
│   └── web_assets/            ← verifikasi web_assets.h = isi web/ (g++ + zlib)
└── tools/                     ← KHUSUS PENGEMBANGAN (tidak di-flash)
    ├── simulator.js           ← simulator protokol + plant sederhana (server web dev)
    ├── build_web_assets.js    ← generate StepperPI/embedded/web_assets.h dari web/
    └── package.json
```

---

## 3. Kebutuhan hardware

| Komponen | Keterangan |
|---|---|
| ESP32 DevKit V1 (4 MB flash) | Board target `esp32dev` |
| Motor stepper 28BYJ-48 + driver ULN2003 | 5 kabel (IN1–IN4 + VCC 5V + GND) |
| Modul AS5600 | I²C, alamat 0x36, magnet diametris pada poros |
| Kabel jumper, breadboard/PCB | — |
| Catu daya 5 V | Untuk ULN2003 + motor (disarankan catu terpisah dengan common ground ke ESP32) |

### Peta pin default (ubah di `StepperPI/config.h`)

| Sinyal | ESP32 DevKit V1 | Modul |
|---|---|---|
| Motor IN1 | GPIO 18 | ULN2003 IN1 |
| Motor IN2 | GPIO 19 | ULN2003 IN2 |
| Motor IN3 | GPIO 23 | ULN2003 IN3 |
| Motor IN4 | GPIO 25 | ULN2003 IN4 |
| Sensor SDA | GPIO 21 | AS5600 SDA |
| Sensor SCL | GPIO 22 | AS5600 SCL |
| GND | GND | ULN2003 GND, AS5600 GND, catu daya GND |
| 5V | VIN/5V | ULN2003 VCC (5V) |
| 3V3 | 3V3 | AS5600 VCC (lihat catatan) |

**Catatan hardware yang belum diverifikasi secara fisik** (penting!):
- **Level logika ULN2003**: modul ULN2003 umumnya menerima input 3,3 V dari ESP32 dengan baik, tetapi datasheet ULN2003A mensyaratkan tegangan input lebih tinggi untuk arus kolektor penuh. Jika motor lemah/panas, pertimbangkan buffer/level shifter atau driver alternatif. Ini asumsi umum, bukan hasil pengukuran.
- **Catu AS5600**: banyak modul AS5600 memiliki regulator 3,3 V sendiri dan toleran 3,3–5 V; modul lain hanya 3,3 V. Periksa modul Anda. Pull-up I²C biasanya sudah ada di modul; jika bus bermasalah tambahkan pull-up 4,7 kΩ ke 3,3 V. ESP32 GPIO **tidak** toleran 5 V.
- **Arah putar**: jika "CW" (sudut bertambah) justru berputar berlawanan pada mekanisme Anda, ubah `MOTOR_INVERT_DIRECTION = true` di `StepperPI/config.h`.
- **Rasio gearbox 28BYJ-48**: 4096 half-step per putaran poros keluaran adalah angka umum untuk mode half-step 1:64 (approx.); hanya dipakai untuk menampilkan RPM, bukan untuk posisi. RPM aktual dapat sedikit berbeda.
- **Magnet AS5600**: harus terpusat dan cukup dekat (umumnya 0,5–3 mm) serta berkutub diametris. Tanpa magnet, sensor melaporkan `MD = 0` dan firmware menganggapnya fault.
- **Tegangan motor**: 28BYJ-48 tipe 5 V. Jangan memberi 12 V ke ULN2003/motor 5 V.

---

## 4. Instalasi & upload firmware

Source firmware ada di folder `StepperPI/`. Ada dua cara upload dengan source dan fungsi yang sama persis; **Cara A (Arduino IDE) paling mudah** karena dashboard web sudah tertanam di dalam firmware sehingga cukup satu kali klik Upload (tanpa upload filesystem).

### 4.1 Cara A — Arduino IDE (disarankan)

Persiapan (sekali saja):
1. Install **Arduino IDE 2.x**.
2. **Boards Manager** (ikon papan di sidebar kiri): cari `esp32` → install **“esp32 by Espressif Systems”**. Disarankan versi **2.0.17** — versi yang dipakai untuk menguji build Arduino IDE ini. Jika hanya tersedia versi lain (3.x/4.x) dan muncul error kompilasi, pilih versi 2.0.17 lewat dropdown versi di Boards Manager.
3. **Library Manager** (ikon buku): install
   - **WebSockets** by Markus Sattler (links2004) — diuji versi 2.7.2;
   - **ArduinoJson** by Benoit Blanchon — pilih **7.x** (diuji 7.4.3; jangan pakai ArduinoJson 6).
4. Buka **`StepperPI/StepperPI.ino`** di Arduino IDE (File → Open → pilih folder `StepperPI` → `StepperPI.ino`). Di Arduino IDE akan terlihat tab untuk semua file: `StepperPI.ino` (berisi `setup()`/`loop()`), `config.h`, `angle_math.h`, `web_interface.*`, `system_controller.*`, `pi_controller.*`, `as5600.*`, `stepper_driver.*`. Semua tab ikut terkompilasi otomatis.
5. Edit Wi-Fi di tab **`config.h`** (lihat 4.3).
6. Pilih board: **Tools → Board → esp32 → “ESP32 Dev Module”**.
7. Pilih port: **Tools → Port → `/dev/ttyUSB0`** (Linux), **COM3** dst. (Windows), atau `/dev/cu.usbserial-…` (macOS). Setting lain biarkan default. **Partition Scheme default** (`Default 4MB with spiffs (1.2MB APP)`) sudah cukup (hasil uji: 85% terpakai); bila ingin lebih lega pilih `Huge APP (3MB No OTA/1MB SPIFFS)`.
8. Klik **Upload (→)**. Tidak perlu upload LittleFS/SPIFFS: seluruh dashboard (`web/`) sudah tertanam terkompresi di firmware (`embedded/web_assets.h`).
9. Buka **Serial Monitor** (115200 baud) untuk melihat IP ESP32, lalu buka `http://<IP-ESP32>/` di browser laptop (lihat 4.4).

Catatan:
- Jika upload tertahan di `Connecting........_____`, coba tekan-tahan tombol **BOOT** di board sesaat saat muncul `Connecting...`, atau ganti kabel/port USB (banyak DevKit membutuhkan driver CH340/CP2102).
- `StepperPI/embedded/web_assets.h` adalah salinan `web/` yang di-generate. Buat ulang dengan `node tools/build_web_assets.js` hanya jika Anda mengubah file di `web/` (lihat bagian 9). Untuk pemakaian biasa tidak perlu Node.js.

### 4.2 Cara B — PlatformIO (opsional)
- Prasyarat: [PlatformIO Core](https://docs.platformio.org/en/latest/core/installation/) (`pio`) atau ekstensi PlatformIO di VS Code.
- Library diunduh otomatis pada build pertama: `espressif32@7.0.1`, `links2004/WebSockets@^2.7.3`, `bblanchon/ArduinoJson@^7.2.0`.

```bash
cd StepperPI

# build saja
pio run

# upload firmware (ganti port sesuai sistem; contoh /dev/ttyUSB0 atau /dev/ttyACM0)
pio run -t upload --upload-port /dev/ttyUSB0

# OPSIONAL: kirim salinan web/ ke LittleFS (meng-override aset tertanam)
pio run -t uploadfs --upload-port /dev/ttyUSB0

# serial monitor 115200 baud (opsional, untuk melihat IP & log)
pio device monitor
```

Firmware tetap menyajikan dashboard dari aset tertanam walaupun `uploadfs` tidak dijalankan. `uploadfs` hanya berguna untuk mengganti file web di LittleFS tanpa mem-flash ulang firmware (file LittleFS dicek lebih dulu daripada aset tertanam). `platformio.ini` menyetel `data_dir = ../web`; `partitions.csv` memakai app 1,94 MB + LittleFS 2 MB. Upload via OTA belum disiapkan.

### 4.3 Konfigurasi Wi-Fi
Edit `StepperPI/config.h` (sama untuk Arduino IDE maupun PlatformIO):

```cpp
#define WIFI_SSID "NAMA_WIFI_ANDA"        // harus 2.4 GHz
#define WIFI_PASSWORD "PASSWORD_WIFI"
```

Mode koneksi:
- Jika `WIFI_SSID` diisi (bukan placeholder `YOUR_WIFI_SSID`): ESP32 mencoba konek sebagai **STA** (timeout 15 detik). Bila berhasil: dashboard di `http://<IP-ESP32>/` atau `http://stepper.local/`, WebSocket `ws://<IP-ESP32>:81/`. IP muncul di Serial Monitor dan di panel System Information.
- Jika SSID masih placeholder **atau** koneksi STA gagal: ESP32 otomatis membuat **Access Point** sendiri:
  - SSID: `StepperCtrl`, password: `stepper1234` (ubah `AP_PASSWORD` di `config.h`, minimal 8 karakter)
  - Dashboard: `http://192.168.4.1/` (WebSocket otomatis ke `ws://192.168.4.1:81/`)

### 4.4 Mengakses dashboard
- STA: `http://<IP-ESP32>/` atau `http://stepper.local/`
- AP: `http://192.168.4.1/`
- Dashboard otomatis membuka WebSocket ke `ws://<hostname-yang-sama>:81/` (atau `wss:` jika halaman dibuka via `https:`).
- Override URL WebSocket (mis. untuk reverse proxy):
  - query string: `http://192.168.4.1/?ws=ws%3A%2F%2F192.168.4.1%3A81%2F`
  - atau set `window.STEPPER_WS_URL = "ws://192.168.4.1:81/"` sebelum skrip dimuat.
  - (Simulator pengembangan di `tools/` melakukan ini otomatis; lihat bagian 9.)
- Jika file `web/index.html` dibuka langsung dari disk (`file://`), URL fallback adalah `ws://192.168.4.1:81/`.

Pastikan port **80** (HTTP) dan **81** (WebSocket) tidak diblokir firewall jaringan lokal. mDNS (`stepper.local`) membutuhkan dukungan mDNS di perangkat klien (Windows 10+, macOS, Linux dengan avahi; sering tidak tersedia di Android lama — gunakan IP langsung).

---

## 5. Prosedur kalibrasi (wajib saat pertama kali)

Firmware dikirim dalam keadaan **belum terkalibrasi** (`UNCALIBRATED`): drive terkunci, motor tidak bisa digerakkan, dan perintah set point ditolak dengan pesan *zero calibration required first*. Kalibrasi hanya perlu sekali; offset dan batas travel disimpan di NVS dan bertahan setelah reboot.

1. Buka dashboard dan tekan **RESET POSITION**. Firmware masuk mode `CALIBRATING`: coil motor dilepas (motor bisa diputar tangan), PI dijeda.
2. Putar poros secara manual ke posisi yang akan dijadikan referensi **0,0°** (mis. end-stop mekanis bawah). Nilai *Live Sensor Angle (raw)* di dialog mengikuti sudut AS5600 secara langsung.
3. Isi **Travel Min** (0°–45°) dan **Travel Max** (220°–360°) — batas mekanis sah yang diukur dari titik nol tadi. Rentang set point 45°–220° harus berada di dalam jendela ini. Default: 0° dan 240°.
4. Tekan **SET ZERO & SAVE**. Sudut AS5600 saat itu menjadi `offset`; posisi aktual menjadi 0,0°; batas travel dan offset ditulis ke NVS; state kembali `IDLE`.

**CANCEL** / tombol X / Esc membatalkan kalibrasi tanpa mengubah referensi lama. Jika sensor gagal saat kalibrasi, penyimpanan ditolak. Detail matematika dan contoh ada di [docs/CALIBRATION.md](docs/CALIBRATION.md).

> Setelah kalibrasi, pastikan range set point 45°–220° benar-benar aman terhadap mekanisme Anda. Soft limit firmware mencegah drive keluar jendela travel pada kedua ujung (pemulihan melalui tepi terdekat), tetapi **bukan** pengganti saklar limit fisik untuk aplikasi yang berisiko.

---

## 6. Cara pemakaian

1. **Set point**: geser slider, ketik angka (45–220), atau tekan preset 45°/90°/135°/180°/220°. Tag di samping label menunjukkan status draft: `SYNCED` (sama dengan perangkat), `MODIFIED` (belum dikirim), `INVALID` (di luar rentang). Tekan **APPLY SETPOINT** (atau Enter di input). Firmware memvalidasi ulang, beralih ke `TRACKING`, lalu `IN_POSITION` saat |error| ≤ deadband; coil tetap berenergi (holding torque) selama `IN_POSITION`.
2. **STOP MOTOR**: langsung melepas driver dan mengunci state `STOPPED`. Motor tidak akan bergerak lagi sampai operator menekan **APPLY SETPOINT** (re-arm). Di HP tersedia tombol STOP cepat di bar bawah.
3. **Reset Position**: membuka dialog kalibrasi (lihat bagian 5). Kalibrasi ulang diperlukan bila mekanisme/zero berubah.
4. **PI Controller Config**: ubah Kp, Ki, Deadband, Max Motor Speed, Integral Limit lalu **APPLY PARAMETERS**. Validasi di UI dan firmware sama (lihat rentang di bawah). **REVERT** mengembalikan form ke nilai yang tersimpan di ESP32. Nilai yang diterima disimpan ke NVS dan dipakai pada tick kontrol berikutnya.
5. **Grafik**: menampilkan Set Point (amber), Actual Position (cyan), Position Error (merah putus-putus) terhadap waktu (sumbu X waktu lokal browser, sumbu Y derajat), jendela 60 detik terakhir, hingga 2400 sampel sesi. **CLEAR GRAPH** mengosongkan riwayat sesi; data baru langsung masuk lagi dari telemetri.
6. **Event Log** mencatat pesan `event` dari firmware (dengan timestamp saat diterima) dan kejadian lokal (connect/disconnect, penolakan perintah). **CLEAR** mengosongkan log.

| Parameter | Rentang | Default | Satuan |
|---|---|---|---|
| Kp | 0 – 200 | 10 | half-steps/s per derajat |
| Ki | 0 – 50 | 2 | half-steps/s per derajat·detik |
| Deadband | 0,1 – 10 | 1,0 | derajat |
| Max Motor Speed | 100 – 1200 | 600 | half-steps/s |
| Integral Limit | 0 – 600 dan ≤ Max Speed | 150 | half-steps/s (batas \|Ki·∫e\|) |

---

## 7. Perilaku kontrol & keselamatan

### 7.1 State machine

| State | Arti | Coil motor |
|---|---|---|
| `UNCALIBRATED` | Sensor OK, belum ada referensi nol | dilepas |
| `IDLE` | Terkalibrasi, menunggu perintah | dilepas |
| `TRACKING` | PI aktif mengejar set point | berenergi (stepping) |
| `IN_POSITION` | \|error\| ≤ deadband | berenergi (holding) |
| `STOPPED` | Stop terkunci (operator / link lost / pasca fault) | dilepas |
| `CALIBRATING` | Prosedur zero, poros diputar manual | dilepas |
| `SENSOR_ERROR` | AS5600 gagal/terputus | dilepas, terkunci |
| `LIMIT` | Arah gerak dihambat soft limit | berenergi, kecepatan 0 |

Transisi penting: boot selalu `UNCALIBRATED`/`IDLE` tanpa gerak; `APPLY SETPOINT` dari `IDLE`/`STOPPED` melakukan re-arm; `STOP` dari state mana pun (termasuk membatalkan `CALIBRATING`) → `STOPPED`; sensor pulih → `STOPPED` (atau `UNCALIBRATED`); link loss saat armed → `STOPPED`.

### 7.2 Hukum kontrol PI (100 Hz, dt = 10 ms)
- `error` = `constrainedError(setpoint, actual, travelMin, travelMax)` (lihat docs/CALIBRATION.md).
- Jika `|error| ≤ deadband`: output 0 dan integrator dikosongkan.
- `P = Kp · error`; integrator dibatasi `|Ki · I| ≤ integralLimit`; integrasi kondisional (tidak menambah integrasi bila output sudah saturasi searah error).
- Output `u = clamp(P + Ki·I, ±maxSpeed)`.
- Bila `u ≠ 0`, kecepatan = `sign(u) · clamp(|u|, min(60, maxSpeed), maxSpeed)` (half-step floor agar 28BYJ-48 benar-benar berputar).
- Arah yang melanggar batas travel diinhibisi → state `LIMIT`, integrator di-reset.
- Pola half-step 8 langkah: `1000, 1100, 0100, 0110, 0010, 0011, 0001, 1001` pada IN1..IN4; waktu antar-langkah diakumulasi dari `micros()`.

### 7.3 Supervisi sensor & link
- AS5600 dibaca tiap tick 10 ms (burst 5 byte dari register `0x0B`: STATUS, RAW hi/lo, ANGLE hi/lo; memakai register ANGLE). Bacaan dianggap valid jika I²C OK dan bit `MD` (magnet detected) = 1.
- 5 bacaan buruk berturut-turut (50 ms) → `SENSOR_ERROR`, driver dilepas, event `sensor_error`. Satu bacaan buruk sesaat menghentikan drive pada tick itu juga (tidak pernah menggerakkan motor "buta").
- 3 bacaan baik berturut-turut → pulih, event `sensor_recovered`, state `STOPPED` (tidak auto-start).
- Tidak ada klien WebSocket selama > 5 detik saat state armed (`TRACKING`/`IN_POSITION`/`LIMIT`) → `stop("link_lost")`, event `motor_stopped`. Reconnect tidak me-restart motor.
- Heartbeat WebSocket (ping 4 s, timeout 2 s, 2 miss) membantu mendeteksi koneksi setengah mati.

---

## 8. Tuning PI (saran awal)

Mulai dari default (Kp 10, Ki 2, deadband 1,0°, max 600, integral limit 150) di meja tanpa beban:
- **Respons terlalu lambat**: naikkan Kp (mis. 15–25). Jika muncul osilasi/overshoot besar, turunkan Kp atau naikkan deadband.
- **Masih ada error sisa kecil di luar deadband**: naikkan Ki perlahan (2 → 5). Batasi `integral_limit ≤ max_speed` untuk mencegah lonjakan saat error besar.
- **Overshoot**: naikkan deadband sedikit (mis. 1,5–2°) atau turunkan Kp; integral limit kecil membantu.
- **Motor berdengung/kehilangan langkah**: turunkan `max_speed` (mis. 300–400 half-steps/s untuk 28BYJ-48 5 V) — motor ini torsi rendah pada kecepatan tinggi.
- **Beban mekanis berat**: pertimbangkan `max_speed` lebih rendah dan Kp lebih tinggi; selalu uji dengan beban ringan dulu.

Firmware tidak melakukan autotuning.

---

## 9. Simulator pengembangan (tanpa hardware)

`tools/simulator.js` adalah **alat pengembangan saja** (Node.js, dependency `ws`). Ia meniru protokol firmware, menjalankan loop PI 100 Hz terhadap plant sederhana, serta bisa melayani folder `web/` via HTTP. File ini **tidak** di-flash ke ESP32 dan **tidak** dimuat oleh dashboard.

```bash
cd tools
npm install                                  # sekali, butuh internet
node simulator.js                            # WS :8181, HTTP :8080
# buka di browser laptop:
# http://localhost:8080/
```

Saat melayani `index.html`, simulator menyuntikkan `<script>` kecil yang mengarahkan dashboard ke `ws://<host halaman>:8181/`, jadi URL `http://localhost:8080/` langsung tersambung tanpa query string. File `web/index.html` yang asli (untuk LittleFS/ESP32) tidak diubah dan tetap memakai port 81. Override manual tetap bisa: `http://localhost:8080/?ws=ws%3A%2F%2Flocalhost%3A8181%2F`.

Opsi: `--ws-port 8181 --http-port 8080 --quiet`. Simulator mulai dari state belum terkalibrasi, persis seperti firmware setelah flash pertama. Ada hook uji khusus simulator (tidak ada di firmware): `{"type":"sim_rotate","delta":12.5}` (putar poros saat drive dilepas), `{"type":"sim_sensor","ok":false}` (injeksi fault AS5600), `{"type":"sim_reset"}`. Detail di komentar atas file simulator.

> Jangan gunakan simulator untuk mengklaim perilaku hardware nyata. Simulator memakai plant ideal (tanpa slip langkah, resonansi, atau dinamika magnet).

### 9.1 Jika Anda mengubah file di `web/`

Firmware menyajikan salinan `web/` yang ditanam di `StepperPI/embedded/web_assets.h` (gzip, di-generate). Setelah mengubah apa pun di `web/`:

```bash
node tools/build_web_assets.js          # generate ulang StepperPI/embedded/web_assets.h
./tests/web_assets/run_tests.sh         # opsional: verifikasi header == isi web/
```

- **Arduino IDE**: upload ulang firmware (klik Upload) — dashboard baru otomatis ikut.
- **PlatformIO**: `pio run -t upload` untuk firmware baru, atau `pio run -t uploadfs` untuk mengganti file di LittleFS tanpa mem-flash firmware (tetap disarankan generate ulang agar konsisten).

Skrip generator hanya memakai modul bawaan Node.js (tanpa `npm install`).

---

## 10. Pengujian yang sudah dijalankan

1. **Kompilasi jalur Arduino IDE** — memakai `arduino-cli 1.6.0` (front-end build yang sama dengan Arduino IDE 2.x) dengan `--fqbn esp32:esp32:esp32`, core **esp32 2.0.17**, library **WebSockets 2.7.2** + **ArduinoJson 7.4.3**: **sukses**. `Sketch uses 1.120.745 bytes (85%) of program storage space. Maximum is 1310720 bytes` (partisi default `Default 4MB with spiffs (1.2MB APP)`); `Global variables use 48936 bytes (14%)`. Belum diuji dengan core 3.x/4.x (unduhan core 4.0.0 gagal karena kuota disk di lingkungan ini) maupun upload ke board fisik.
2. **Build PlatformIO** — `cd StepperPI && pio run` (`espressif32@7.0.1`, Arduino-ESP32 2.0.17, WebSockets 2.7.3, ArduinoJson 7.4.3): sukses, **Flash 54,6%** (1.108.421 B dari 2.031.616 B), **RAM 14,9%** (48.936 B).
3. **Unit test logika host** — `cd tests/logic && ./run_tests.sh` (g++): **2.564 check, 0 gagal**. Mencakup `wrap360/wrap180`, `constrainedError` (termasuk lintasan melalui seam 0/360 dan jendela kustom), `directionAllowed`, deadband (reset integrator), saturasi output, clamp anti-windup, conditional integration, dan simulasi closed-loop sederhana.
4. **Test aset web tertanam** — `cd tests/web_assets && ./run_tests.sh` (g++ + zlib): **134 check, 0 gagal**. Membuktikan 13 file hasil embed di `web_assets.h` (469.459 B mentah → 224.719 B gzip) dapat didekompresi dan byte-identik dengan file di `web/`.
5. **Uji end-to-end UI** — Playwright (Chromium) terhadap `tools/simulator.js`, **124 check lolos**: koneksi & status awal, penolakan set point sebelum kalibrasi, alur kalibrasi (termasuk rotasi manual & validasi limits), tracking 135°/220°/150,5°/100° hingga `IN_POSITION`, validasi input manual & slider, STOP + re-arm, validasi & apply/revert PI, clear log, fault & recovery sensor, clear graph, disconnect/reconnect otomatis, layout HP (390px, quick bar STOP) & tablet (1024px), tanpa overflow horizontal, tanpa error console. Screenshot referensi dihasilkan saat pengujian.
   - Uji ini memakai Chromium sistem (`/opt/google/chrome-canary/chrome`) karena unduhan browser Playwright tidak lengkap di lingkungan ini; skrip uji tidak disertakan dalam proyek (hanya alat pengembangan sementara).
6. **Build image LittleFS** — `cd StepperPI && pio run -t buildfs` sukses; seluruh file `web/` (termasuk font & Chart.js, total ±0,5 MB) masuk ke `littlefs.bin` 2 MB. Nama file font sengaja dipendekkan (< 31 karakter) karena `tool-mklittlefs` 2.3 gagal menambahkan nama file yang lebih panjang.
7. **Belum diuji**: semua hal yang membutuhkan perangkat fisik — upload nyata ke ESP32 via Arduino IDE/PlatformIO, koneksi Wi-Fi/AP nyata, pembacaan AS5600 nyata, gerakan 28BYJ-48, torsi, panas driver, persistensi NVS setelah reboot, timing 100 Hz di bawah beban Wi-Fi, perilaku link-loss dengan radio nyata.

Sebelum dipakai: lakukan uji meja dengan motor tanpa beban, verifikasi arah putar dan pembacaan sensor, lalu uji kalibrasi dan reboot.

---

## 11. Troubleshooting

| Gejala | Kemungkinan penyebab & solusi |
|---|---|
| Arduino IDE: board ESP32 tidak ada di daftar | Boards Manager → install **“esp32 by Espressif Systems”**, lalu pilih **ESP32 Dev Module**. |
| Arduino IDE: `WebSockets.h: No such file` / `ArduinoJson.h: No such file` | Library Manager → install **WebSockets** (Markus Sattler) dan **ArduinoJson 7.x** (Benoit Blanchon). |
| Arduino IDE: error kompilasi pada core esp32 versi terbaru (3.x/4.x) | Gunakan core **2.0.17** (versi yang diuji) lewat dropdown versi di Boards Manager. |
| Arduino IDE: `Sketch too big` | Tools → Partition Scheme → **Huge APP (3MB No OTA/1MB SPIFFS)** (default 1,2 MB sebenarnya juga cukup, 85%). |
| Upload tertahan di `Connecting........_____` | Tekan-tahan tombol **BOOT** sesaat, pastikan port benar, ganti kabel USB/data, atau install driver CH340/CP2102. |
| `404 Not found` untuk `/` (atau dashboard lama setelah edit `web/`) | Jalankan `node tools/build_web_assets.js`, lalu upload ulang firmware (Arduino IDE: Upload; PlatformIO: `pio run -t upload`). Jika memakai LittleFS, pastikan file ada di `web/`. |
| Dashboard tidak konek (`DISCONNECTED`) padahal halaman terbuka | Port 81 diblokir firewall/jaringan tamu, atau IP berubah. Cek `ws://<host>:81/`; saat AP gunakan `http://192.168.4.1/`. Coba `?ws=` override. |
| Pill berubah `DISCONNECTED` berulang (tiap ~5 detik) | Telemetri tidak sampai (Wi-Fi lemah / koneksi setengah mati). Watchdog UI memutus dan reconnect. Cek RSSI dan jarak. |
| `AS5600 ERROR · NO SIGNAL` | Wiring SDA 21/SCL 22, daya modul, pull-up, alamat 0x36, atau magnet tidak terdeteksi. Cek Serial Monitor (115200). Fault dikunci sampai 3 bacaan baik. |
| `Set point rejected: zero calibration required first` | Lakukan RESET POSITION (bagian 5). |
| `travel_min must be between 0 and 45...` / `invalid_limits` | Batas tidak memenuhi aturan (min 0–45, max 220–360, min < max). |
| Motor tidak bergerak saat `TRACKING` | Cek catu 5 V ULN2003 & common ground, urutan kabel IN1–IN4, `MOTOR_INVERT_DIRECTION`, `max_speed` terlalu rendah/tinggi, atau mekanisme macet. Lihat log & kecepatan di monitoring. |
| Motor berputar berlawanan arah | Ubah `MOTOR_INVERT_DIRECTION` di `config.h`, flash ulang, atau tukar urutan kabel fase di motor. |
| Motor berdengung tapi tidak berputar | Kecepatan di bawah torsi start; naikkan `max_speed`/floor minimum (lihat `MIN_SPEED_STEPS`), kurangi beban, pastikan 5 V stabil. |
| Error tidak turun ke dalam deadband | Mekanisme macet/beban berat, Kp/Ki terlalu kecil, atau sensor slip. Cek actual vs target di grafik. |
| Kalibrasi hilang setelah reboot | NVS gagal ditulis (flash rusak atau upload firmware tidak lengkap). Arduino IDE: partition default sudah memiliki NVS; PlatformIO: pastikan `partitions.csv` dipakai saat `upload`. Cek Serial Monitor. |
| Wi-Fi STA gagal terus | SSID 5 GHz tidak didukung ESP32; gunakan 2.4 GHz. Setelah 15 detik firmware pindah ke AP `StepperCtrl`. |

Log Serial Monitor (115200 baud) mencetak status Wi-Fi, IP, event, dan fault sensor.

---

## 12. Lisensi & kredit aset pihak ketiga

- **Chart.js 4.4.7** — MIT License, © Chart.js Contributors (`web/vendor/chart.umd.min.js`, disalin lokal dari jsDelivr).
- **Font Inter** (Rasmus Andersson), **JetBrains Mono** (JetBrains), **Rajdhani** (Indian Type Foundry) — SIL Open Font License 1.1; file woff2 subset Latin diambil dari paket Fontsource/@fontsource via jsDelivr.
- **Ikon**: gaya Lucide (ISC License); ikon di dashboard digambar ulang secara inline sebagai SVG sederhana dalam sprite — tidak ada paket Lucide yang dibundel.
- Library firmware: **WebSockets** (links2004, LGPL-2.1), **ArduinoJson** (bblanchon, MIT), framework Arduino-ESP32 (LGPL-2.1).
- Simulator pengembangan memakai **ws** (MIT, hanya untuk `tools/`); `tools/build_web_assets.js` dan test host memakai Node.js/g++/zlib standar.
- `StepperPI/embedded/web_assets.h` adalah salinan terkompresi dari aset dashboard proyek ini sendiri (lihat lisensi di atas).
