/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* nucleo_archive.c — the small C face of libarchive that shell/nucleo-pack-engine.js drives.
 *
 * Reading streams one entry at a time, in chunks the caller sizes (na_read), so JavaScript can stop an entry that
 * grows past its limit and never holds more than one entry. Writing appends to a buffer that grows as needed
 * (no guess of the final size), and "none" means no compression filter, which libarchive's by-name table lacks.
 * Every function is plain C types: numbers, pointers into the WebAssembly memory, and NUL-terminated UTF-8. */
#include <archive.h>
#include <archive_entry.h>
#include <locale.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  struct archive *a;
  struct archive_entry *e;
  int status;
} na_reader;

/* Names are UTF-8 everywhere in the OS: without this, libarchive in the "C" locale drops every non-ASCII name. */
static void utf8(void) {
  static int done;
  if (!done) { setlocale(LC_ALL, "C.UTF-8"); done = 1; }
}

/* raw = 0: the archive formats (never mtree, which reads any text as a list of files, nor raw);
 * raw = 1: a single compressed stream (.gz, .xz, .zst...), read as one entry. */
na_reader *na_open(const void *buf, double len, const char *pass, int raw) {
  na_reader *r = calloc(1, sizeof *r);
  if (!r) return NULL;
  utf8();
  r->a = archive_read_new();
  archive_read_support_filter_all(r->a);
  if (raw) archive_read_support_format_raw(r->a);
  else {
    archive_read_support_format_7zip(r->a);
    archive_read_support_format_ar(r->a);
    archive_read_support_format_cab(r->a);
    archive_read_support_format_cpio(r->a);
    archive_read_support_format_iso9660(r->a);
    archive_read_support_format_lha(r->a);
    archive_read_support_format_rar(r->a);
    archive_read_support_format_rar5(r->a);
    archive_read_support_format_tar(r->a);
    archive_read_support_format_warc(r->a);
    archive_read_support_format_xar(r->a);
    archive_read_support_format_zip(r->a);
    archive_read_support_format_empty(r->a);
  }
  if (pass && *pass) archive_read_add_passphrase(r->a, pass);
  r->status = archive_read_open_memory(r->a, buf, (size_t)len);
  return r;
}
int na_open_status(na_reader *r) { return r->status; }

/* 1: an entry is ready; 0: the end; -1: the archive cannot be read further (na_error says why). */
int na_next(na_reader *r) {
  int s = archive_read_next_header(r->a, &r->e);
  if (s == ARCHIVE_RETRY) s = archive_read_next_header(r->a, &r->e);
  if (s == ARCHIVE_EOF) return 0;
  if (s == ARCHIVE_OK || s == ARCHIVE_WARN) return 1;
  r->e = NULL;
  return -1;
}
const char *na_path(na_reader *r) {
  const char *p = archive_entry_pathname_utf8(r->e);
  return p ? p : archive_entry_pathname(r->e);
}
double na_size(na_reader *r) { return archive_entry_size_is_set(r->e) ? (double)archive_entry_size(r->e) : -1; }
int na_type(na_reader *r) { return (int)archive_entry_filetype(r->e); }
double na_mtime(na_reader *r) { return archive_entry_mtime_is_set(r->e) ? (double)archive_entry_mtime(r->e) : 0; }
int na_encrypted(na_reader *r) { return archive_entry_is_encrypted(r->e); }
/* bytes copied into out (at most cap), 0 at the end of the entry, < 0 on an error */
int na_read(na_reader *r, void *out, int cap) { return (int)archive_read_data(r->a, out, (size_t)cap); }
int na_skip(na_reader *r) { return archive_read_data_skip(r->a); }
int na_has_encrypted(na_reader *r) { return archive_read_has_encrypted_entries(r->a); }
const char *na_error(na_reader *r) { const char *s = archive_error_string(r->a); return s ? s : ""; }
int na_errno(na_reader *r) { return archive_errno(r->a); }
const char *na_format(na_reader *r) { const char *s = archive_format_name(r->a); return s ? s : ""; }
const char *na_filter(na_reader *r) { const char *s = archive_filter_name(r->a, 0); return s ? s : ""; }
void na_close(na_reader *r) {
  if (!r) return;
  archive_read_free(r->a);
  free(r);
}

typedef struct {
  struct archive *a;
  unsigned char *buf;
  size_t len, cap;
  int status;
} na_writer;

static la_ssize_t grow(struct archive *a, void *ud, const void *data, size_t n) {
  na_writer *w = ud;
  if (w->len + n > w->cap) {
    size_t c = w->cap ? w->cap : 65536;
    while (c < w->len + n) {
      if (c > ((size_t)1 << 30)) { archive_set_error(a, 12, "archive larger than 2 GB"); return -1; }
      c *= 2;
    }
    unsigned char *b = realloc(w->buf, c);
    if (!b) { archive_set_error(a, 12, "out of memory"); return -1; }
    w->buf = b;
    w->cap = c;
  }
  memcpy(w->buf + w->len, data, n);
  w->len += n;
  return (la_ssize_t)n;
}

/* format: libarchive's name ("7zip", "zip", "pax", "ustar"...); filter: "none" or a name ("gzip", "xz", "zstd"...);
 * options: libarchive's option string ("7zip:compression=lzma2", "zip:encryption=aes256"), or empty. */
na_writer *nw_open(const char *format, const char *filter, const char *pass, const char *options) {
  na_writer *w = calloc(1, sizeof *w);
  if (!w) return NULL;
  utf8();
  w->a = archive_write_new();
  w->status = archive_write_set_format_by_name(w->a, format);
  if (w->status == ARCHIVE_OK && filter && *filter && strcmp(filter, "none"))
    w->status = archive_write_add_filter_by_name(w->a, filter);
  if (w->status == ARCHIVE_OK && pass && *pass) w->status = archive_write_set_passphrase(w->a, pass);
  if (w->status == ARCHIVE_OK && options && *options) w->status = archive_write_set_options(w->a, options);
  if (w->status == ARCHIVE_OK) archive_write_set_bytes_in_last_block(w->a, 1);
  if (w->status == ARCHIVE_OK) w->status = archive_write_open2(w->a, w, NULL, grow, NULL, NULL);
  return w;
}
int nw_status(na_writer *w) { return w->status; }

/* one file (or a folder: isdir = 1, no data) */
int nw_add(na_writer *w, const char *path, const void *data, double len, double mtime, int isdir) {
  struct archive_entry *e = archive_entry_new();
  archive_entry_set_pathname_utf8(e, path);
  archive_entry_set_filetype(e, isdir ? AE_IFDIR : AE_IFREG);
  archive_entry_set_perm(e, isdir ? 0755 : 0644);
  archive_entry_set_size(e, isdir ? 0 : (la_int64_t)len);
  if (mtime > 0) archive_entry_set_mtime(e, (time_t)mtime, 0);
  int s = archive_write_header(w->a, e);
  if (s >= ARCHIVE_WARN && !isdir && len > 0) {
    const unsigned char *p = data;
    size_t left = (size_t)len;
    while (left) {
      la_ssize_t n = archive_write_data(w->a, p, left > 1048576 ? 1048576 : left);
      if (n <= 0) { s = ARCHIVE_FATAL; break; }
      p += n;
      left -= (size_t)n;
    }
  }
  archive_entry_free(e);
  return s >= ARCHIVE_WARN ? 0 : -1;
}
int nw_close(na_writer *w) { return archive_write_close(w->a) == ARCHIVE_OK ? 0 : -1; }
unsigned char *nw_data(na_writer *w) { return w->buf; }
double nw_len(na_writer *w) { return (double)w->len; }
const char *nw_error(na_writer *w) { const char *s = archive_error_string(w->a); return s ? s : ""; }
void nw_free(na_writer *w) {
  if (!w) return;
  archive_write_free(w->a);
  free(w->buf);
  free(w);
}
const char *na_version(void) { return archive_version_details(); }
