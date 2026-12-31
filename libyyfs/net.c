#include "net.h"

#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "blocks.h"
#include "ev.h"
#include "msg.h"
#include "peer.h"
#include "rd.h"
#include "wsc.h"

#define PIECE 16384

enum { CALL, READ, WRITE };

typedef struct xfer {
    int kind, done, result;
    long id;
    char *msg;               /* the request */
    char *err;
    size_t errcap;
    cJSON *ack, *node;
    int acked;
    /* read */
    int fd, bad;
    int64_t at;
    uint8_t *mem;
    size_t cap;
    double got, want;
    /* write */
    const uint8_t *recs;
    size_t n, bits;          /* blocks; bytes of need that are here */
    uint8_t *need;
    int64_t size, off, left; /* sending: from this place, this much without a gap */
    size_t block;            /* the next one to look at */
    size_t list_sent;
    int stage;               /* 0 waits, 1 sends the list, 2 waits for need, 3 sends contents, 4 all sent */
    volatile int64_t *sent;
    const volatile int *cancel;
    pthread_cond_t cv;
    struct xfer *next;
} xfer_t;

static struct {
    net_conf_t conf;
    pthread_t thread;
    pthread_mutex_t mu;      /* queue, online, texts, done */
    pthread_cond_t cv;
    xfer_t *queue, **tail;
    int online, stop, running;
    char path[32], name[64], problem[200];
    struct ev_loop *loop;
    ev_async wake;
    ev_timer retry, watch;
    /* loop only */
    xfer_t *active;
    peer_t *peer;
    char sid[64], device[64];
    int up;                  /* the NAS is connected to the hub */
    ev_tstamp moved_at;      /* then the old path is probably gone */
    ev_tstamp seen;          /* when this thread last looked around */
    int moved;               /* mu: the phone is on another network */
    long last_id;
} N = { .mu = PTHREAD_MUTEX_INITIALIZER, .cv = PTHREAD_COND_INITIALIZER };

static void say(const char *problem)
{
    pthread_mutex_lock(&N.mu);
    snprintf(N.problem, sizeof N.problem, "%s", problem);
    pthread_mutex_unlock(&N.mu);
    if (*problem)
        LOGI("%s", problem);
}

/* ---------------- requests, on the loop ---------------- */

static void finish(xfer_t *x, int result, const char *err)
{
    for (xfer_t **pp = &N.active; *pp; pp = &(*pp)->next)
        if (*pp == x) {
            *pp = x->next;
            break;
        }
    if (err && x->err)
        snprintf(x->err, x->errcap, "%s", err);
    pthread_mutex_lock(&N.mu);
    x->result = result;
    x->done = 1;
    pthread_cond_signal(&x->cv); /* x is not ours any more */
    pthread_mutex_unlock(&N.mu);
}

static xfer_t *find(long id)
{
    for (xfer_t *x = N.active; x; x = x->next)
        if (x->id == id)
            return x;
    return NULL;
}

static void cancel(xfer_t *x, int drop)
{
    char m[120];
    snprintf(m, sizeof m, "{\"t\":\"fs.cancel\",\"id\":%ld,\"d\":{\"id\":%ld,\"drop\":%s}}", ++N.last_id, x->id, drop ? "true" : "false");
    peer_send(N.peer, "ctrl", 0, m, strlen(m));
}

static void maybe_read(xfer_t *x)
{
    if (x->kind == READ && x->acked && x->got >= x->want)
        finish(x, x->bad || x->got > x->want ? NET_NO : NET_OK, x->bad ? strerror(x->bad) : x->got > x->want ? "The NAS sent too much." : NULL);
}

/* The next stretch of blocks the NAS needs. */
static void next_stretch(xfer_t *x)
{
    while (x->block < x->n && !(x->need[x->block / 8] >> (x->block % 8) & 1))
        x->off += rd_get_be32(x->recs + x->block++ * YY_REC);
    x->left = 0;
    while (x->block < x->n && (x->need[x->block / 8] >> (x->block % 8) & 1) && x->left < (64 << 20))
        x->left += rd_get_be32(x->recs + x->block++ * YY_REC);
    if (!x->left)
        x->stage = 4;
}

/* Sends one piece; 0 = nothing to send. */
static int pump_one(void)
{
    uint8_t msg[PIECE];
    for (xfer_t *x = N.active, **last; x; x = x->next) {
        if (x->stage != 1 && x->stage != 3)
            continue;
        size_t n;
        rd_put_be32(msg, (uint32_t)x->id);
        if (x->stage == 1) {
            n = RD_MIN(x->n * YY_REC - x->list_sent, sizeof msg - 4);
            memcpy(msg + 4, x->recs + x->list_sent, n);
        } else {
            n = (size_t)RD_MIN(x->left, (int64_t)sizeof msg - 4);
            ssize_t r = pread(x->fd, msg + 4, n, (off_t)x->off);
            if (r != (ssize_t)n) { /* shorter now: whoever changed it sends it again */
                cancel(x, 1);
                finish(x, NET_LOST, "The file changed while it was being sent.");
                return 1;
            }
        }
        if (peer_send(N.peer, "files", 1, msg, n + 4) < 0)
            return 0;
        if (x->sent)
            __atomic_add_fetch(x->sent, (int64_t)n, __ATOMIC_RELAXED);
        if (x->stage == 1) {
            if ((x->list_sent += n) == x->n * YY_REC)
                x->stage = 2;
        } else {
            x->off += (int64_t)n;
            if (!(x->left -= (int64_t)n)) {
                if (x->recs)
                    next_stretch(x);
                else
                    x->stage = 4;
            }
        }
        /* several files take turns */
        for (last = &N.active; *last != x; last = &(*last)->next)
            ;
        *last = x->next;
        x->next = NULL;
        for (; *last; last = &(*last)->next)
            ;
        *last = x;
        return 1;
    }
    return 0;
}

static void pump(void)
{
    while (N.peer && peer_buffered(N.peer) < PEER_BULK_LIMIT && pump_one())
        ;
}

static void begin(xfer_t *x)
{
    char head[40], *s = NULL;
    x->id = ++N.last_id;
    snprintf(head, sizeof head, "{\"id\":%ld,", x->id);
    size_t n = strlen(head) + strlen(x->msg);
    s = malloc(n + 1);
    snprintf(s, n + 1, "%s%s", head, x->msg + 1);
    x->next = N.active;
    N.active = x;
    int r = peer_send(N.peer, "ctrl", 0, s, strlen(s));
    free(s);
    if (r < 0)
        finish(x, NET_LOST, NULL);
}

static void on_wake(struct ev_loop *l, ev_async *w, int revents)
{
    for (xfer_t *x = N.active, *n; x; x = n) {
        n = x->next;
        if (x->cancel && *x->cancel) {
            cancel(x, *x->cancel == 2);
            finish(x, NET_LOST, NULL);
        }
    }
    for (;;) {
        pthread_mutex_lock(&N.mu);
        xfer_t *x = N.queue;
        if (x && !(N.queue = x->next))
            N.tail = &N.queue;
        int online = N.online, stop = N.stop, moved = N.moved;
        N.moved = 0;
        pthread_mutex_unlock(&N.mu);
        if (stop)
            ev_break(l, EVBREAK_ALL);
        else if (moved && ev_now(l) - N.moved_at > 10) { /* some networks change all the time: a new line needs a moment */
            N.moved_at = ev_now(l);
            wsc_restart(); /* the NAS looks for a new path when both can talk again */
        }
        if (!x)
            return;
        x->next = NULL;
        if (online)
            begin(x);
        else
            finish(x, NET_LOST, NULL);
    }
}

/* ---------------- the connection ---------------- */

static void set_online(int on)
{
    pthread_mutex_lock(&N.mu);
    int was = N.online;
    N.online = on;
    if (on)
        N.problem[0] = 0;
    else
        N.path[0] = 0;
    pthread_cond_broadcast(&N.cv);
    pthread_mutex_unlock(&N.mu);
    if (was != on)
        N.conf.on_online(on);
}

static void drop(void)
{
    peer_t *p = N.peer;
    set_online(0);
    N.peer = NULL;
    N.sid[0] = 0;
    peer_free(p);
    while (N.active)
        finish(N.active, NET_LOST, NULL);
}

static void request(void)
{
    drop();
    if (!N.up || !wsc_online())
        return;
    cJSON *q = msg_new("session.request", 1, NULL);
    cJSON_AddStringToObject(msg_d(q), "device", N.device);
    cJSON_AddBoolToObject(msg_d(q), "relay_only", 0);
    wsc_send(q);
}

static void on_retry(struct ev_loop *l, ev_timer *w, int revents)
{
    if (!N.peer || peer_state(N.peer) == PEER_CLOSED)
        request();
}

static void retry_in(double s)
{
    ev_timer_stop(N.loop, &N.retry);
    ev_timer_set(&N.retry, s, 0.);
    ev_timer_start(N.loop, &N.retry);
}

/* Phones stop a program in the background, and laptops sleep. The lines are dead afterwards, but nobody tells us:
 * waiting for that would take a minute. 1: it was so. */
static int after_sleep(void)
{
    ev_tstamp t = ev_now(N.loop), gone = t - N.seen;
    ice_info_t i = { 0 };
    N.seen = t;
    if (gone < 5)
        return 0;
    if (N.peer)
        peer_info(N.peer, &i);
    LOGI("stopped for %.0f s", gone);
    if (!N.peer || !N.online || i.silent > 4)
        drop();
    wsc_restart(); /* its list of devices starts the rest */
    return 1;
}

/* A NAS that was switched off says nothing. Programs wait for it, so we give up earlier than WebRTC does. */
static void on_watch(struct ev_loop *l, ev_timer *w, int revents)
{
    ice_info_t i;
    if (after_sleep() || !N.peer || !N.online)
        return;
    peer_info(N.peer, &i);
    if (i.silent > (N.up && ev_now(l) - N.moved_at > 20 ? 12 : 5.5)) {
        LOGI("the NAS does not answer");
        drop();
        retry_in(0.5);
    }
}

static void on_signal(void *ud, cJSON *d)
{
    cJSON *m = msg_new("signal", 0, N.sid);
    cJSON_ReplaceItemInObjectCaseSensitive(m, "d", d);
    wsc_send(m);
}

static void on_state(void *ud, int st, const char *reason)
{
    if (st != PEER_CLOSED)
        return;
    LOGI("connection closed: %s", reason ? reason : "");
    drop();
    retry_in(1);
}

static void on_path(void *ud)
{
    ice_info_t i;
    peer_info(N.peer, &i);
    pthread_mutex_lock(&N.mu);
    snprintf(N.path, sizeof N.path, "%s", i.path);
    pthread_mutex_unlock(&N.mu);
}

static void on_open(void *ud, const char *label)
{
    if (!strcmp(label, "ctrl")) {
        if (!N.conf.known[0]) {
            snprintf(N.conf.known, sizeof N.conf.known, "%s", peer_remote_fingerprint(N.peer));
            if (N.conf.on_known)
                N.conf.on_known(N.device, N.conf.known);
        }
        peer_open(N.peer, "files");
    } else if (!strcmp(label, "files")) {
        on_path(NULL);
        set_online(1);
    }
}

static void on_ctrl(cJSON *m)
{
    const char *t = msg_type(m);
    cJSON *d = msg_d(m);
    if (!strcmp(t, "fs.changed")) {
        cJSON_DetachItemViaPointer(m, d);
        N.conf.on_changed(d);
    } else if (!strcmp(t, "ack")) {
        xfer_t *x = find(msg_id(m));
        if (!x)
            return;
        x->acked = 1;
        x->ack = cJSON_DetachItemViaPointer(m, d);
        if (x->kind == CALL) {
            finish(x, NET_OK, NULL);
        } else if (x->kind == READ) {
            x->want = msg_num(x->ack, "bytes", 0);
            maybe_read(x);
        } else if (x->recs) {
            x->stage = 1;
            pump();
        } else {
            x->left = x->size;
            x->stage = x->size ? 3 : 4;
            pump();
        }
    } else if (!strcmp(t, "error")) {
        xfer_t *x = find(msg_id(m));
        if (x)
            finish(x, NET_NO, msg_str(d, "msg", "refused"));
    } else if (!strcmp(t, "fs.saved") || !strcmp(t, "fs.failed")) {
        xfer_t *x = find((long)msg_num(d, "id", 0));
        if (!x)
            return;
        if (t[3] == 's')
            x->node = cJSON_DetachItemFromObjectCaseSensitive(d, "node");
        finish(x, t[3] == 's' ? NET_OK : NET_NO, t[3] == 's' ? NULL : msg_str(d, "msg", "failed"));
    }
}

static void on_message(void *ud, const char *label, int binary, const uint8_t *d, size_t n)
{
    if (!strcmp(label, "ctrl")) {
        cJSON *m = cJSON_ParseWithLength((const char *)d, n);
        if (m)
            on_ctrl(m);
        cJSON_Delete(m);
        return;
    }
    xfer_t *x = n > 4 ? find((long)rd_get_be32(d)) : NULL;
    if (!x || strcmp(label, "files"))
        return;
    d += 4;
    n -= 4;
    if (x->kind == WRITE) {
        size_t all = (x->n + 7) / 8;
        if (!x->recs || x->stage != 2 || n > all - x->bits)
            return;
        memcpy(x->need + x->bits, d, n);
        if ((x->bits += n) == all) {
            x->stage = 3;
            next_stretch(x);
            pump();
        }
    } else if (x->kind == READ) {
        if (x->fd >= 0) {
            for (size_t o = 0; o < n && !x->bad;) {
                ssize_t w = pwrite(x->fd, d + o, n - o, (off_t)(x->at + (int64_t)x->got) + (off_t)o);
                if (w > 0)
                    o += (size_t)w;
                else if (w == 0 || errno != EINTR)
                    x->bad = w ? errno : ENOSPC;
            }
        } else {
            size_t have = (size_t)x->got;
            if (have + n > x->cap)
                x->mem = realloc(x->mem, x->cap = (have + n) * 2);
            memcpy(x->mem + have, d, n);
        }
        x->got += (double)n;
        maybe_read(x);
    }
}

static void on_writable(void *ud) { pump(); }

static void on_device(cJSON *e)
{
    int was = N.up;
    snprintf(N.device, sizeof N.device, "%s", msg_str(e, "id", ""));
    N.up = msg_bool(e, "online", 0);
    pthread_mutex_lock(&N.mu);
    snprintf(N.name, sizeof N.name, "%s", msg_str(e, "name", ""));
    pthread_mutex_unlock(&N.mu);
    if (!N.up && !N.peer)
        say("The NAS is offline.");
    if (N.up && !was && !N.peer)
        retry_in(0.05);
}

static void hub_open(void *ud)
{
    if (N.sid[0] && N.peer)
        wsc_send(msg_new("session.resume", 0, N.sid));
}

static void hub_message(void *ud, cJSON *m)
{
    const char *t = msg_type(m);
    cJSON *d = msg_d(m), *e, *hit = NULL;
    if (!strcmp(t, "devices")) {
        const char *want = N.device[0] ? N.device : N.conf.nas;
        cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(d, "devices"))
            if (*want ? !strcmp(msg_str(e, "id", ""), want) : !hit || (msg_bool(e, "owner", 0) && !msg_bool(hit, "owner", 0)))
                hit = e;
        N.up = N.peer ? N.up : 0;
        if (hit)
            on_device(hit);
        else {
            say("You have no NAS on this server, or no longer have access.");
            drop();
        }
    } else if (!strcmp(t, "device")) {
        if (!strcmp(msg_str(d, "id", ""), N.device))
            on_device(d);
    } else if (!strcmp(t, "ack")) {
        if (*msg_str(d, "sid", ""))
            snprintf(N.sid, sizeof N.sid, "%s", msg_str(d, "sid", ""));
    } else if (!strcmp(t, "error")) {
        if (!N.peer) {
            say(msg_str(d, "msg", "The server refused."));
            retry_in(3);
        }
    } else if (strcmp(msg_sid(m) ? msg_sid(m) : "", N.sid)) {
        return;
    } else if (!strcmp(t, "session.ice")) {
        cJSON *ice = cJSON_GetObjectItemCaseSensitive(d, "ice_servers");
        int relay = msg_bool(d, "relay_only", 0);
        if (N.peer) {
            peer_set_servers(N.peer, ice, relay, 1);
            return;
        }
        N.peer = peer_new(N.loop, 0, ice, relay, N.conf.ca, (peer_cb_t){ on_signal, on_state, on_path, on_open, on_message, on_writable }, NULL);
        if (N.conf.known[0])
            peer_expect(N.peer, N.conf.known);
    } else if (!strcmp(t, "signal")) {
        if (N.peer)
            peer_signal(N.peer, d);
    } else if (!strcmp(t, "session.end") || (!strcmp(t, "session.unknown") && (!N.peer || peer_state(N.peer) != PEER_CONNECTED))) {
        drop();
        retry_in(1);
    }
}

static void hub_state(void *ud, int online, const char *problem)
{
    if (problem && !N.peer)
        say(!strcmp(problem, "log in again") ? "Log in again." : problem);
}

static void *run(void *arg)
{
    wsc_conf_t w = { 0 };
    snprintf(w.url, sizeof w.url, "ws%s/ws/client", N.conf.hub + 4); /* http -> ws, https -> wss */
    snprintf(w.cookie, sizeof w.cookie, "%s", N.conf.cookie);
    snprintf(w.ca_file, sizeof w.ca_file, "%s", N.conf.ca);
    snprintf(w.user_agent, sizeof w.user_agent, "yyfs/" RD_VERSION);
    w.reconnect_max_s = 15;
    wsc_init(N.loop, (wsc_cb_t){ .on_open = hub_open, .on_message = hub_message, .on_state = hub_state }, NULL);
    wsc_configure(&w);
    ev_run(N.loop, 0);
    if (N.sid[0])
        wsc_send(msg_new("session.end", 0, N.sid));
    ev_timer_stop(N.loop, &N.retry);
    ev_timer_stop(N.loop, &N.watch);
    drop();
    on_wake(N.loop, &N.wake, 0);
    ev_run(N.loop, EVRUN_NOWAIT);
    wsc_stop();
    return NULL;
}

int net_start(const net_conf_t *c)
{
    N.conf = *c;
    N.stop = N.online = N.moved = 0; /* after another account */
    N.seen = ev_time();
    N.queue = NULL;
    N.problem[0] = N.path[0] = 0;
    N.tail = &N.queue;
    N.loop = EV_DEFAULT;
    if (strncmp(c->hub, "http", 4) || peer_global_init(NULL) < 0)
        return -1;
    ev_async_init(&N.wake, on_wake);
    ev_async_start(N.loop, &N.wake);
    ev_init(&N.retry, on_retry);
    ev_timer_init(&N.watch, on_watch, 1., 1.);
    ev_timer_start(N.loop, &N.watch);
    N.running = pthread_create(&N.thread, NULL, run, NULL) == 0;
    return N.running ? 0 : -1;
}

void net_stop(void)
{
    if (!N.running)
        return;
    pthread_mutex_lock(&N.mu);
    N.stop = 1;
    pthread_cond_broadcast(&N.cv);
    pthread_mutex_unlock(&N.mu);
    ev_async_send(N.loop, &N.wake);
    pthread_join(N.thread, NULL);
    N.running = 0;
}

/* ---------------- requests, from other threads ---------------- */

int net_online(void)
{
    pthread_mutex_lock(&N.mu);
    int r = N.online;
    pthread_mutex_unlock(&N.mu);
    return r;
}

int net_wait(int ms)
{
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    t.tv_sec += ms / 1000;
    t.tv_nsec += (ms % 1000) * 1000000L;
    if (t.tv_nsec >= 1000000000L) {
        t.tv_sec++;
        t.tv_nsec -= 1000000000L;
    }
    pthread_mutex_lock(&N.mu);
    while (!N.online && !N.stop && pthread_cond_timedwait(&N.cv, &N.mu, &t) != ETIMEDOUT)
        ;
    int r = N.online;
    pthread_mutex_unlock(&N.mu);
    return r;
}

void net_status(char *path, size_t pcap, char *nas, size_t ncap, char *problem, size_t prcap)
{
    pthread_mutex_lock(&N.mu);
    snprintf(path, pcap, "%s", N.online ? N.path : "");
    snprintf(nas, ncap, "%s", N.name);
    snprintf(problem, prcap, "%s", N.problem);
    pthread_mutex_unlock(&N.mu);
}

static int perform(xfer_t *x, const char *type, cJSON *d)
{
    cJSON *m = msg_new(type, 0, NULL);
    cJSON_ReplaceItemInObjectCaseSensitive(m, "d", d ? d : cJSON_CreateObject());
    x->msg = cJSON_PrintUnformatted(m);
    cJSON_Delete(m);
    pthread_cond_init(&x->cv, NULL);
    if (x->err && x->errcap)
        x->err[0] = 0;
    pthread_mutex_lock(&N.mu);
    if (N.stop || !N.online) {
        x->result = NET_LOST;
    } else {
        *N.tail = x;
        N.tail = &x->next;
        ev_async_send(N.loop, &N.wake);
        while (!x->done)
            pthread_cond_wait(&x->cv, &N.mu);
    }
    pthread_mutex_unlock(&N.mu);
    pthread_cond_destroy(&x->cv);
    free(x->msg);
    return x->result;
}

int net_call(const char *type, cJSON *d, cJSON **ack, char *err, size_t cap)
{
    xfer_t x = { .kind = CALL, .fd = -1, .err = err, .errcap = cap };
    int r = perform(&x, type, d);
    if (ack)
        *ack = r == NET_OK ? x.ack : NULL;
    if (!ack || r != NET_OK)
        cJSON_Delete(x.ack);
    return r;
}

int net_read(const char *type, cJSON *d, int fd, int64_t at, uint8_t **mem, size_t *n, cJSON **ack, char *err, size_t cap)
{
    xfer_t x = { .kind = READ, .fd = fd, .at = at, .err = err, .errcap = cap };
    int r = perform(&x, type, d);
    if (r == NET_OK && mem) {
        *mem = x.mem ? x.mem : malloc(1);
        *n = (size_t)x.got;
        x.mem = NULL;
    }
    if (ack)
        *ack = r == NET_OK ? x.ack : NULL;
    if (!ack || r != NET_OK)
        cJSON_Delete(x.ack);
    free(x.mem);
    return r;
}

void net_moved(void)
{
    if (!N.running)
        return;
    pthread_mutex_lock(&N.mu);
    N.moved = 1;
    pthread_mutex_unlock(&N.mu);
    ev_async_send(N.loop, &N.wake);
}

void net_poke(void) { ev_async_send(N.loop, &N.wake); }

int net_write(cJSON *d, int fd, int64_t size, const uint8_t *recs, size_t n, cJSON **node, volatile int64_t *sent, const volatile int *stop, char *err, size_t cap)
{
    xfer_t x = { .kind = WRITE, .fd = fd, .size = size, .recs = recs, .n = n, .sent = sent, .cancel = stop, .err = err, .errcap = cap };
    cJSON_AddNumberToObject(d, "bytes", (double)size);
    if (recs) {
        cJSON_AddNumberToObject(d, "blocks", (double)n);
        x.need = calloc(1, n / 8 + 1);
    }
    int r = perform(&x, recs ? "fs.put" : cJSON_GetObjectItemCaseSensitive(d, "px") ? "fs.preview" : "fs.write", d);
    *node = r == NET_OK ? x.node : NULL;
    if (r != NET_OK)
        cJSON_Delete(x.node);
    cJSON_Delete(x.ack);
    free(x.need);
    return r;
}
