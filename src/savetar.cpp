// `import savetar`: a game's save folder as a .tar, the format the 3DS app of SaveSync uploads and downloads.
// checksum() must give the same number as the console's (SaveSync, native/core.cpp): change both or neither.
#include <lux_script/builtin_module.hpp>
#include <lux_script/platform_os.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>

namespace fs = std::filesystem;

namespace {

struct File {
    std::string path;   // relative, '/' separators, UTF-8; a folder ends in '/'
    std::string data;
    long long   age = 0;   // the date of the .tar holds how many seconds ago the console wrote it
};
using Files = std::vector<File>;

void sort_files(Files& files) {
    std::sort(files.begin(), files.end(), [](const File& a, const File& b) { return a.path < b.path; });
}

uint32_t crc32(uint32_t crc, const std::string& s) {
    static const auto table = [] {
        std::array<uint32_t, 256> t{};
        for (uint32_t i = 0; i < 256; ++i) {
            uint32_t c = i;
            for (int k = 0; k < 8; ++k) c = c & 1 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
            t[i] = c;
        }
        return t;
    }();
    crc = ~crc;
    for (unsigned char c : s) crc = table[(crc ^ c) & 255] ^ (crc >> 8);
    return ~crc;
}

std::string checksum(const Files& files) {
    uint32_t crc = 0;
    for (const auto& f : files) crc = crc32(crc32(crc, f.path + '\0' + std::to_string(f.data.size()) + '\0'), f.data);
    char hex[9];
    std::snprintf(hex, sizeof hex, "%08lx", static_cast<unsigned long>(crc));
    return hex;
}

// Relative, no "..", no empty part, no '\\' or ':'. The tar comes from the network.
bool safe_path(const std::string& path) {
    if (path.empty() || path.find_first_of(std::string("\\:\0", 3)) != std::string::npos) return false;
    const std::string p = path.back() == '/' ? path.substr(0, path.size() - 1) : path;
    for (size_t at = 0;;) {
        const size_t end = p.find('/', at);
        const std::string part = p.substr(at, end == std::string::npos ? end : end - at);
        if (part.empty() || part == "." || part == "..") return false;
        if (end == std::string::npos) return true;
        at = end + 1;
    }
}

bool tar(const Files& files, std::string& out) {
    for (const auto& f : files) {
        char h[512] = {};
        size_t cut = 0;   // the name takes 100 bytes; what does not fit goes, up to a '/', into the 155 of the prefix
        if (f.path.size() > 100) {
            cut = f.path.find('/', f.path.size() - 101);
            if (cut == std::string::npos || cut > 155 || cut + 1 >= f.path.size()) return false;
            std::memcpy(h + 345, f.path.data(), cut++);
        }
        std::memcpy(h, f.path.data() + cut, f.path.size() - cut);
        const bool dir = f.path.back() == '/';
        std::snprintf(h + 100, 8, "%07o", dir ? 0755u : 0644u);
        std::snprintf(h + 108, 8, "%07o", 0u);
        std::snprintf(h + 116, 8, "%07o", 0u);
        std::snprintf(h + 124, 12, "%011lo", static_cast<unsigned long>(f.data.size()));
        std::snprintf(h + 136, 12, "%011o", 0u);
        h[156] = dir ? '5' : '0';
        std::memcpy(h + 257, "ustar\0" "00", 8);
        std::memset(h + 148, ' ', 8);
        unsigned sum = 0;
        for (char c : h) sum += static_cast<unsigned char>(c);
        std::snprintf(h + 148, 7, "%06o", sum);
        out.append(h, 512);
        out += f.data;
        out.append((512 - f.data.size() % 512) % 512, '\0');
    }
    out.append(1024, '\0');
    return true;
}

bool untar(const std::string& data, Files& out) {
    for (size_t at = 0; at + 512 <= data.size();) {
        const char* h = data.data() + at;
        if (std::all_of(h, h + 512, [](char c) { return c == 0; })) {
            sort_files(out);
            for (size_t i = 1; i < out.size(); ++i) if (out[i].path == out[i - 1].path) return false;
            return true;
        }
        unsigned sum = 0;
        for (int i = 0; i < 512; ++i) sum += i >= 148 && i < 156 ? ' ' : static_cast<unsigned char>(h[i]);
        const auto text = [&](int from, size_t n) { return std::string(h + from, std::find(h + from, h + from + n, '\0')); };
        if (std::strtoul(text(148, 8).c_str(), nullptr, 8) != sum) return false;
        const std::string prefix = text(345, 155), digits = text(124, 12);
        if (digits.find_first_not_of("01234567 ") != std::string::npos) return false;
        const size_t size = std::strtoull(digits.c_str(), nullptr, 8);
        File f{prefix.empty() ? text(0, 100) : prefix + "/" + text(0, 100), {}};
        const char type = h[156];
        const bool slash = !f.path.empty() && f.path.back() == '/';
        if (type == '5' && !slash) f.path += '/';
        if ((type != '0' && type != 0 && type != '5') || (type == '5' && size) || (type != '5' && slash) || !safe_path(f.path)) return false;
        at += 512;
        if (size > data.size() - at) return false;
        f.age = std::strtoll(text(136, 12).c_str(), nullptr, 8);
        f.data = data.substr(at, size);
        at += (size + 511) / 512 * 512;
        out.push_back(std::move(f));
    }
    return false;   // no end mark: cut short
}

// Replaces the file only once it is all written.
bool write_file(const fs::path& path, const std::string& data) {
    fs::path part = path;
    part += ".part";
    {
        std::ofstream out(part, std::ios::binary);
        out.write(data.data(), static_cast<std::streamsize>(data.size()));
        out.close();
        if (!out) return false;
    }
    std::error_code ec;
    fs::rename(part, path, ec);
    return !ec;
}

} // namespace

namespace lux_script {

namespace {

bool open_tar(const Value& v, Files& files, std::string& error) {
    if (!untar(v.as_str(), files)) { error = "not a save"; return false; }
    if (files.empty()) { error = "no files"; return false; }
    return true;
}

Value fn_checksum(NativeCtx&, std::vector<Value>& a, std::string& error) {
    Files files;
    return open_tar(a[0], files, error) ? Value::str(checksum(files)) : Value::null();
}

// {path: content}; a folder ends in '/'.
Value fn_unpack(NativeCtx&, std::vector<Value>& a, std::string& error) {
    Files files;
    if (!open_tar(a[0], files, error)) return Value::null();
    Value::Dict d;
    for (auto& f : files) d[f.path] = Value::str(std::move(f.data));
    return Value::dict(std::move(d));
}

// {path: seconds since the console wrote it}
Value fn_ages(NativeCtx&, std::vector<Value>& a, std::string& error) {
    Files files;
    if (!open_tar(a[0], files, error)) return Value::null();
    Value::Dict d;
    for (auto& f : files) d[f.path] = Value::integer(f.age);
    return Value::dict(std::move(d));
}

Value fn_bundle(NativeCtx&, std::vector<Value>& a, std::string& error) {
    Files files;
    for (const auto& [path, data] : a[0].as_dict()) {
        if (!safe_path(path) || !data.is_str()) { error = "bad file " + path; return Value::null(); }
        files.push_back({path, data.as_str()});
    }
    sort_files(files);
    std::string out;
    if (!tar(files, out)) { error = "a file name is too long"; return Value::null(); }
    return Value::str(std::move(out));
}

// Not async: a caller that holds a lock must not be suspended here.
Value fn_store(NativeCtx&, std::vector<Value>& a, std::string& error) {
    const fs::path path = plat::to_path(a[0].as_str());
    std::error_code ec;
    if (!write_file(path, a[1].as_str())) error = "cannot write " + a[0].as_str();
    else if (a.size() > 2) fs::last_write_time(path, fs::file_time_type::clock::now() - std::chrono::seconds(a[2].as_int()), ec);
    return Value::null();
}

// Seconds since the last write to any file of a folder; -1 if it has none.
Value fn_age(NativeCtx&, std::vector<Value>& a, std::string&) {
    long long age = -1;
    std::error_code ec, ignored;
    fs::recursive_directory_iterator it(plat::to_path(a[0].as_str()), ec), end;
    for (; !ec && it != end; it.increment(ec)) {
        if (!it->is_regular_file(ignored)) continue;
        const auto at = it->last_write_time(ignored);
        if (ignored) continue;
        const long long s = std::max<long long>(0, std::chrono::duration_cast<std::chrono::seconds>(fs::file_time_type::clock::now() - at).count());
        if (age < 0 || s < age) age = s;
    }
    return Value::integer(age);
}

// The .tar of a folder; "" if it has nothing (or is not there).
Value fn_pack(NativeCtx&, std::vector<Value>& a, std::string& error) {
    const fs::path root = plat::to_path(a[0].as_str());
    Files files;
    std::error_code ec;
    if (!fs::is_directory(root, ec)) return Value::str("");
    fs::recursive_directory_iterator it(root, ec), end;
    for (; !ec && it != end; it.increment(ec)) {
        std::string rel = plat::from_path(it->path().lexically_relative(root));
        std::replace(rel.begin(), rel.end(), '\\', '/');
        if (it->is_directory()) { files.push_back({rel + "/", {}}); continue; }
        if (!it->is_regular_file()) continue;
        std::ifstream in(it->path(), std::ios::binary);
        std::string data{std::istreambuf_iterator<char>(in), {}};
        if (!in || data.size() != it->file_size()) { error = "cannot read " + rel; return Value::null(); }
        files.push_back({rel, std::move(data)});
    }
    if (ec) { error = "cannot read " + a[0].as_str(); return Value::null(); }
    if (files.empty()) return Value::str("");
    sort_files(files);
    std::string out;
    if (!tar(files, out)) { error = "a file name is too long"; return Value::null(); }
    return Value::str(std::move(out));
}

// Makes the folder hold exactly the files of the .tar. They are written beside it first: whatever fails, the folder
// is the old one or the new one, never a mix.
Value fn_replace(NativeCtx&, std::vector<Value>& a, std::string& error) {
    Files files;
    if (!open_tar(a[1], files, error)) return Value::null();
    const fs::path dir = plat::to_path(a[0].as_str());
    fs::path fresh = dir, old = dir;
    fresh += ".prisma-new";
    old += ".prisma-old";
    std::error_code ec;
    fs::remove_all(fresh, ec);
    fs::create_directories(fresh, ec);
    bool ok = !ec;
    for (const auto& f : files) {
        if (!ok) break;
        const fs::path p = fresh / plat::to_path(f.path);
        fs::create_directories(p.parent_path(), ec);
        ok = !ec && (f.path.back() == '/' || write_file(p, f.data));
    }
    if (ok) {
        fs::remove_all(old, ec);
        fs::rename(dir, old, ec);
        ok = !ec;
        if (ok) {
            fs::rename(fresh, dir, ec);
            ok = !ec;
            if (!ok) fs::rename(old, dir, ec);
        }
    }
    if (ok) fs::remove_all(old, ec);
    else {
        fs::remove_all(fresh, ec);
        error = "cannot write " + a[0].as_str();
    }
    return Value::null();
}

} // namespace

LUX_MODULE(savetar, {
    {"checksum", "s>s", fn_checksum},
    {"store", "ss|i", fn_store},   // dated that many seconds ago
    {"age", "s>i", fn_age},
    {"pack", "s>s", fn_pack},
    {"replace", "ss", fn_replace},
    {"unpack", "s>d", fn_unpack},
    {"bundle", "d>s", fn_bundle},   // the opposite
    {"ages", "s>d", fn_ages},
})

} // namespace lux_script
