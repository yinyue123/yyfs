#include "space.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "blocks.h"
#include "rd.h"

#define WATCH (IN_CREATE | IN_DELETE | IN_MOVED_FROM | IN_MOVED_TO | IN_CLOSE_WRITE | IN_ATTRIB | IN_MODIFY | IN_ONLYDIR | IN_DONT_FOLLOW)
#define MAX_DEPTH 64

static space_t *spaces;
static const char *const FOLDERS[] = { "Documents", "Photos", "Movies", "Downloads", "Projects", "Family", ".Trash" };

int space_path_ok(const char *p) { return yy_path_ok(p); }

int space_is_fixed(const char *p)
{
    for (size_t i = 0; i < RD_ARRAY_LEN(FOLDERS); i++)
        if (!strcmp(p + 1, FOLDERS[i]))
            return 1;
    return 0;
}

/* The same without openat2, one name at a time: kernels before 5.6, and containers that forbid the call. */
static int open_steps(int fd, const char *rel, int flags, mode_t mode)
{
    int at = fd;
    for (;;) {
        char name[256];
        const char *e = strchr(rel, '/');
        size_t n = e ? (size_t)(e - rel) : strlen(rel);
        int next = -1;
        errno = ENAMETOOLONG;
        if (n < sizeof name) {
            memcpy(name, rel, n);
            name[n] = 0;
            errno = EXDEV;
            if (strcmp(name, "..")) /* O_DIRECTORY with O_NOFOLLOW: a link is refused */
                next = !e || !e[1] ? openat(at, n ? name : ".", flags | O_CLOEXEC | O_NOFOLLOW, mode)
                                   : openat(at, n ? name : ".", O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        }
        int err = errno;
        if (at != fd)
            close(at);
        errno = err;
        if (next < 0 || !e || !e[1])
            return next;
        at = next;
        rel = e + 1;
    }
}

static int open_rel(int fd, const char *rel, int flags, mode_t mode)
{
    static volatile int works; /* 1 yes, -1 no */
    if (!works) {
        struct open_how h = { .flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC, .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS };
        int t = (int)syscall(SYS_openat2, fd, ".", &h, sizeof h);
        works = t >= 0 ? 1 : -1;
        if (t >= 0)
            close(t);
        else
            LOGI("this system has no openat2 (%s): using openat", strerror(errno));
    }
    if (works < 0)
        return open_steps(fd, rel, flags, mode);
    struct open_how how = { .flags = (unsigned)(flags | O_CLOEXEC), .mode = mode, .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS };
    return (int)syscall(SYS_openat2, fd, rel, &how, sizeof how);
}

static int in_family(const char *p) { return !strncmp(p, "/Family", 7) && (!p[7] || p[7] == '/'); }

int space_open(space_t *s, const char *path, int flags, mode_t mode)
{
    if (in_family(path)) /* the "Family" in this person's own folder is only its place in the list */
        return open_rel(s->shared, path[7] && path[8] ? path + 8 : ".", flags, mode);
    return open_rel(s->fd, path[1] ? path + 1 : ".", flags, mode);
}

int space_parent(space_t *s, const char *path, char name[256])
{
    const char *sl = strrchr(path, '/');
    char dir[3100];
    snprintf(name, 256, "%s", sl + 1);
    snprintf(dir, sizeof dir, "%.*s", (int)(sl - path), path);
    return space_open(s, dir[0] ? dir : "/", O_RDONLY | O_DIRECTORY, 0);
}

int space_meta(space_t *s, const char *path, const char *sub)
{
    const char *e = strchr(path + 1, '/');
    char d[600] = "";
    int at = e && in_family(path) ? s->shared : s->fd;
    if (e && at == s->fd)
        snprintf(d, sizeof d, "%.*s/", (int)(e - path - 1), path + 1);
    size_t n = strlen(d);
    snprintf(d + n, sizeof d - n, ".yyfs");
    mkdirat(at, d, 0700);
    n = strlen(d);
    snprintf(d + n, sizeof d - n, "/%s", sub);
    mkdirat(at, d, 0700);
    return open_rel(at, d, O_RDONLY | O_DIRECTORY, 0);
}

static cJSON *node_json(space_t *s, const char *path, const struct stat *st)
{
    cJSON *a = cJSON_CreateArray();
    cJSON_AddItemToArray(a, cJSON_CreateString(path));
    cJSON_AddItemToArray(a, cJSON_CreateNumber(S_ISDIR(st->st_mode) ? -1 : (double)st->st_size));
    cJSON_AddItemToArray(a, cJSON_CreateNumber((double)st->st_mtim.tv_sec * 1000 + (double)(st->st_mtim.tv_nsec / 1000000)));
    if (!strncmp(path, "/.Trash/", 8) && !strchr(path + 8, '/')) { /* where it was: see op_move */
        char from[3100];
        int d = space_meta(s, path, "from"), fd = d < 0 ? -1 : openat(d, path + 8, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
        ssize_t n = fd < 0 ? 0 : read(fd, from, sizeof from - 1);
        if (n > 0) {
            from[n] = 0;
            if (space_path_ok(from))
                cJSON_AddItemToArray(a, cJSON_CreateString(from));
        }
        if (fd >= 0)
            close(fd);
        if (d >= 0)
            close(d);
    }
    if (S_ISREG(st->st_mode) && (st->st_mode & S_IXUSR)) {
        if (cJSON_GetArraySize(a) == 3)
            cJSON_AddItemToArray(a, cJSON_CreateNull());
        cJSON_AddItemToArray(a, cJSON_CreateNumber(1));
    }
    return a;
}

cJSON *space_node(space_t *s, const char *path)
{
    char name[256];
    struct stat st;
    int d = space_parent(s, path, name);
    if (d < 0)
        return NULL;
    int r = fstatat(d, name, &st, AT_SYMLINK_NOFOLLOW);
    close(d);
    return r == 0 && (S_ISREG(st.st_mode) || S_ISDIR(st.st_mode)) ? node_json(s, path, &st) : NULL;
}

/* ---------------- watching ---------------- */

static void watch_dir(space_t *s, int dirfd, const char *path)
{
    char proc[40];
    snprintf(proc, sizeof proc, "/proc/self/fd/%d", dirfd);
    pthread_mutex_lock(&s->mu);
    /* by descriptor: the path may have changed hands meanwhile */
    int wd = inotify_add_watch(s->nfd, proc, WATCH & ~(unsigned)IN_DONT_FOLLOW);
    if (wd < 0) {
        if (!s->full)
            LOGW("%s: cannot watch every folder for changes (%s); raise fs.inotify.max_user_watches", s->root, strerror(errno));
        s->full = 1;
    } else {
        if (wd >= s->nwatch) {
            int n = RD_MAX(wd + 1, s->nwatch * 2);
            s->watch = realloc(s->watch, (size_t)n * sizeof *s->watch);
            memset(s->watch + s->nwatch, 0, (size_t)(n - s->nwatch) * sizeof *s->watch);
            s->nwatch = n;
        }
        free(s->watch[wd]);
        s->watch[wd] = rd_strdup(path);
    }
    pthread_mutex_unlock(&s->mu);
}

static int within(const char *p, const char *dir)
{
    size_t n = strlen(dir);
    return !strncmp(p, dir, n) && (!p[n] || p[n] == '/');
}

/* A folder that moved away or is gone: its watches would report old paths. */
static void unwatch(space_t *s, const char *dir)
{
    pthread_mutex_lock(&s->mu);
    for (int i = 0; i < s->nwatch; i++)
        if (s->watch[i] && within(s->watch[i], dir)) {
            inotify_rm_watch(s->nfd, i);
            free(s->watch[i]);
            s->watch[i] = NULL;
        }
    pthread_mutex_unlock(&s->mu);
}

static void scan(space_t *s, int fd, const char *dir, cJSON *out, int depth)
{
    watch_dir(s, fd, dir); /* before reading it, so that nothing slips through in between */
    DIR *d = fdopendir(fd);
    if (!d) {
        close(fd);
        return;
    }
    struct dirent *e;
    while ((e = readdir(d))) {
        struct stat st;
        char path[3400];
        if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..") || !strcmp(e->d_name, ".yyfs") || !yy_utf8_ok(e->d_name) ||
            fstatat(fd, e->d_name, &st, AT_SYMLINK_NOFOLLOW) < 0 || !(S_ISREG(st.st_mode) || S_ISDIR(st.st_mode)))
            continue;
        if (snprintf(path, sizeof path, "%s/%s", dir[1] ? dir : "", e->d_name) > 3000)
            continue;
        cJSON_AddItemToArray(out, node_json(s, path, &st));
        if (S_ISDIR(st.st_mode) && depth < MAX_DEPTH) {
            int c = !strcmp(path, "/Family") ? space_open(s, path, O_RDONLY | O_DIRECTORY, 0)
                                              : openat(fd, e->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            if (c >= 0)
                scan(s, c, path, out, depth + 1);
        }
    }
    closedir(d);
}

int space_scan(space_t *s, const char *dir, cJSON *out)
{
    int fd = space_open(s, dir, O_RDONLY | O_DIRECTORY, 0);
    if (fd < 0)
        return -1;
    scan(s, fd, dir, out, 0);
    return 0;
}

/* The folders everybody has. Also after someone removed one in a shell. */
void space_folders(space_t *s)
{
    for (size_t i = 0; i < RD_ARRAY_LEN(FOLDERS); i++) {
        struct stat st;
        if (mkdirat(s->fd, FOLDERS[i], 0755) < 0 && errno != EEXIST)
            LOGW("cannot create %s/%s: %s", s->root, FOLDERS[i], strerror(errno));
        else if (fstatat(s->fd, FOLDERS[i], &st, AT_SYMLINK_NOFOLLOW) == 0 && !S_ISDIR(st.st_mode))
            LOGW("%s/%s is not a folder but a link or file, so it is not shown. For a folder on another disk use a bind mount.", s->root, FOLDERS[i]);
    }
}

static void arm(space_t *s)
{
    if (!s->scans && (s->ndirty || s->overflow) && !ev_is_active(&s->flush)) {
        ev_timer_set(&s->flush, 0.15, 0.);
        ev_timer_start(ev_default_loop(0), &s->flush);
    }
}

void space_hold(space_t *s, int on)
{
    s->scans += on ? 1 : -1;
    arm(s);
}

static void mark(space_t *s, const char *path)
{
    if (s->ndirty && !strcmp(s->dirty[s->ndirty - 1], path)) /* a file being written */
        return;
    if (s->ndirty == s->cdirty) {
        s->cdirty = s->cdirty ? s->cdirty * 2 : 64;
        s->dirty = realloc(s->dirty, s->cdirty * sizeof *s->dirty);
    }
    s->dirty[s->ndirty++] = rd_strdup(path);
}

static int by_name(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static int is_watched(space_t *s, const char *dir)
{
    int r = 0;
    pthread_mutex_lock(&s->mu);
    for (int i = 0; i < s->nwatch && !r; i++)
        r = s->watch[i] && !strcmp(s->watch[i], dir);
    pthread_mutex_unlock(&s->mu);
    return r;
}

static void on_flush(struct ev_loop *loop, ev_timer *w, int revents)
{
    space_t *s = w->data;
    if (s->scans)
        return;
    cJSON *set = cJSON_CreateArray(), *del = cJSON_CreateArray();
    char **list = s->dirty, *done = NULL;
    size_t n = s->ndirty;
    int all = s->overflow;
    s->dirty = NULL;
    s->ndirty = s->cdirty = 0;
    s->overflow = 0;
    if (n)
        qsort(list, n, sizeof *list, by_name);
    for (size_t i = 0; i < n; i++) {
        if (all || (i && !strcmp(list[i], list[i - 1])) || (done && within(list[i], done)))
            continue;
        cJSON *node = space_node(s, list[i]);
        if (!node) {
            unwatch(s, list[i]);
            cJSON_AddItemToArray(del, cJSON_CreateString(list[i]));
            continue;
        }
        int dir = cJSON_GetNumberValue(cJSON_GetArrayItem(node, 1)) < 0;
        cJSON_AddItemToArray(set, node);
        if (dir && !is_watched(s, list[i])) { /* new here, perhaps with contents */
            space_scan(s, list[i], set);
            done = list[i];
        }
    }
    for (size_t i = 0; i < n; i++)
        free(list[i]);
    free(list);
    space_changed(s, set, del, all);
}

static void on_notify(struct ev_loop *loop, ev_io *w, int revents)
{
    space_t *s = w->data;
    char buf[32768] __attribute__((aligned(__alignof__(struct inotify_event))));
    ssize_t n = read(s->nfd, buf, sizeof buf);
    for (char *p = buf; n > 0 && p < buf + n;) {
        const struct inotify_event *e = (void *)p;
        p += sizeof *e + e->len;
        if (e->mask & IN_Q_OVERFLOW) {
            s->overflow = 1;
            continue;
        }
        char path[3400] = "";
        pthread_mutex_lock(&s->mu);
        if (e->wd >= 0 && e->wd < s->nwatch && s->watch[e->wd]) {
            const char *d = s->watch[e->wd];
            if (e->mask & IN_IGNORED) {
                free(s->watch[e->wd]);
                s->watch[e->wd] = NULL;
            } else if (e->len && strcmp(e->name, ".yyfs") && yy_utf8_ok(e->name)) {
                snprintf(path, sizeof path, "%s/%s", d[1] ? d : "", e->name);
            }
        }
        pthread_mutex_unlock(&s->mu);
        if (!path[0] || strlen(path) > 3000)
            continue;
        if ((e->mask & IN_ISDIR) && (e->mask & IN_MOVED_FROM))
            unwatch(s, path);
        mark(s, path);
    }
    arm(s);
}

/* ---------------- opening ---------------- */

space_t *space_get(struct ev_loop *loop, const char *base, const char *user, char *err, size_t cap)
{
    for (space_t *s = spaces; s; s = s->next)
        if (!strcmp(s->user, user))
            return s;
    if (!*user || user[0] == '.' || strchr(user, '/')) {
        snprintf(err, cap, "bad user name");
        return NULL;
    }
    char root[512];
    snprintf(root, sizeof root, "%s/%s", base, user);
    if (rd_mkdirs(root, 0700) < 0) {
        snprintf(err, cap, "the NAS cannot create %s: %s", root, strerror(errno));
        return NULL;
    }
    int fd = open(root, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    int nfd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    if (fd < 0 || nfd < 0) {
        snprintf(err, cap, "the NAS cannot open %s: %s", root, strerror(errno));
        if (fd >= 0)
            close(fd);
        if (nfd >= 0)
            close(nfd);
        return NULL;
    }
    char family[512];
    snprintf(family, sizeof family, "%s/.family", base);
    if (mkdir(family, 0700) < 0 && errno != EEXIST)
        LOGW("cannot create %s: %s", family, strerror(errno));
    int shared = open(family, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (shared < 0) {
        snprintf(err, cap, "the NAS cannot open %s: %s", family, strerror(errno));
        close(fd);
        close(nfd);
        return NULL;
    }
    space_t *s = calloc(1, sizeof *s);
    s->shared = shared;
    snprintf(s->user, sizeof s->user, "%s", user);
    snprintf(s->root, sizeof s->root, "%s", root);
    s->fd = fd;
    s->nfd = nfd;
    pthread_mutex_init(&s->mu, NULL);
    space_folders(s);
    ev_io_init(&s->nio, on_notify, nfd, EV_READ);
    s->nio.data = s;
    ev_io_start(loop, &s->nio);
    ev_timer_init(&s->flush, on_flush, 0.15, 0.);
    s->flush.data = s;
    s->next = spaces;
    spaces = s;
    LOGI("files of %s are in %s", user, root);
    return s;
}
