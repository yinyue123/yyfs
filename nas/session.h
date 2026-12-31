/* One connected client. */
#ifndef YY_SESSION_H
#define YY_SESSION_H

#include <sys/stat.h>

#include "cJSON.h"
#include "peer.h"
#include "space.h"

typedef struct session {
    unsigned serial;           /* jobs keep this and not the pointer: the client may be gone when they end */
    char sid[32], user[64];
    int owner;                 /* of the NAS: may use the terminal */
    peer_t *peer;
    double speed_left;
    space_t *space;            /* set by the first file request */
    int wants_changes;
    struct stream *streams;    /* files.c: on their way to the client */
    struct upload *uploads;
    struct put *puts;          /* sync.c: uploads of what differs */
    struct media *media;       /* media.c: movies being converted */
    struct session *next;
} session_t;

session_t *session_first(void);
session_t *session_by_serial(unsigned serial);
void session_ctrl(session_t *s, cJSON *m); /* takes m */
void session_error(session_t *s, long id, const char *code, const char *text);
void session_pump(session_t *s);

/* files.c */
int  files_request(session_t *s, const char *type, long id, cJSON *d); /* 0: not a file request */
void files_data(session_t *s, const uint8_t *d, size_t n);
int  files_pump(session_t *s);   /* sends one piece; 0 = nothing to send now */
void files_drop(session_t *s);
int  files_space(session_t *s, long id); /* sets s->space; 0: the error is sent */

int  files_place(space_t *space, int fd, const char *tmp, char *path, size_t cap, double bytes, double mtime, double base, int exec, char *err, size_t errcap);
const char *files_why(int e);

/* sync.c */
uint8_t *sync_blocks(space_t *s, const char *path, int fd, const struct stat *st, size_t *n); /* on a job thread */
void sync_put(session_t *s, long id, cJSON *d);
int  sync_data(session_t *s, long id, const uint8_t *d, size_t n); /* 0: not one of its uploads */
int  sync_pump(session_t *s);
void sync_cancel(session_t *s, long id, int drop);
void sync_drop(session_t *s);

/* media.c */
int  media_request(session_t *s, const char *type, long id, cJSON *d);
int  media_pump(session_t *s);
void media_drop(session_t *s);

/* bt.c */
int  bt_request(session_t *s, const char *type, long id, cJSON *d);

/* term.c */
int  term_request(session_t *s, const char *type, long id, cJSON *d);
void term_data(session_t *s, const uint8_t *d, size_t n);
void term_resume(session_t *s);
void term_drop(session_t *s);
void term_end_all(void);

#endif
