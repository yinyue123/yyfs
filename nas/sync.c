/* Uploads that send only what the NAS does not have yet.
 *
 *   fs.blocks {path}  -> ack {bytes, size, mtime}, then the file's list of blocks as contents (blocks.h).
 *                        The client compares, and reads with fs.read what it lacks.
 *                        check: from the disk, not from the list kept since the upload.
 *   fs.put {path, bytes, blocks, mtime, base, exec} -> ack; the client sends the list of blocks;
 *                        we answer on "files" with one bit for each block, 1 = needed; the client sends
 *                        those, one after another -> fs.saved {id, node}, as after fs.write
 *
 * Every block is checked against its hash. What has arrived stays in .yyfs/tmp under a name made from
 * the list, so the same upload goes on there after a lost connection. */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "blocks.h"
#include "jobs.h"
#include "msg.h"
#include "rd.h"
#include "session.h"

#define PIECE 16384
#define KEEP_LIST (1024 * 1024) /* smaller files are quicker to read than to look up */
#define MAX_PUTS 16

/* ---------------- lists of blocks, kept in .yyfs/index ---------------- */

typedef struct {
    char magic[8];
    int64_t size, sec, nsec, n;
} head_t;

uint8_t *sync_blocks(space_t *s, const char *path, int fd, const struct stat *st, size_t *n)
{
    head_t want = { "yyblk1", st->st_size, st->st_mtim.tv_sec, st->st_mtim.tv_nsec, 0 }, h;
    uint8_t sum[20], end[32], real[32], *recs = NULL;
    char name[60], tmp[60];
    int d = st->st_size >= KEEP_LIST ? space_meta(s, path, "index") : -1;
    rd_sha1(path, strlen(path), sum);
    rd_hex(sum, 20, name);
    int f = d < 0 ? -1 : openat(d, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (f >= 0 && read(f, &h, sizeof h) == (ssize_t)sizeof h && h.n > 0 && h.n * YY_REC <= YY_LIST_MAX) {
        want.n = h.n;
        size_t bytes = (size_t)h.n * YY_REC;
        recs = malloc(bytes);
        if (memcmp(&h, &want, sizeof h) || pread(f, recs, bytes, sizeof h) != (ssize_t)bytes || pread(f, end, 32, (off_t)(sizeof h + bytes)) != 32 ||
            (rd_sha256(recs, bytes, real), memcmp(end, real, 32)) || !yy_blocks_ok(recs, (size_t)h.n, st->st_size)) {
            free(recs); /* of another version, or damaged: made again */
            recs = NULL;
        }
    }
    if (f >= 0)
        close(f);
    if (recs) {
        *n = (size_t)h.n;
    } else if ((recs = yy_blocks_of(fd, st->st_size, n, NULL)) && d >= 0) {
        struct stat now;
        want.n = (int64_t)*n;
        rd_sha256(recs, *n * YY_REC, end);
        snprintf(tmp, sizeof tmp, "%s.new", name);
        f = openat(d, tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600);
        if (f >= 0) {
            size_t bytes = *n * YY_REC;
            int ok = write(f, &want, sizeof want) == (ssize_t)sizeof want && write(f, recs, bytes) == (ssize_t)bytes && write(f, end, 32) == 32 &&
                     fstat(fd, &now) == 0 && now.st_mtim.tv_sec == st->st_mtim.tv_sec && now.st_mtim.tv_nsec == st->st_mtim.tv_nsec;
            close(f);
            if (!ok || renameat(d, tmp, d, name) < 0)
                unlinkat(d, tmp, 0);
        }
    }
    int e = errno;
    if (d >= 0)
        close(d);
    errno = e;
    return recs;
}

/* ---------------- uploads ---------------- */

enum { LIST, COMPARE, BLOCKS, FINISH };

typedef struct put {
    session_t *s;           /* NULL: the client is gone; the running job is the last to hold it */
    space_t *space;
    long id;
    char path[3100], tmp[60], err[200];
    double bytes, mtime, base;
    int exec, state, fd;
    int drop;               /* nobody will come back for what is here */
    uint8_t *recs, *need;   /* need: a bit for each block */
    size_t n, got;          /* blocks; bytes of the list */
    size_t sent, bits;      /* of need, to the client */
    uint8_t *block;         /* the one arriving */
    size_t at, have;        /* its number, how much is here */
    int64_t off;            /* its place */
    cJSON *node;
    struct put *next;
} put_t;

static void put_free(put_t *p)
{
    if (p->fd >= 0)
        close(p->fd); /* the file stays, to go on later; old ones are cleaned up */
    if (p->drop && p->tmp[0]) {
        int t = space_meta(p->space, p->path, "tmp");
        if (t >= 0) {
            unlinkat(t, p->tmp, 0);
            close(t);
        }
    }
    cJSON_Delete(p->node);
    free(p->recs);
    free(p->need);
    free(p->block);
    free(p);
}

static void put_unlink(put_t *p)
{
    for (put_t **pp = &p->s->puts; *pp; pp = &(*pp)->next)
        if (*pp == p) {
            *pp = p->next;
            break;
        }
    p->s = NULL;
}

static void put_stop(put_t *p)
{
    int busy = p->state == COMPARE || p->state == FINISH;
    put_unlink(p);
    if (!busy)
        put_free(p);
}

static void put_fail(put_t *p, const char *msg)
{
    cJSON *m = msg_new("fs.failed", 0, NULL);
    cJSON_AddNumberToObject(msg_d(m), "id", (double)p->id);
    cJSON_AddStringToObject(msg_d(m), "msg", msg);
    session_ctrl(p->s, m);
    put_stop(p);
}

/* What an interrupted upload left, once nobody has come back for it in a week. */
static void clean(int t)
{
    DIR *d = fdopendir(dup(t));
    time_t old = time(NULL) - 7 * 86400;
    struct stat st;
    for (struct dirent *e; d && (e = readdir(d));)
        if (!strncmp(e->d_name, "p-", 2) && fstatat(t, e->d_name, &st, AT_SYMLINK_NOFOLLOW) == 0 && st.st_ctim.tv_sec < old)
            unlinkat(t, e->d_name, 0);
    if (d)
        closedir(d);
}

static int block_is(int fd, int64_t off, const uint8_t *rec, uint8_t *buf)
{
    uint32_t l = rd_get_be32(rec);
    uint8_t h[32];
    if (pread(fd, buf, l, off) != (ssize_t)l)
        return 0;
    rd_sha256(buf, l, h);
    return !memcmp(h, rec + 4, 32);
}

static int write_all(int fd, const uint8_t *p, size_t n, int64_t off)
{
    while (n) {
        ssize_t w = pwrite(fd, p, n, off);
        if (w < 0 && errno == EINTR)
            continue;
        if (w <= 0) {
            if (!w)
                errno = ENOSPC;
            return -1;
        }
        p += w;
        n -= (size_t)w;
        off += w;
    }
    return 0;
}

/* Collects what is here already: from the upload that was interrupted, and from the version it replaces. */
static void compare(void *arg)
{
    put_t *p = arg;
    struct stat st, old;
    uint8_t h[32], *buf = malloc(YY_BLOCK_MAX), *was = NULL;
    char hex[41];
    size_t wn = 0;
    int t = space_meta(p->space, p->path, "tmp"), cur = -1;
    yy_find_t *find = NULL;
    if (t < 0)
        goto bad;
    clean(t);
    rd_sha256(p->recs, p->n * YY_REC, h);
    rd_hex(h, 20, hex);
    snprintf(p->tmp, sizeof p->tmp, "p-%s", hex);
    for (int i = 0; i < 2; i++) {
        p->fd = openat(t, p->tmp, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0644);
        if (p->fd >= 0 && flock(p->fd, LOCK_EX | LOCK_NB) == 0 && fstat(p->fd, &st) == 0 && st.st_nlink == 1)
            break;
        if (p->fd >= 0)
            close(p->fd); /* somebody sends the same right now */
        p->fd = -1;
        uint8_t r[4];
        rd_random(r, 4);
        snprintf(p->tmp, sizeof p->tmp, "p-%s-%08x", hex, rd_get_be32(r));
    }
    if (p->fd < 0)
        goto bad;
    int again = st.st_size > 0;
    if (ftruncate(p->fd, (off_t)p->bytes) < 0 || (fallocate(p->fd, 0, 0, (off_t)p->bytes) < 0 && errno == ENOSPC))
        goto bad;
    cur = space_open(p->space, p->path, O_RDONLY | O_NONBLOCK, 0);
    if (cur >= 0 && fstat(cur, &old) == 0 && S_ISREG(old.st_mode) && old.st_size > 0 && (was = sync_blocks(p->space, p->path, cur, &old, &wn)))
        find = yy_find_new(was, wn);
    int64_t off = 0;
    for (size_t i = 0; i < p->n; i++) {
        const uint8_t *rec = p->recs + i * YY_REC;
        uint32_t l = rd_get_be32(rec);
        int ok = again && block_is(p->fd, off, rec, buf);
        if (!ok && find) {
            int64_t at = yy_find(find, rec);
            if (at >= 0 && block_is(cur, at, rec, buf)) {
                if (write_all(p->fd, buf, l, off) < 0)
                    goto bad;
                ok = 1;
            }
        }
        if (!ok)
            p->need[i / 8] |= (uint8_t)(1 << (i % 8));
        off += l;
    }
    goto out;
bad:
    snprintf(p->err, sizeof p->err, "%s", files_why(errno));
out:
    yy_find_free(find);
    free(was);
    free(buf);
    if (cur >= 0)
        close(cur);
    if (t >= 0)
        close(t);
}

static void finish(void *arg)
{
    put_t *p = arg;
    if (files_place(p->space, p->fd, p->tmp, p->path, sizeof p->path, p->bytes, p->mtime, p->base, p->exec, p->err, sizeof p->err) == 0)
        p->node = space_node(p->space, p->path);
}

static void finished(void *arg)
{
    put_t *p = arg;
    if (p->s && p->err[0]) {
        p->state = LIST; /* no job any more */
        put_fail(p, p->err);
        return;
    }
    if (p->s) {
        cJSON *m = msg_new("fs.saved", 0, NULL);
        cJSON_AddNumberToObject(msg_d(m), "id", (double)p->id);
        cJSON_AddItemToObject(msg_d(m), "node", p->node ? p->node : cJSON_CreateNull());
        p->node = NULL;
        session_ctrl(p->s, m);
        put_unlink(p);
    }
    put_free(p);
}

/* On to the next block that is needed; after the last one the file is complete. */
static void next_block(put_t *p)
{
    while (p->at < p->n && !(p->need[p->at / 8] >> (p->at % 8) & 1))
        p->off += rd_get_be32(p->recs + p->at++ * YY_REC);
    p->have = 0;
    if (p->at == p->n) {
        p->state = FINISH;
        job_run(Q_OPS, finish, finished, p);
    }
}

static void compared(void *arg)
{
    put_t *p = arg;
    p->state = BLOCKS;
    if (!p->s) {
        put_free(p);
    } else if (p->err[0]) {
        put_fail(p, p->err);
    } else {
        session_t *s = p->s;
        p->bits = (p->n + 7) / 8;
        p->block = malloc(YY_BLOCK_MAX);
        session_pump(s); /* next_block when the bits are sent */
    }
}

int sync_pump(session_t *s)
{
    uint8_t msg[PIECE];
    for (put_t *p = s->puts; p; p = p->next) {
        if (p->sent == p->bits)
            continue;
        size_t n = RD_MIN(p->bits - p->sent, sizeof msg - 4);
        rd_put_be32(msg, (uint32_t)p->id);
        memcpy(msg + 4, p->need + p->sent, n);
        if (peer_send(s->peer, "files", 1, msg, n + 4) < 0)
            return 0;
        p->sent += n;
        if (p->sent == p->bits)
            next_block(p);
        return 1;
    }
    return 0;
}

void sync_put(session_t *s, long id, cJSON *d)
{
    const char *path = msg_str(d, "path", NULL);
    double bytes = msg_num(d, "bytes", -1), n = msg_num(d, "blocks", -1);
    int count = 0;
    for (put_t *p = s->puts; p; p = p->next)
        count += p->id == id ? MAX_PUTS : 1;
    if (!space_path_ok(path) || !path[1] || !(bytes > 0 && bytes < 1e15) || bytes != (double)(int64_t)bytes || !(n >= 1 && n * YY_REC <= YY_LIST_MAX) || n != (double)(int64_t)n || count >= MAX_PUTS) {
        session_error(s, id, "bad_request", count >= MAX_PUTS ? "Too many uploads at once." : "This upload makes no sense.");
        return;
    }
    put_t *p = calloc(1, sizeof *p);
    p->s = s;
    p->space = s->space;
    p->id = id;
    p->fd = -1;
    p->bytes = bytes;
    p->n = (size_t)n;
    p->mtime = msg_num(d, "mtime", 0);
    if (!(p->mtime > 0 && p->mtime < 1e14))
        p->mtime = 0;
    p->base = msg_num(d, "base", -1);
    p->exec = msg_bool(d, "exec", -1);
    snprintf(p->path, sizeof p->path, "%s", path);
    p->recs = malloc(p->n * YY_REC);
    p->need = calloc(1, p->n / 8 + 1);
    p->next = s->puts;
    s->puts = p;
    session_ctrl(s, msg_ack(id, NULL));
}

int sync_data(session_t *s, long id, const uint8_t *d, size_t n)
{
    put_t *p = s->puts;
    while (p && p->id != id)
        p = p->next;
    if (!p)
        return 0;
    if (p->state == LIST) {
        if (n > p->n * YY_REC - p->got) {
            put_fail(p, "More was sent than announced.");
            return 1;
        }
        memcpy(p->recs + p->got, d, n);
        p->got += n;
        if (p->got == p->n * YY_REC) {
            if (!yy_blocks_ok(p->recs, p->n, (int64_t)p->bytes)) {
                put_fail(p, "The list of blocks is wrong.");
                return 1;
            }
            p->state = COMPARE;
            job_run(Q_SLOW, compare, compared, p);
        }
        return 1;
    }
    while (n && p->state == BLOCKS && p->sent == p->bits) {
        const uint8_t *rec = p->recs + p->at * YY_REC;
        size_t l = rd_get_be32(rec), k = RD_MIN(n, l - p->have);
        memcpy(p->block + p->have, d, k);
        p->have += k;
        d += k;
        n -= k;
        if (p->have < l)
            break;
        uint8_t h[32];
        rd_sha256(p->block, l, h);
        if (memcmp(h, rec + 4, 32)) {
            p->drop = 1;
            put_fail(p, "The file changed while it was being sent.");
            return 1;
        }
        if (write_all(p->fd, p->block, l, p->off) < 0) {
            put_fail(p, files_why(errno));
            return 1;
        }
        p->off += (int64_t)l;
        p->at++;
        next_block(p);
    }
    if (n)
        LOGD("upload %ld: %zu bytes too many", id, n);
    return 1;
}

void sync_cancel(session_t *s, long id, int drop)
{
    for (put_t *p = s->puts; p; p = p->next)
        if (p->id == id) {
            p->drop = drop;
            put_stop(p);
            return;
        }
}

void sync_drop(session_t *s)
{
    while (s->puts)
        put_stop(s->puts);
}
