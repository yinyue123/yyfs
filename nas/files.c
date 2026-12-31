/* Files. Requests come on ctrl, contents travel on "files" as [request id, 32 bits][bytes].
 *
 *   fs.tree  {}                         -> ack {bytes, total, free}, then a JSON array of nodes as contents;
 *                                          from then on fs.changed {set: [node], del: [path], all}
 *   fs.read  {path, preview?, offset?, length?} -> ack {bytes, size, mtime}, then the contents
 *   fs.put, fs.blocks                      only the blocks that differ: see sync.c
 *   fs.cancel {id}                         stops a read or a write
 *   fs.write {path, bytes, mtime?, base?} -> ack, then the client sends the contents -> fs.saved {id, node}
 *                                          base: the mtime of the version that was edited, 0 = a new file.
 *                                          If the file is not that version, both are kept.
 *   fs.preview {path, mtime, px, bytes}    as fs.write, but it becomes the preview of that version of the file:
 *                                          a phone can read its own photos (HEIC), FFmpeg here perhaps not
 *   fs.mkdir {path}   fs.move {from, to, origin?, replace?}   fs.copy {from, to}   fs.remove {path, base?, empty?}
 *   fs.attr {path, base?, mtime?, exec?}   -> ack {node}.  replace, base: only if it is still this version
 *   later failures: fs.failed {id, msg}
 *
 * An upload is written next to its place, flushed to the disk, then renamed: the old or the new
 * file is there, never half of one. */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#include <unistd.h>

#include "blocks.h"
#include "conf.h"
#include "jobs.h"
#include "msg.h"
#include "nas.h"
#include "rd.h"
#include "session.h"

#define why files_why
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
    int fd, ready, exec;         /* exec -1: as it was */
    int preview;                 /* 400 or 2048: not a file but a preview of one */
    char path[3100], tmp[40];
    double bytes, got, mtime, base; /* base -1: replace whatever is there */
    char err[200];
    cJSON *node;
    struct upload *next;
} upload_t;

const char *files_why(int e)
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
    space_folders(r->space);
    if (space_scan(r->space, "/", a) < 0) { /* never an empty list: clients would take it for the truth */
        fail(r, errno);
        LOGW("cannot read the files of %s: %s", r->space->user, r->err);
        cJSON_Delete(a);
        return;
    }
    r->mem = (uint8_t *)cJSON_PrintUnformatted(a);
    r->bytes = (double)strlen((char *)r->mem);
    cJSON_Delete(a);
    if (fstatvfs(r->space->fd, &v) == 0) {
        cJSON_AddNumberToObject(r->reply, "total", (double)v.f_blocks * (double)v.f_frsize);
        cJSON_AddNumberToObject(r->reply, "free", (double)v.f_bavail * (double)v.f_frsize);
    }
}

static void preview_name(const char *path, const struct stat *st, int px, char out[80])
{
    char key[3200], hex[41];
    uint8_t h[20];
    int n = snprintf(key, sizeof key, "%s|%lld|%lld.%ld", path, (long long)st->st_size, (long long)st->st_mtim.tv_sec, st->st_mtim.tv_nsec);
    rd_sha1(key, (size_t)n, h);
    rd_hex(h, 20, hex);
    snprintf(out, 80, "%s-%d.jpg", hex, px);
}

/* A smaller JPEG of a photo, or a frame of a movie, kept in .yyfs/thumbs. */
static int make_preview(req_t *r, const char *path, int in, const struct stat *st)
{
    char name[80], tmp[100], scale[120], out[110];
    uint8_t rnd[4];
    const char *ff = rd_conf_get(N.conf, "media", "ffmpeg", "ffmpeg");
    preview_name(path, st, r->preview, name);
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

/* Whether something is still the version the client means. */
static int is_version(int d, const char *name, double base)
{
    struct stat st;
    return fstatat(d, name, &st, AT_SYMLINK_NOFOLLOW) == 0 && (S_ISDIR(st.st_mode) || (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000) == base);
}

#define CHANGED "It was changed by someone else meanwhile."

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
    double over = msg_num(r->d, "replace", -1); /* the version of the target that may be replaced */
    if (db >= 0 && over >= 0 && !is_version(db, b, over) && faccessat(db, b, F_OK, AT_SYMLINK_NOFOLLOW) == 0) {
        r->err = CHANGED;
    } else if (db < 0 || renameat2(da, a, db, b, over >= 0 ? 0 : RENAME_NOREPLACE) < 0) {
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
    double base = msg_num(r->d, "base", -1);
    tmp_name(tmp);
    if (d >= 0 && msg_bool(r->d, "empty", 0)) { /* only a folder without contents */
        struct stat st;
        int f = fstatat(d, name, &st, AT_SYMLINK_NOFOLLOW) == 0 && S_ISDIR(st.st_mode) ? space_open(r->space, path, O_RDONLY | O_DIRECTORY, 0) : -1;
        DIR *l = f < 0 ? NULL : fdopendir(f);
        for (struct dirent *e; l && !r->err && (e = readdir(l));)
            if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..") && strcmp(e->d_name, ".yyfs"))
                fail(r, ENOTEMPTY);
        if (l)
            closedir(l);
        else
            fail(r, errno);
    } else if (d >= 0 && base >= 0 && !is_version(d, name, base)) {
        r->err = CHANGED;
    }
    if (r->err)
        ;
    else if (t < 0 || renameat(d, name, t, tmp) < 0)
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

/* Date and "may be run" of a file, if it is still this version. */
static void op_attr(req_t *r)
{
    const char *path = msg_str(r->d, "path", "");
    double mtime = msg_num(r->d, "mtime", 0), base = msg_num(r->d, "base", -1);
    int exec = msg_bool(r->d, "exec", -1), fd = space_open(r->space, path, O_RDONLY | O_NONBLOCK, 0);
    struct stat st;
    if (fd < 0 || fstat(fd, &st) < 0)
        fail(r, errno);
    else if (S_ISREG(st.st_mode) && base >= 0 && (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000) != base)
        r->err = CHANGED;
    if (!r->err && exec >= 0 && S_ISREG(st.st_mode) && fchmod(fd, exec ? 0755 : 0644) < 0)
        fail(r, errno);
    if (!r->err && mtime > 0 && mtime < 1e14) {
        struct timespec ts[2] = { { .tv_nsec = UTIME_OMIT }, { .tv_sec = (time_t)(mtime / 1000), .tv_nsec = (long)(mtime - (double)(time_t)(mtime / 1000) * 1000) * 1000000 } };
        if (futimens(fd, ts) < 0)
            fail(r, errno);
    }
    if (fd >= 0)
        close(fd);
    if (!r->err)
        cJSON_AddItemToObject(r->reply, "node", space_node(r->space, path));
}

/* The list of blocks of a file, as contents. */
static void op_blocks(req_t *r)
{
    const char *path = msg_str(r->d, "path", "");
    struct stat st;
    size_t n = 0;
    int fd = space_open(r->space, path, O_RDONLY | O_NONBLOCK, 0);
    if (fd < 0 || fstat(fd, &st) < 0)
        fail(r, errno);
    else if (!S_ISREG(st.st_mode))
        r->err = "This is not a file.";
    else if (!(r->mem = msg_bool(r->d, "check", 0) ? yy_blocks_of(fd, st.st_size, &n, NULL) : sync_blocks(r->space, path, fd, &st, &n)))
        fail(r, errno);
    if (fd >= 0)
        close(fd);
    if (r->err)
        return;
    r->bytes = (double)(n * YY_REC);
    cJSON_AddNumberToObject(r->reply, "size", (double)st.st_size);
    cJSON_AddNumberToObject(r->reply, "mtime", (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000));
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

/* Puts a complete temporary file in its place. base: see fs.write. Returns 0, or -1 with why in err.
 * If both versions are kept, path becomes the new name. */
int files_place(space_t *space, int fd, const char *tmp, char *path, size_t cap, double bytes, double mtime, double base, int exec, char *err, size_t errcap)
{
    char name[256];
    struct stat st;
    int d = space_parent(space, path, name), t = d < 0 ? -1 : space_meta(space, path, "tmp"), r = -1;
    if (t < 0)
        goto out;
    if (mtime > 0) {
        struct timespec ts[2] = { { .tv_nsec = UTIME_OMIT }, { .tv_sec = (time_t)(mtime / 1000), .tv_nsec = (long)(mtime - (double)(time_t)(mtime / 1000) * 1000) * 1000000 } };
        futimens(fd, ts);
    }
    int there = fstatat(d, name, &st, AT_SYMLINK_NOFOLLOW) == 0;
    if (exec >= 0)
        fchmod(fd, exec ? 0755 : 0644);
    else if (there && S_ISREG(st.st_mode))
        fchmod(fd, st.st_mode & 0777);
    if (fsync(fd) < 0)
        goto out;
    double now = there ? (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000) : 0;
    int ours = base < 0 || (there && now == base) || (!there && base == 0);
    if (there && mtime > 0 && now == mtime && (double)st.st_size == bytes)
        ours = 1; /* sent again because the answer to the first time was lost */
    if (there && !S_ISREG(st.st_mode))
        ours = 0;
    if (ours && there)
        r = renameat(t, tmp, d, name);
    else
        r = renameat2(t, tmp, d, name, RENAME_NOREPLACE); /* also when the original was deleted meanwhile */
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
            r = renameat2(t, tmp, d, other, RENAME_NOREPLACE);
        }
        if (r == 0) {
            char *sl = strrchr(path, '/');
            snprintf(sl + 1, cap - (size_t)(sl + 1 - path), "%s", other);
        }
    }
    if (r == 0)
        sync_dir(d);
out:
    if (r < 0)
        snprintf(err, errcap, "%s", why(errno));
    if (d >= 0)
        close(d);
    if (t >= 0)
        close(t);
    return r;
}

static void place_preview(upload_t *u)
{
    struct stat st;
    char name[80], jpeg[3] = "";
    int f = space_open(u->space, u->path, O_RDONLY | O_NONBLOCK, 0), t = space_meta(u->space, u->path, "tmp"), d = space_meta(u->space, u->path, "thumbs");
    int in = t < 0 ? -1 : openat(t, u->tmp, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (f < 0 || d < 0 || in < 0 || fstat(f, &st) < 0)
        snprintf(u->err, sizeof u->err, "%s", why(errno));
    else if (!S_ISREG(st.st_mode) || (double)st.st_mtim.tv_sec * 1000 + (double)(st.st_mtim.tv_nsec / 1000000) != u->mtime)
        snprintf(u->err, sizeof u->err, "%s", CHANGED);
    else if (read(in, jpeg, 3) != 3 || memcmp(jpeg, "\xff\xd8\xff", 3))
        snprintf(u->err, sizeof u->err, "This is not a JPEG.");
    else if (preview_name(u->path, &st, u->preview, name), renameat(t, u->tmp, d, name) < 0)
        snprintf(u->err, sizeof u->err, "%s", why(errno));
    int all[] = { f, t, d, in };
    for (size_t i = 0; i < RD_ARRAY_LEN(all); i++)
        if (all[i] >= 0)
            close(all[i]);
}

static void up_finish(void *arg)
{
    upload_t *u = arg;
    if (u->preview) {
        place_preview(u);
        if (u->err[0])
            return;
        close(u->fd);
        u->fd = -1;
        return;
    }
    if (files_place(u->space, u->fd, u->tmp, u->path, sizeof u->path, u->bytes, u->mtime, u->base, u->exec, u->err, sizeof u->err) < 0)
        return;
    close(u->fd);
    u->fd = -1;
    u->node = space_node(u->space, u->path);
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
    if (sync_data(s, id, d + 4, n - 4))
        return;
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

int files_space(session_t *s, long id)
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
        { "fs.attr", op_attr, Q_OPS, { "path", NULL } },     { "fs.blocks", op_blocks, Q_SLOW, { "path", NULL } },
    };
    if (strncmp(t, "fs.", 3))
        return 0;
    if (id <= 0 || id > 0xFFFFFFFFL) {
        session_error(s, 0, "bad_request", "a file request needs an id");
        return 1;
    }
    if (!files_space(s, id))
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
        sync_cancel(s, which, msg_bool(d, "drop", 0));
        session_ctrl(s, msg_ack(id, NULL));
        return 1;
    }
    if (!strcmp(t, "fs.put")) {
        sync_put(s, id, d);
        return 1;
    }
    int preview = !strcmp(t, "fs.preview");
    if (preview || !strcmp(t, "fs.write")) {
        const char *path = msg_str(d, "path", NULL);
        double bytes = msg_num(d, "bytes", -1);
        int n = 0;
        for (upload_t *u = s->uploads; u; u = u->next)
            n++;
        if (!space_path_ok(path) || !path[1] || bytes < 0 || bytes > 1e15 || bytes != (double)(int64_t)bytes || (preview && bytes > 8e6) || n >= MAX_UPLOADS) {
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
        u->preview = !preview ? 0 : msg_num(d, "px", 400) <= 400 ? 400 : 2048;
        u->base = msg_num(d, "base", -1);
        u->exec = msg_bool(d, "exec", -1);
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
    sync_drop(s);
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
