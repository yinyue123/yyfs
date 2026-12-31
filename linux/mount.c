/* The NAS as a folder, with FUSE. All of the work is in libyyfs/store.c; files that stay on this
 * computer (node_modules and so on) are passed through to its state folder. */
#define FUSE_USE_VERSION 312
#include "mount.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <fuse.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

#include "rd.h"
#include "store.h"

#define LOCAL(path) char real[4700]; int here = yy_local(path, real, sizeof real)
#define SYS(x) ((x) < 0 ? -errno : 0)

/* An open file: one of ours, or a descriptor of a local one. */
typedef struct { yy_file_t *f; int fd; int append; } open_t;

static struct fuse *fuse;

static open_t *of(struct fuse_file_info *fi) { return fi ? (open_t *)(uintptr_t)fi->fh : NULL; }

static void fill(const yy_info_t *i, struct stat *st)
{
    memset(st, 0, sizeof *st);
    st->st_mode = i->dir ? S_IFDIR | 0755 : S_IFREG | (i->exec ? 0755 : 0644);
    st->st_nlink = i->dir ? 2 : 1;
    st->st_uid = getuid();
    st->st_gid = getgid();
    st->st_size = i->size;
    st->st_blocks = (i->size + 511) / 512;
    st->st_blksize = 1 << 17;
    st->st_ino = i->ino;
    st->st_mtim.tv_sec = i->mtime / 1000;
    st->st_mtim.tv_nsec = i->mtime % 1000 * 1000000;
    st->st_atim = st->st_ctim = st->st_mtim;
}

static int m_getattr(const char *path, struct stat *st, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    yy_info_t i;
    if (o && o->f) {
        yy_fstat(o->f, &i);
        fill(&i, st);
        return 0;
    }
    if (o)
        return SYS(fstat(o->fd, st));
    int r = yy_stat(path, &i);
    if (r == 0) {
        fill(&i, st);
        return 0;
    }
    LOCAL(path);
    return here ? SYS(lstat(real, st)) : r;
}

typedef struct { void *buf; fuse_fill_dir_t fn; } list_t;

static void one(void *ud, const char *name, const yy_info_t *i)
{
    list_t *l = ud;
    struct stat st;
    if (i)
        fill(i, &st);
    l->fn(l->buf, name, i ? &st : NULL, 0, 0);
}

static int m_opendir(const char *path, struct fuse_file_info *fi)
{
    fi->fh = (uint64_t)(uintptr_t)rd_strdup(path);
    return 0;
}

static int m_releasedir(const char *path, struct fuse_file_info *fi)
{
    free((char *)(uintptr_t)fi->fh);
    return 0;
}

static int m_readdir(const char *path, void *buf, fuse_fill_dir_t fn, off_t off, struct fuse_file_info *fi, enum fuse_readdir_flags fl)
{
    path = (const char *)(uintptr_t)fi->fh; /* FUSE gives none here because of nullpath_ok */
    LOCAL(path);
    if (here) {
        DIR *d = opendir(real);
        if (!d)
            return -errno;
        for (struct dirent *e; (e = readdir(d));)
            fn(buf, e->d_name, NULL, 0, 0);
        closedir(d);
        return 0;
    }
    list_t l = { buf, fn };
    fn(buf, ".", NULL, 0, 0);
    fn(buf, "..", NULL, 0, 0);
    return yy_list(path, one, &l);
}

static void need_parent(const char *real) /* the folder around a local file may exist only on the NAS */
{
    char up[4700];
    snprintf(up, sizeof up, "%s", real);
    *strrchr(up, '/') = 0;
    rd_mkdirs(up, 0755);
}

/* 0, or why something local cannot be made: its folder has to exist. */
static int parent_there(const char *path)
{
    char up[4096];
    struct stat st;
    snprintf(up, sizeof up, "%s", path);
    char *sl = strrchr(up, '/');
    sl[sl == up] = 0;
    return m_getattr(up, &st, NULL);
}

static int open_any(const char *path, int flags, mode_t mode, struct fuse_file_info *fi)
{
    LOCAL(path);
    open_t *o = calloc(1, sizeof *o);
    int r = 0;
    o->fd = -1;
    o->append = !!(flags & O_APPEND);
    if (here) {
        if ((flags & O_CREAT) && !(r = parent_there(path)))
            need_parent(real);
        if (!r && (o->fd = open(real, flags | O_CLOEXEC, mode)) < 0)
            r = -errno;
    } else {
        r = yy_open(path, flags, !!(mode & S_IXUSR), &o->f);
    }
    if (r < 0)
        free(o);
    else
        fi->fh = (uint64_t)(uintptr_t)o;
    return r;
}

static int m_open(const char *path, struct fuse_file_info *fi) { return open_any(path, fi->flags & ~O_CREAT, 0, fi); }
static int m_create(const char *path, mode_t mode, struct fuse_file_info *fi) { return open_any(path, fi->flags | O_CREAT, mode, fi); }

static int m_release(const char *path, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    if (o->f)
        yy_close(o->f);
    else
        close(o->fd);
    free(o);
    return 0;
}

static int m_read(const char *path, char *buf, size_t n, off_t off, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    ssize_t r = o->f ? yy_read(o->f, buf, n, off) : pread(o->fd, buf, n, off);
    return o->f || r >= 0 ? (int)r : -errno;
}

static int m_write(const char *path, const char *buf, size_t n, off_t off, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    ssize_t r = o->f ? yy_write(o->f, buf, n, off, o->append) : pwrite(o->fd, buf, n, off);
    return o->f || r >= 0 ? (int)r : -errno;
}

static int m_truncate(const char *path, off_t size, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    yy_file_t *f;
    if (o)
        return o->f ? yy_truncate(o->f, size) : SYS(ftruncate(o->fd, size));
    LOCAL(path);
    if (here)
        return SYS(truncate(real, size));
    int r = yy_open(path, 0, 0, &f);
    if (r == 0) {
        r = yy_truncate(f, size);
        yy_close(f);
    }
    return r;
}

static int m_fsync(const char *path, int data, struct fuse_file_info *fi)
{
    open_t *o = of(fi);
    return o->f ? yy_sync(o->f) : SYS(fsync(o->fd));
}

static int m_mkdir(const char *path, mode_t mode)
{
    LOCAL(path);
    if (!here)
        return yy_mkdir(path);
    int r = parent_there(path);
    if (r)
        return r;
    need_parent(real);
    return SYS(mkdir(real, mode));
}

static int m_rmdir(const char *path)
{
    LOCAL(path);
    return here ? SYS(rmdir(real)) : yy_rmdir(path);
}

static int m_unlink(const char *path)
{
    LOCAL(path);
    return here ? SYS(unlink(real)) : yy_unlink(path);
}

static int m_rename(const char *from, const char *to, unsigned flags)
{
    char a[4700], b[4700];
    int la = yy_local(from, a, sizeof a), lb = yy_local(to, b, sizeof b);
    if (flags & ~1u) /* only RENAME_NOREPLACE */
        return -EINVAL;
    if (la != lb)
        return -EXDEV; /* mv copies then */
    if (!la)
        return yy_rename(from, to, flags & 1);
    need_parent(b);
    return SYS(renameat2(AT_FDCWD, a, AT_FDCWD, b, flags));
}

static int m_utimens(const char *path, const struct timespec t[2], struct fuse_file_info *fi)
{
    if (!path)
        return 0;
    LOCAL(path);
    if (here)
        return SYS(utimensat(AT_FDCWD, real, t, AT_SYMLINK_NOFOLLOW));
    if (t && t[1].tv_nsec == UTIME_OMIT)
        return 0;
    int64_t ms = !t || t[1].tv_nsec == UTIME_NOW ? (int64_t)rd_now_ms() : (int64_t)t[1].tv_sec * 1000 + t[1].tv_nsec / 1000000;
    return yy_attr(path, ms > 0 ? ms : 1, -1);
}

static int m_chmod(const char *path, mode_t mode, struct fuse_file_info *fi)
{
    if (!path)
        return 0;
    LOCAL(path);
    return here ? SYS(chmod(real, mode)) : yy_attr(path, 0, !!(mode & S_IXUSR));
}

static int m_chown(const char *path, uid_t u, gid_t g, struct fuse_file_info *fi)
{
    return (u == (uid_t)-1 || u == getuid()) && (g == (gid_t)-1 || g == getgid()) ? 0 : -EPERM;
}

static int m_symlink(const char *to, const char *path)
{
    LOCAL(path);
    if (!here)
        return -EPERM; /* the NAS keeps no links: they could lead out of a person's folder */
    int r = parent_there(path);
    if (r)
        return r;
    need_parent(real);
    return SYS(symlink(to, real));
}

static int m_link(const char *from, const char *to)
{
    char a[4700], b[4700];
    if (!yy_local(from, a, sizeof a) || !yy_local(to, b, sizeof b))
        return -EPERM;
    return SYS(link(a, b));
}

static int m_readlink(const char *path, char *buf, size_t n)
{
    LOCAL(path);
    ssize_t r = here ? readlink(real, buf, n - 1) : -1;
    if (r < 0)
        return here ? -errno : -EINVAL;
    buf[r] = 0;
    return 0;
}

static int m_statfs(const char *path, struct statvfs *v)
{
    double total, left;
    yy_space(&total, &left);
    memset(v, 0, sizeof *v);
    v->f_bsize = v->f_frsize = 4096;
    v->f_blocks = (fsblkcnt_t)(total / 4096);
    v->f_bfree = v->f_bavail = (fsblkcnt_t)(left / 4096);
    v->f_namemax = 255;
    return 0;
}

static void *m_init(struct fuse_conn_info *conn, struct fuse_config *cfg)
{
    cfg->use_ino = 1;
    cfg->hard_remove = 1;  /* open files keep their contents without a hidden name */
    cfg->nullpath_ok = 1;  /* no path for files that were removed while open */
    cfg->auto_cache = 1;   /* read again when date or size changed */
    cfg->attr_timeout = 1;
    cfg->entry_timeout = 1;
    cfg->negative_timeout = 0;
    return NULL;
}

static const struct fuse_operations OPS = {
    .init = m_init, .getattr = m_getattr, .opendir = m_opendir, .readdir = m_readdir, .releasedir = m_releasedir, .open = m_open, .create = m_create, .release = m_release,
    .read = m_read, .write = m_write, .truncate = m_truncate, .fsync = m_fsync, .mkdir = m_mkdir, .rmdir = m_rmdir,
    .unlink = m_unlink, .rename = m_rename, .utimens = m_utimens, .chmod = m_chmod, .chown = m_chown, .symlink = m_symlink,
    .link = m_link, .readlink = m_readlink, .statfs = m_statfs,
};

void mount_end(void)
{
    if (fuse)
        fuse_exit(fuse);
}

int mount_run(const char *dir)
{
    char *argv[] = { "yyfs", "-o", "fsname=yyfs,subtype=yyfs,default_permissions", NULL };
    struct fuse_args args = FUSE_ARGS_INIT(3, argv);
    struct fuse_loop_config *lc = NULL;
    fuse = fuse_new(&args, &OPS, sizeof OPS, NULL);
    if (!fuse || fuse_mount(fuse, dir) != 0) {
        fprintf(stderr, "yyfs: cannot mount at %s. Is it in use already? (fusermount3 -u %s)\n", dir, dir);
        return 1;
    }
    struct fuse_session *se = fuse_get_session(fuse);
    fuse_set_signal_handlers(se);
    lc = fuse_loop_cfg_create();
    fuse_loop_cfg_set_max_threads(lc, 16);
    fuse_loop_mt(fuse, lc);
    fuse_loop_cfg_destroy(lc);
    fuse_remove_signal_handlers(se);
    fuse_unmount(fuse);
    fuse_destroy(fuse);
    fuse_opt_free_args(&args);
    fuse = NULL;
    return 0;
}
