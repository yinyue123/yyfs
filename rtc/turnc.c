#include "turnc.h"

#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <mbedtls/ctr_drbg.h>
#include <mbedtls/entropy.h>
#include <mbedtls/error.h>
#include <mbedtls/net_sockets.h>
#include <mbedtls/ssl.h>

#include "cas.h"
#include "rd.h"
#include "stun.h"

#define MAX_PEERS 32
#define TICK 0.05
#define MAX_BACKLOG (512 * 1024) /* TCP: past this, packets are dropped, as a full UDP queue would */
#define MAX_FRAME 65556

/* ---------------- name lookup ---------------- */

struct resolve {
    char host[256];
    int port, ok;
    struct sockaddr_storage addr;
    void (*cb)(void *ud, const struct sockaddr_storage *addr);
    void *ud;
    struct ev_loop *loop;
    ev_async done;
};

static void *resolve_thread(void *arg)
{
    resolve_t *r = arg;
    struct addrinfo hints = { .ai_family = AF_INET, .ai_socktype = SOCK_DGRAM }, *ai;
    if (!getaddrinfo(r->host, NULL, &hints, &ai)) {
        memcpy(&r->addr, ai->ai_addr, ai->ai_addrlen);
        ((struct sockaddr_in *)&r->addr)->sin_port = htons((uint16_t)r->port);
        r->ok = 1;
        freeaddrinfo(ai);
    }
    ev_async_send(r->loop, &r->done);
    return NULL;
}

static void on_resolved(struct ev_loop *loop, ev_async *w, int revents)
{
    resolve_t *r = w->data;
    ev_async_stop(loop, w);
    if (r->cb)
        r->cb(r->ud, r->ok ? &r->addr : NULL);
    free(r);
}

resolve_t *resolve_start(struct ev_loop *loop, const char *host, int port,
                         void (*cb)(void *ud, const struct sockaddr_storage *addr), void *ud)
{
    resolve_t *r = calloc(1, sizeof *r);
    snprintf(r->host, sizeof r->host, "%s", host);
    r->port = port;
    r->cb = cb;
    r->ud = ud;
    r->loop = loop;
    ev_async_init(&r->done, on_resolved);
    r->done.data = r;
    ev_async_start(loop, &r->done);
    if (rd_thread_detached(resolve_thread, r))
        ev_async_send(loop, &r->done); /* reported as not found */
    return r;
}

void resolve_cancel(resolve_t *r)
{
    if (r)
        r->cb = NULL;
}

/* ---------------- client ---------------- */

enum { S_RESOLVE, S_CONNECT, S_TLS, S_ALLOC, S_READY, S_FAILED };

typedef struct {
    struct sockaddr_storage addr;
    uint16_t channel;
    int perm, refused, want_bind, bound;
    uint8_t perm_tid[12], bind_tid[12];
    ev_tstamp perm_at, perm_tx, bind_at, bind_tx;
    int perm_tries, bind_tries;
} tpeer_t;

struct turnc {
    struct ev_loop *loop;
    turnc_cb_t cb;
    void *ud;
    char url[300], host[256], user[256], pass[256], ca_file[256], realm[128], nonce[256];
    int port, transport, st, authed, tries;
    resolve_t *res;
    struct sockaddr_storage server, relay, mapped;
    int fd;
    ev_io rio, wio;
    ev_timer tick;
    ev_tstamp started, next_tx, refresh_at, refresh_tx;
    uint8_t key[16], tid[12], refresh_tid[12];
    int refreshing;
    tpeer_t peers[MAX_PEERS];
    int npeers;
    rd_buf_t in, out;
    int tls_on;
    size_t tls_wlen;
    mbedtls_ssl_context ssl;
    mbedtls_ssl_config conf;
};

static struct {
    int ready;
    char ca_file[256];
    mbedtls_entropy_context entropy;
    mbedtls_ctr_drbg_context drbg;
    mbedtls_x509_crt ca;
} G;

static ev_tstamp now(const turnc_t *t) { return ev_now(t->loop); }

int turnc_parse_url(const char *url, int *is_turn, int *transport, char *host, size_t hostcap, int *port)
{
    const char *p;
    int tls = 0;
    if (!strncmp(url, "stun:", 5)) *is_turn = 0, p = url + 5;
    else if (!strncmp(url, "turn:", 5)) *is_turn = 1, p = url + 5;
    else if (!strncmp(url, "turns:", 6)) *is_turn = 1, tls = 1, p = url + 6;
    else return -1;
    size_t hl = strcspn(p, ":?");
    if (!hl || hl >= hostcap)
        return -1;
    memcpy(host, p, hl);
    host[hl] = 0;
    *port = p[hl] == ':' ? atoi(p + hl + 1) : tls ? 5349 : 3478;
    if (*port < 1 || *port > 65535)
        return -1;
    *transport = tls ? TURNC_TLS : strstr(p + hl, "transport=tcp") ? TURNC_TCP : TURNC_UDP;
    return 0;
}

static void close_sock(turnc_t *t)
{
    if (t->tls_on) {
        mbedtls_ssl_free(&t->ssl);
        mbedtls_ssl_config_free(&t->conf);
        t->tls_on = 0;
    }
    if (t->fd >= 0) {
        ev_io_stop(t->loop, &t->rio);
        ev_io_stop(t->loop, &t->wio);
        rd_sock_close(t->fd);
        t->fd = -1;
    }
}

static void fail(turnc_t *t, const char *why)
{
    if (t->st == S_FAILED)
        return;
    LOGW("turn client: %s: %s", t->url, why);
    t->st = S_FAILED;
    close_sock(t);
    ev_timer_stop(t->loop, &t->tick);
    if (t->cb.on_state)
        t->cb.on_state(t->ud, t, TURNC_FAILED);
}

/* ---- stream transport ---- */

static int bio_send(void *ctx, const unsigned char *b, size_t n)
{
    ssize_t r = send(((turnc_t *)ctx)->fd, b, n, MSG_NOSIGNAL);
    if (r < 0)
        return rd_sock_again(rd_sock_error()) ? MBEDTLS_ERR_SSL_WANT_WRITE : MBEDTLS_ERR_NET_SEND_FAILED;
    return (int)r;
}

static int bio_recv(void *ctx, unsigned char *b, size_t n)
{
    ssize_t r = recv(((turnc_t *)ctx)->fd, b, n, 0);
    if (r < 0)
        return rd_sock_again(rd_sock_error()) ? MBEDTLS_ERR_SSL_WANT_READ : MBEDTLS_ERR_NET_RECV_FAILED;
    return (int)r;
}

static int tls_global(const char *ca_file)
{
    if (G.ready && !strcmp(G.ca_file, ca_file))
        return 0;
    if (!G.ready) {
        mbedtls_entropy_init(&G.entropy);
        mbedtls_ctr_drbg_init(&G.drbg);
        mbedtls_x509_crt_init(&G.ca);
        if (mbedtls_ctr_drbg_seed(&G.drbg, mbedtls_entropy_func, &G.entropy, (const unsigned char *)"yyfs-turn", 9))
            return -1;
    }
    /* roots are only ever added: connections already open keep pointing at this chain */
    char err[256];
    if (rd_load_cas(&G.ca, ca_file, NULL, 0, err, sizeof err) < 0) {
        LOGE("turn client: %s", err);
        return -1;
    }
    snprintf(G.ca_file, sizeof G.ca_file, "%s", ca_file);
    G.ready = 1;
    return 0;
}

static int tls_begin(turnc_t *t)
{
    if (tls_global(t->ca_file) < 0)
        return -1;
    mbedtls_ssl_init(&t->ssl);
    mbedtls_ssl_config_init(&t->conf);
    t->tls_on = 1;
    if (mbedtls_ssl_config_defaults(&t->conf, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM, MBEDTLS_SSL_PRESET_DEFAULT))
        return -1;
    mbedtls_ssl_conf_rng(&t->conf, mbedtls_ctr_drbg_random, &G.drbg);
    mbedtls_ssl_conf_authmode(&t->conf, MBEDTLS_SSL_VERIFY_REQUIRED);
    mbedtls_ssl_conf_ca_chain(&t->conf, &G.ca, NULL);
    if (mbedtls_ssl_setup(&t->ssl, &t->conf) || mbedtls_ssl_set_hostname(&t->ssl, t->host))
        return -1;
    mbedtls_ssl_set_bio(&t->ssl, t, bio_send, bio_recv, NULL);
    return 0;
}

static void flush_out(turnc_t *t)
{
    while (rd_buf_avail(&t->out)) {
        ssize_t w;
        if (t->tls_on) {
            /* after WANT_WRITE mbedTLS must be called again with the same length */
            size_t len = t->tls_wlen ? t->tls_wlen : RD_MIN(rd_buf_avail(&t->out), (size_t)16384);
            int r = mbedtls_ssl_write(&t->ssl, rd_buf_data(&t->out), len);
            if (r == MBEDTLS_ERR_SSL_WANT_WRITE || r == MBEDTLS_ERR_SSL_WANT_READ) {
                t->tls_wlen = len;
                break;
            }
            t->tls_wlen = 0;
            w = r;
        } else {
            w = send(t->fd, rd_buf_data(&t->out), rd_buf_avail(&t->out), MSG_NOSIGNAL);
            if (w < 0 && rd_sock_again(rd_sock_error()))
                break;
        }
        if (w <= 0) {
            fail(t, "connection lost");
            return;
        }
        rd_buf_consume(&t->out, (size_t)w);
    }
    if (rd_buf_avail(&t->out))
        ev_io_start(t->loop, &t->wio);
    else
        ev_io_stop(t->loop, &t->wio);
}

static int raw_send(turnc_t *t, const void *d, size_t n)
{
    if (t->fd < 0)
        return -1;
    if (t->transport == TURNC_UDP)
        return send(t->fd, d, n, MSG_NOSIGNAL) < 0 ? -1 : 0;
    if (rd_buf_avail(&t->out) + n > MAX_BACKLOG)
        return -1;
    static const uint8_t pad[4];
    rd_buf_append(&t->out, d, n);
    if (n & 3) /* ChannelData is padded on a stream (RFC 8656 §12.5); STUN is a multiple of 4 already */
        rd_buf_append(&t->out, pad, 4 - (n & 3));
    flush_out(t);
    return t->st == S_FAILED ? -1 : 0;
}

/* ---- requests ---- */

static void add_auth(turnc_t *t, stun_msg_t *m)
{
    stun_add(m, STUN_A_USERNAME, t->user, strlen(t->user));
    stun_add(m, STUN_A_REALM, t->realm, strlen(t->realm));
    stun_add(m, STUN_A_NONCE, t->nonce, strlen(t->nonce));
    stun_add_integrity(m, t->key, 16);
}

static void send_allocate(turnc_t *t)
{
    stun_msg_t m;
    stun_new(&m, STUN_ALLOCATE, NULL);
    memcpy(t->tid, stun_tid(&m), 12);
    stun_add_u32(&m, STUN_A_REQUESTED_TRANSPORT, 17u << 24); /* the relay side is always UDP */
    stun_add_u32(&m, STUN_A_LIFETIME, 600);
    if (t->authed)
        add_auth(t, &m);
    t->next_tx = now(t) + (t->transport == TURNC_UDP ? 0.5 : 5.0);
    raw_send(t, m.buf, m.len);
}

static void begin_alloc(turnc_t *t)
{
    t->st = S_ALLOC;
    t->tries = 0;
    send_allocate(t);
}

static void take_nonce(turnc_t *t, const stun_view_t *v)
{
    size_t n;
    const uint8_t *a = stun_attr(v, STUN_A_NONCE, &n);
    if (a)
        snprintf(t->nonce, sizeof t->nonce, "%.*s", (int)n, (const char *)a);
    if ((a = stun_attr(v, STUN_A_REALM, &n)))
        snprintf(t->realm, sizeof t->realm, "%.*s", (int)n, (const char *)a);
    stun_lt_key(t->user, t->realm, t->pass, t->key);
}

static void response(turnc_t *t, const stun_view_t *v)
{
    uint16_t method = stun_method(v->type);
    int ok = stun_class(v->type) == STUN_SUCCESS, err = stun_error_code(v);
    if (ok && !stun_check_integrity(v, t->key, 16))
        return;
    if (method == STUN_ALLOCATE && t->st == S_ALLOC && !memcmp(v->tid, t->tid, 12)) {
        if (ok) {
            uint32_t life = 600;
            stun_get_u32(v, STUN_A_LIFETIME, &life);
            stun_get_xaddr(v, STUN_A_XOR_MAPPED_ADDRESS, &t->mapped);
            if (stun_get_xaddr(v, STUN_A_XOR_RELAYED_ADDRESS, &t->relay) < 0) {
                fail(t, "no relayed address in the answer");
                return;
            }
            t->st = S_READY;
            t->refresh_at = now(t) + RD_MAX(life, 120u) - 60;
            if (t->cb.on_state)
                t->cb.on_state(t->ud, t, TURNC_READY);
        } else if ((err == 401 && !t->authed) || (err == 438 && t->tries < 6)) {
            take_nonce(t, v);
            t->authed = 1;
            t->tries++;
            send_allocate(t);
        } else {
            char why[80];
            snprintf(why, sizeof why, "allocation refused (error %d)", err);
            fail(t, err == 401 ? "the server refused the user name or password" : why);
        }
        return;
    }
    if (method == STUN_REFRESH && !memcmp(v->tid, t->refresh_tid, 12)) {
        t->refreshing = 0;
        if (ok) {
            uint32_t life = 600;
            stun_get_u32(v, STUN_A_LIFETIME, &life);
            t->refresh_at = now(t) + RD_MAX(life, 120u) - 60;
        } else if (err == 438) {
            take_nonce(t, v);
            t->refresh_at = now(t);
        } else {
            fail(t, "the server dropped the allocation");
        }
        return;
    }
    for (int i = 0; i < t->npeers; i++) {
        tpeer_t *p = &t->peers[i];
        int is_perm = method == STUN_CREATE_PERMISSION && !memcmp(v->tid, p->perm_tid, 12);
        int is_bind = method == STUN_CHANNEL_BIND && !memcmp(v->tid, p->bind_tid, 12);
        if (!is_perm && !is_bind)
            continue;
        if (err == 438) {
            take_nonce(t, v);
            *(is_perm ? &p->perm_tx : &p->bind_tx) = 0;
        } else if (is_perm) {
            p->perm = ok;
            p->refused = !ok;
            p->perm_at = now(t);
        } else {
            p->bound = ok;
            p->want_bind = ok;
            p->bind_at = now(t);
        }
        return;
    }
}

static void input(turnc_t *t, const uint8_t *d, size_t n)
{
    if (n >= 4 && (d[0] & 0xC0) == 0x40) { /* ChannelData */
        uint16_t ch = rd_get_be16(d), len = rd_get_be16(d + 2);
        if ((size_t)len + 4 > n)
            return;
        for (int i = 0; i < t->npeers; i++)
            if (t->peers[i].channel == ch && t->peers[i].want_bind) {
                t->cb.on_data(t->ud, t, &t->peers[i].addr, d + 4, len);
                return;
            }
        return;
    }
    stun_view_t v;
    if (stun_parse(d, n, &v) < 0)
        return;
    if (v.type == (STUN_DATA | STUN_INDICATION)) {
        struct sockaddr_storage peer;
        size_t dl;
        const uint8_t *data = stun_attr(&v, STUN_A_DATA, &dl);
        if (data && stun_get_xaddr(&v, STUN_A_XOR_PEER_ADDRESS, &peer) == 0)
            t->cb.on_data(t->ud, t, &peer, data, dl);
    } else {
        response(t, &v);
    }
}

/* Cuts whole messages out of the TCP/TLS byte stream. */
static void parse_stream(turnc_t *t)
{
    while (t->fd >= 0 && rd_buf_avail(&t->in) >= 4) {
        const uint8_t *d = rd_buf_data(&t->in);
        size_t len, whole;
        if ((d[0] & 0xC0) == 0x40) {
            len = 4 + (size_t)rd_get_be16(d + 2);
            whole = (len + 3) & ~(size_t)3;
        } else if ((d[0] & 0xC0) == 0) {
            whole = len = 20 + (size_t)rd_get_be16(d + 2);
        } else {
            fail(t, "the server sent something that is not TURN");
            return;
        }
        if (rd_buf_avail(&t->in) < whole)
            return;
        input(t, d, len);
        rd_buf_consume(&t->in, whole);
    }
}

static void tls_step(turnc_t *t)
{
    int r = mbedtls_ssl_handshake(&t->ssl);
    if (r == 0) {
        ev_io_stop(t->loop, &t->wio);
        begin_alloc(t);
    } else if (r == MBEDTLS_ERR_SSL_WANT_WRITE) {
        ev_io_start(t->loop, &t->wio);
    } else if (r == MBEDTLS_ERR_SSL_WANT_READ) {
        ev_io_stop(t->loop, &t->wio);
    } else {
        char e[128], why[160];
        mbedtls_strerror(r, e, sizeof e);
        snprintf(why, sizeof why, "TLS: %s", e);
        fail(t, why);
    }
}

static void on_read(struct ev_loop *loop, ev_io *w, int revents)
{
    turnc_t *t = w->data;
    if (t->st == S_TLS) {
        tls_step(t);
        return;
    }
    if (t->transport == TURNC_UDP) {
        uint8_t buf[2048];
        for (int k = 0; k < 256 && t->fd >= 0; k++) {
            ssize_t n = recv(t->fd, buf, sizeof buf, 0);
            if (n < 0)
                return; /* nothing more, or an ICMP error: the timers decide */
            input(t, buf, (size_t)n);
        }
        return;
    }
    for (int k = 0; t->fd >= 0; k++) {
        /* Let the other sockets have a turn: this one is signalled again if there is more, except
         * for what TLS has already taken out of it. (ev_feed_event here would run before the next
         * poll, and starve them.) */
        if (k >= 32 && !(t->tls_on && mbedtls_ssl_check_pending(&t->ssl)))
            return;
        if (rd_buf_avail(&t->in) > MAX_FRAME || rd_buf_reserve(&t->in, 16384) < 0) {
            fail(t, "bad framing");
            return;
        }
        ssize_t n;
        if (t->tls_on) {
            n = mbedtls_ssl_read(&t->ssl, t->in.p + t->in.len, 16384);
            if (n == MBEDTLS_ERR_SSL_WANT_READ || n == MBEDTLS_ERR_SSL_WANT_WRITE)
                break;
        } else {
            n = recv(t->fd, t->in.p + t->in.len, 16384, 0);
            if (n < 0 && rd_sock_again(rd_sock_error()))
                break;
        }
        if (n <= 0) {
            fail(t, "connection closed by the server");
            return;
        }
        t->in.len += (size_t)n;
        parse_stream(t);
    }
}

static void on_write(struct ev_loop *loop, ev_io *w, int revents)
{
    turnc_t *t = w->data;
    if (t->st == S_CONNECT) {
        int e = 0;
        socklen_t l = sizeof e;
        getsockopt(t->fd, SOL_SOCKET, SO_ERROR, &e, &l);
        if (e) {
            fail(t, rd_sock_strerror(e));
            return;
        }
        ev_io_stop(loop, w);
        ev_io_start(loop, &t->rio);
        if (t->transport == TURNC_TLS) {
            if (tls_begin(t) < 0) {
                fail(t, "cannot start TLS");
                return;
            }
            t->st = S_TLS;
            tls_step(t);
        } else {
            begin_alloc(t);
        }
    } else if (t->st == S_TLS) {
        tls_step(t);
    } else {
        flush_out(t);
    }
}

static void resolved(void *ud, const struct sockaddr_storage *a)
{
    turnc_t *t = ud;
    t->res = NULL;
    if (!a) {
        fail(t, "host name not found");
        return;
    }
    t->server = *a;
    t->fd = rd_socket(AF_INET, t->transport == TURNC_UDP ? SOCK_DGRAM : SOCK_STREAM, 0);
    if (t->fd < 0) {
        fail(t, "cannot open a socket");
        return;
    }
    int one = 1, sz = 1024 * 1024;
    if (t->transport == TURNC_UDP) {
        setsockopt(t->fd, SOL_SOCKET, SO_RCVBUF, &sz, sizeof sz);
#ifdef SO_RCVBUFFORCE /* past net.core.rmem_max, if allowed */
        setsockopt(t->fd, SOL_SOCKET, SO_RCVBUFFORCE, &sz, sizeof sz);
#endif
        setsockopt(t->fd, SOL_SOCKET, SO_SNDBUF, &sz, sizeof sz);
    } else {
        setsockopt(t->fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
    }
    ev_io_init(&t->rio, on_read, t->fd, EV_READ);
    ev_io_init(&t->wio, on_write, t->fd, EV_WRITE);
    t->rio.data = t->wio.data = t;
    if (connect(t->fd, (const struct sockaddr *)a, sizeof(struct sockaddr_in)) < 0 && !rd_sock_again(rd_sock_error())) {
        fail(t, rd_sock_strerror(rd_sock_error()));
        return;
    }
    if (t->transport == TURNC_UDP) {
        ev_io_start(t->loop, &t->rio);
        begin_alloc(t);
    } else {
        t->st = S_CONNECT;
        ev_io_start(t->loop, &t->wio);
    }
}

/* ---- timers ---- */

static void peer_tick(turnc_t *t, tpeer_t *p)
{
    ev_tstamp tn = now(t);
    double rto = t->transport == TURNC_UDP ? 0.5 : 5.0;
    int renew = p->perm && tn - p->perm_at > 240;
    if (!p->refused && (!p->perm || renew) && tn >= p->perm_tx) {
        if (!p->perm && ++p->perm_tries > 8) {
            p->refused = 1;
            return;
        }
        stun_msg_t m;
        stun_new(&m, STUN_CREATE_PERMISSION, NULL);
        memcpy(p->perm_tid, stun_tid(&m), 12);
        stun_add_xaddr(&m, STUN_A_XOR_PEER_ADDRESS, &p->addr);
        add_auth(t, &m);
        p->perm_tx = tn + rto;
        if (raw_send(t, m.buf, m.len) < 0 && t->st != S_READY)
            return;
    }
    if (p->perm && p->want_bind && (!p->bound || tn - p->bind_at > 540) && tn >= p->bind_tx) {
        if (!p->bound && ++p->bind_tries > 8)
            return; /* Send indications keep working without a channel */
        stun_msg_t m;
        stun_new(&m, STUN_CHANNEL_BIND, NULL);
        memcpy(p->bind_tid, stun_tid(&m), 12);
        stun_add_u32(&m, STUN_A_CHANNEL_NUMBER, (uint32_t)p->channel << 16);
        stun_add_xaddr(&m, STUN_A_XOR_PEER_ADDRESS, &p->addr);
        add_auth(t, &m);
        p->bind_tx = tn + rto;
        raw_send(t, m.buf, m.len);
    }
}

static void on_tick(struct ev_loop *loop, ev_timer *w, int revents)
{
    turnc_t *t = w->data;
    ev_tstamp tn = now(t);
    if (t->st < S_READY && tn - t->started > 12.) {
        fail(t, "no answer");
        return;
    }
    if (t->st == S_ALLOC && tn >= t->next_tx) {
        if (++t->tries > 8)
            fail(t, "no answer");
        else
            send_allocate(t);
        return;
    }
    if (t->st != S_READY)
        return;
    if (tn >= t->refresh_at && (!t->refreshing || tn - t->refresh_tx > 1.0)) {
        if (tn - t->refresh_at > 60.) {
            fail(t, "the server stopped answering");
            return;
        }
        stun_msg_t m;
        stun_new(&m, STUN_REFRESH, NULL);
        memcpy(t->refresh_tid, stun_tid(&m), 12);
        stun_add_u32(&m, STUN_A_LIFETIME, 600);
        add_auth(t, &m);
        t->refreshing = 1;
        t->refresh_tx = tn;
        raw_send(t, m.buf, m.len);
    }
    for (int i = 0; i < t->npeers && t->st == S_READY; i++)
        peer_tick(t, &t->peers[i]);
}

/* ---- API ---- */

turnc_t *turnc_new(struct ev_loop *loop, const char *url, const char *user, const char *pass, const char *ca_file,
                   turnc_cb_t cb, void *ud)
{
    int is_turn, transport, port;
    char host[256];
    if (turnc_parse_url(url, &is_turn, &transport, host, sizeof host, &port) < 0 || !is_turn)
        return NULL;
    turnc_t *t = calloc(1, sizeof *t);
    t->loop = loop;
    t->cb = cb;
    t->ud = ud;
    t->fd = -1;
    t->transport = transport;
    t->port = port;
    snprintf(t->url, sizeof t->url, "%s", url);
    snprintf(t->host, sizeof t->host, "%s", host);
    snprintf(t->user, sizeof t->user, "%s", user ? user : "");
    snprintf(t->pass, sizeof t->pass, "%s", pass ? pass : "");
    snprintf(t->ca_file, sizeof t->ca_file, "%s", ca_file ? ca_file : "");
    t->started = ev_now(loop);
    ev_timer_init(&t->tick, on_tick, TICK, TICK);
    t->tick.data = t;
    ev_timer_start(loop, &t->tick);
    t->res = resolve_start(loop, t->host, port, resolved, t);
    return t;
}

void turnc_free(turnc_t *t)
{
    if (!t)
        return;
    resolve_cancel(t->res);
    t->cb.on_state = NULL;
    if (t->st == S_READY) { /* give the allocation back */
        stun_msg_t m;
        stun_new(&m, STUN_REFRESH, NULL);
        stun_add_u32(&m, STUN_A_LIFETIME, 0);
        add_auth(t, &m);
        raw_send(t, m.buf, m.len);
    }
    close_sock(t);
    ev_timer_stop(t->loop, &t->tick);
    rd_buf_free(&t->in);
    rd_buf_free(&t->out);
    free(t);
}

int turnc_state(const turnc_t *t) { return t->st == S_READY ? TURNC_READY : t->st == S_FAILED ? TURNC_FAILED : TURNC_WAITING; }
int turnc_transport(const turnc_t *t) { return t->transport; }
const char *turnc_url(const turnc_t *t) { return t->url; }
const struct sockaddr_storage *turnc_relay(const turnc_t *t) { return &t->relay; }
const struct sockaddr_storage *turnc_mapped(const turnc_t *t) { return &t->mapped; }

static tpeer_t *find_peer(turnc_t *t, const struct sockaddr_storage *a)
{
    for (int i = 0; i < t->npeers; i++)
        if (addr_equal(&t->peers[i].addr, a))
            return &t->peers[i];
    return NULL;
}

int turnc_permit(turnc_t *t, const struct sockaddr_storage *a)
{
    if (t->st != S_READY)
        return t->st == S_FAILED ? -1 : 0;
    tpeer_t *p = find_peer(t, a);
    if (!p) {
        if (t->npeers == MAX_PEERS)
            return -1;
        p = &t->peers[t->npeers];
        memset(p, 0, sizeof *p);
        p->addr = *a;
        p->channel = (uint16_t)(0x4000 + t->npeers++);
    }
    return p->perm ? 1 : p->refused ? -1 : 0;
}

void turnc_bind(turnc_t *t, const struct sockaddr_storage *a)
{
    tpeer_t *p = find_peer(t, a);
    if (p)
        p->want_bind = 1;
}

int turnc_send(turnc_t *t, const struct sockaddr_storage *a, const void *d, size_t n)
{
    if (t->st != S_READY || n > 1400)
        return -1;
    tpeer_t *p = find_peer(t, a);
    if (p && p->bound) {
        uint8_t buf[1408];
        rd_put_be16(buf, p->channel);
        rd_put_be16(buf + 2, (uint16_t)n);
        memcpy(buf + 4, d, n);
        return raw_send(t, buf, n + 4);
    }
    stun_msg_t m;
    stun_new(&m, STUN_SEND | STUN_INDICATION, NULL);
    stun_add_xaddr(&m, STUN_A_XOR_PEER_ADDRESS, a);
    stun_add(&m, STUN_A_DATA, d, n);
    return raw_send(t, m.buf, m.len);
}
