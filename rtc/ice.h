/* ICE agent (RFC 8445), one component, IPv4. It has its own UDP socket for direct
 * paths and one TURN client per relay (turnc.h). The NAS is always the controlling side. */
#ifndef RTC_ICE_H
#define RTC_ICE_H

#include <stdint.h>

#include "cJSON.h"
#include "ev.h"

enum { ICE_NEW, ICE_CHECKING, ICE_CONNECTED, ICE_DISCONNECTED, ICE_FAILED };

typedef struct ice ice_t;

typedef struct {
    void (*on_candidate)(void *ud, ice_t *ice, const char *cand); /* "candidate:…"; NULL = gathering is done */
    void (*on_state)(void *ud, ice_t *ice, int state);
    void (*on_data)(void *ud, ice_t *ice, const uint8_t *d, size_t n);
} ice_cb_t;

typedef struct {
    const char *path;   /* "direct", "relay/udp", "relay/tcp", "relay/tls"; "relay": the far end's; or "none" */
    const char *remote_type; /* the far end's candidate: "host", "srflx", "prflx", "relay" */
    char relay_url[300], local[64], remote[64];
    char seen[64];      /* our address as the far end sees it: behind a NAT, or on the relay */
    int rtt_ms;
    double silent;      /* seconds since the far end last answered; it is asked every 4 */
} ice_info_t;

/* servers: a WebRTC iceServers array (may be NULL). Does not call back before returning.
 * Never call ice_free from inside a callback. */
ice_t      *ice_new(struct ev_loop *loop, int controlling, const cJSON *servers, int force_relay, const char *ca_file,
                    ice_cb_t cb, void *ud);
void        ice_free(ice_t *ice);
void        ice_gather(ice_t *ice);
const char *ice_ufrag(const ice_t *ice);
const char *ice_pwd(const ice_t *ice);
const char *ice_remote_ufrag(const ice_t *ice);
void        ice_set_remote(ice_t *ice, const char *ufrag, const char *pwd);
void        ice_add_remote(ice_t *ice, const char *cand);
int         ice_send(ice_t *ice, const void *d, size_t n);
int         ice_state(const ice_t *ice);
void        ice_info(const ice_t *ice, ice_info_t *out);

#endif
