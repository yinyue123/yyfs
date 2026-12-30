/* yyfsd: the NAS daemon. */
#ifndef YY_NAS_H
#define YY_NAS_H

#include "cJSON.h"
#include "conf.h"
#include "ev.h"

typedef struct {
    struct ev_loop *loop;
    rd_conf_t *conf;
    char ca_file[256];
} nas_t;

extern nas_t N;

/* session.c: one per connected client */
void session_hub_message(cJSON *m); /* session.start, signal, session.turn, session.end */
void session_resume_all(void);       /* connected to the hub again */
void session_end_all(void);

/* bt.c */
void bt_init(void);
void bt_end(void); /* then the loop ends */

#endif
