#include "sdp.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "rd.h"

/* The offerer (the NAS) says setup:active, so it is the DTLS client: browsers send a
 * fragmented ClientHello that mbedTLS cannot reassemble as a server, while their
 * ServerHello flight is fine. */
char *sdp_build(unsigned long long session, int version, const char *ufrag, const char *pwd, const char *fingerprint, int active)
{
    rd_buf_t b;
    rd_buf_init(&b);
    rd_buf_printf(&b,
                  "v=0\r\no=- %llu %d IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n"
                  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n"
                  "a=ice-ufrag:%s\r\na=ice-pwd:%s\r\na=ice-options:trickle\r\n"
                  "a=fingerprint:sha-256 %s\r\na=setup:%s\r\na=mid:0\r\n"
                  "a=sctp-port:5000\r\na=max-message-size:%d\r\n",
                  session, version, ufrag, pwd, fingerprint, active ? "active" : "passive", SDP_MAX_MESSAGE);
    rd_buf_append(&b, "", 1);
    return (char *)b.p;
}

int sdp_parse(const char *sdp, sdp_t *a)
{
    memset(a, 0, sizeof *a);
    a->sctp_port = 5000;
    a->max_message = 65536;
    int data = 0;
    char *copy = rd_strdup(sdp), *save = NULL;
    for (char *l = strtok_r(copy, "\r\n", &save); l; l = strtok_r(NULL, "\r\n", &save)) {
        if (!strncmp(l, "m=application ", 14))
            data = atoi(l + 14) != 0 && strstr(l, "SCTP");
        if (strncmp(l, "a=", 2))
            continue;
        const char *v = l + 2;
        if (!strncmp(v, "ice-ufrag:", 10))
            snprintf(a->ufrag, sizeof a->ufrag, "%s", v + 10);
        else if (!strncmp(v, "ice-pwd:", 8))
            snprintf(a->pwd, sizeof a->pwd, "%s", v + 8);
        else if (!strncasecmp(v, "fingerprint:sha-256 ", 20))
            snprintf(a->fingerprint, sizeof a->fingerprint, "%s", v + 20);
        else if (!strncmp(v, "setup:", 6))
            a->active = !strcmp(v + 6, "active");
        else if (!strncmp(v, "sctp-port:", 10))
            a->sctp_port = atoi(v + 10);
        else if (!strncmp(v, "max-message-size:", 17))
            a->max_message = (size_t)strtoul(v + 17, NULL, 10);
        else if (!strncmp(v, "candidate:", 10) && a->ncand < (int)RD_ARRAY_LEN(a->cand))
            snprintf(a->cand[a->ncand++], sizeof a->cand[0], "%s", v);
    }
    free(copy);
    return data && a->ufrag[0] && a->pwd[0] && a->fingerprint[0] ? 0 : -1;
}
