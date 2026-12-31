#include "store.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <fnmatch.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#include <unistd.h>

#include "blocks.h"
#include "cJSON.h"
#include "msg.h"
#include "net.h"
#include "plat.h"
#include "rd.h"

#define PIECE (1 << 20)          /* what a read brings at least */
#define MAX_RUN 8                /* pieces at once, when read from start to end */
#define COMPARE_FROM (128 * 1024) /* larger files are sent as blocks */
#define UPLOADERS 4
#define GAP (1 << 20)

typedef struct node {
    struct node *parent, *child, *prev, *next, *hnext, *inext;
    char *name;
    int dir, exec;
    int64_t size, mtime, srv;    /* srv: date of the version on the NAS, 0 = not there; folders 1 */
    struct entry *e;
    uint64_t ino, change;        /* when it last changed, in S.changes */
    unsigned seen, set;          /* set: the last message that mentions it */
} node_t;

/* A file's contents on this computer. */
typedef struct entry {
    char id[17];
    node_t *n;                   /* NULL: removed, but still open */
    int fd, refs, opens;         /* fd is open while refs > 0 */
    int full;                    /* all here; otherwise see have */
    uint8_t *have;               /* a bit for each piece */
    size_t pieces, next_piece, run;
    int64_t csize, base;         /* size and date of the NAS version these contents come from */
    int dirty;                   /* changed here; always full then */
    int stale;                   /* the NAS has a newer version */
    uint64_t gen, write_ms, retry_ms;
    int uploading;
    char *up_path;               /* where to; the file may have moved since */
    volatile int stop;
    int64_t used;                /* s */
    pthread_mutex_t io;          /* held while contents change; taken before S.mu */
    struct entry *prev, *next;
} entry_t;

typedef struct op {
    long n;
    char *type;
    cJSON *d;
    struct op *next;
} op_t;

typedef struct held { cJSON *d; struct held *next; } held_t;

typedef struct moving { /* for the status */
    char path[512];
    int up;
    volatile int64_t done;
    int64_t size;
    struct moving *next;
} moving_t;

struct yy_file { entry_t *e; };

static struct {
    yy_conf_t conf;
    pthread_mutex_t mu;
    pthread_cond_t cv;
    node_t root, *hash[1 << 16];
    entry_t *entries;
    node_t *ids[1 << 16];        /* by ino */
    uint64_t changes;            /* so far; goes on after a restart */
    char born[17];               /* of this history */
    struct { uint64_t ino, change; } gone[4096]; /* the last ones removed, as a ring */
    uint64_t ngone;
    uint64_t gaps[16], ngaps;    /* after each start that followed a crash the numbers go on GAP higher */
    unsigned seen;
    int ready, need_tree, fetching, inflight, stop, tree_changed;
    unsigned sets;               /* messages about changes so far */
    unsigned uploads;            /* grows when one begins or ends */
    op_t *ops, **ops_tail;
    long last_n;
    int journal;
    held_t *held, **held_tail;
    uint64_t last_op_ms, offline_ms; /* since when, 0 = connected */
    moving_t *moving;
    double total, free;
    char problem[300];
    char **local;
    int nlocal;
    pthread_t threads[UPLOADERS + 1];
    int64_t cached;
} S = { .mu = PTHREAD_MUTEX_INITIALIZER, .cv = PTHREAD_COND_INITIALIZER };

static void lock(void) { pthread_mutex_lock(&S.mu); }
static void unlock(void) { pthread_mutex_unlock(&S.mu); }

static void wait_ms(int ms)
{
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    t.tv_nsec += (long)(ms % 1000) * 1000000;
    t.tv_sec += ms / 1000 + t.tv_nsec / 1000000000;
    t.tv_nsec %= 1000000000;
    pthread_cond_timedwait(&S.cv, &S.mu, &t);
}

static void trouble(const char *path, const char *what)
{
    snprintf(S.problem, sizeof S.problem, "%s: %s", path, what);
    LOGW("%s", S.problem);
}

/* ---------------- the tree; all of it under the lock ---------------- */

static unsigned slot(const node_t *parent, const char *name, size_t n)
{
    uint64_t h = (uint64_t)(uintptr_t)parent * 0x9E3779B97F4A7C15ull;
    for (size_t i = 0; i < n; i++)
        h = (h ^ (uint8_t)name[i]) * 0x100000001b3ull;
    return (unsigned)(h >> 40) & (RD_ARRAY_LEN(S.hash) - 1);
}

static node_t *child(const node_t *p, const char *name, size_t n)
{
    for (node_t *c = S.hash[slot(p, name, n)]; c; c = c->hnext)
        if (c->parent == p && !strncmp(c->name, name, n) && !c->name[n])
            return c;
    return NULL;
}

static node_t *lookup(const char *path)
{
    node_t *n = &S.root;
    while (n && *path) {
        size_t l = strcspn(++path, "/");
        if (l)
            n = child(n, path, l);
        path += l;
    }
    return n;
}

static node_t *by_id(uint64_t ino)
{
    node_t *n = S.ids[ino % RD_ARRAY_LEN(S.ids)];
    while (n && n->ino != ino)
        n = n->inext;
    return n;
}

static void touched(node_t *n)
{
    n->change = ++S.changes;
    S.tree_changed = 1;
    if (S.conf.on_change)
        S.conf.on_change();
}

static uint64_t natural_id(const node_t *parent, const char *name, size_t l);

static void set_id(node_t *n, uint64_t ino)
{
    while (!ino || ino == 1 || by_id(ino)) { /* 1 is the root */
        rd_random(&ino, sizeof ino);
        ino >>= 15; /* 15 digits, which cJSON writes exactly */
    }
    n->ino = ino;
    n->inext = S.ids[ino % RD_ARRAY_LEN(S.ids)];
    S.ids[ino % RD_ARRAY_LEN(S.ids)] = n;
}

static void drop_id(node_t *n)
{
    node_t **pp = &S.ids[n->ino % RD_ARRAY_LEN(S.ids)];
    while (*pp != n)
        pp = &(*pp)->inext;
    *pp = n->inext;
}

/* After a restart: the id it had before. */
static void old_id(node_t *n, double ino)
{
    if (ino > 1 && ino < 6e14 && !by_id((uint64_t)ino)) {
        drop_id(n);
        set_id(n, (uint64_t)ino);
    }
}

static void link_node(node_t *n, node_t *parent)
{
    unsigned h = slot(parent, n->name, strlen(n->name));
    n->parent = parent;
    n->prev = NULL;
    if ((n->next = parent->child))
        n->next->prev = n;
    parent->child = n;
    n->hnext = S.hash[h];
    S.hash[h] = n;
    touched(n);
}

static void unlink_node(node_t *n)
{
    node_t **pp = &S.hash[slot(n->parent, n->name, strlen(n->name))];
    while (*pp != n)
        pp = &(*pp)->hnext;
    *pp = n->hnext;
    if (n->prev)
        n->prev->next = n->next;
    else
        n->parent->child = n->next;
    if (n->next)
        n->next->prev = n->prev;
    n->parent = NULL;
    S.tree_changed = 1;
}

static node_t *add_node(node_t *parent, const char *name, size_t l, int dir)
{
    node_t *n = calloc(1, sizeof *n);
    n->name = strndup(name, l);
    n->dir = dir;
    n->mtime = (int64_t)rd_now_ms();
    set_id(n, natural_id(parent, name, l));
    link_node(n, parent);
    return n;
}

static int path_of(const node_t *n, char *out, size_t cap)
{
    char tmp[4096];
    size_t at = sizeof tmp - 1;
    tmp[at] = 0;
    for (; n && n->parent; n = n->parent) {
        size_t l = strlen(n->name);
        if (at < l + 1)
            return -1;
        memcpy(tmp + (at -= l), n->name, l);
        tmp[--at] = '/';
    }
    return snprintf(out, cap, "%s", tmp + at) < (int)cap ? 0 : -1;
}

/* Made from the path where it first was, so that it is the same again if the list is lost. */
static uint64_t natural_id(const node_t *parent, const char *name, size_t l)
{
    char p[4096];
    uint64_t h = 0xcbf29ce484222325ull;
    if (path_of(parent, p, sizeof p) < 0)
        return 0;
    for (const char *c = p; *c; c++)
        h = (h ^ (uint8_t)*c) * 0x100000001b3ull;
    h = (h ^ '/') * 0x100000001b3ull;
    for (size_t i = 0; i < l; i++)
        h = (h ^ (uint8_t)name[i]) * 0x100000001b3ull;
    return (h ^ h >> 29) >> 15;
}

/* The folder a path is in, and its last part. */
static node_t *parent_of(const char *path, const char **name)
{
    char dir[4096];
    const char *sl = strrchr(path, '/');
    *name = sl + 1;
    snprintf(dir, sizeof dir, "%.*s", (int)(sl - path), path);
    node_t *p = lookup(dir);
    return p && p->dir ? p : NULL;
}

static int fixed(const node_t *n)
{
    static const char *const F[] = { "Documents", "Photos", "Movies", "Downloads", "Projects", "Family", ".Trash" };
    for (size_t i = 0; n->parent == &S.root && i < RD_ARRAY_LEN(F); i++)
        if (!strcmp(n->name, F[i]))
            return 1;
    return n == &S.root;
}

/* ---------------- contents ---------------- */

static void data_path(const entry_t *e, const char *suffix, char out[600]) { snprintf(out, 600, "%s/files/%s%s", S.conf.state, e->id, suffix); }
static size_t pieces_of(int64_t size) { return (size_t)((size + PIECE - 1) / PIECE); }
static int has(const entry_t *e, size_t p) { return e->full || (e->have[p / 8] >> (p % 8) & 1); }

/* Complete or absent, never half. Not flushed: a crash of the computer may lose the last seconds, as with any file. */
static int write_file(const char *path, const char *text)
{
    char tmp[620];
    snprintf(tmp, sizeof tmp, "%s~", path);
    size_t n = strlen(text);
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600), r = -1;
    if (fd >= 0) {
        r = write(fd, text, n) == (ssize_t)n ? 0 : -1;
        close(fd);
    }
    if (r < 0 || rename(tmp, path) < 0) {
        LOGE("cannot write %s: %s", path, strerror(errno));
        unlink(tmp);
        return -1;
    }
    return 0;
}

static void save_meta(entry_t *e, int as_empty)
{
    char path[4096], file[600];
    struct stat st;
    data_path(e, "", file);
    if (!e->n || path_of(e->n, path, sizeof path) < 0 || stat(file, &st) < 0)
        return;
    cJSON *j = cJSON_CreateObject();
    cJSON_AddStringToObject(j, "path", path);
    cJSON_AddNumberToObject(j, "base", (double)e->base);
    cJSON_AddNumberToObject(j, "size", (double)e->csize);
    cJSON_AddNumberToObject(j, "mtime", (double)e->n->mtime);
    cJSON_AddNumberToObject(j, "id", (double)e->n->ino);
    cJSON_AddNumberToObject(j, "used", (double)e->used);
    cJSON_AddBoolToObject(j, "exec", e->n->exec);
    cJSON_AddBoolToObject(j, "dirty", e->dirty);
    cJSON_AddBoolToObject(j, "full", e->full && !as_empty);
    /* if it is another one after a crash, the contents are not what this says */
    char at[60];
    snprintf(at, sizeof at, "%lld.%09ld", (long long)st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
    cJSON_AddStringToObject(j, "at", at);
    if (!e->full && !as_empty) {
        size_t n = (e->pieces + 7) / 8;
        char *hex = malloc(n * 2 + 1);
        rd_hex(e->have, n, hex);
        cJSON_AddStringToObject(j, "have", hex);
        free(hex);
    }
    char *t = cJSON_PrintUnformatted(j);
    cJSON_Delete(j);
    data_path(e, ".m", file);
    write_file(file, t);
    free(t);
}

static void link_entry(entry_t *e)
{
    if ((e->next = S.entries))
        e->next->prev = e;
    S.entries = e;
}

static entry_t *new_entry(node_t *n)
{
    entry_t *e = calloc(1, sizeof *e);
    uint8_t r[8];
    rd_random(r, 8);
    rd_hex(r, 8, e->id);
    e->fd = -1;
    e->base = n->srv;
    e->csize = n->size;
    e->full = !n->size;
    e->pieces = pieces_of(n->size);
    e->have = calloc(1, e->pieces / 8 + 1);
    e->run = 1;
    pthread_mutex_init(&e->io, NULL);
    e->n = n;
    n->e = e;
    link_entry(e);
    return e;
}

static int hold(entry_t *e)
{
    if (e->fd < 0) {
        char f[600];
        data_path(e, "", f);
        e->fd = open(f, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        struct stat st;
        if (e->fd < 0)
            return -errno;
        if (!e->full && fstat(e->fd, &st) == 0 && st.st_size != e->csize && ftruncate(e->fd, (off_t)e->csize) < 0) {
            int r = -errno;
            close(e->fd);
            e->fd = -1;
            return r;
        }
    }
    e->refs++;
    return 0;
}

/* Forgets the contents. Nobody may hold them. */
static void drop_entry(entry_t *e)
{
    char f[600];
    data_path(e, ".m", f);
    unlink(f);
    data_path(e, "", f);
    unlink(f);
    if (e->n)
        e->n->e = NULL;
    if (e->prev)
        e->prev->next = e->next;
    else
        S.entries = e->next;
    if (e->next)
        e->next->prev = e->prev;
    if (e->fd >= 0)
        close(e->fd);
    pthread_mutex_destroy(&e->io);
    free(e->have);
    free(e);
}

static void release(entry_t *e)
{
    if (--e->refs > 0)
        return;
    close(e->fd);
    e->fd = -1;
    if (!e->n)
        drop_entry(e);
}

/* The node goes away; contents that are open live on until they are closed. */
static void free_node(node_t *n)
{
    entry_t *e = n->e;
    if (n->parent)
        unlink_node(n);
    if (e) {
        char f[600];
        data_path(e, ".m", f); /* now, so that a crash does not bring it back; who has it open can go on */
        unlink(f);
        data_path(e, "", f);
        unlink(f);
        e->n = NULL;
        n->e = NULL;
        e->dirty = 0;
        if (!e->refs)
            drop_entry(e);
    }
    drop_id(n);
    size_t g = S.ngone++ % RD_ARRAY_LEN(S.gone);
    S.gone[g].ino = n->ino;
    S.gone[g].change = ++S.changes;
    if (S.conf.on_change)
        S.conf.on_change();
    free(n->name);
    free(n);
}

/* ---------------- the journal ---------------- */

static void journal_line(const cJSON *j)
{
    char *t = cJSON_PrintUnformatted(j);
    size_t n = strlen(t);
    t = realloc(t, n + 2);
    t[n] = '\n';
    if (write(S.journal, t, n + 1) != (ssize_t)n + 1)
        LOGE("cannot write the journal: %s", strerror(errno));
    free(t);
}

static cJSON *with_path(const node_t *n, const char *key)
{
    char p[4096];
    cJSON *d = cJSON_CreateObject();
    path_of(n, p, sizeof p);
    cJSON_AddStringToObject(d, key, p);
    return d;
}

static void push_op(const char *type, cJSON *d)
{
    op_t *o = calloc(1, sizeof *o);
    o->n = ++S.last_n;
    o->type = rd_strdup(type);
    o->d = d;
    *S.ops_tail = o;
    S.ops_tail = &o->next;
    cJSON *j = cJSON_CreateObject();
    cJSON_AddNumberToObject(j, "n", (double)o->n);
    cJSON_AddStringToObject(j, "op", type);
    cJSON_AddItemReferenceToObject(j, "d", d);
    journal_line(j);
    cJSON_Delete(j);
    pthread_cond_broadcast(&S.cv);
}

static void pop_op(void)
{
    op_t *o = S.ops;
    if (!(S.ops = o->next)) {
        S.ops_tail = &S.ops;
        if (ftruncate(S.journal, 0) < 0) /* it is opened for appending */
            LOGE("cannot shorten the journal");
    } else {
        cJSON *j = cJSON_CreateObject();
        cJSON_AddNumberToObject(j, "done", (double)o->n);
        journal_line(j);
        cJSON_Delete(j);
    }
    free(o->type);
    cJSON_Delete(o->d);
    free(o);
    S.last_op_ms = rd_mono_ms();
}

/* ---------------- what the NAS says ---------------- */

static int keeps(const node_t *n) /* something in here is not on the NAS yet */
{
    if (!n->dir)
        return n->e && (n->e->dirty || n->e->uploading);
    for (node_t *c = n->child; c; c = c->next)
        if (keeps(c))
            return 1;
    return 0;
}

static void gone(node_t *n)
{
    if (fixed(n))
        return;
    if (n->dir) {
        int keep = keeps(n);
        if (keep) /* removed there, but changed here: the change is worth more */
            push_op("fs.mkdir", with_path(n, "path"));
        for (node_t *c = n->child, *next; c; c = next) {
            next = c->next;
            gone(c);
        }
        if (keep)
            return;
    } else if (keeps(n)) {
        return;
    }
    free_node(n);
}

static void there(const cJSON *a)
{
    const char *path = cJSON_GetStringValue(cJSON_GetArrayItem(a, 0)), *name;
    double size = cJSON_GetNumberValue(cJSON_GetArrayItem(a, 1)), mtime = cJSON_GetNumberValue(cJSON_GetArrayItem(a, 2));
    int dir = size < 0, exec = cJSON_IsNumber(cJSON_GetArrayItem(a, 4));
    if (!path || !yy_path_ok(path) || !path[1])
        return;
    node_t *p = parent_of(path, &name), *n;
    if (!p) /* its folder comes later, or was removed here */
        return;
    n = child(p, name, strlen(name));
    if (n && n->dir != dir) {
        if (keeps(n))
            return;
        gone(n);
        n = NULL;
    }
    if (!n)
        n = add_node(p, name, strlen(name), dir);
    n->seen = S.seen;
    if (n->e && (n->e->dirty || n->e->uploading))
        return; /* ours is newer; the upload finds out if there are two versions */
    if (dir ? !n->srv : n->srv != (int64_t)mtime || n->mtime != (int64_t)mtime || n->size != (int64_t)size || n->exec != exec)
        touched(n);
    n->mtime = (int64_t)mtime;
    n->exec = exec;
    n->srv = dir ? 1 : n->mtime;
    n->size = dir ? 0 : (int64_t)size;
    if (n->e)
        n->e->stale = n->e->base != n->srv || n->e->csize != n->size;
}

static void remove_unseen(node_t *n)
{
    for (node_t *c = n->child, *next; c; c = next) {
        next = c->next;
        if (c->seen != S.seen && c->srv)
            gone(c);
        else if (c->dir)
            remove_unseen(c);
    }
}

/* What came in while we were busy, all at once: a file that was removed and is there again was only replaced. */
static void apply_changes(cJSON *d, unsigned at)
{
    cJSON *e;
    if (msg_bool(d, "all", 0))
        S.need_tree = 1;
    cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(d, "del")) {
        node_t *n = cJSON_IsString(e) && yy_path_ok(e->valuestring) ? lookup(e->valuestring) : NULL;
        if (n && n->set >= at) {
            if (n->dir) /* but what is in it may be different */
                S.need_tree = 1;
        } else if (n && n->srv) {
            gone(n);
        }
    }
    cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(d, "set"))
        there(e);
}

static void drop_held(void)
{
    for (held_t *h; (h = S.held);) {
        S.held = h->next;
        cJSON_Delete(h->d);
        free(h);
    }
    S.held_tail = &S.held;
}

void yy_on_online(int online)
{
    lock();
    S.offline_ms = online ? 0 : rd_mono_ms();
    if (online) {
        S.need_tree = 1;
        drop_held();
        for (entry_t *e = S.entries; e; e = e->next)
            e->retry_ms = 0;
    }
    pthread_cond_broadcast(&S.cv);
    unlock();
}

void yy_on_changed(cJSON *d)
{
    held_t *h = calloc(1, sizeof *h);
    h->d = d;
    lock();
    *S.held_tail = h;
    S.held_tail = &h->next;
    pthread_cond_broadcast(&S.cv);
    unlock();
}

/* ---------------- fetching contents ---------------- */

static moving_t *moving_new(const char *path, int up, int64_t size)
{
    moving_t *m = calloc(1, sizeof *m);
    snprintf(m->path, sizeof m->path, "%s", path);
    m->up = up;
    m->size = size;
    m->next = S.moving;
    S.moving = m;
    return m;
}

static void moving_end(moving_t *m)
{
    for (moving_t **pp = &S.moving; *pp; pp = &(*pp)->next)
        if (*pp == m) {
            *pp = m->next;
            break;
        }
    free(m);
}

static void evict(double limit);

/* Under the lock. */
static int room_for(int64_t bytes)
{
    struct statvfs v;
    for (int i = 0; i < 2; i++) {
        if (statvfs(S.conf.state, &v) < 0 || (double)v.f_bavail * (double)v.f_frsize > (double)bytes + S.conf.min_free)
            return 1;
        if (!i)
            evict(0);
    }
    trouble("This computer", "the disk is nearly full, so nothing more is downloaded");
    return 0;
}

static cJSON *read_args(const char *path, int64_t off, int64_t len)
{
    cJSON *d = cJSON_CreateObject();
    cJSON_AddStringToObject(d, "path", path);
    cJSON_AddNumberToObject(d, "offset", (double)off);
    cJSON_AddNumberToObject(d, "length", (double)len);
    return d;
}

/* A short break is waited for. After ten seconds programs get an error at once instead of hanging. */
static int connected(void)
{
    lock();
    uint64_t away = S.offline_ms ? rd_mono_ms() - S.offline_ms : 0;
    unlock();
    return net_wait(away < 10000 ? (int)(10000 - away) : 0);
}

/* Reads a stretch of a certain version. 0, -EAGAIN = there is another version now (told in *mtime, *size), -errno. */
static int fetch(const char *path, int fd, int64_t off, int64_t len, int64_t *mtime, int64_t *size)
{
    char err[200];
    cJSON *ack;
    int r = NET_LOST;
    for (int i = 0; r == NET_LOST && i < 5 && connected(); i++)
        r = net_read("fs.read", read_args(path, off, len), fd, off, NULL, NULL, &ack, err, sizeof err);
    if (r != NET_OK) {
        if (r == NET_NO)
            LOGW("%s: %s", path, err);
        return -EIO;
    }
    int64_t m = (int64_t)msg_num(ack, "mtime", 0), s = (int64_t)msg_num(ack, "size", -1);
    cJSON_Delete(ack);
    r = m == *mtime && s == *size ? 0 : -EAGAIN;
    *mtime = m;
    *size = s;
    return r;
}

/* Makes the new version from the blocks of the old one and the ones that differ. e->io is held, S.mu is not. */
static int build(entry_t *e, const char *path, int fd, int64_t *mtime, int64_t *size, moving_t *mv)
{
    char err[200];
    uint8_t *want = NULL, *old = NULL, *buf = NULL, h[32];
    size_t bytes = 0, wn, on = 0;
    cJSON *ack = NULL, *d = cJSON_CreateObject();
    int r = -EIO;
    yy_find_t *f = NULL;
    cJSON_AddStringToObject(d, "path", path);
    if (net_read("fs.blocks", d, -1, 0, &want, &bytes, &ack, err, sizeof err) != NET_OK)
        return -EIO;
    int64_t m = (int64_t)msg_num(ack, "mtime", 0), s = (int64_t)msg_num(ack, "size", -1);
    cJSON_Delete(ack);
    wn = bytes / YY_REC;
    *mtime = m;
    *size = s;
    if (bytes % YY_REC || !yy_blocks_ok(want, wn, s) || !(old = yy_blocks_of(e->fd, e->csize, &on, NULL)))
        goto out;
    f = yy_find_new(old, on);
    buf = malloc(YY_BLOCK_MAX);
    int64_t off = 0, gap = 0; /* gap: this many bytes before off are still to be fetched */
    for (size_t i = 0; i <= wn; i++) {
        const uint8_t *rec = want + i * YY_REC;
        uint32_t l = i < wn ? rd_get_be32(rec) : 0;
        int64_t at = i < wn ? yy_find(f, rec) : -1;
        int same = at >= 0 && pread(e->fd, buf, l, (off_t)at) == (ssize_t)l && (rd_sha256(buf, l, h), !memcmp(h, rec + 4, 32));
        if (gap && (same || i == wn || gap >= MAX_RUN * PIECE)) {
            if ((r = fetch(path, fd, off - gap, gap, mtime, size)) < 0)
                goto out;
            mv->done += gap;
            gap = 0;
        }
        if (same && pwrite(fd, buf, l, (off_t)off) != (ssize_t)l) {
            r = -errno;
            goto out;
        }
        if (!same)
            gap += l;
        off += l;
    }
    /* and is it right? */
    r = 0;
    off = 0;
    for (size_t i = 0; i < wn && !r; i++) {
        const uint8_t *rec = want + i * YY_REC;
        uint32_t l = rd_get_be32(rec);
        if (pread(fd, buf, l, (off_t)off) != (ssize_t)l || (rd_sha256(buf, l, h), memcmp(h, rec + 4, 32)))
            r = -EAGAIN;
        off += l;
    }
out:
    yy_find_free(f);
    free(buf);
    free(old);
    free(want);
    return r;
}

/* Replaces an old version by the present one. e->io is held. */
static int refresh(entry_t *e)
{
    char path[4096], file[600], neu[600];
    lock();
    if (!e->n || e->dirty || !e->stale) {
        unlock();
        return 0;
    }
    int64_t mtime = e->n->srv, size = e->n->size;
    int same = e->full && e->csize >= COMPARE_FROM && size >= COMPARE_FROM;
    path_of(e->n, path, sizeof path);
    data_path(e, "", file);
    data_path(e, ".new", neu);
    if (!room_for(same ? size : 0)) {
        unlock();
        return -ENOSPC;
    }
    moving_t *mv = moving_new(path, 0, size);
    unlock();
    int fd = open(neu, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0600), r = -EIO;
    if (fd >= 0 && same)
        r = build(e, path, fd, &mtime, &size, mv);
    int whole = r == 0;
    if (whole)
        LOGI("%s: got %lld of %lld bytes", path, (long long)mv->done, (long long)size);
    if (fd >= 0 && r < 0) /* from nothing, piece by piece */
        r = ftruncate(fd, 0) < 0 || ftruncate(fd, (off_t)size) < 0 ? -errno : 0;
    lock();
    moving_end(mv);
    if (r == 0) {
        save_meta(e, 1);
        if (rename(neu, file) < 0 || dup2(fd, e->fd) < 0 || fcntl(e->fd, F_SETFD, FD_CLOEXEC) < 0)
            r = -errno;
    }
    if (r == 0) {
        e->csize = size;
        e->base = mtime;
        e->pieces = pieces_of(size);
        free(e->have);
        e->have = calloc(1, e->pieces / 8 + 1);
        e->full = whole || !size;
        e->next_piece = 0;
        e->run = 1;
        if (e->n) { /* the newest we know */
            if (mtime > e->n->srv) {
                e->n->srv = e->n->mtime = mtime;
                e->n->size = size;
                touched(e->n);
            }
            e->stale = e->n->srv != mtime || e->n->size != size;
        }
        save_meta(e, 0);
    } else {
        unlink(neu);
    }
    unlock();
    if (fd >= 0)
        close(fd);
    return r;
}

/* Brings what is missing of [off, off + len). e->io is held, S.mu is not. */
static int ensure(entry_t *e, int64_t off, int64_t len)
{
    for (int tries = 0; tries < 8;) {
        char path[4096];
        lock();
        if (e->dirty || (e->full && !e->stale) || !e->n) {
            int r = e->dirty || e->full ? 0 : -EIO;
            unlock();
            return r;
        }
        if (e->stale) {
            unlock();
            int r = refresh(e);
            if (r < 0)
                return r;
            tries++;
            continue;
        }
        size_t p = (size_t)(off / PIECE), last = (size_t)((RD_MIN(off + len, e->csize) + PIECE - 1) / PIECE);
        while (p < last && has(e, p))
            p++;
        if (p >= last) {
            unlock();
            return 0;
        }
        e->run = p == e->next_piece ? RD_MIN(e->run * 2, (size_t)MAX_RUN) : 1; /* from start to end: more at once */
        size_t end = p;
        while (end < e->pieces && !has(e, end) && end - p < RD_MAX(e->run, RD_MIN(last - p, (size_t)MAX_RUN)))
            end++;
        int64_t from = (int64_t)p * PIECE, n = RD_MIN((int64_t)end * PIECE, e->csize) - from, mtime = e->base, size = e->csize;
        path_of(e->n, path, sizeof path);
        if (!room_for(n)) {
            unlock();
            return -ENOSPC;
        }
        moving_t *mv = moving_new(path, 0, size);
        mv->done = from;
        unlock();
        int r = fetch(path, e->fd, from, n, &mtime, &size);
        lock();
        moving_end(mv);
        if (r == 0) {
            int all = 1;
            for (size_t i = p; i < end; i++)
                e->have[i / 8] |= (uint8_t)(1 << (i % 8));
            e->next_piece = end;
            for (size_t i = 0; i < e->pieces && all; i++)
                all = has(e, i);
            e->full = all;
        } else if (r == -EAGAIN && e->n && !e->dirty) {
            e->n->srv = e->n->mtime = mtime;
            e->n->size = size;
            touched(e->n);
            e->stale = 1;
            tries++;
        }
        unlock();
        if (r < 0 && r != -EAGAIN)
            return r;
    }
    return -EIO;
}

/* ---------------- changing contents ---------------- */

/* The first change: noted before it happens, so that a crash cannot make us forget it. Under the lock. */
static void make_dirty(entry_t *e)
{
    if (e->dirty)
        return;
    e->dirty = 1;
    e->full = 1;
    e->stale = 0;
    save_meta(e, 0);
}

static void changed(entry_t *e, int64_t size)
{
    int64_t now = (int64_t)rd_now_ms();
    e->gen++;
    e->write_ms = rd_mono_ms();
    e->retry_ms = 0;
    if (e->n) {
        e->n->size = size;
        e->n->mtime = now > e->base ? now : e->base + 1;
        touched(e->n);
    }
}

ssize_t yy_read(yy_file_t *f, void *buf, size_t n, int64_t off)
{
    entry_t *e = f->e;
    lock();
    int64_t end = e->dirty || !e->n ? INT64_MAX : e->csize;
    int ok = e->dirty || (e->full && !e->stale) || !e->n;
    if (!ok && !e->stale && off < end) {
        ok = 1;
        for (int64_t p = off / PIECE; p * PIECE < RD_MIN(off + (int64_t)n, end) && ok; p++)
            ok = has(e, (size_t)p);
    }
    unlock();
    if (!ok) {
        pthread_mutex_lock(&e->io);
        int r = ensure(e, off, (int64_t)n);
        pthread_mutex_unlock(&e->io);
        if (r < 0)
            return r;
    }
    ssize_t r = pread(e->fd, buf, n, (off_t)off);
    return r < 0 ? -errno : r;
}

ssize_t yy_write(yy_file_t *f, const void *buf, size_t n, int64_t off, int append)
{
    entry_t *e = f->e;
    struct stat st;
    pthread_mutex_lock(&e->io);
    ssize_t r = ensure(e, 0, INT64_MAX / 2);
    if (r == 0) {
        lock();
        make_dirty(e);
        unlock();
        if (append && fstat(e->fd, &st) == 0)
            off = st.st_size;
        r = pwrite(e->fd, buf, n, (off_t)off);
        if (r < 0)
            r = -errno;
        fstat(e->fd, &st);
        lock();
        changed(e, st.st_size);
        unlock();
    }
    pthread_mutex_unlock(&e->io);
    return r;
}

int yy_truncate(yy_file_t *f, int64_t size)
{
    entry_t *e = f->e;
    pthread_mutex_lock(&e->io);
    int r = size ? ensure(e, 0, INT64_MAX / 2) : 0;
    if (r == 0) {
        lock();
        if (!e->dirty && e->n && !size)
            e->base = e->n->srv; /* nothing of the old version matters */
        if (size)
            make_dirty(e);
        if (ftruncate(e->fd, (off_t)size) < 0) { /* to nothing: first, since the old contents may not be here */
            r = -errno;
        } else {
            make_dirty(e);
            changed(e, size);
        }
        unlock();
    }
    pthread_mutex_unlock(&e->io);
    return r;
}

int yy_sync(yy_file_t *f)
{
    char m[600];
    int r = fdatasync(f->e->fd) < 0 ? -errno : 0;
    lock();
    save_meta(f->e, 0);
    data_path(f->e, ".m", m);
    int fd = open(m, O_RDONLY | O_CLOEXEC), j = S.journal;
    unlock();
    if (fd >= 0) {
        fsync(fd);
        close(fd);
    }
    fdatasync(j);
    return r;
}

static yy_info_t info(const node_t *n) { return (yy_info_t){ n->dir, n->exec, n->size, n->mtime, n->ino, n->parent ? n->parent->ino : 0 }; }

void yy_fstat(yy_file_t *f, yy_info_t *out)
{
    struct stat st;
    memset(out, 0, sizeof *out);
    lock();
    if (f->e->n) {
        *out = info(f->e->n);
    } else if (fstat(f->e->fd, &st) == 0) {
        out->size = st.st_size;
        out->mtime = (int64_t)st.st_mtim.tv_sec * 1000;
    }
    unlock();
}

/* ---------------- files and folders ---------------- */

int yy_ready(void)
{
    lock();
    int r = S.ready;
    unlock();
    return r;
}

int yy_stat(const char *path, yy_info_t *out)
{
    lock();
    node_t *n = lookup(path[1] ? path : "");
    if (n)
        *out = info(n);
    unlock();
    return n ? 0 : -ENOENT;
}

static int stays_here(const char *name, size_t l)
{
    char b[256];
    if (l >= sizeof b)
        return 0;
    snprintf(b, sizeof b, "%.*s", (int)l, name);
    for (int i = 0; i < S.nlocal; i++)
        if (!fnmatch(S.local[i], b, 0))
            return 1;
    return 0;
}

int yy_local(const char *path, char *real, size_t cap)
{
    for (const char *p = path; *p;) {
        size_t l = strcspn(++p, "/");
        if (l && stays_here(p, l)) {
            char upto[4096];
            snprintf(upto, sizeof upto, "%.*s", (int)(p + l - path), path);
            lock();
            int on_nas = lookup(upto) != NULL; /* put there by someone else */
            unlock();
            if (!on_nas) {
                snprintf(real, cap, "%s/local%s", S.conf.state, path);
                return 1;
            }
        }
        p += l;
    }
    return 0;
}

int yy_list(const char *path, void (*fn)(void *, const char *, const yy_info_t *), void *ud)
{
    char dir[4700];
    lock();
    node_t *d = lookup(path[1] ? path : "");
    int r = !d ? -ENOENT : d->dir ? 0 : -ENOTDIR;
    for (node_t *c = r ? NULL : d->child; c; c = c->next) {
        yy_info_t i = info(c);
        fn(ud, c->name, &i);
    }
    snprintf(dir, sizeof dir, "%s/local%s", S.conf.state, path);
    DIR *l = r ? NULL : opendir(dir);
    for (struct dirent *e; l && (e = readdir(l));)
        if (stays_here(e->d_name, strlen(e->d_name)) && !child(d, e->d_name, strlen(e->d_name)))
            fn(ud, e->d_name, NULL);
    if (l)
        closedir(l);
    unlock();
    return r;
}

int yy_open(const char *path, int flags, int exec, yy_file_t **out)
{
    const char *name;
    int r = 0, made = 0;
    lock();
    node_t *n = lookup(path), *p;
    if (n && n->dir)
        r = -EISDIR;
    else if (n && (flags & O_CREAT) && (flags & O_EXCL))
        r = -EEXIST;
    else if (!n && !(flags & O_CREAT))
        r = -ENOENT;
    else if (!n && !yy_path_ok(path))
        r = -EINVAL;
    else if (!n && !(p = parent_of(path, &name)))
        r = -ENOENT;
    else if (!n) {
        n = add_node(p, name, strlen(name), 0);
        n->exec = exec;
        made = 1;
    }
    entry_t *e = r ? NULL : n->e ? n->e : new_entry(n);
    if (e && (r = hold(e)) < 0 && made)
        free_node(n);
    if (!r) {
        e->opens++;
        e->used = (int64_t)time(NULL);
        if (made) {
            make_dirty(e);
            changed(e, 0);
        }
    }
    unlock();
    if (r)
        return r;
    *out = calloc(1, sizeof **out);
    (*out)->e = e;
    if ((flags & O_TRUNC) && !made && (r = yy_truncate(*out, 0)) < 0)
        yy_close(*out);
    return r;
}

void yy_close(yy_file_t *f)
{
    entry_t *e = f->e;
    lock();
    e->opens--;
    e->used = (int64_t)time(NULL);
    if (e->n && !e->opens)
        save_meta(e, 0);
    release(e);
    pthread_cond_broadcast(&S.cv);
    unlock();
    free(f);
}

int yy_mkdir(const char *path)
{
    const char *name;
    int r = 0;
    if (!yy_path_ok(path))
        return -EINVAL;
    lock();
    node_t *p = parent_of(path, &name);
    if (!p)
        r = -ENOENT;
    else if (child(p, name, strlen(name)))
        r = -EEXIST;
    else {
        node_t *n = add_node(p, name, strlen(name), 1);
        n->srv = 1;
        push_op("fs.mkdir", with_path(n, "path"));
    }
    unlock();
    return r;
}

static int local_names(const char *path) /* 1: something in there stays on this computer */
{
    char dir[4700];
    int r = 0;
    snprintf(dir, sizeof dir, "%s/local%s", S.conf.state, path);
    DIR *l = opendir(dir);
    for (struct dirent *e; l && !r && (e = readdir(l));)
        r = stays_here(e->d_name, strlen(e->d_name));
    if (l)
        closedir(l);
    return r;
}

static int remove_dir(node_t *n)
{
    char path[4096];
    path_of(n, path, sizeof path);
    if (!n->dir)
        return -ENOTDIR;
    if (fixed(n))
        return -EPERM;
    if (n->child || local_names(path))
        return -ENOTEMPTY;
    cJSON *d = with_path(n, "path");
    cJSON_AddBoolToObject(d, "empty", 1);
    push_op("fs.remove", d);
    free_node(n);
    return 0;
}

int yy_rmdir(const char *path)
{
    lock();
    node_t *n = lookup(path);
    int r = n ? remove_dir(n) : -ENOENT;
    unlock();
    return r;
}

/* Waits until this file is not being uploaded, so that we know what the NAS has. The node may be gone afterwards. */
static void settle(const char *path, int stop)
{
    node_t *n;
    for (int i = 0; (n = lookup(path)) && n->e && n->e->uploading; i++) {
        if (i == 3) {
            n->e->stop = stop;
            net_poke();
        }
        wait_ms(100);
    }
}

int yy_unlink(const char *path)
{
    lock();
    settle(path, 2);
    node_t *n = lookup(path);
    int r = !n ? -ENOENT : n->dir ? -EISDIR : 0;
    if (!r) {
        if (n->srv) {
            cJSON *d = with_path(n, "path");
            cJSON_AddNumberToObject(d, "base", (double)n->srv);
            push_op("fs.remove", d);
        }
        free_node(n);
    }
    unlock();
    return r;
}

static void save_below(node_t *n)
{
    if (n->e)
        save_meta(n->e, 0);
    for (node_t *c = n->child; c; c = c->next)
        save_below(c);
}

int yy_rename(const char *from, const char *to, int noreplace)
{
    const char *name;
    int r = 0;
    if (!yy_path_ok(to))
        return -EINVAL;
    lock();
    settle(from, 1);
    settle(to, 2);
    node_t *s = lookup(from), *t = lookup(to), *p = parent_of(to, &name);
    for (node_t *x = p; x && !r; x = x->parent)
        if (x == s)
            r = -EINVAL; /* into itself */
    if (r)
        ;
    else if (!s || !p)
        r = -ENOENT;
    else if (s == t)
        ;
    else if (fixed(s) || (t && fixed(t)))
        r = -EPERM;
    else if (t && noreplace)
        r = -EEXIST;
    else if (t && t->dir != s->dir)
        r = t->dir ? -EISDIR : -ENOTDIR;
    else if (t && t->dir)
        r = remove_dir(t), t = NULL;
    if (r || s == t) {
        unlock();
        return r;
    }
    int64_t over = t ? t->srv : 0;
    if (t)
        free_node(t);
    if (s->srv) {
        cJSON *d = with_path(s, "from");
        cJSON_AddStringToObject(d, "to", to);
        if (over)
            cJSON_AddNumberToObject(d, "replace", (double)over);
        push_op("fs.move", d);
    } else { /* the NAS never saw it: it becomes the new version of what was there */
        s->srv = over;
        if (s->e)
            s->e->base = over;
    }
    unlink_node(s);
    free(s->name);
    s->name = rd_strdup(name);
    link_node(s, p);
    save_below(s);
    if (s->dir) {
        char a[4700], b[4700];
        snprintf(a, sizeof a, "%s/local%s", S.conf.state, from);
        snprintf(b, sizeof b, "%s/local%s", S.conf.state, to);
        if (access(a, F_OK) == 0) {
            char up[4700];
            snprintf(up, sizeof up, "%.*s", (int)(strrchr(b, '/') - b), b);
            rd_mkdirs(up, 0700);
            if (rename(a, b) < 0)
                LOGW("cannot move %s: %s", a, strerror(errno));
        }
    }
    unlock();
    return 0;
}

int yy_attr(const char *path, int64_t mtime, int exec)
{
    lock();
    settle(path, 1);
    node_t *n = lookup(path);
    if (!n || n->dir) {
        unlock();
        return n ? 0 : -ENOENT;
    }
    int same = (exec < 0 || exec == n->exec) && (!mtime || mtime == n->mtime);
    if (exec >= 0)
        n->exec = exec;
    if (mtime)
        n->mtime = mtime;
    if (n->srv && !same) {
        cJSON *d = with_path(n, "path");
        cJSON_AddNumberToObject(d, "base", (double)n->srv);
        if (exec >= 0)
            cJSON_AddBoolToObject(d, "exec", exec);
        if (mtime && !(n->e && n->e->dirty)) { /* otherwise it goes with the upload */
            cJSON_AddNumberToObject(d, "mtime", (double)mtime);
            n->srv = mtime;
            if (n->e && !n->e->stale)
                n->e->base = mtime;
        }
        push_op("fs.attr", d);
    }
    if (n->e && !same)
        save_meta(n->e, 0);
    if (!same)
        touched(n);
    unlock();
    return 0;
}

/* ---------------- for systems that keep copies themselves ---------------- */

int yy_by_id(uint64_t ino, char *path, size_t cap, yy_info_t *out)
{
    lock();
    node_t *n = by_id(ino);
    int r = n && path_of(n, path, cap) == 0 ? 0 : -ENOENT;
    if (!r)
        *out = info(n);
    if (!r && !*path)
        snprintf(path, cap, "/");
    unlock();
    return r;
}

int yy_put(const char *path, int fd, int64_t was, int64_t mtime, int exec)
{
    yy_file_t *f;
    int r = yy_open(path, O_CREAT | (was ? 0 : O_EXCL), exec, &f), other = 0;
    if (r < 0)
        return r;
    entry_t *e = f->e;
    size_t cap = 1 << 20;
    uint8_t *buf = malloc(cap);
    int64_t off = 0;
    ssize_t n;
    lock();
    if (e->n && was && was != e->n->mtime)
        other = 1;
    unlock();
    r = yy_truncate(f, 0);
    if (other) { /* the NAS compares, and gives ours another name */
        lock();
        e->base = was;
        save_meta(e, 0);
        unlock();
    }
    while (!r && (n = pread(fd, buf, cap, (off_t)off)) != 0) {
        ssize_t w = n < 0 ? -errno : yy_write(f, buf, (size_t)n, off, 0);
        if (w < 0)
            r = (int)w;
        off += n;
    }
    free(buf);
    lock();
    if (!r && e->n) {
        e->n->exec = exec;
        if (mtime > 0)
            e->n->mtime = mtime != e->base ? mtime : mtime + 1;
        e->gen++;
        touched(e->n);
    }
    unlock();
    int s = r ? 0 : yy_sync(f);
    yy_close(f);
    return r ? r : s;
}

int yy_waiting(const char *path)
{
    lock();
    node_t *n = lookup(path);
    int r = n && n->e && n->e->dirty;
    unlock();
    return r;
}

static void place(char out[40]) { snprintf(out, 40, "%s-%llu", S.born, (unsigned long long)S.changes); }

void yy_place(char out[40])
{
    lock();
    place(out);
    unlock();
}

typedef struct { void (*fn)(void *, uint64_t, const char *, const yy_info_t *); void *ud; uint64_t from; } since_t;

static void changed_below(const node_t *n, const since_t *s, int all)
{
    for (const node_t *c = n->child; c; c = c->next) {
        if (all || c->change > s->from) {
            char p[4096];
            yy_info_t i = info(c);
            if (path_of(c, p, sizeof p) == 0)
                s->fn(s->ud, c->ino, p, &i);
        }
        changed_below(c, s, all);
    }
}

int yy_changes(const char *from, void (*fn)(void *, uint64_t, const char *, const yy_info_t *), void *ud, char next[40])
{
    size_t l = strlen(S.born), n = RD_ARRAY_LEN(S.gone);
    if (!from) {
        since_t all = { fn, ud, 0 };
        lock();
        changed_below(&S.root, &all, 1);
        place(next);
        unlock();
        return 0;
    }
    since_t s = { fn, ud, strtoull(strlen(from) > l ? from + l + 1 : "", NULL, 10) };
    lock();
    uint64_t ng = RD_ARRAY_LEN(S.gaps), g0 = S.ngaps > ng ? S.ngaps - ng : 0;
    int r = strncmp(from, S.born, l) || from[l] != '-' || s.from > S.changes || (S.ngone > n && S.gone[S.ngone % n].change > s.from) ? -ESTALE : 0;
    for (uint64_t i = g0; !r && i < S.ngaps; i++) /* we were stopped before that change was written down */
        if ((s.from > S.gaps[i % ng] && s.from < S.gaps[i % ng] + GAP) || (i == g0 && g0 && s.from < S.gaps[i % ng]))
            r = -ESTALE;
    for (uint64_t i = S.ngone > n ? S.ngone - n : 0; !r && i < S.ngone; i++)
        if (S.gone[i % n].change > s.from && !by_id(S.gone[i % n].ino))
            fn(ud, S.gone[i % n].ino, NULL, NULL);
    if (!r)
        changed_below(&S.root, &s, 0);
    place(next);
    unlock();
    return r;
}

void yy_space(double *total, double *nfree)
{
    lock();
    *total = S.total;
    *nfree = S.free;
    unlock();
}

/* ---------------- keeping the cache small ---------------- */

static int by_use(const void *a, const void *b)
{
    const entry_t *x = *(entry_t *const *)a, *y = *(entry_t *const *)b;
    return x->used < y->used ? -1 : x->used > y->used;
}

/* Only copies that the NAS has too, and that nobody has open. */
static int removable(const entry_t *e) { return !e->refs && !e->dirty && !e->uploading; }

static void evict(double limit)
{
    size_t n = 0, i = 0;
    int64_t now = (int64_t)time(NULL);
    double total = 0;
    for (entry_t *e = S.entries; e; e = e->next)
        n++;
    entry_t **all = malloc((n + 1) * sizeof *all);
    double *size = malloc((n + 1) * sizeof *size);
    for (entry_t *e = S.entries; e; e = e->next)
        all[i++] = e;
    qsort(all, n, sizeof *all, by_use);
    for (i = 0; i < n; i++) {
        struct stat st;
        char f[600];
        data_path(all[i], "", f);
        size[i] = stat(f, &st) == 0 ? (double)st.st_blocks * 512 : 0;
        total += size[i];
    }
    for (i = 0; i < n; i++) {
        int old = (double)(now - all[i]->used) > S.conf.keep_s;
        /* the last one used stays, even if it alone is too large: otherwise it would be downloaded again and again */
        if (removable(all[i]) && (old || (total > limit && (i + 1 < n || limit <= 0)))) {
            total -= size[i];
            drop_entry(all[i]);
        }
    }
    S.cached = (int64_t)total;
    free(all);
    free(size);
}

int yy_free_up(void)
{
    lock();
    evict(0);
    unlock();
    return 0;
}

/* ---------------- to the NAS ---------------- */

static entry_t *pick(void)
{
    uint64_t now = rd_mono_ms();
    if (!S.ready || S.need_tree || S.fetching || S.ops || !net_online())
        return NULL;
    for (entry_t *e = S.entries; e; e = e->next)
        if (e->dirty && !e->uploading && e->n && now >= e->retry_ms && now - e->write_ms >= (e->opens ? 2000 : 200))
            return e;
    return NULL;
}

static void *uploader(void *arg)
{
    lock();
    while (!S.stop) {
        entry_t *e = pick();
        if (!e || hold(e) < 0) {
            wait_ms(e ? 1000 : 200);
            continue;
        }
        char path[4096], err[300] = "";
        path_of(e->n, path, sizeof path);
        uint64_t gen = e->gen;
        int64_t size = e->n->size, mtime = e->n->mtime;
        cJSON *d = cJSON_CreateObject(), *node = NULL;
        cJSON_AddStringToObject(d, "path", path);
        cJSON_AddNumberToObject(d, "mtime", (double)mtime);
        cJSON_AddNumberToObject(d, "base", (double)e->base);
        cJSON_AddBoolToObject(d, "exec", e->n->exec);
        e->uploading = 1;
        e->up_path = rd_strdup(path);
        S.uploads++;
        e->stop = 0;
        S.inflight++;
        moving_t *mv = moving_new(path, 1, size);
        unlock();

        size_t n = 0;
        uint8_t *recs = size >= COMPARE_FROM ? yy_blocks_of(e->fd, size, &n, &e->stop) : NULL;
        int r = NET_LOST;
        if (size >= COMPARE_FROM && !recs)
            cJSON_Delete(d); /* it changed: later */
        else
            r = net_write(d, e->fd, size, recs, n, &node, &mv->done, &e->stop, err, sizeof err);
        free(recs);

        LOGI("%s: sent %lld of %lld bytes", path, (long long)mv->done, (long long)size);
        lock();
        moving_end(mv);
        S.inflight--;
        S.last_op_ms = rd_mono_ms();
        e->uploading = 0;
        free(e->up_path);
        e->up_path = NULL;
        S.uploads++;
        if (r == NET_LOST)
            e->retry_ms = rd_mono_ms() + 500; /* so that settle gets its turn */
        const char *real = cJSON_GetStringValue(cJSON_GetArrayItem(node, 0));
        if (r == NET_OK && real && e->n) {
            const char *leaf = strrchr(real, '/') + 1, *mine = strrchr(path, '/') + 1;
            e->base = e->n->srv = (int64_t)cJSON_GetNumberValue(cJSON_GetArrayItem(node, 2));
            e->csize = size;
            if (e->gen == gen) {
                e->dirty = 0;
                if (e->n->mtime == mtime) /* not touched meanwhile */
                    e->n->mtime = e->base;
                touched(e->n); /* also when only yy_waiting is different now */
            }
            if (strcmp(leaf, mine)) { /* someone else changed it too: ours has another name now */
                node_t *p = e->n->parent, *t = child(p, leaf, strlen(leaf));
                snprintf(err, sizeof err, "was also changed somewhere else. Your version is \"%s\".", leaf);
                trouble(path, err);
                if (t)
                    free_node(t);
                unlink_node(e->n);
                free(e->n->name);
                e->n->name = rd_strdup(leaf);
                link_node(e->n, p);
                S.need_tree = 1;
            } else if (!strncmp(S.problem, path, strlen(path))) {
                S.problem[0] = 0;
            }
            save_meta(e, 0);
            S.tree_changed = 1;
        } else if (r == NET_NO) {
            if (!strstr(err, "changed while")) {
                trouble(path, err);
                e->retry_ms = rd_mono_ms() + 15000;
                S.need_tree = 1; /* perhaps its folder is gone */
            }
        }
        cJSON_Delete(node);
        release(e);
        pthread_cond_broadcast(&S.cv);
    }
    unlock();
    return NULL;
}

/* Under the lock, which is given back while waiting for the NAS. */
static void get_tree(void)
{
    char err[200];
    uint8_t *mem = NULL;
    size_t n = 0;
    cJSON *ack = NULL, *a = NULL, *e;
    unsigned uploads = S.uploads;
    S.fetching = 1;
    S.need_tree = 0;
    unlock();
    int r = net_read("fs.tree", NULL, -1, 0, &mem, &n, &ack, err, sizeof err);
    if (r == NET_OK)
        a = cJSON_ParseWithLength((char *)mem, n);
    free(mem);
    lock();
    S.fetching = 0;
    if (!cJSON_IsArray(a) || S.ops || S.uploads != uploads) { /* or something happened here meanwhile: then the list is not right any more */
        S.need_tree = 1;
        if (r == NET_NO)
            trouble("The NAS", err);
        if (r != NET_OK)
            wait_ms(1000);
    } else {
        S.total = msg_num(ack, "total", 0);
        S.free = msg_num(ack, "free", 0);
        S.seen++;
        cJSON_ArrayForEach(e, a)
            there(e);
        remove_unseen(&S.root);
        S.ready = 1;
    }
    cJSON_Delete(a);
    cJSON_Delete(ack);
    pthread_cond_broadcast(&S.cv);
}

static void save_tree_below(FILE *f, node_t *n)
{
    for (node_t *c = n->child; c; c = c->next) {
        if (c->srv) {
            char p[4096];
            path_of(c, p, sizeof p);
            cJSON *a = cJSON_CreateArray();
            cJSON_AddItemToArray(a, cJSON_CreateString(p));
            cJSON_AddItemToArray(a, cJSON_CreateNumber(c->dir ? -1 : (double)c->size));
            cJSON_AddItemToArray(a, cJSON_CreateNumber((double)(c->dir ? c->mtime : c->srv)));
            cJSON_AddItemToArray(a, cJSON_CreateNull());
            cJSON_AddItemToArray(a, c->exec ? cJSON_CreateNumber(1) : cJSON_CreateNull());
            cJSON_AddItemToArray(a, cJSON_CreateNumber((double)c->change));
            if (c->ino != natural_id(n, c->name, strlen(c->name)))
                cJSON_AddItemToArray(a, cJSON_CreateNumber((double)c->ino));
            char *t = cJSON_PrintUnformatted(a);
            fprintf(f, "%s\n", t);
            free(t);
            cJSON_Delete(a);
        }
        save_tree_below(f, c);
    }
}

static void save_tree(int last)
{
    char path[600], tmp[600];
    snprintf(path, sizeof path, "%s/tree", S.conf.state);
    snprintf(tmp, sizeof tmp, "%s/tree~", S.conf.state);
    FILE *f = S.ready ? fopen(tmp, "we") : NULL;
    if (!f)
        return;
    S.tree_changed = 0;
    fprintf(f, "{\"n\":%ld,\"total\":%.0f,\"free\":%.0f,\"born\":\"%s\",\"changes\":%llu,\"clean\":%s}\n", S.last_n, S.total, S.free, S.born, (unsigned long long)S.changes, last ? "true" : "false");
    for (uint64_t n = RD_ARRAY_LEN(S.gaps), i = S.ngaps > n ? S.ngaps - n : 0; i < S.ngaps; i++)
        fprintf(f, "{\"gap\":%llu}\n", (unsigned long long)S.gaps[i % n]);
    for (uint64_t n = RD_ARRAY_LEN(S.gone), i = S.ngone > n ? S.ngone - n : 0; i < S.ngone; i++)
        fprintf(f, "{\"gone\":%llu,\"at\":%llu}\n", (unsigned long long)S.gone[i % n].ino, (unsigned long long)S.gone[i % n].change);
    save_tree_below(f, &S.root);
    int bad = ferror(f);
    if (fclose(f) || bad || rename(tmp, path) < 0)
        LOGE("cannot save the list of files");
}

/* Whether the next change has to wait for an upload to the same place. */
static int op_waits(void)
{
    static const char *const KEYS[] = { "path", "from", "to" };
    for (entry_t *e = S.inflight ? S.entries : NULL; e; e = e->next)
        for (size_t i = 0; e->up_path && i < RD_ARRAY_LEN(KEYS); i++) {
            const char *p = msg_str(S.ops->d, KEYS[i], NULL);
            size_t n = p ? strlen(p) : 0;
            if (p && !strncmp(e->up_path, p, n) && (!e->up_path[n] || e->up_path[n] == '/'))
                return 1;
        }
    return 0;
}

/* Does in order what was done here, keeps the tree up to date, and tidies up. */
static void *keeper(void *arg)
{
    uint64_t tidy = 0, save = 0;
    lock();
    while (!S.stop) {
        uint64_t now = rd_mono_ms();
        if (now >= tidy) {
            evict(S.conf.cache_bytes);
            tidy = now + 5000;
        }
        if (S.ready && S.tree_changed && now >= save) { /* the first one at once: without it we cannot start offline */
            save_tree(0);
            save = rd_mono_ms();
            save += RD_MAX(5000, (save - now) * 50);
        }
        if (!net_online() || (S.ops && op_waits())) {
            wait_ms(200);
        } else if (S.ops) {
            char err[300], *type = rd_strdup(S.ops->type);
            cJSON *d = cJSON_Duplicate(S.ops->d, 1);
            unlock();
            int r = net_call(type, d, NULL, err, sizeof err);
            lock();
            if (r != NET_LOST) {
                if (r == NET_NO) { /* somebody was faster; what the NAS has now is right */
                    LOGW("%s %s%s: %s", type, msg_str(S.ops->d, "path", ""), msg_str(S.ops->d, "from", ""), err);
                    S.need_tree = 1;
                }
                pop_op();
            } else {
                wait_ms(200);
            }
            free(type);
        } else if (S.need_tree) {
            get_tree();
        } else if (S.held && now - S.last_op_ms > 400) { /* the echo of our own changes has passed */
            unsigned first = S.sets + 1;
            for (held_t *h = S.held; h; h = h->next) {
                S.sets++;
                cJSON *a;
                cJSON_ArrayForEach(a, cJSON_GetObjectItemCaseSensitive(h->d, "set")) {
                    const char *p = cJSON_GetStringValue(cJSON_GetArrayItem(a, 0));
                    node_t *n = p && *p == '/' ? lookup(p) : NULL;
                    if (n)
                        n->set = S.sets;
                }
            }
            for (held_t *h; (h = S.held);) {
                if (!(S.held = h->next))
                    S.held_tail = &S.held;
                apply_changes(h->d, first++);
                cJSON_Delete(h->d);
                free(h);
            }
        } else {
            wait_ms(200);
        }
    }
    save_tree(1);
    unlock();
    return NULL;
}

/* ---------------- after a restart ---------------- */

static void make_parents(const char *path)
{
    for (const char *p = path + 1; (p = strchr(p, '/')); p++) {
        char d[4096];
        const char *name;
        snprintf(d, sizeof d, "%.*s", (int)(p - path), path);
        node_t *up;
        if (!lookup(d) && (up = parent_of(d, &name)))
            add_node(up, name, strlen(name), 1)->srv = 1;
    }
}

static void load_tree(long *n)
{
    char path[600], *line = NULL;
    size_t cap = 0;
    uint64_t changes = 0;
    int clean = 1;
    snprintf(path, sizeof path, "%s/tree", S.conf.state);
    FILE *f = fopen(path, "re");
    S.seen = 1;
    while (f && getline(&line, &cap, f) > 0) {
        cJSON *j = cJSON_Parse(line);
        if (cJSON_IsObject(j) && cJSON_HasObjectItem(j, "gone")) {
            size_t g = S.ngone++ % RD_ARRAY_LEN(S.gone);
            S.gone[g].ino = (uint64_t)msg_num(j, "gone", 0);
            S.gone[g].change = (uint64_t)msg_num(j, "at", 0);
        } else if (cJSON_IsObject(j) && cJSON_HasObjectItem(j, "gap")) {
            S.gaps[S.ngaps++ % RD_ARRAY_LEN(S.gaps)] = (uint64_t)msg_num(j, "gap", 0);
        } else if (cJSON_IsObject(j)) {
            clean = msg_bool(j, "clean", 0);
            changes = (uint64_t)msg_num(j, "changes", 0);
            if (strlen(msg_str(j, "born", "")) == 16)
                snprintf(S.born, sizeof S.born, "%s", msg_str(j, "born", ""));
            *n = (long)msg_num(j, "n", 0);
            S.total = msg_num(j, "total", 0);
            S.free = msg_num(j, "free", 0);
            S.ready = 1;
        } else if (cJSON_IsArray(j)) {
            there(j);
            const char *p = cJSON_GetStringValue(cJSON_GetArrayItem(j, 0));
            node_t *c = p ? lookup(p) : NULL;
            const cJSON *id = cJSON_GetArrayItem(j, 6);
            if (c && c != &S.root) {
                c->change = (uint64_t)RD_MAX(cJSON_GetArraySize(j) > 5 ? cJSON_GetNumberValue(cJSON_GetArrayItem(j, 5)) : 0, 0);
                if (cJSON_IsNumber(id))
                    old_id(c, id->valuedouble);
            }
        }
        cJSON_Delete(j);
    }
    S.changes = changes;
    if (!clean) {
        S.gaps[S.ngaps++ % RD_ARRAY_LEN(S.gaps)] = changes;
        S.changes += GAP;
    }
    free(line);
    if (f)
        fclose(f);
}

static void replay(const char *type, const cJSON *d) /* the effect here of something in the journal */
{
    const char *path = msg_str(d, "path", ""), *from = msg_str(d, "from", ""), *to = msg_str(d, "to", ""), *name;
    node_t *n, *p, *t;
    if (!strcmp(type, "fs.mkdir")) {
        if (!lookup(path) && yy_path_ok(path) && (p = parent_of(path, &name)))
            add_node(p, name, strlen(name), 1)->srv = 1;
    } else if (!strcmp(type, "fs.remove")) {
        if ((n = lookup(path)) && n != &S.root && !n->child)
            free_node(n);
    } else if (!strcmp(type, "fs.move")) {
        if ((n = lookup(from)) && n != &S.root && yy_path_ok(to) && (p = parent_of(to, &name))) {
            if ((t = lookup(to)) && t != n && !t->child)
                free_node(t);
            unlink_node(n);
            free(n->name);
            n->name = rd_strdup(name);
            link_node(n, p);
        }
    }
}

static void load_journal(long tree_n)
{
    char path[600], *line = NULL;
    size_t cap = 0;
    ssize_t l;
    snprintf(path, sizeof path, "%s/journal", S.conf.state);
    FILE *f = fopen(path, "re");
    S.last_n = tree_n;
    while (f && (l = getline(&line, &cap, f)) > 0) {
        cJSON *j = line[l - 1] == '\n' ? cJSON_Parse(line) : NULL;
        long done = (long)msg_num(j, "done", 0), n = (long)msg_num(j, "n", 0);
        if (done && S.ops && S.ops->n == done) {
            op_t *o = S.ops;
            if (!(S.ops = o->next))
                S.ops_tail = &S.ops;
            free(o->type);
            cJSON_Delete(o->d);
            free(o);
        } else if (n) {
            op_t *o = calloc(1, sizeof *o);
            o->n = n;
            o->type = rd_strdup(msg_str(j, "op", ""));
            o->d = cJSON_DetachItemFromObjectCaseSensitive(j, "d");
            *S.ops_tail = o;
            S.ops_tail = &o->next;
            S.last_n = RD_MAX(S.last_n, n);
            if (n > tree_n)
                replay(o->type, o->d);
        }
        cJSON_Delete(j);
    }
    free(line);
    if (f)
        fclose(f);
}

static void load_entry(const char *id)
{
    char file[600], *text;
    struct stat st;
    snprintf(file, sizeof file, "%s/files/%s", S.conf.state, id);
    if (stat(file, &st) < 0)
        return;
    snprintf(file, sizeof file, "%s/files/%s.m", S.conf.state, id);
    int fd = open(file, O_RDONLY | O_CLOEXEC);
    struct stat ms;
    cJSON *j = NULL;
    if (fd >= 0 && fstat(fd, &ms) == 0 && (text = calloc(1, (size_t)ms.st_size + 1))) {
        if (read(fd, text, (size_t)ms.st_size) == ms.st_size)
            j = cJSON_Parse(text);
        free(text);
    }
    if (fd >= 0)
        close(fd);
    const char *path = msg_str(j, "path", "");
    char at[60];
    snprintf(at, sizeof at, "%lld.%09ld", (long long)st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
    int full = msg_bool(j, "full", 0), dirty = msg_bool(j, "dirty", 0), same = !strcmp(at, msg_str(j, "at", ""));
    int64_t csize = (int64_t)msg_num(j, "size", 0), base = (int64_t)msg_num(j, "base", 0);
    const char *hex = msg_str(j, "have", "");
    if (!j || !yy_path_ok(path)) { /* contents without a name are kept where a person can find them */
        char to[600], from[600];
        snprintf(to, sizeof to, "%s/lost", S.conf.state);
        rd_mkdirs(to, 0700);
        snprintf(to, sizeof to, "%s/lost/%s", S.conf.state, id);
        snprintf(from, sizeof from, "%s/files/%s", S.conf.state, id);
        if (!j && st.st_size > 0 && rename(from, to) == 0)
            LOGW("damaged entry, its contents are in %s", to);
        cJSON_Delete(j);
        return;
    }
    if (!dirty && full && !same)
        dirty = 1; /* changed, and the computer stopped before that was noted */
    if (!dirty && !full && !same) {
        unlink(file);
        file[strlen(file) - 2] = 0;
        unlink(file);
        cJSON_Delete(j);
        return;
    }
    make_parents(path);
    const char *name;
    node_t *n = lookup(path), *p = parent_of(path, &name);
    if (!p || (n && (n->dir || n->e))) {
        cJSON_Delete(j);
        return;
    }
    if (!n) {
        n = add_node(p, name, strlen(name), 0);
        n->srv = base;
        n->size = csize;
        n->mtime = base;
        old_id(n, msg_num(j, "id", 0));
    }
    entry_t *e = new_entry(n);
    snprintf(e->id, sizeof e->id, "%s", id);
    e->csize = csize;
    e->base = base;
    e->full = full || dirty;
    e->dirty = dirty;
    e->used = (int64_t)msg_num(j, "used", 0);
    e->pieces = pieces_of(csize);
    free(e->have);
    e->have = calloc(1, e->pieces / 8 + 1);
    for (size_t i = 0; i < (e->pieces + 7) / 8 && strlen(hex) >= i * 2 + 2; i++) {
        unsigned v = 0;
        sscanf(hex + i * 2, "%2x", &v);
        e->have[i] = (uint8_t)v;
    }
    if (dirty) {
        n->size = st.st_size;
        n->mtime = (int64_t)msg_num(j, "mtime", (double)rd_now_ms());
        if (!same) /* the date was noted at the first change */
            n->mtime = RD_MAX((int64_t)st.st_mtim.tv_sec * 1000 + st.st_mtim.tv_nsec / 1000000, base + 1);
        n->srv = base;
        n->exec = msg_bool(j, "exec", 0);
        touched(n);
    } else {
        e->stale = n->srv != base || n->size != csize;
    }
    cJSON_Delete(j);
}

int yy_start(const yy_conf_t *c)
{
    static const char *const LOCAL[] = { "node_modules", ".next", "__pycache__", ".venv", ".DS_Store", "._*", "Thumbs.db", "desktop.ini", ".Trash-*", ".fuse_hidden*" };
    char path[600];
    long n = 0;
    S.conf = *c;
    S.offline_ms = rd_mono_ms();
    S.ops_tail = &S.ops;
    S.held_tail = &S.held;
    S.root.dir = 1;
    S.root.srv = 1;
    S.root.ino = 1;
    S.root.inext = NULL;
    S.ids[1] = &S.root;
    uint8_t born[8];
    rd_random(born, 8);
    rd_hex(born, 8, S.born);
    S.root.mtime = (int64_t)rd_now_ms();
    S.root.name = "";
    S.local = calloc(RD_ARRAY_LEN(LOCAL) + 64, sizeof *S.local);
    for (size_t i = 0; i < RD_ARRAY_LEN(LOCAL); i++)
        S.local[S.nlocal++] = rd_strdup(LOCAL[i]);
    char *more = rd_strdup(c->local ? c->local : ""), *save = NULL;
    for (char *t = strtok_r(more, " ", &save); t && S.nlocal < (int)RD_ARRAY_LEN(LOCAL) + 64; t = strtok_r(NULL, " ", &save))
        S.local[S.nlocal++] = rd_strdup(t);
    free(more);
    snprintf(path, sizeof path, "%s/files", c->state);
    if (rd_mkdirs(path, 0700) < 0)
        return -errno;
    load_tree(&n);
    load_journal(n);
    DIR *d = opendir(path);
    for (struct dirent *e; d && (e = readdir(d));) {
        size_t l = strlen(e->d_name);
        if (l == 16 && strspn(e->d_name, "0123456789abcdef") == 16)
            load_entry(e->d_name);
        else if (l > 4 && (!strcmp(e->d_name + l - 4, ".new") || e->d_name[l - 1] == '~'))
            unlinkat(dirfd(d), e->d_name, 0);
    }
    if (d)
        closedir(d);
    snprintf(path, sizeof path, "%s/journal", c->state);
    S.journal = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
    if (S.journal < 0)
        return -errno;
    struct stat st; /* a last line that was cut off */
    if (fstat(S.journal, &st) == 0 && st.st_size > 0 && write(S.journal, "\n", 1) < 0)
        return -errno;
    pthread_create(&S.threads[0], NULL, keeper, NULL);
    for (int i = 1; i <= UPLOADERS; i++)
        pthread_create(&S.threads[i], NULL, uploader, NULL);
    return 0;
}

void yy_stop(void)
{
    lock();
    S.stop = 1;
    pthread_cond_broadcast(&S.cv);
    unlock();
    for (int i = 0; i <= UPLOADERS; i++)
        pthread_join(S.threads[i], NULL);
    lock();
    for (entry_t *e = S.entries; e; e = e->next)
        save_meta(e, 0);
    drop_held();
    int fd = open(S.conf.state, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd >= 0) {
#ifdef __APPLE__
        fcntl(fd, F_FULLFSYNC);
#else
        syncfs(fd);
#endif
        close(fd);
    }
    close(S.journal);
    unlock();
}

char *yy_status(void)
{
    char path[40], nas[64], problem[200];
    int waiting = 0, ops = 0;
    double bytes = 0;
    net_status(path, sizeof path, nas, sizeof nas, problem, sizeof problem);
    cJSON *j = cJSON_CreateObject();
    lock();
    for (entry_t *e = S.entries; e; e = e->next)
        if (e->dirty) {
            waiting++;
            bytes += e->n ? (double)e->n->size : 0;
        }
    for (op_t *o = S.ops; o; o = o->next)
        ops++;
    cJSON_AddBoolToObject(j, "ready", S.ready);
    cJSON_AddBoolToObject(j, "online", path[0] != 0);
    cJSON_AddStringToObject(j, "path", path);
    cJSON_AddStringToObject(j, "nas", nas);
    cJSON_AddStringToObject(j, "problem", problem[0] ? problem : S.problem);
    cJSON_AddNumberToObject(j, "waiting", waiting);
    cJSON_AddNumberToObject(j, "waiting_bytes", bytes);
    cJSON_AddNumberToObject(j, "changes", ops);
    cJSON_AddBoolToObject(j, "in_step", S.ready && !S.need_tree && !S.fetching && !S.held && path[0]);
    cJSON_AddNumberToObject(j, "cached", (double)S.cached);
    cJSON_AddNumberToObject(j, "limit", S.conf.cache_bytes);
    cJSON *m = cJSON_AddArrayToObject(j, "moving");
    for (moving_t *x = S.moving; x; x = x->next) {
        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "path", x->path);
        cJSON_AddBoolToObject(o, "up", x->up);
        cJSON_AddNumberToObject(o, "done", (double)__atomic_load_n(&x->done, __ATOMIC_RELAXED));
        cJSON_AddNumberToObject(o, "size", (double)x->size);
        cJSON_AddItemToArray(m, o);
    }
    unlock();
    char *t = cJSON_PrintUnformatted(j);
    cJSON_Delete(j);
    return t;
}
