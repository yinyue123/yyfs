#include "peer.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "dtls.h"
#include "msg.h"
#include "rd.h"
#include "sctp.h"
#include "sdp.h"

#define CONNECT_TIMEOUT 45.
#define RECOVER_TIMEOUT 60.
#define MAX_QUEUE (16 * 1024 * 1024)

typedef struct qmsg {
    struct qmsg *next;
    char label[64];
    int binary;
    size_t n;
    uint8_t d[];
} qmsg_t;

struct peer {
    struct ev_loop *loop;
    peer_cb_t cb;
    void *ud;
    int offerer, force_relay, state, freeing, version, want_restart, failed, got_answer;
    unsigned long long session;
    char ca_file[256], expect[100], remote_fp[100];
    cJSON *servers;
    ice_t *ice;    /* carries the data */
    ice_t *next;   /* being set up by a restart */
    ice_t *old;    /* just replaced: late packets still arrive on it for a while */
    ev_tstamp old_until, started, lost_at, retry_at;
    dtls_t *dtls;
    sctp_t *sctp;
    int sctp_port;
    qmsg_t *q, **qtail;
    size_t queued;
    ev_timer tick, reaper;
};

int peer_global_init(const char *identity_file) { return dtls_global_init(identity_file); }
const char *peer_fingerprint(void) { return dtls_fingerprint(); }

static void set_state(peer_t *p, int st, const char *reason)
{
    if (p->state == st || p->state == PEER_CLOSED || p->freeing)
        return;
    p->state = st;
    if (p->cb.on_state)
        p->cb.on_state(p->ud, st, reason);
}

static void signal_out(peer_t *p, cJSON *d)
{
    if (p->freeing || !p->cb.on_signal)
        cJSON_Delete(d);
    else
        p->cb.on_signal(p->ud, d);
}

/* ---------------- data channels ---------------- */

static void flush_queue(peer_t *p)
{
    while (p->q && p->sctp && sctp_send(p->sctp, p->q->label, p->q->binary, p->q->d, p->q->n) == 0) {
        qmsg_t *m = p->q;
        p->q = m->next;
        if (!p->q)
            p->qtail = &p->q;
        p->queued -= m->n;
        free(m);
    }
}

static void sctp_out(void *ud, const uint8_t *d, size_t n)
{
    peer_t *p = ud;
    if (p->dtls)
        dtls_write(p->dtls, d, n);
}

static void sctp_opened(void *ud, const char *label)
{
    peer_t *p = ud;
    if (p->freeing)
        return;
    set_state(p, PEER_CONNECTED, NULL);
    if (!p->freeing && p->cb.on_open)
        p->cb.on_open(p->ud, label);
}

static void sctp_message(void *ud, const char *label, int binary, const uint8_t *d, size_t n)
{
    peer_t *p = ud;
    if (!p->freeing && p->cb.on_message)
        p->cb.on_message(p->ud, label, binary, d, n);
}

static void check_writable(peer_t *p)
{
    flush_queue(p);
    if (!p->freeing && p->cb.on_writable && p->sctp && peer_buffered(p) < PEER_BULK_LIMIT)
        p->cb.on_writable(p->ud);
}

static void sctp_writable(void *ud) { check_writable(ud); }
static void sctp_closed(void *ud) { set_state(ud, PEER_CLOSED, "the other side left"); }

/* ---------------- DTLS ---------------- */

static void dtls_out(void *ud, const uint8_t *d, size_t n)
{
    peer_t *p = ud;
    if (p->ice)
        ice_send(p->ice, d, n);
}

static void dtls_up(void *ud, int is_client)
{
    peer_t *p = ud;
    if (p->freeing)
        return;
    p->sctp = sctp_new(p->loop, is_client, 5000, p->sctp_port,
                       (sctp_cb_t){ sctp_out, sctp_opened, sctp_message, sctp_writable, sctp_closed }, p);
    if (!p->sctp) {
        set_state(p, PEER_CLOSED, "SCTP failed");
        return;
    }
    if (p->offerer)
        sctp_open_channel(p->sctp, "ctrl");
}

static void dtls_data(void *ud, const uint8_t *d, size_t n)
{
    peer_t *p = ud;
    if (p->sctp && !p->freeing)
        sctp_input(p->sctp, d, n);
}

static void dtls_closed(void *ud, int err) { set_state(ud, PEER_CLOSED, err ? "encryption failed" : "the other side left"); }

static void start_dtls(peer_t *p)
{
    if (p->dtls || !p->remote_fp[0])
        return;
    p->dtls = dtls_new(p->loop, p->offerer, p->remote_fp, (dtls_cb_t){ dtls_out, dtls_up, dtls_data, dtls_closed }, p);
    if (!p->dtls)
        set_state(p, PEER_CLOSED, "encryption failed");
    else if (p->offerer)
        dtls_start(p->dtls);
}

/* ---------------- ICE ---------------- */

static void retire(peer_t *p, ice_t *ice)
{
    ice_free(p->old);
    p->old = ice;
    p->old_until = ev_now(p->loop) + 5.;
}

static void ice_cand(void *ud, ice_t *ice, const char *cand)
{
    peer_t *p = ud;
    cJSON *d = cJSON_CreateObject();
    cJSON_AddStringToObject(d, "type", "candidate");
    cJSON_AddStringToObject(d, "candidate", cand ? cand : ""); /* "" ends this generation, as in browsers */
    cJSON_AddStringToObject(d, "sdpMid", "0");
    cJSON_AddNumberToObject(d, "sdpMLineIndex", 0);
    cJSON_AddStringToObject(d, "usernameFragment", ice_ufrag(ice));
    signal_out(p, d);
}

static void ice_state_cb(void *ud, ice_t *ice, int st)
{
    peer_t *p = ud;
    if (p->freeing || ice == p->old)
        return;
    if (st == ICE_CONNECTED) {
        if (ice == p->next) {
            retire(p, p->ice);
            p->ice = ice;
            p->next = NULL;
        }
        p->lost_at = 0;
        p->retry_at = 0;
        start_dtls(p);
        if (p->sctp)
            set_state(p, PEER_CONNECTED, NULL);
        if (!p->freeing && p->cb.on_path)
            p->cb.on_path(p->ud);
    } else if (st == ICE_DISCONNECTED || st == ICE_FAILED) {
        if (ice == p->ice) {
            if (!p->lost_at)
                p->lost_at = ev_now(p->loop);
            if (p->dtls)
                set_state(p, PEER_INTERRUPTED, "connection lost, looking for another way");
        }
        p->failed = 1; /* the timer restarts ICE, or gives up on a move */
    }
}

static void ice_data(void *ud, ice_t *ice, const uint8_t *d, size_t n)
{
    peer_t *p = ud;
    if (p->freeing || !n || d[0] < 20 || d[0] > 63)
        return;
    if (!p->dtls)
        start_dtls(p); /* the far end was quicker */
    if (p->dtls)
        dtls_input(p->dtls, d, n);
}

static ice_t *new_ice(peer_t *p)
{
    return ice_new(p->loop, p->offerer, p->servers, p->force_relay, p->ca_file,
                   (ice_cb_t){ ice_cand, ice_state_cb, ice_data }, p);
}

static void send_sdp(peer_t *p, const char *type, ice_t *ice)
{
    char *sdp = sdp_build(p->session, ++p->version, ice_ufrag(ice), ice_pwd(ice), dtls_fingerprint(), p->offerer);
    cJSON *d = cJSON_CreateObject();
    cJSON_AddStringToObject(d, "type", type);
    cJSON_AddStringToObject(d, "sdp", sdp);
    free(sdp);
    signal_out(p, d);
}

/* Offerer: find a (new) path. While one works, it stays in use until the new one does. */
static void restart(peer_t *p)
{
    p->want_restart = p->failed = 0;
    ice_free(p->next);
    p->next = new_ice(p);
    p->got_answer = 0;
    p->retry_at = ev_now(p->loop) + 20.;
    send_sdp(p, "offer", p->next);
    ice_gather(p->next);
}

static void on_offer(peer_t *p, const sdp_t *s)
{
    ice_t *cur = p->next ? p->next : p->ice;
    if (cur && !strcmp(ice_remote_ufrag(cur), s->ufrag))
        return;
    ice_free(p->next);
    p->next = NULL;
    ice_t *ice = new_ice(p);
    if (p->ice)
        p->next = ice;
    else
        p->ice = ice;
    send_sdp(p, "answer", ice);
    ice_gather(ice);
    ice_set_remote(ice, s->ufrag, s->pwd);
    for (int i = 0; i < s->ncand; i++)
        ice_add_remote(ice, s->cand[i]);
}

void peer_signal(peer_t *p, const cJSON *d)
{
    const char *type = msg_str(d, "type", "");
    if (p->freeing || p->state == PEER_CLOSED)
        return;
    if (!strcmp(type, p->offerer ? "answer" : "offer")) {
        static sdp_t s;
        if (sdp_parse(msg_str(d, "sdp", ""), &s) < 0) {
            set_state(p, PEER_CLOSED, "bad session description");
            return;
        }
        /* The certificate cannot change within a session, and must be the expected one. */
        const char *want = p->remote_fp[0] ? p->remote_fp : p->expect;
        if (*want && !rd_streq_nocase(want, s.fingerprint)) {
            LOGW("peer: the other side's key is not the one we know");
            set_state(p, PEER_CLOSED, "key mismatch");
            return;
        }
        snprintf(p->remote_fp, sizeof p->remote_fp, "%s", s.fingerprint);
        p->sctp_port = s.sctp_port;
        if (!p->offerer) {
            on_offer(p, &s);
            return;
        }
        ice_t *ice = p->next ? p->next : p->ice;
        if (p->got_answer)
            return;
        p->got_answer = 1;
        ice_set_remote(ice, s.ufrag, s.pwd);
        for (int i = 0; i < s.ncand; i++)
            ice_add_remote(ice, s.cand[i]);
    } else if (!strcmp(type, "candidate")) {
        const char *c = msg_str(d, "candidate", ""), *uf = msg_str(d, "usernameFragment", "");
        ice_t *ice = p->next ? p->next : p->ice;
        if (p->ice && *uf && !strcmp(uf, ice_remote_ufrag(p->ice)))
            ice = p->ice;
        else if (ice && *uf && ice_remote_ufrag(ice)[0] && strcmp(uf, ice_remote_ufrag(ice)))
            return; /* from a generation that is gone */
        if (ice && *c)
            ice_add_remote(ice, c);
    }
}

/* ---------------- timers, lifetime ---------------- */

static void on_tick(struct ev_loop *loop, ev_timer *w, int revents)
{
    peer_t *p = w->data;
    ev_tstamp tn = ev_now(loop);
    if (p->old && tn > p->old_until) {
        ice_free(p->old);
        p->old = NULL;
    }
    if (p->state == PEER_CLOSED)
        return;
    if (p->state == PEER_CONNECTING && tn - p->started > CONNECT_TIMEOUT) {
        set_state(p, PEER_CLOSED, "no way to connect was found");
        return;
    }
    if (p->lost_at && tn - p->lost_at > RECOVER_TIMEOUT) {
        set_state(p, PEER_CLOSED, "connection lost");
        return;
    }
    if (p->failed && p->next && !p->lost_at && ice_state(p->next) == ICE_FAILED) {
        LOGW("peer: could not move to the new servers, staying on the path in use");
        ice_free(p->next);
        p->next = NULL;
        p->failed = 0;
        if (p->cb.on_path)
            p->cb.on_path(p->ud);
    }
    if (p->offerer && !p->freeing &&
        (p->want_restart || (p->dtls && p->lost_at && (!p->next || ice_state(p->next) == ICE_FAILED || tn > p->retry_at))))
        restart(p);
    if (p->freeing)
        return;
    check_writable(p);
}

static void on_reap(struct ev_loop *loop, ev_timer *w, int revents)
{
    peer_t *p = w->data;
    sctp_free(p->sctp);
    p->sctp = NULL;
    dtls_free(p->dtls); /* its goodbye still goes out through ICE */
    p->dtls = NULL;
    ice_free(p->ice);
    ice_free(p->next);
    ice_free(p->old);
    while (p->q) {
        qmsg_t *m = p->q;
        p->q = m->next;
        free(m);
    }
    cJSON_Delete(p->servers);
    free(p);
}

peer_t *peer_new(struct ev_loop *loop, int offerer, const cJSON *servers, int force_relay, const char *ca_file, peer_cb_t cb,
                 void *ud)
{
    peer_t *p = calloc(1, sizeof *p);
    p->loop = loop;
    p->offerer = offerer;
    p->force_relay = force_relay;
    p->cb = cb;
    p->ud = ud;
    p->sctp_port = 5000;
    p->qtail = &p->q;
    p->started = ev_now(loop);
    p->servers = servers ? cJSON_Duplicate(servers, 1) : cJSON_CreateArray();
    snprintf(p->ca_file, sizeof p->ca_file, "%s", ca_file ? ca_file : "");
    rd_random(&p->session, sizeof p->session);
    p->session >>= 2;
    ev_timer_init(&p->tick, on_tick, 0.1, 0.1);
    ev_timer_init(&p->reaper, on_reap, 0., 0.);
    p->tick.data = p->reaper.data = p;
    ev_timer_start(loop, &p->tick);
    if (offerer) {
        p->ice = new_ice(p);
        send_sdp(p, "offer", p->ice);
        ice_gather(p->ice);
    }
    return p;
}

void peer_free(peer_t *p)
{
    if (!p || p->freeing)
        return;
    p->freeing = 1;
    ev_timer_stop(p->loop, &p->tick);
    ev_timer_start(p->loop, &p->reaper);
}

void peer_expect(peer_t *p, const char *fp) { snprintf(p->expect, sizeof p->expect, "%s", fp ? fp : ""); }
const char *peer_remote_fingerprint(const peer_t *p) { return p->remote_fp; }

void peer_set_servers(peer_t *p, const cJSON *servers, int force_relay, int only_if_lost)
{
    cJSON_Delete(p->servers);
    p->servers = servers ? cJSON_Duplicate(servers, 1) : cJSON_CreateArray();
    p->force_relay = force_relay;
    if (p->offerer && p->state != PEER_CLOSED && !p->freeing && (!only_if_lost || p->lost_at))
        p->want_restart = 1; /* from the timer: this may be running inside one of our callbacks */
}

int peer_open(peer_t *p, const char *label) { return p->sctp && !p->freeing ? sctp_open_channel(p->sctp, label) : -1; }

int peer_send(peer_t *p, const char *label, int binary, const void *d, size_t n)
{
    if (p->freeing || !p->sctp || p->state == PEER_CLOSED || n > SDP_MAX_MESSAGE)
        return -1;
    if (!p->q && sctp_send(p->sctp, label, binary, d, n) == 0)
        return 0;
    if (p->queued + n > MAX_QUEUE || !sctp_is_open(p->sctp, label))
        return -1;
    qmsg_t *m = malloc(sizeof *m + n);
    m->next = NULL;
    snprintf(m->label, sizeof m->label, "%s", label);
    m->binary = binary;
    m->n = n;
    memcpy(m->d, d, n);
    *p->qtail = m;
    p->qtail = &m->next;
    p->queued += n;
    return 0;
}

size_t peer_buffered(const peer_t *p) { return p->queued + (p->sctp ? sctp_buffered(p->sctp) : 0); }
int peer_state(const peer_t *p) { return p->state; }

void peer_info(const peer_t *p, ice_info_t *o)
{
    if (p->ice) {
        ice_info(p->ice, o);
    } else {
        memset(o, 0, sizeof *o);
        o->path = o->remote_type = "none";
    }
}
