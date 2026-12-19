// Host-side check that StepperPI/embedded/web_assets.h really contains the current
// contents of web/ (gzip-compressed, byte-identical after decompression).
// Build & run:  ./run_tests.sh   (uses g++ and zlib)
#include <zlib.h>

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "../../StepperPI/embedded/web_assets.h"

static int g_checks = 0;
static int g_failures = 0;

static void check(bool cond, const std::string& what) {
  ++g_checks;
  if (!cond) {
    ++g_failures;
    std::printf("FAIL: %s\n", what.c_str());
  }
}

static bool gunzip(const uint8_t* data, size_t size, std::vector<uint8_t>& out, uint32_t expectedRaw) {
  z_stream zs = {};
  if (inflateInit2(&zs, 16 + MAX_WBITS) != Z_OK) return false;
  zs.next_in = const_cast<Bytef*>(reinterpret_cast<const Bytef*>(data));
  zs.avail_in = static_cast<uInt>(size);
  out.resize(expectedRaw);
  zs.next_out = out.data();
  zs.avail_out = static_cast<uInt>(out.size());
  const int rc = inflate(&zs, Z_FINISH);
  const uLong produced = zs.total_out;
  inflateEnd(&zs);
  return rc == Z_STREAM_END && produced == expectedRaw;
}

static bool readFile(const std::string& path, std::vector<uint8_t>& out) {
  std::ifstream f(path, std::ios::binary);
  if (!f) return false;
  f.seekg(0, std::ios::end);
  const std::streamoff size = f.tellg();
  f.seekg(0, std::ios::beg);
  out.resize(static_cast<size_t>(size));
  if (size > 0) f.read(reinterpret_cast<char*>(out.data()), size);
  return static_cast<bool>(f) || size == 0;
}

int main() {
  const std::string webRoot = "../../web";
  check(kWebAssetCount >= 13, "expected at least 13 embedded assets");
  check(findWebAsset("/index.html") != nullptr, "/index.html lookup works");
  check(findWebAsset("/does-not-exist.js") == nullptr, "unknown path returns nullptr");
  check(findWebAsset("/") == nullptr, "lookup is exact (caller maps / to /index.html)");

  for (size_t i = 0; i < kWebAssetCount; ++i) {
    const WebAsset& a = kWebAssets[i];
    const std::string label = std::string(a.path);
    check(a.path != nullptr && a.path[0] == '/', label + ": path starts with /");
    check(findWebAsset(a.path) == &a, label + ": lookup returns this entry");
    check(a.data != nullptr && a.size > 0, label + ": has gzip payload");
    check(a.mime != nullptr && std::string(a.mime).find('/') != std::string::npos, label + ": has MIME type");

    std::vector<uint8_t> raw;
    const bool fileOk = readFile(webRoot + a.path, raw);
    check(fileOk, label + ": source file exists in web/");
    if (!fileOk) continue;
    check(raw.size() == a.raw_size, label + ": raw_size matches web/ file size");

    std::vector<uint8_t> unpacked;
    const bool gzOk = gunzip(a.data, a.size, unpacked, a.raw_size);
    check(gzOk, label + ": embedded gzip decompresses to raw_size");
    if (gzOk && raw.size() == unpacked.size()) {
      check(raw == unpacked, label + ": embedded payload is byte-identical to web/ file");
    }
  }

  // Reverse direction: every file in web/ must be embedded (fonts, JS, CSS...).
  const char* required[] = {
      "/index.html", "/favicon.svg", "/css/style.css",
      "/js/app.js", "/js/websocket.js", "/js/chart.js", "/js/gauge.js", "/js/controls.js",
      "/vendor/chart.umd.min.js",
      "/fonts/inter-var.woff2", "/fonts/jetbrains-mono-var.woff2",
      "/fonts/rajdhani-600.woff2", "/fonts/rajdhani-700.woff2",
  };
  for (const char* path : required) {
    const WebAsset* a = findWebAsset(path);
    check(a != nullptr, std::string("required asset present: ") + path);
    if (a) {
      std::vector<uint8_t> raw;
      check(readFile(webRoot + path, raw), std::string("required source exists: ") + path);
    }
  }

  std::printf("%d checks, %d failure(s)\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
