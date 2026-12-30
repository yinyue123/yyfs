/* TURN client (RFC 8656): one allocation on one server, over UDP, TCP or TLS.
 * An ICE agent runs several side by side, one per server and transport. */
#ifndef RTC_TURNC_H
#define RTC_TURNC_H

#include <stddef.h>
#include <stdint.h>

#include "ev.h"
#include "plat.h"

typedef struct turnc turnc_t;

enum { TURNC_UDP, TURNC_TCP, TURNC_TLS };
enum { TURNC_WAITING, TURNC_READY, TURNC_FAILED };

typedef struct {
    void (*on_state)(void *ud, turnc_t *t, int state); /* ready (once) or failed */
    void (*on_data)(void *ud, turnc_t *t, const struct sockaddr_storage *peer, const uint8_t *d, size_t n);
} turnc_cb_t;

/* "stun:host:port", "turn:host:port?transport=udp|tcp", "turns:host:port". Returns 0, or -1. */
int turnc_parse_url(const char *url, int *is_turn, int *transport, char *host, size_t hostcap, int *port);

/* ca_file: trusted roots for turns: ("" or NULL = the system's). NULL when the URL is not a TURN one. */
turnc_t    *turnc_new(struct ev_loop *loop, const char *url, const char *user, const char *pass, const char *ca_file,
                      turnc_cb_t cb, void *ud);
void        turnc_free(turnc_t *t);
int         turnc_state(const turnc_t *t);
int         turnc_transport(const turnc_t *t);
const char *turnc_url(const turnc_t *t);
const struct sockaddr_storage *turnc_relay(const turnc_t *t);  /* our address on the server */
const struct sockaddr_storage *turnc_mapped(const turnc_t *t); /* how the server sees us */
/* Asks for a permission for this peer. Returns 1 when it is there, 0 while waiting, -1 refused. */
int         turnc_permit(turnc_t *t, const struct sockaddr_storage *peer);
void        turnc_bind(turnc_t *t, const struct sockaddr_storage *peer); /* a channel: less overhead */
int         turnc_send(turnc_t *t, const struct sockaddr_storage *peer, const void *d, size_t n);

/* Looks a host name up on its own thread and calls back on the loop (addr NULL = not found, IPv4 only).
 * Returns a handle for resolve_cancel, valid until the callback. */
typedef struct resolve resolve_t;
resolve_t *resolve_start(struct ev_loop *loop, const char *host, int port,
                         void (*cb)(void *ud, const struct sockaddr_storage *addr), void *ud);
void       resolve_cancel(resolve_t *r);

#endif
