/* The connection to one NAS, on a thread of its own. Requests come from any other thread and block
 * until they are answered, or until the connection is lost. It connects again by itself. */
#ifndef YY_NET_H
#define YY_NET_H

#include <stddef.h>
#include <stdint.h>

#include "cJSON.h"

enum { NET_OK = 0, NET_LOST = -1, /* not connected: try again later */
       NET_NO = -2 };             /* the NAS refused; err says why */

typedef struct {
    char hub[300], cookie[200], ca[256];
    char nas[64], known[100];                    /* device id ("" = the first one), its key's fingerprint */
    void (*on_known)(const char *nas, const char *fingerprint); /* first contact */
    /* On the network thread: must not wait for a request. */
    void (*on_online)(int online);
    void (*on_changed)(cJSON *d);                /* fs.changed; takes d */
} net_conf_t;

int  net_start(const net_conf_t *c);
void net_stop(void);
int  net_online(void);
int  net_wait(int ms);                           /* 1 when connected */
void net_status(char *path, size_t pcap, char *nas, size_t ncap, char *problem, size_t prcap);

/* All take d. *ack (if not NULL) gets the answer, to be deleted by the caller. */
int  net_call(const char *type, cJSON *d, cJSON **ack, char *err, size_t cap);
/* Contents: into fd at a place, or if fd is -1 into *mem (malloc'd, *n bytes). */
int  net_read(const char *type, cJSON *d, int fd, int64_t at, uint8_t **mem, size_t *n, cJSON **ack, char *err, size_t cap);
/* An upload: the whole file, or with recs (n blocks) only what the NAS lacks. *node: what is there now.
 * *sent, if given, counts the bytes that travelled, and changes while it runs. */
int  net_write(cJSON *d, int fd, int64_t size, const uint8_t *recs, size_t n, cJSON **node, volatile int64_t *sent,
               const volatile int *stop, char *err, size_t cap);
/* The network of this device changed: the line to the hub starts again at once. */
void net_moved(void);
/* After setting a stop: that upload ends with NET_LOST. 1: it can go on later, 2: what was sent is of no use. */
void net_poke(void);

#endif
