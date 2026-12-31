/* The NAS's files as this computer sees them. Everything works on local copies first; changes go to
 * the NAS in the background, also after a restart. Functions return 0 or -errno and may be called
 * from any thread. Paths start at the person's folder: "/Photos/a.jpg".
 *
 * state/ tree         the last known list of files, one JSON array a line
 *        journal      folders made, things moved and removed, not yet done on the NAS
 *        files/ID     contents, whole or in part;  files/ID.m  what they belong to
 *        local/       what stays on this computer (node_modules, .DS_Store and so on) */
#ifndef YY_STORE_H
#define YY_STORE_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

typedef struct {
    char state[512];
    double cache_bytes, keep_s, min_free; /* 1 GB, 7 days, 500 MB */
    const char *local;                    /* more names that stay here, separated by spaces */
} yy_conf_t;

typedef struct {
    int dir, exec;
    int64_t size, mtime; /* ms */
    uint64_t ino;
} yy_info_t;

typedef struct yy_file yy_file_t;

int  yy_start(const yy_conf_t *c); /* before net_start */
void yy_stop(void);                /* after net_stop */
void yy_on_online(int online);
struct cJSON;
void yy_on_changed(struct cJSON *d);
int  yy_ready(void);               /* there is a list of files */

int  yy_stat(const char *path, yy_info_t *out);
int  yy_list(const char *path, void (*fn)(void *ud, const char *name, const yy_info_t *i), void *ud); /* i NULL: a local name */
int  yy_open(const char *path, int flags, int exec, yy_file_t **out); /* O_CREAT, O_EXCL, O_TRUNC */
void yy_close(yy_file_t *f);
ssize_t yy_read(yy_file_t *f, void *buf, size_t n, int64_t off);
ssize_t yy_write(yy_file_t *f, const void *buf, size_t n, int64_t off, int append);
int  yy_truncate(yy_file_t *f, int64_t size);
int  yy_sync(yy_file_t *f);
void yy_fstat(yy_file_t *f, yy_info_t *out);
int  yy_mkdir(const char *path);
int  yy_rmdir(const char *path);
int  yy_unlink(const char *path);
int  yy_rename(const char *from, const char *to, int noreplace);
int  yy_attr(const char *path, int64_t mtime, int exec); /* mtime 0, exec -1: as it is */
void yy_space(double *total, double *free);
/* 1 if this stays on this computer; real gets where. */
int  yy_local(const char *path, char *real, size_t cap);
/* Everything for a status window, as JSON. */
char *yy_status(void);
int  yy_free_up(void); /* removes every copy that may be removed */

#endif
