/* One connected client. */
#ifndef YY_SESSION_H
#define YY_SESSION_H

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
