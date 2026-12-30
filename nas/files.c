/* Files. Requests come on ctrl, contents travel on "files" as [request id, 32 bits][bytes].
 *
 *   fs.tree  {}                         -> ack {bytes, total, free}, then a JSON array of nodes as contents;
 *                                          from then on fs.changed {set: [node], del: [path], all}
 *   fs.read  {path, preview?, offset?, length?} -> ack {bytes, size, mtime}, then the contents
 *   fs.cancel {id}                         stops a read or a write
 *   fs.write {path, bytes, mtime?, base?} -> ack, then the client sends the contents -> fs.saved {id, node}
 *                                          base: the mtime of the version that was edited, 0 = a new file.
 *                                          If the file is not that version, both are kept.
 *   fs.mkdir {path}   fs.move {from, to, origin?}   fs.copy {from, to}   fs.remove {path}   -> ack {node}
 *   later failures: fs.failed {id, msg}
 *
 * An upload is written next to its place, flushed to the disk, then renamed: the old or the new
 * file is there, never half of one. */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#include <unistd.h>

#include "conf.h"
#include "jobs.h"
#include "msg.h"
#include "nas.h"
#include "rd.h"
#include "session.h"

#define PIECE 16384              /* what every browser accepts in one message */
#define READ_AHEAD (1024 * 1024)
#define MAX_STREAMS 64
#define MAX_UPLOADS 64

typedef struct stream {
    session_t *s;                /* NULL once the client is gone or cancelled */
    long id;
    int fd;                      /* -1: everything is in buf already */
    double left;                 /* still to read from fd */
    off_t off;
    uint8_t *buf;
    size_t have, sent;
    int busy, failed;
    struct stream *next;
} stream_t;

typedef struct upload {
    session_t *s;
    space_t *space;
    long id;
    int fd, ready;
    char path[3100], tmp[40];
    double bytes, got, mtime, base; /* base -1: replace whatever is there */
    char err[200];
    cJSON *node;
    struct upload *next;
} upload_t;

static const char *why(int e)
{
    switch (e) {
    case ENOENT: return "It is not there any more.";
    case EEXIST: case ENOTEMPTY: return "Something with that name already exists here.";
    case ENOSPC: case EDQUOT: return "The NAS is full.";
    case EACCES: case EPERM: case EROFS: return "The NAS is not allowed to change this.";
    case EXDEV: return "These folders are on different disks. Copy it instead.";
    case ELOOP: return "Links are not followed.";
    default: return strerror(e);
    }
}

/* ---------------- contents to the client ---------------- */

static void stream_free(stream_t *st)
{
    if (st->fd >= 0)
        close(st->fd);
    free(st->buf);
    free(st);
}

static void stream_stop(stream_t *st)
{
    for (stream_t **pp = &st->s->streams; *pp; pp = &(*pp)->next)
        if (*pp == st) {
            *pp = st->next;
            break;
        }
    st->s = NULL;
    if (!st->busy) /* else when the read ends */
        stream_free(st);
}

static void fill_work(void *arg)
{
    stream_t *st = arg;
    size_t want = (size_t)RD_MIN(st->left, (double)READ_AHEAD);
    st->have = st->sent = 0;
    if (!st->buf)
        st->buf = malloc(READ_AHEAD);
    while (st->have < want) {
        ssize_t n = pread(st->fd, st->buf + st->have, want - st->have, st->off);
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0) { /* an error, or the file got shorter */
            st->failed = 1;
            return;
        }
        st->have += (size_t)n;
        st->off += n;
    }
    st->left -= (double)want;
}

static void failed(session_t *s, long id, const char *msg)
{
    cJSON *m = msg_new("fs.failed", 0, NULL);
    cJSON_AddNumberToObject(msg_d(m), "id", (double)id);
    cJSON_AddStringToObject(msg_d(m), "msg", msg);
    session_ctrl(s, m);
}

static void fill_done(void *arg)
{
    stream_t *st = arg;
    st->busy = 0;
    if (!st->s) {
        stream_free(st);
        return;
    }
    session_t *s = st->s;
    if (st->failed) {
        failed(s, st->id, "The file changed while it was being read.");
        stream_stop(st);
        return;
    }
    session_pump(s);
}

static void fill(stream_t *st)
{
    st->busy = 1;
    job_run(Q_READ, fill_work, fill_done, st);
}

static void stream_start(session_t *s, long id, int fd, uint8_t *mem, double from, double bytes)
{
    stream_t *st = calloc(1, sizeof *st), **pp;
    st->s = s;
    st->id = id;
    st->fd = fd;
    st->off = (off_t)from;
    st->buf = mem;
    if (fd < 0)
        st->have = (size_t)bytes;
    else
        st->left = bytes;
    for (pp = &s->streams; *pp; pp = &(*pp)->next)
        ;
    *pp = st;
    if (bytes <= 0)
        stream_stop(st);
    else if (fd >= 0)
        fill(st);
    else
        session_pump(s);
}

int files_pump(session_t *s)
{
    uint8_t msg[PIECE];
    for (stream_t *st = s->streams, **last; st; st = st->next) {
        if (st->busy || st->sent == st->have)
            continue;
        size_t n = RD_MIN(st->have - st->sent, sizeof msg - 4);
        rd_put_be32(msg, (uint32_t)st->id);
        memcpy(msg + 4, st->buf + st->sent, n);
        if (peer_send(s->peer, "files", 1, msg, n + 4) < 0)
            return 0;
        st->sent += n;
        if (st->sent == st->have) {
            if (st->left <= 0) {
                stream_stop(st);
                return 1;
            }
            fill(st);
        }
        /* to the end of the line: several files at once take turns */
        for (last = &s->streams; *last != st; last = &(*last)->next)
            ;
        *last = st->next;
        st->next = NULL;
        for (; *last; last = &(*last)->next)
            ;
        *last = st;
        return 1;
    }
    return 0;
}

/* ---------------- requests ---------------- */

typedef struct req {
    unsigned serial;
    long id;
    space_t *space;
    cJSON *d, *reply;            /* reply: for the ack */
    const char *err;
    char errbuf[200];
    void (*op)(struct req *r);
    int fd;                      /* contents to send: a file, */
    uint8_t *mem;                /* or this */
    double from, bytes;
    int hold, preview;
} req_t;

static void req_work(void *arg)
{
    req_t *r = arg;
    r->op(r);
}

static void req_done(void *arg)
{
    req_t *r = arg;
    session_t *s = session_by_serial(r->serial);
    if (r->hold)
        space_hold(r->space, 0);
    if (s && r->err) {
        session_error(s, r->id, "failed", r->err);
    } else if (s) {
        if (r->fd >= 0 || r->mem) {
            cJSON_AddNumberToObject(r->reply, "bytes", r->bytes);
            session_ctrl(s, msg_ack(r->id, r->reply));
            stream_start(s, r->id, r->fd, r->mem, r->from, r->bytes);
            r->fd = -1;
            r->mem = NULL;
        } else {
            session_ctrl(s, msg_ack(r->id, r->reply));
        }
        r->reply = NULL;
    }
    if (r->fd >= 0)
        close(r->fd);
    free(r->mem);
    cJSON_Delete(r->reply);
    cJSON_Delete(r->d);
    free(r);
}

static void fail(req_t *r, int e)
{
    snprintf(r->errbuf, sizeof r->errbuf, "%s", why(e));
    r->err = r->errbuf;
}

static void op_tree(req_t *r)
{
    cJSON *a = cJSON_CreateArray();
    struct statvfs v;
    space_scan(r->space, "/", a);
    r->mem = (uint8_t *)cJSON_PrintUnformatted(a);
    r->bytes = (double)strlen((char *)r->mem);
    cJSON_Delete(a);
    if (fstatvfs(r->space->fd, &v) == 0) {
        cJSON_AddNumberToObject(r->reply, "total", (double)v.f_blocks * (double)v.f_frsize);
        cJSON_AddNumberToObject(r->reply, "free", (double)v.f_bavail * (double)v.f_frsize);
    }
}

/* A smaller JPEG of a photo, or a frame of a movie, kept in .yyfs/thumbs. */
static int make_preview(req_t *r, const char *path, int in, const struct stat *st)
{
    char key[3200], hex[41], name[80], tmp[100], scale[120], out[110];
    uint8_t h[20], rnd[4];
    const char *ff = rd_conf_get(N.conf, "media", "ffmpeg", "ffmpeg");
    int n = snprintf(key, sizeof key, "%s|%lld|%lld.%ld", path, (long long)st->st_size, (long long)st->st_mtim.tv_sec, st->st_mtim.tv_nsec);
    rd_sha1(key, (size_t)n, h);
    rd_hex(h, 20, hex);
    snprintf(name, sizeof name, "%s-%d.jpg", hex, r->preview);
    int d = space_meta(r->space, path, "thumbs");
    if (d < 0)
        return -1;
    int fd = openat(d, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) {
        rd_random(rnd, sizeof rnd);
        snprintf(tmp, sizeof tmp, "tmp-%08x.jpg", rd_get_be32(rnd));
        snprintf(out, sizeof out, "file:%s", tmp);
        snprintf(scale, sizeof scale, "scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease:flags=area", r->preview, r->preview);
        /* A file can claim to be a photo and be a playlist that points elsewhere: only files, and only this one. */
        char *argv[] = { (char *)ff, "-v", "error", "-nostdin", "-y", "-threads", "1", "-protocol_whitelist", "file", "-i", "file:/proc/self/fd/3",
                         "-map", "0:v:0", "-frames:v", "1", "-vf", scale, "-pix_fmt", "yuvj420p", "-q:v", r->preview < 1000 ? "5" : "3",
                         "-map_metadata", "-1", "-update", "1", out, NULL };
        if (job_exec(argv, in, d, 60) == 0 && renameat(d, tmp, d, name) == 0)
            fd = openat(d, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
        else
            unlinkat(d, tmp, 0);
    }
    close(d);
    return fd;
}

static void op_read(req_t *r)
{
    const char *path = msg_str(r->d, "path", "");
    struct stat st;
    r->fd = space_open(r->space, path, O_RDONLY | O_NONBLOCK, 0);
    if (r->fd < 0 || fstat(r->fd, &st) < 0) {
        fail(r, errno);
        return;
    }
    if (!S_ISREG(st.st_mode)) {
        r->err = "This is not a file.";
        return;
    }
    cJSON_AddNumberToObject(r->reply, "mtime", (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000));
    if (r->preview) {
        int p = make_preview(r, path, r->fd, &st);
        close(r->fd);
        r->fd = p;
        if (p < 0 || fstat(p, &st) < 0) {
            r->err = "There is no preview of this file.";
            return;
        }
    }
    r->bytes = (double)st.st_size;
    cJSON_AddNumberToObject(r->reply, "size", r->bytes);
    double from = msg_num(r->d, "offset", 0), len = msg_num(r->d, "length", r->bytes);
    if (from > 0)
        r->from = RD_MIN((double)(int64_t)RD_MIN(from, 1e15), r->bytes);
    r->bytes = RD_MAX(0, RD_MIN((double)(int64_t)RD_MIN(len, 1e15), r->bytes - r->from));
}

static void sync_dir(int d) { fsync(d); }

static void op_mkdir(req_t *r)
{
    const char *path = msg_str(r->d, "path", "");
    char name[256];
    int d = space_parent(r->space, path, name);
    if (d < 0 || mkdirat(d, name, 0755) < 0)
        fail(r, errno);
    if (d >= 0)
        close(d);
    if (!r->err)
        cJSON_AddItemToObject(r->reply, "node", space_node(r->space, path));
}

/* The original place of something in the Trash: .Trash/.yyfs/from/<name>. */
static void set_origin(space_t *s, const char *path, const char *origin)
{
    if (strncmp(path, "/.Trash/", 8) || strchr(path + 8, '/'))
        return;
    int d = space_meta(s, path, "from");
    if (d < 0)
        return;
    if (origin) {
        int fd = openat(d, path + 8, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600);
        if (fd >= 0) {
            if (write(fd, origin, strlen(origin)) < 0)
                LOGW("cannot note where %s was", path);
            close(fd);
        }
    } else {
        unlinkat(d, path + 8, 0);
    }
    close(d);
}

static void op_move(req_t *r)
{
    const char *from = msg_str(r->d, "from", ""), *to = msg_str(r->d, "to", ""), *origin = msg_str(r->d, "origin", NULL);
    char a[256], b[256];
    int da = space_parent(r->space, from, a), db = da < 0 ? -1 : space_parent(r->space, to, b);
    if (db >= 0 && origin && space_path_ok(origin))
        set_origin(r->space, to, origin); /* first, so that nobody sees it without */
    if (db < 0 || renameat2(da, a, db, b, RENAME_NOREPLACE) < 0) {
        fail(r, errno);
    } else {
        set_origin(r->space, from, NULL);
        sync_dir(db);
        if (da != db)
            sync_dir(da);
        cJSON_AddItemToObject(r->reply, "node", space_node(r->space, to));
    }
    if (da >= 0)
        close(da);
    if (db >= 0)
        close(db);
}

static void tmp_name(char out[40])
{
    uint8_t rnd[12];
    char hex[25];
    rd_random(rnd, sizeof rnd);
    rd_hex(rnd, sizeof rnd, hex);
    snprintf(out, 40, "t-%s", hex);
}

/* Out of sight at once; the space comes back when rm is done. */
static void op_remove(req_t *r)
{
    const char *path = msg_str(r->d, "path", "");
    char name[256], tmp[40];
    int d = space_parent(r->space, path, name), t = d < 0 ? -1 : space_meta(r->space, path, "tmp");
    tmp_name(tmp);
    if (t < 0 || renameat(d, name, t, tmp) < 0)
        fail(r, errno);
    if (!r->err) {
        char *argv[] = { "rm", "-rf", "--", tmp, NULL };
        set_origin(r->space, path, NULL);
        job_exec(argv, -1, t, 3600);
    }
    if (d >= 0)
        close(d);
    if (t >= 0)
        close(t);
}

static void op_copy(req_t *r)
{
    const char *from = msg_str(r->d, "from", ""), *to = msg_str(r->d, "to", "");
    char src[64], tmp[40], name[256];
    int in = space_open(r->space, from, O_RDONLY | O_NONBLOCK, 0), t = in < 0 ? -1 : space_meta(r->space, to, "tmp");
    int d = t < 0 ? -1 : space_parent(r->space, to, name);
    if (d < 0) {
        fail(r, errno);
    } else {
        tmp_name(tmp);
        snprintf(src, sizeof src, "/proc/self/fd/3");
        struct stat st;
        int dir = fstat(in, &st) == 0 && S_ISDIR(st.st_mode);
        char srcdir[70];
        snprintf(srcdir, sizeof srcdir, "%s/.", src);
        char *file[] = { "cp", "--reflink=auto", "-L", "--preserve=mode", "--", src, tmp, NULL };
        char *tree[] = { "cp", "--reflink=auto", "-R", "-P", "--preserve=mode,timestamps", "--", srcdir, tmp, NULL };
        char *rm[] = { "rm", "-rf", "--", tmp, NULL };
        if (dir)
            mkdirat(t, tmp, 0755);
        if (job_exec(dir ? tree : file, in, t, 6 * 3600) != 0)
            r->err = "The copy failed. The NAS may be full.";
        else if (renameat2(t, tmp, d, name, RENAME_NOREPLACE) < 0)
            fail(r, errno);
        if (r->err)
            job_exec(rm, -1, t, 3600);
        else
            cJSON_AddItemToObject(r->reply, "node", space_node(r->space, to));
    }
    if (in >= 0)
        close(in);
    if (t >= 0)
        close(t);
    if (d >= 0)
        close(d);
}

/* ---------------- uploads ---------------- */

static void upload_free(upload_t *u)
{
    if (u->fd >= 0) { /* not finished: leave nothing behind */
        int t = space_meta(u->space, u->path, "tmp");
        close(u->fd);
        if (t >= 0) {
            unlinkat(t, u->tmp, 0);
            close(t);
        }
    }
    cJSON_Delete(u->node);
    free(u);
}

static void upload_unlink(upload_t *u)
{
    for (upload_t **pp = &u->s->uploads; *pp; pp = &(*pp)->next)
        if (*pp == u) {
            *pp = u->next;
            break;
        }
}

static void up_open(void *arg)
{
    upload_t *u = arg;
    char name[256];
    int d = space_parent(u->space, u->path, name), t = d < 0 ? -1 : space_meta(u->space, u->path, "tmp");
    tmp_name(u->tmp);
    if (t < 0 || (u->fd = openat(t, u->tmp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644)) < 0)
        snprintf(u->err, sizeof u->err, "%s", why(errno));
    else if (u->bytes > 0 && fallocate(u->fd, FALLOC_FL_KEEP_SIZE, 0, (off_t)u->bytes) < 0 && errno == ENOSPC)
        snprintf(u->err, sizeof u->err, "%s", why(ENOSPC)); /* known now, not after an hour */
    if (d >= 0)
        close(d);
    if (t >= 0)
        close(t);
}

static void up_finish(void *arg)
{
    upload_t *u = arg;
    char name[256];
    struct stat st;
    int d = space_parent(u->space, u->path, name), t = d < 0 ? -1 : space_meta(u->space, u->path, "tmp"), r = -1;
    if (t < 0) {
        snprintf(u->err, sizeof u->err, "%s", why(errno));
        goto out;
    }
    if (u->mtime > 0) {
        struct timespec ts[2] = { { .tv_nsec = UTIME_OMIT }, { .tv_sec = (time_t)(u->mtime / 1000), .tv_nsec = (long)(u->mtime - (double)(time_t)(u->mtime / 1000) * 1000) * 1000000 } };
        futimens(u->fd, ts);
    }
    int there = fstatat(d, name, &st, AT_SYMLINK_NOFOLLOW) == 0;
    if (there && S_ISREG(st.st_mode))
        fchmod(u->fd, st.st_mode & 0777);
    if (fsync(u->fd) < 0) {
        snprintf(u->err, sizeof u->err, "%s", why(errno));
        goto out;
    }
    double now = there ? (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000) : 0;
    int ours = u->base < 0 || (there && now == u->base) || (!there && u->base == 0);
    if (there && u->mtime > 0 && now == u->mtime && (double)st.st_size == u->bytes)
        ours = 1; /* sent again because the answer to the first time was lost */
    if (there && !S_ISREG(st.st_mode))
        ours = 0;
    if (ours && there)
        r = renameat(t, u->tmp, d, name);
    else
        r = renameat2(t, u->tmp, d, name, RENAME_NOREPLACE); /* also when the original was deleted meanwhile */
    if (r < 0 && errno == EEXIST) { /* changed by someone else: keep both */
        char stem[256], stamp[32], other[256];
        const char *dot = strrchr(name, '.');
        if (!dot || dot == name)
            dot = name + strlen(name);
        time_t tt = time(NULL);
        struct tm tm;
        strftime(stamp, sizeof stamp, "%Y-%m-%d %H.%M", localtime_r(&tt, &tm));
        size_t room = RD_MIN((size_t)(dot - name), (size_t)200);
        while (room && (name[room] & 0xC0) == 0x80) /* not in the middle of a letter */
            room--;
        snprintf(stem, sizeof stem, "%.*s", (int)room, name);
        for (int i = 1; r < 0 && i < 100; i++) {
            char num[12] = "";
            if (i > 1)
                snprintf(num, sizeof num, " %d", i);
            snprintf(other, sizeof other, "%s (conflict %s%s)%.20s", stem, stamp, num, dot);
            r = renameat2(t, u->tmp, d, other, RENAME_NOREPLACE);
        }
        if (r == 0) {
            char *sl = strrchr(u->path, '/');
            snprintf(sl + 1, sizeof u->path - (size_t)(sl + 1 - u->path), "%s", other);
        }
    }
    if (r < 0) {
        snprintf(u->err, sizeof u->err, "%s", why(errno));
        goto out;
    }
    sync_dir(d);
    close(u->fd);
    u->fd = -1;
    u->node = space_node(u->space, u->path);
out:
    if (d >= 0)
        close(d);
    if (t >= 0)
        close(t);
}

static void up_finished(void *arg)
{
    upload_t *u = arg;
    if (u->s) {
        session_t *s = u->s;
        upload_unlink(u);
        if (u->err[0]) {
            failed(s, u->id, u->err);
        } else {
            cJSON *m = msg_new("fs.saved", 0, NULL);
            cJSON_AddNumberToObject(msg_d(m), "id", (double)u->id);
            cJSON_AddItemToObject(msg_d(m), "node", u->node ? u->node : cJSON_CreateNull());
            u->node = NULL;
            session_ctrl(s, m);
        }
    }
    upload_free(u);
}

static void up_opened(void *arg)
{
    upload_t *u = arg;
    if (!u->s) {
        upload_free(u);
        return;
    }
    if (u->err[0]) {
        session_error(u->s, u->id, "failed", u->err);
        upload_unlink(u);
        upload_free(u);
        return;
    }
    u->ready = 1;
    session_ctrl(u->s, msg_ack(u->id, NULL));
    if (u->bytes == 0) {
        u->ready = 0;
        job_run(Q_OPS, up_finish, up_finished, u);
    }
}

/* From now on the job that is running owns it, or nobody. */
static void upload_stop(upload_t *u)
{
    upload_unlink(u);
    u->s = NULL;
    if (u->ready)
        upload_free(u);
}

void files_data(session_t *s, const uint8_t *d, size_t n)
{
    if (n < 5)
        return;
    long id = (long)rd_get_be32(d);
    upload_t *u = s->uploads;
    while (u && u->id != id)
        u = u->next;
    if (!u || !u->ready)
        return;
    d += 4;
    n -= 4;
    if (u->got + (double)n > u->bytes) {
        failed(s, id, "More was sent than announced.");
        upload_stop(u);
        return;
    }
    while (n) {
        ssize_t w = write(u->fd, d, n);
        if (w < 0 && errno == EINTR)
            continue;
        if (w <= 0) {
            failed(s, id, why(w < 0 ? errno : ENOSPC));
            upload_stop(u);
            return;
        }
        d += w;
        n -= (size_t)w;
        u->got += (double)w;
    }
    if (u->got == u->bytes) {
        u->ready = 0;
        job_run(Q_OPS, up_finish, up_finished, u);
    }
}

/* ---------------- dispatch ---------------- */

static int has_space(session_t *s, long id)
{
    char err[300];
    if (!s->space)
        s->space = space_get(N.loop, rd_conf_get(N.conf, "files", "root", "/srv/yyfs"), s->user, err, sizeof err);
    if (!s->space)
        session_error(s, id, "no_space", err);
    return s->space != NULL;
}

int files_request(session_t *s, const char *t, long id, cJSON *d)
{
    static const struct {
        const char *type;
        void (*op)(req_t *);
        int queue;
        const char *paths[2];
    } OPS[] = {
        { "fs.tree", op_tree, Q_READ, { NULL, NULL } },      { "fs.read", op_read, Q_READ, { "path", NULL } },
        { "fs.mkdir", op_mkdir, Q_OPS, { "path", NULL } },   { "fs.move", op_move, Q_OPS, { "from", "to" } },
        { "fs.remove", op_remove, Q_SLOW, { "path", NULL } }, { "fs.copy", op_copy, Q_SLOW, { "from", "to" } },
    };
    if (strncmp(t, "fs.", 3))
        return 0;
    if (id <= 0 || id > 0xFFFFFFFFL) {
        session_error(s, 0, "bad_request", "a file request needs an id");
        return 1;
    }
    if (!has_space(s, id))
        return 1;
    if (!strcmp(t, "fs.cancel")) {
        long which = (long)msg_num(d, "id", 0);
        for (stream_t *st = s->streams; st; st = st->next)
            if (st->id == which) {
                stream_stop(st);
                break;
            }
        for (upload_t *u = s->uploads; u; u = u->next)
            if (u->id == which) {
                upload_stop(u);
                break;
            }
        session_ctrl(s, msg_ack(id, NULL));
        return 1;
    }
    if (!strcmp(t, "fs.write")) {
        const char *path = msg_str(d, "path", NULL);
        double bytes = msg_num(d, "bytes", -1);
        int n = 0;
        for (upload_t *u = s->uploads; u; u = u->next)
            n++;
        if (!space_path_ok(path) || !path[1] || bytes < 0 || bytes > 1e15 || bytes != (double)(int64_t)bytes || n >= MAX_UPLOADS) {
            session_error(s, id, "bad_request", n >= MAX_UPLOADS ? "Too many uploads at once." : "This name cannot be used.");
            return 1;
        }
        upload_t *u = calloc(1, sizeof *u);
        u->s = s;
        u->space = s->space;
        u->id = id;
        u->fd = -1;
        u->bytes = bytes;
        u->mtime = msg_num(d, "mtime", 0);
        u->base = msg_num(d, "base", -1);
        if (!(u->mtime > 0 && u->mtime < 1e14))
            u->mtime = 0;
        snprintf(u->path, sizeof u->path, "%s", path);
        u->next = s->uploads;
        s->uploads = u;
        job_run(Q_OPS, up_open, up_opened, u);
        return 1;
    }
    for (size_t i = 0; i < RD_ARRAY_LEN(OPS); i++) {
        if (strcmp(t, OPS[i].type))
            continue;
        for (int k = 0; k < 2; k++) {
            const char *p = OPS[i].paths[k] ? msg_str(d, OPS[i].paths[k], NULL) : NULL;
            if (OPS[i].paths[k] && (!space_path_ok(p) || !p[1])) {
                session_error(s, id, "bad_request", "This name cannot be used.");
                return 1;
            }
            if (k == 0 && p && (OPS[i].op == op_move || OPS[i].op == op_remove) && space_is_fixed(p)) {
                session_error(s, id, "fixed", "This is a system folder.");
                return 1;
            }
        }
        int n = 0;
        for (stream_t *st = s->streams; st; st = st->next)
            n++;
        if (n >= MAX_STREAMS) {
            session_error(s, id, "busy", "Too many files at once.");
            return 1;
        }
        req_t *r = calloc(1, sizeof *r);
        r->serial = s->serial;
        r->id = id;
        r->space = s->space;
        r->d = cJSON_Duplicate(d, 1);
        r->reply = cJSON_CreateObject();
        r->op = OPS[i].op;
        r->fd = -1;
        if (r->op == op_tree) {
            s->wants_changes = r->hold = 1;
            space_hold(s->space, 1);
        }
        double px = r->op == op_read ? msg_num(d, "preview", 0) : 0;
        r->preview = px <= 0 ? 0 : px <= 400 ? 400 : 2048;
        job_run(r->preview ? Q_SLOW : OPS[i].queue, req_work, req_done, r);
        return 1;
    }
    session_error(s, id, "unsupported", t);
    return 1;
}

void files_drop(session_t *s)
{
    while (s->streams)
        stream_stop(s->streams);
    while (s->uploads)
        upload_stop(s->uploads);
}

void space_changed(space_t *sp, cJSON *set, cJSON *del, int all)
{
    while (all || cJSON_GetArraySize(set) || cJSON_GetArraySize(del)) {
        cJSON *a = cJSON_CreateArray(), *b = cJSON_CreateArray(), *e;
        size_t bytes = 0; /* pieces every browser accepts */
        while (bytes < 12000 && (e = cJSON_DetachItemFromArray(del, 0))) {
            bytes += strlen(e->valuestring) + 8;
            cJSON_AddItemToArray(b, e);
        }
        while (bytes < 12000 && (e = cJSON_DetachItemFromArray(set, 0))) {
            bytes += strlen(cJSON_GetArrayItem(e, 0)->valuestring) + 48;
            cJSON_AddItemToArray(a, e);
        }
        cJSON *m = msg_new("fs.changed", 0, NULL);
        cJSON_AddItemToObject(msg_d(m), "set", a);
        cJSON_AddItemToObject(msg_d(m), "del", b);
        cJSON_AddBoolToObject(msg_d(m), "all", all);
        for (session_t *s = session_first(); s; s = s->next)
            if (s->space == sp && s->wants_changes)
                session_ctrl(s, cJSON_Duplicate(m, 1));
        cJSON_Delete(m);
        all = 0;
    }
    cJSON_Delete(set);
    cJSON_Delete(del);
}
