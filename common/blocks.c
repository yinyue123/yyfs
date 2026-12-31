#include "blocks.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "rd.h"

int yy_utf8_ok(const char *s)
{
    for (const unsigned char *p = (const unsigned char *)s; *p;) {
        int n = *p < 0x80 ? 0 : *p >= 0xC2 && *p < 0xE0 ? 1 : (*p & 0xF0) == 0xE0 ? 2 : *p >= 0xF0 && *p < 0xF5 ? 3 : -1;
        if (n < 0 || (*p == 0xE0 && p[1] < 0xA0) || (*p == 0xED && p[1] > 0x9F) || (*p == 0xF0 && p[1] < 0x90) || (*p == 0xF4 && p[1] > 0x8F))
            return 0;
        for (p++; n; n--, p++)
            if ((*p & 0xC0) != 0x80)
                return 0;
    }
    return 1;
}

int yy_path_ok(const char *p)
{
    if (!p || p[0] != '/' || strlen(p) > 3000 || !yy_utf8_ok(p))
        return 0;
    while (*p) {
        p++;
        const char *e = p + strcspn(p, "/");
        size_t n = (size_t)(e - p);
        if (!n || n > 255 || (n == 1 && p[0] == '.') || (n == 2 && !memcmp(p, "..", 2)) || (n == 5 && !memcmp(p, ".yyfs", 5)))
            return 0;
        p = e;
    }
    return 1;
}

/* ---------------- cutting ---------------- */

static uint64_t gear[256];

static void __attribute__((constructor)) init_gear(void)
{
    uint64_t x = 0x7979667331ull; /* fixed for ever: all computers have to cut at the same places */
    for (int i = 0; i < 256; i++) {
        uint64_t z = (x += 0x9E3779B97F4A7C15ull);
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
        gear[i] = z ^ (z >> 31);
    }
}

typedef struct { uint32_t min, max; int bits; } cut_t;

static cut_t cut_for(int64_t size) /* about 64 KB; 1 MB for huge files, to keep their lists short */
{
    return size < (8ll << 30) ? (cut_t){ 16384, 262144, 16 } : (cut_t){ 262144, YY_BLOCK_MAX, 20 };
}

static size_t cut(const uint8_t *p, size_t n, cut_t c)
{
    if (n <= c.min)
        return n;
    if (n > c.max)
        n = c.max;
    uint64_t h = 0, mask = ~0ull << (64 - c.bits);
    for (size_t i = c.min - 64; i < n; i++) {
        h = (h << 1) + gear[p[i]];
        if (i >= c.min && !(h & mask))
            return i + 1;
    }
    return n;
}

uint8_t *yy_blocks_of(int fd, int64_t size, size_t *count, const volatile int *stop)
{
    cut_t c = cut_for(size);
    size_t cap = (size_t)(size / (c.min * 3)) + 16, n = 0, have = 0, at = 0, bufsz = YY_BLOCK_MAX * 2;
    uint8_t *recs = malloc(cap * YY_REC), *buf = malloc(bufsz);
    int64_t off = 0;
    int e = recs && buf ? 0 : ENOMEM;
    while (!e && (off < size || at < have)) {
        if (have - at < c.max && off < size) {
            memmove(buf, buf + at, have - at);
            have -= at;
            at = 0;
            while (have < bufsz && off < size) {
                ssize_t r = pread(fd, buf + have, (size_t)RD_MIN((int64_t)(bufsz - have), size - off), off);
                if (r < 0 && errno == EINTR)
                    continue;
                if (r <= 0) {
                    e = r < 0 ? errno : EAGAIN;
                    break;
                }
                have += (size_t)r;
                off += r;
            }
            if (e)
                break;
        }
        if (stop && *stop) {
            e = EINTR;
            break;
        }
        size_t l = cut(buf + at, have - at, c);
        if (n == cap) {
            uint8_t *m = realloc(recs, (cap *= 2) * YY_REC);
            if (!m) {
                e = ENOMEM;
                break;
            }
            recs = m;
        }
        rd_put_be32(recs + n * YY_REC, (uint32_t)l);
        rd_sha256(buf + at, l, recs + n * YY_REC + 4);
        n++;
        at += l;
    }
    uint8_t more;
    if (!e && pread(fd, &more, 1, size) > 0)
        e = EAGAIN;
    free(buf);
    if (e) {
        free(recs);
        errno = e;
        return NULL;
    }
    *count = n;
    return recs;
}

int yy_blocks_ok(const uint8_t *recs, size_t n, int64_t size)
{
    int64_t sum = 0;
    for (size_t i = 0; i < n; i++) {
        uint32_t l = rd_get_be32(recs + i * YY_REC);
        if (!l || l > YY_BLOCK_MAX)
            return 0;
        sum += l;
    }
    return sum == size;
}

/* ---------------- finding ---------------- */

struct yy_find {
    const uint8_t *recs;
    int64_t *at;
    uint32_t *slot; /* record + 1 */
    size_t mask;
};

yy_find_t *yy_find_new(const uint8_t *recs, size_t n)
{
    yy_find_t *f = calloc(1, sizeof *f);
    size_t cap = 16;
    while (cap < n * 2)
        cap *= 2;
    f->recs = recs;
    f->mask = cap - 1;
    f->slot = calloc(cap, sizeof *f->slot);
    f->at = malloc((n + 1) * sizeof *f->at);
    int64_t at = 0;
    for (size_t i = 0; i < n; i++) {
        const uint8_t *r = recs + i * YY_REC;
        size_t h = rd_get_be32(r + 4) & f->mask;
        while (f->slot[h] && memcmp(recs + (size_t)(f->slot[h] - 1) * YY_REC, r, YY_REC))
            h = (h + 1) & f->mask;
        f->slot[h] = (uint32_t)i + 1;
        f->at[i] = at;
        at += rd_get_be32(r);
    }
    return f;
}

int64_t yy_find(const yy_find_t *f, const uint8_t rec[YY_REC])
{
    for (size_t h = rd_get_be32(rec + 4) & f->mask; f->slot[h]; h = (h + 1) & f->mask)
        if (!memcmp(f->recs + (size_t)(f->slot[h] - 1) * YY_REC, rec, YY_REC))
            return f->at[f->slot[h] - 1];
    return -1;
}

void yy_find_free(yy_find_t *f)
{
    if (!f)
        return;
    free(f->slot);
    free(f->at);
    free(f);
}
