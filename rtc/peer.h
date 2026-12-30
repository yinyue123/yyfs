/* A WebRTC peer connection with data channels only. Any number run side by side on one
 * loop. The NAS offers; browsers and libyyfs clients answer. The path can change while
 * connected (ICE restart): the DTLS session and the channels stay up. */
#ifndef RTC_PEER_H
#define RTC_PEER_H

#include "cJSON.h"
#include "ev.h"
#include "ice.h"

typedef struct peer peer_t;

enum { PEER_CONNECTING, PEER_CONNECTED, PEER_INTERRUPTED, PEER_CLOSED };

typedef struct {
    void (*on_signal)(void *ud, cJSON *d); /* for the other side, through the hub; takes d */
    void (*on_state)(void *ud, int state, const char *reason);
    void (*on_path)(void *ud);             /* the route changed: see peer_info */
    void (*on_open)(void *ud, const char *label);
    void (*on_message)(void *ud, const char *label, int binary, const uint8_t *d, size_t n);
    void (*on_writable)(void *ud);         /* room to send bulk data again */
} peer_cb_t;

/* Creates this process's certificate; with a path it is kept there, so that clients can
 * recognize this NAS by its fingerprint. 0 or -1. */
int     peer_global_init(const char *identity_file);
const char *peer_fingerprint(void);

peer_t *peer_new(struct ev_loop *loop, int offerer, const cJSON *ice_servers, int force_relay, const char *ca_file,
                 peer_cb_t cb, void *ud);
/* Safe inside callbacks. No callbacks follow. */
void    peer_free(peer_t *p);
/* Answerer: only accept this certificate ("AB:CD:…"). */
void    peer_expect(peer_t *p, const char *fingerprint);
const char *peer_remote_fingerprint(const peer_t *p);
void    peer_signal(peer_t *p, const cJSON *d); /* from the other side */
/* New servers, e.g. another TURN server. The offerer starts moving at once; the answerer
 * uses them when the new offer arrives. With only_if_lost, a link that works is left alone. */
void    peer_set_servers(peer_t *p, const cJSON *ice_servers, int force_relay, int only_if_lost);
int     peer_open(peer_t *p, const char *label);
/* Always takes the message (it queues when the buffer is full), or -1 when closed. */
int     peer_send(peer_t *p, const char *label, int binary, const void *d, size_t n);
/* Bulk senders stop above PEER_BULK_LIMIT and go on at on_writable: that leaves room for the
 * terminal and control messages. */
#define PEER_BULK_LIMIT (1536 * 1024)
size_t  peer_buffered(const peer_t *p);
int     peer_state(const peer_t *p);
void    peer_info(const peer_t *p, ice_info_t *out);

#endif
