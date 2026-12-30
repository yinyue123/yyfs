/* SDP for a data-channel-only session: one m=application section. */
#ifndef RTC_SDP_H
#define RTC_SDP_H

#include <stddef.h>

typedef struct {
    char ufrag[64], pwd[128], fingerprint[100];
    int active;      /* a=setup:active: that side starts DTLS */
    int sctp_port;
    size_t max_message;
    char cand[16][256];
    int ncand;
} sdp_t;

#define SDP_MAX_MESSAGE 262144

/* malloc'd; version rises with every new offer of a session */
char *sdp_build(unsigned long long session, int version, const char *ufrag, const char *pwd, const char *fingerprint, int active);
int   sdp_parse(const char *sdp, sdp_t *out);

#endif
