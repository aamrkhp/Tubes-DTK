# Kalibrasi Zero & Soft Limit Travel

Dokumen ini menjelaskan prosedur **RESET POSITION** dan matematika di belakangnya. Implementasi: `StepperPI/system_controller.cpp` (`beginCalibration`, `commitCalibration`, `cancelCalibration`) dan `StepperPI/angle_math.h`.

## 1. Konsep

AS5600 adalah encoder magnetik **single-turn**: ia hanya melaporkan sudut poros 0–360°, tanpa mengetahui berapa putaran penuh yang sudah terjadi. Karena itu:

- Posisi **tidak pernah** dihitung dari jumlah langkah stepper. Satu-satunya sumber posisi adalah `raw_angle` dari AS5600.
- Posisi aktual dihitung dalam frame yang digeser oleh zero offset:
  `actual = wrap360(raw_angle − offset)`
- Set point 45°–220° berada dalam frame yang sama.
- Mekanisme diasumsikan bergerak dalam satu busur kontinu yang tidak melewati dirinya sendiri. Busur yang boleh ditempuh adalah jendela `[travel_min, travel_max]` di dalam `[0, 360]`; busur selebihnya (dari `travel_max` melewati 360/0 sampai `travel_min`) adalah area terlarang.

```
        0° = travel_min (referensi nol, mis. end-stop bawah)
        │
        │   ← area terlarang (tidak boleh dilalui secara normal)
        ▼
       360° = travel_max ...
```

Lebih tepatnya, jendela sah berada di antara `travel_min` dan `travel_max` searah jarum jam (sudut bertambah). Contoh default: `travel_min = 0`, `travel_max = 240`. Maka:

- 0°–240° sah.
- 240°–360° adalah busur terlarang. Jika poros berada di sana (mis. karena diputar tangan atau power loss saat bergerak), controller akan mengembalikannya ke jendela melalui **tepi terdekat**.

## 2. Aturan batas travel

| Aturan | Nilai |
|---|---|
| `travel_min` | 0 ≤ min ≤ 45 |
| `travel_max` | 220 ≤ max ≤ 360 |
| Urutan | `travel_min < travel_max` |
| Kebutuhan set point | Rentang set point 45–220 harus tercakup: `travel_min ≤ 45` dan `travel_max ≥ 220` |

Batas default `0` dan `240` mengasumsikan nol di ujung mekanis bawah dan tersedia minimal 240° travel. Jika mekanisme Anda hanya bergerak, mis. dari 0° sampai 230°, isi `travel_min = 0`, `travel_max = 230`. Jika referensi nol berada 20° sebelum ujung bawah, isi `travel_min = 20`, `travel_max = 250` (set point minimum 45° tetap di dalam jendela).

Nilai di luar aturan ditolak UI (pesan field) dan firmware (`invalid_limits`), sehingga tidak mungkin tersimpan kalibrasi yang tidak aman.

## 3. Prosedur operasional

1. **Pastikan mekanisme aman** untuk dilepas: beban yang menggantung bisa jatuh saat coil dilepas. Sangga bila perlu.
2. Di dashboard tekan **RESET POSITION**. Firmware:
   - memeriksa sensor sehat (`sensor_fault` bila tidak),
   - menolak bila sudah `CALIBRATING` (`already_calibrating`),
   - menghentikan pulsa, melepas driver (coil de-energi), mereset PI,
   - state → `CALIBRATING`, event `calibration_started`.
   Dialog kalibrasi terbuka; sudut live sensor (`raw_angle`) tampil di dialog.
3. Putar poros **dengan tangan** ke posisi referensi yang dikehendaki (mis. end-stop mekanis bawah atau tanda nol pada fixtures). Bacaan *Live Sensor Angle (raw)* akan mengikuti. Tidak ada drive yang aktif, jadi tidak ada torsi yang melawan.
4. Periksa/isi **Travel Min** dan **Travel Max** sesuai aturan §2. UI memvalidasi langsung (error per field, tombol simpan nonaktif bila tidak valid).
5. Tekan **SET ZERO & SAVE**. Firmware:
   - memastikan state masih `CALIBRATING` dan sensor masih terbaca (`sensor_fault` bila gagal),
   - memvalidasi limits (`invalid_limits`),
   - menetapkan `offset = wrap360(raw_angle saat ini)`,
   - `actual = wrap360(raw_angle − offset) = 0.0°`,
   - menyimpan `offset`, `tmin`, `tmax`, lalu `cal_ok = true` ke NVS,
   - state → `IDLE`, driver tetap dilepas,
   - event `calibrated`; pesan `calibration` dan `telemetry` disiarkan ke semua klien.
6. **CANCEL**, tombol X, atau Esc mengirim `calibration_cancel`: state kembali `IDLE` (bila sebelumnya sudah terkalibrasi) atau `UNCALIBRATED`; offset lama tidak diubah; event `calibration_cancelled`.

Kalibrasi tidak memerlukan power-cycle. Nilai tersimpan otomatis dipakai lagi setelah reboot selama NVS masih berisi `cal_ok = true`.

## 4. Matematika error dan pemulihan

Fungsi `constrainedError(setpoint, actual, travelMin, travelMax)` di `angle_math.h`:

```
setpoint = wrap360(setpoint)
actual   = wrap360(actual)

jika travelMin ≤ actual ≤ travelMax:
    return setpoint − actual

// actual berada di busur terlarang (travelMax .. 360 .. travelMin)
cwToMin  = wrap360(travelMin − actual)   // jarak searah jarum jam ke tepi min
ccwToMax = wrap360(actual − travelMax)   // jarak berlawanan jarum jam ke tepi max
jika cwToMin ≤ ccwToMax:
    return +(cwToMin + (setpoint − travelMin))   // pulih CW melewati 0/360
return −(ccwToMax + (travelMax − setpoint))      // pulih CCW
```

Tanda positif berarti poros harus bergerak **CW** (sudut bertambah); negatif berarti **CCW**.

### Contoh (jendela default `[0, 240]`)

| `actual` | `setpoint` | `error` | Interpretasi |
|---|---|---|---|
| 10 | 220 | +210 | Di dalam jendela: langsung maju 210° (boleh > 180° karena busur sah memang 240°). |
| 220 | 45 | −175 | Di dalam jendela: mundur 175°. |
| 359.5 (~ −0.5°) | 45 | +45.5 | Sedikit di bawah nol: maju melewati 0 ke 45. |
| 355 | 45 | +50 | Di busur terlarang, lebih dekat ke tepi min (5°) daripada tepi max (115°): pulih CW 5° ke 0 lalu 45° ke set point. |
| 355 | 220 | +225 | Sama, pulih CW 5° ke 0 lalu 220°. |
| 250 | 220 | −30 | Di atas maksimum: pulih CCW 10° ke 240 lalu 10° lagi. |
| 250 | 45 | −205 | Pulih CCW 10° ke 240 lalu 195° ke 45. |
| 300 | 45 | +105 | Berjarak sama 60° ke kedua tepi; aturan memilih CW (`cwToMin ≤ ccwToMax`) → 60° + 45°. |

### Jendela tidak berawal di nol, `[10, 300]`

| `actual` | `setpoint` | `error` | Interpretasi |
|---|---|---|---|
| 5 | 45 | +40 | Di bawah min: maju 5° ke 10 lalu 35°. |
| 355 | 45 | +50 | Di atas max melalui seam: maju 15° ke 10 lalu 35°. |
| 350 | 220 | +230 | Ke tepi min 20° (via 360/0) vs ke tepi max 50°: pilih CW → 20° + 210°. |

### Inhibisi arah (`directionAllowed`)

Sebagai pengaman ganda, setiap tick PI memeriksa apakah arah kecepatan yang diminta masih diizinkan:

- Di dalam jendela: boleh maju bila `actual < travelMax − 0.02°`; boleh mundur bila `actual > travelMin + 0.02°`.
- Di luar jendela: hanya arah pemulihan (sama dengan pilihan `constrainedError`) yang boleh.

Jika tidak diizinkan: kecepatan = 0, output = 0, integrator direset, state `LIMIT`, event `limit_reached` (saat transisi). Karena arah pemulihan selalu diizinkan, controller dapat keluar dari busur terlarang tetapi tidak dapat mendorong poros menembus batas.

## 5. Mengapa tidak memakai `wrap180`?

Selisih sudut biasa dengan `wrap180(target − actual)` akan memilih jalur terpendek di lingkaran penuh. Untuk jendela 240° (mis. set point 220, actual 10, error sejati +210°), jalur terpendek adalah −150° (CCW) yang justru melewati busur terlarang dan dapat merusak mekanisme. Karena itu error dihitung dalam jendela sah: selama actual berada di dalam jendela, jalurnya selalu langsung; hanya saat actual berada di luar jendela controller keluar melalui tepi terdekat.

## 6. Catatan praktis

- **Arah putar terbalik**: jika gerakan CW fisik Anda justru mengurangi sudut AS5600, ubah `MOTOR_INVERT_DIRECTION = true` di `config.h`; kalibrasi tidak perlu diubah (offset tetap). Atau balik posisi magnet.
- **Magnet dan kopling**: pastikan magnet tidak slip terhadap poros. Slip mekanis tidak terdeteksi oleh sensor (sensor melaporkan sudut magnet), dan karena firmware tidak memakai hitungan langkah, slip akan tampak sebagai error posisi.
- **Batas mekanis sejati**: soft limit bukan pengganti saklar/end-stop fisik. Untuk beban atau mesin berisiko, tetap pasang pembatas mekanis dan/atau saklar darurat yang memutus daya motor.
- **Kalibrasi ulang**: lakukan bila poros/magnet/kopling dilepas, referensi mekanis berubah, atau batas travel baru diketahui.
- **Setelah kalibrasi**, disarankan menguji perjalanan ke 45°, 90°, 135°, 180°, 220° dengan kecepatan rendah sebelum beban dipasang.
