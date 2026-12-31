/* One person's folder on the NAS. Paths look like "/Photos/a.jpg", start at that folder, and
 * cannot lead out of it: no "..", no symbolic links. Folders named .yyfs are yyfs's own.
 * /Family is one folder for everybody, kept in <root>/.family. */
#ifndef YY_SPACE_H
#define YY_SPACE_H

#include <pthread.h>
#include <sys/types.h>

#include "cJSON.h"
#include "ev.h"

typedef struct space {
    char user[64], root[512];
    int fd;                /* the folder */
    int shared;            /* what everyone sees as /Family */
    int nfd;               /* inotify */
    ev_io nio;
    ev_timer flush;
    pthread_mutex_t mu;    /* guards watch and nwatch */
    char **watch;          /* inotify's number -> path */
    int nwatch, full;
    int scans;             /* running: changes are held back until they are done */
    char **dirty;
    size_t ndirty, cdirty;
    int overflow;
    struct space *next;
} space_t;

/* NULL with a reason in err. */
space_t *space_get(struct ev_loop *loop, const char *base, const char *user, char *err, size_t cap);

int   space_path_ok(const char *path);
int   space_is_fixed(const char *path); /* Documents, Photos and so on stay where they are */
int   space_open(space_t *s, const char *path, int flags, mode_t mode);
/* Opens the folder a path is in; name gets the last part. */
int   space_parent(space_t *s, const char *path, char name[256]);
/* Opens <top folder>/.yyfs/<sub>, making it if needed. */
int   space_meta(space_t *s, const char *path, const char *sub);
/* [path, size or -1 for a folder, mtime in ms, original place if in the Trash]; NULL if not there. */
cJSON *space_node(space_t *s, const char *path);
/* Appends everything below dir to out, and watches it for changes. */
int   space_scan(space_t *s, const char *dir, cJSON *out); /* 0, or -1 and errno */
void  space_folders(space_t *s);
/* Call on the loop around a scan that runs on a thread. */
void  space_hold(space_t *s, int on);

/* files.c: tells everyone connected. set: nodes, del: paths, all: read the whole tree again. */
void  space_changed(space_t *s, cJSON *set, cJSON *del, int all);

#endif
