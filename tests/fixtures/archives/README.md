# Archive fixtures

Real archives made by other programs, for `tests/nucleo-pack.test.mjs`. The `test_read_format_*` files come
unchanged (decoded from their `.uu` form) from libarchive's own test suite, release v3.8.10
(`libarchive/test/`), BSD-2-Clause, Copyright (c) Tim Kientzle and the libarchive contributors. They are data, not
code, and are not shipped in any build.

| File | Made with | Holds |
|---|---|---|
| `test_read_format_rar.rar` | RAR 2.9 (RAR4) | `test.txt`, `testdir/test.txt` and folders |
| `test_read_format_rar5_compressed.rar` | RAR 5 | `test.bin` (1200 bytes, compressed) |
| `test_read_format_rar5_stored.rar` | RAR 5 | `helloworld.txt` (stored) |
| `test_read_format_rar_encryption_data.rar` | RAR4, password | two encrypted entries |
| `test_read_format_7zip_lzma1.7z`, `_lzma2.7z`, `_bzip2.7z` | 7-Zip | `file1` (2844 bytes), three codecs, same content |
