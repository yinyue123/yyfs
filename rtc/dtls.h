/* DTLS 1.2 for WebRTC data channels, on mbedTLS. */
#ifndef RTC_DTLS_H
#define RTC_DTLS_H

#include <stddef.h>
#include <stdint.h>

#include "ev.h"

typedef struct dtls dtls_t;

typedef struct {
    void (*send)(void *ud, const uint8_t *d, size_t n); /* records out, to ICE */
    void (*on_connected)(void *ud, int is_client);
    void (*on_data)(void *ud, const uint8_t *d, size_t n); /* application data (SCTP) */
    void (*on_closed)(void *ud, int error);
} dtls_cb_t;

/* This process's key and certificate: read from the file, or made (and saved there, mode 0600).
 * NULL: a new one each run. Returns 0 on success; later calls change nothing. */
int         dtls_global_init(const char *identity_file);
/* "AB:CD:…" SHA-256 fingerprint of our certificate */
const char *dtls_fingerprint(void);

/* remote_fp: the peer's a=fingerprint value (sha-256 "AB:CD:…") */
dtls_t *dtls_new(struct ev_loop *loop, int is_client, const char *remote_fp, dtls_cb_t cb, void *ud);
void    dtls_start(dtls_t *d);
void    dtls_input(dtls_t *d, const uint8_t *data, size_t n);
int     dtls_write(dtls_t *d, const uint8_t *data, size_t n);
int     dtls_connected(const dtls_t *d);
void    dtls_free(dtls_t *d);

#endif
