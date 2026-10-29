# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the OS's archive engine: libarchive and its codecs compiled to WebAssembly, with our own wrapper.

    python tools/libarchive-wasm/build.py            # → shell/vendor/libarchive/{libarchive.mjs,libarchive.wasm}

Why our own build and not a prebuilt package: the one on npm links OpenSSL 1.0.2 (end of life since 2019, and its
license does not mix with the AGPL), lacks zstd and lz4, and cannot write without a compression filter. Here every
source is pinned by version and SHA-256, every license is AGPL-compatible (THIRD_PARTY.md), and the wrapper
(nucleo_archive.c) streams each entry in bounded chunks so the caller can stop a bomb.

Needs Emscripten (EMSDK, default C:/emsdk or ~/emsdk), CMake and Ninja. Sources are downloaded once into
build/libarchive-wasm/ (git-ignored) and refused if their hash differs.
"""
import hashlib
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
WORK = ROOT / "build" / "libarchive-wasm"
PREFIX = WORK / "prefix"
OUT = ROOT / "shell" / "vendor" / "libarchive"

# name: (version, url, sha256) — each hash checked against the one the project publishes with the release
SOURCES = {
    "zlib": ("1.3.2", "https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.gz",
              "bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16"),
    "bzip2": ("1.0.8", "https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz", "ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269"),
    "xz": ("5.8.4", "https://github.com/tukaani-project/xz/releases/download/v5.8.4/xz-5.8.4.tar.gz",
              "0014c7886930454fe8bd4228665b51af55eeae560ea135c9c4cd33f55b2591d9"),
    "zstd": ("1.5.7", "https://github.com/facebook/zstd/releases/download/v1.5.7/zstd-1.5.7.tar.gz",
              "eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3"),
    "lz4": ("1.10.0", "https://github.com/lz4/lz4/releases/download/v1.10.0/lz4-1.10.0.tar.gz",
              "537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b"),
    "mbedtls": ("3.6.7", "https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-3.6.7/mbedtls-3.6.7.tar.bz2",
              "a7e8bcbec0e6f761b4af24f25677626b35f762f68eef79c08677a363212d11f6"),
    "libarchive": ("3.8.10", "https://github.com/libarchive/libarchive/releases/download/v3.8.10/libarchive-3.8.10.tar.xz",
              "56cad765459d5ee25a3b761f90c47d99379d28297fbfb72d908880d6b875fb96"),
}


def emsdk_env():
    sdk = pathlib.Path(os.environ.get("EMSDK") or ("C:/emsdk" if os.name == "nt" else os.path.expanduser("~/emsdk")))
    em = sdk / "upstream" / "emscripten"
    if not em.is_dir():
        sys.exit(f"Emscripten not found under {sdk} (set EMSDK)")
    env = dict(os.environ)
    env["EMSDK"] = str(sdk)
    env["EM_CONFIG"] = str(sdk / ".emscripten")
    extra = [str(em), str(sdk / "upstream" / "bin")]
    for sub in ("node", "python"):
        d = sdk / sub
        if d.is_dir():
            for v in sorted(d.iterdir()):
                b = v / "bin" if (v / "bin").is_dir() else v
                extra.append(str(b))
    env["PATH"] = os.pathsep.join(extra + [env.get("PATH", "")])
    return env, em


def fetch(name):
    version, url, sha = SOURCES[name]
    dl = WORK / "downloads" / url.rsplit("/", 1)[1]
    dl.parent.mkdir(parents=True, exist_ok=True)
    if not dl.exists():
        print(f"downloading {url}")
        with urllib.request.urlopen(url) as r, open(dl, "wb") as f:
            shutil.copyfileobj(r, f)
    got = hashlib.sha256(dl.read_bytes()).hexdigest()
    if sha and got != sha:
        dl.unlink()
        sys.exit(f"{name}: SHA-256 {got} is not the pinned {sha}")
    if not sha:
        print(f"{name} {version}: sha256 {got}  (pin it in SOURCES)")
    src = WORK / "src" / f"{name}-{version}"
    if not src.exists():
        with tarfile.open(dl) as t:
            t.extractall(WORK / "src", filter="data")
    return src


def run(cmd, env, cwd=None):
    print("+", " ".join(str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], env=env, cwd=cwd, check=True)


def cmake(name, src, env, em, *defs):
    b = WORK / "obj" / name
    emcmake = em / ("emcmake.py" if os.name == "nt" else "emcmake")
    pre = [sys.executable, emcmake] if os.name == "nt" else [emcmake]
    run(pre + ["cmake", "-G", "Ninja", "-S", src, "-B", b, "-DCMAKE_BUILD_TYPE=MinSizeRel",
               f"-DCMAKE_INSTALL_PREFIX={PREFIX}", f"-DCMAKE_PREFIX_PATH={PREFIX}", f"-DCMAKE_FIND_ROOT_PATH={PREFIX}",   # the Emscripten toolchain searches only its sysroot otherwise
               "-DBUILD_SHARED_LIBS=OFF",
               "-DCMAKE_POLICY_VERSION_MINIMUM=3.5", *defs], env)
    run(["cmake", "--build", b], env)
    run(["cmake", "--install", b], env)


def emcc(env, em):
    return [sys.executable, em / "emcc.py"] if os.name == "nt" else [em / "emcc"]


def build_bzip2(env, em):
    src = fetch("bzip2")
    obj = WORK / "obj" / "bzip2"
    obj.mkdir(parents=True, exist_ok=True)
    files = ["blocksort", "huffman", "crctable", "randtable", "compress", "decompress", "bzlib"]
    for f in files:
        run(emcc(env, em) + ["-Os", "-c", src / f"{f}.c", "-o", obj / f"{f}.o"], env)
    (PREFIX / "lib").mkdir(parents=True, exist_ok=True)
    (PREFIX / "include").mkdir(parents=True, exist_ok=True)
    ar = em / ("emar.py" if os.name == "nt" else "emar")
    run(([sys.executable, ar] if os.name == "nt" else [ar]) + ["rcs", PREFIX / "lib" / "libbz2.a"] + [obj / f"{f}.o" for f in files], env)
    shutil.copy(src / "bzlib.h", PREFIX / "include" / "bzlib.h")


def main():
    env, em = emsdk_env()
    PREFIX.mkdir(parents=True, exist_ok=True)
    steps = sys.argv[1:] or ["zlib", "bzip2", "xz", "zstd", "lz4", "mbedtls", "libarchive", "link"]
    for s in steps:
        if s == "zlib":
            cmake("zlib", fetch("zlib"), env, em, "-DZLIB_BUILD_SHARED=OFF", "-DZLIB_BUILD_TESTING=OFF", "-DZLIB_BUILD_MINIZIP=OFF")
        elif s == "bzip2":
            build_bzip2(env, em)
        elif s == "xz":
            cmake("xz", fetch("xz"), env, em, "-DXZ_THREADS=no", "-DXZ_NLS=OFF", "-DXZ_TOOL_XZ=OFF", "-DXZ_TOOL_XZDEC=OFF",
                  "-DXZ_TOOL_LZMADEC=OFF", "-DXZ_TOOL_LZMAINFO=OFF", "-DXZ_TOOL_SCRIPTS=OFF", "-DXZ_DOC=OFF",
                  "-DBUILD_TESTING=OFF", "-DXZ_ASM_I386=OFF", "-DXZ_SANDBOX=no", "-DXZ_CLMUL_CRC=OFF", "-DXZ_ARM64_CRC32=OFF",
                  "-DXZ_LOONGARCH_CRC32=OFF")
        elif s == "zstd":
            cmake("zstd", fetch("zstd") / "build" / "cmake", env, em, "-DZSTD_BUILD_PROGRAMS=OFF", "-DZSTD_BUILD_SHARED=OFF",
                  "-DZSTD_BUILD_TESTS=OFF", "-DZSTD_MULTITHREAD_SUPPORT=OFF", "-DZSTD_LEGACY_SUPPORT=OFF")
        elif s == "lz4":
            cmake("lz4", fetch("lz4") / "build" / "cmake", env, em, "-DLZ4_BUILD_CLI=OFF", "-DLZ4_BUILD_LEGACY_LZ4C=OFF",
                  "-DBUILD_STATIC_LIBS=ON")
        elif s == "mbedtls":
            cmake("mbedtls", fetch("mbedtls"), env, em, "-DENABLE_PROGRAMS=OFF", "-DENABLE_TESTING=OFF",
                  "-DUSE_SHARED_MBEDTLS_LIBRARY=OFF", "-DUSE_STATIC_MBEDTLS_LIBRARY=ON", "-DMBEDTLS_FATAL_WARNINGS=OFF")
        elif s == "libarchive":
            cmake("libarchive", fetch("libarchive"), env, em,
                  "-DENABLE_MBEDTLS=ON", "-DENABLE_OPENSSL=OFF", "-DENABLE_NETTLE=OFF", "-DENABLE_CNG=OFF",
                  "-DENABLE_LIBB2=OFF", "-DENABLE_LZO=OFF", "-DENABLE_LIBXML2=OFF", "-DENABLE_EXPAT=OFF",
                  "-DENABLE_PCREPOSIX=OFF", "-DENABLE_PCRE2POSIX=OFF", "-DENABLE_LIBGCC=OFF", "-DENABLE_ICONV=OFF",
                  "-DENABLE_ACL=OFF", "-DENABLE_XATTR=OFF", "-DENABLE_TAR=OFF", "-DENABLE_CPIO=OFF", "-DENABLE_CAT=OFF",
                  "-DENABLE_UNZIP=OFF", "-DENABLE_TEST=OFF", "-DENABLE_INSTALL=ON", "-DENABLE_WERROR=OFF",
                  "-DENABLE_ZLIB=ON", "-DENABLE_BZip2=ON", "-DENABLE_LZMA=ON", "-DENABLE_ZSTD=ON", "-DENABLE_LZ4=ON",
                  "-DPOSIX_REGEX_LIB=libc",
                  f"-DZLIB_ROOT={PREFIX}", f"-DBZIP2_INCLUDE_DIR={PREFIX / 'include'}",
                  f"-DBZIP2_LIBRARIES={PREFIX / 'lib' / 'libbz2.a'}")
        elif s == "link":
            link(env, em)
        else:
            sys.exit(f"unknown step {s}")


def link(env, em):
    OUT.mkdir(parents=True, exist_ok=True)
    lib = PREFIX / "lib"
    libs = ["libarchive.a", "liblzma.a", "libzstd.a", "liblz4.a", "libbz2.a", "libz.a",
            "libmbedcrypto.a"]
    exports = [line.strip() for line in (HERE / "exports.txt").read_text().splitlines() if line.strip() and not line.startswith("#")]
    run(emcc(env, em) + [HERE / "nucleo_archive.c", f"-I{PREFIX / 'include'}", *[lib / x for x in libs],
                         "-o", OUT / "libarchive.mjs", "-Oz", "-flto",
                         "-sMODULARIZE=1", "-sEXPORT_ES6=1", "-sEXPORT_NAME=createLibarchive",
                         "-sENVIRONMENT=web,worker,node", "-sALLOW_MEMORY_GROWTH=1", "-sMAXIMUM_MEMORY=2GB",
                         "-sINITIAL_MEMORY=16MB", "-sSTACK_SIZE=1MB", "-sFILESYSTEM=1", "-sINCOMING_MODULE_JS_API=['locateFile','wasmBinary']",
                         "-sEXPORTED_RUNTIME_METHODS=['UTF8ToString','stringToUTF8','lengthBytesUTF8','HEAPU8']",
                         "-sEXPORTED_FUNCTIONS=" + ",".join(["_malloc", "_free"] + ["_" + e for e in exports])], env)
    # every license that travels with the binary, next to it
    lic = OUT / "licenses"
    lic.mkdir(exist_ok=True)
    for name, rel in (("libarchive", "COPYING"), ("zlib", "LICENSE"), ("bzip2", "LICENSE"), ("xz", "COPYING.0BSD"),
                      ("zstd", "LICENSE"), ("lz4", "lib/LICENSE"), ("mbedtls", "LICENSE")):
        version = SOURCES[name][0]
        shutil.copy(WORK / "src" / f"{name}-{version}" / rel, lic / f"{name}-{version}.txt")
    shutil.copy(em / "LICENSE", lic / "emscripten-runtime.txt")
    print("built", *(f"{p.name} {p.stat().st_size}" for p in sorted(OUT.iterdir()) if p.is_file()))


if __name__ == "__main__":
    main()
