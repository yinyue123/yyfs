/* Cloudflare's STUN and TURN servers, next to or in place of the hub's own.
 * [turn] cloudflare_key and cloudflare_secret name a TURN key of a Cloudflare
 * account. The hub gets names and passwords with it that work for a while and
 * hands them to the clients and the NAS; the secret itself stays here. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "hub.h"
#include "httpc.h"
#include "msg.h"

#define API "https://rtc.live.cloudflare.com"
#define TTL (36 * 3600)   /* Cloudflare allows up to 48 hours */
#define AGAIN (12 * 3600) /* so whoever connects has at least a day */
#define RETRY_MIN 5.
#define RETRY_MAX 900.

typedef struct {
    char url[300], key[100], secret[300], ca_file[300];
    cJSON *servers; /* result */
    char err[400];
} job_t;

static struct {
    job_t cfg;
    int on, inited, stale; /* stale: the settings changed while a job ran */
    job_t *running;
    cJSON *servers; /* [{url, username, credential}] */
    uint64_t until;
    double backoff;
    ev_async done;
    ev_timer timer;
} C;

/* Of all the ways in, one each over UDP, TCP and TLS: a client opens a relay on every one it gets.
 * Port 80 and 443, as networks that block UDP often leave only these open. */
static int wanted(const char *u)
{
    static const char *const w[] = { "stun:stun.cloudflare.com:3478", "turn:turn.cloudflare.com:3478?transport=udp",
                                     "turn:turn.cloudflare.com:80?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp" };
    for (size_t i = 0; i < sizeof w / sizeof *w; i++)
        if (!strcmp(u, w[i]))
            return 1;
    return 0;
}

static cJSON *parse(const char *body)
{
    cJSON *j = cJSON_Parse(body ? body : ""), *out = cJSON_CreateArray(), *s, *u;
    int turn = 0;
    cJSON_ArrayForEach(s, cJSON_GetObjectItemCaseSensitive(j, "iceServers")) {
        const char *name = msg_str(s, "username", ""), *pass = msg_str(s, "credential", "");
        cJSON_ArrayForEach(u, cJSON_GetObjectItemCaseSensitive(s, "urls")) {
            if (!cJSON_IsString(u) || !wanted(u->valuestring))
                continue;
            int stun = !strncmp(u->valuestring, "stun:", 5);
            if (!stun && (!*name || !*pass))
                continue;
            turn += !stun;
            cJSON *o = cJSON_CreateObject();
            cJSON_AddStringToObject(o, "url", u->valuestring);
            cJSON_AddStringToObject(o, "username", name);
            cJSON_AddStringToObject(o, "credential", pass);
            cJSON_AddItemToArray(out, o);
        }
    }
    cJSON_Delete(j);
    if (!turn) {
        cJSON_Delete(out);
        return NULL;
    }
    return out;
}

static void *worker(void *arg)
{
    job_t *j = arg;
    httpc_t *h = httpc_new(j->ca_file, "yyfs-hub");
    char url[500], body[40];
    httpc_resp_t r;
    snprintf(url, sizeof url, "%s/v1/turn/keys/%s/credentials/generate-ice-servers", j->url, j->key);
    snprintf(body, sizeof body, "{\"ttl\":%d}", TTL);
    if (!h) {
        snprintf(j->err, sizeof j->err, "cannot start the HTTPS client");
    } else {
        httpc_set_bearer(h, j->secret);
        if (httpc_request(h, "POST", url, "application/json", body, &r, j->err, sizeof j->err) == 0) {
            if (r.status == 401 || r.status == 403 || r.status == 404)
                snprintf(j->err, sizeof j->err, "HTTP %d: check cloudflare_key and cloudflare_secret", r.status);
            else if (r.status / 100 != 2)
                snprintf(j->err, sizeof j->err, "HTTP %d", r.status);
            else if (!(j->servers = parse(r.body)))
                snprintf(j->err, sizeof j->err, "the answer names no TURN server");
            httpc_resp_free(&r);
        }
        httpc_free(h);
    }
    ev_async_send(S.loop, &C.done); /* the loop reads j after this */
    return NULL;
}

static void again(double s)
{
    ev_timer_stop(S.loop, &C.timer);
    ev_timer_set(&C.timer, s, 0.);
    ev_timer_start(S.loop, &C.timer);
}

static void ask(void)
{
    if (!C.on)
        return;
    if (C.running) {
        C.stale = 1;
        return;
    }
    job_t *j = malloc(sizeof *j);
    *j = C.cfg;
    C.stale = 0;
    C.running = j;
    if (rd_thread_detached(worker, j) < 0) {
        C.running = NULL;
        free(j);
        again(RETRY_MIN);
    }
}

static void on_timer(struct ev_loop *loop, ev_timer *w, int revents) { ask(); }

static void on_done(struct ev_loop *loop, ev_async *w, int revents)
{
    job_t *j = C.running;
    if (!j)
        return;
    C.running = NULL;
    if (C.stale || !C.on) {
        cJSON_Delete(j->servers);
        C.stale = 0;
        ask();
    } else if (j->servers) {
        cJSON_Delete(C.servers);
        C.servers = j->servers;
        C.until = rd_now_ms() + (uint64_t)TTL * 1000;
        C.backoff = 0;
        LOGI("cloudflare: STUN and TURN are ready");
        again(AGAIN);
    } else {
        C.backoff = C.backoff ? RD_MIN(C.backoff * 2, RETRY_MAX) : RETRY_MIN;
        LOGW("cloudflare: %s (again in %.0f s)", j->err, C.backoff);
        again(C.backoff);
    }
    free(j);
}

/* At the start and after a reload. */
void cloudflare_config(void)
{
    job_t c;
    memset(&c, 0, sizeof c);
    snprintf(c.key, sizeof c.key, "%s", rd_conf_get(S.conf, "turn", "cloudflare_key", ""));
    snprintf(c.secret, sizeof c.secret, "%s", rd_conf_get(S.conf, "turn", "cloudflare_secret", ""));
    snprintf(c.url, sizeof c.url, "%s", rd_conf_get(S.conf, "turn", "cloudflare_url", API)); /* for tests */
    snprintf(c.ca_file, sizeof c.ca_file, "%s", rd_conf_get(S.conf, "turn", "cloudflare_ca_file", ""));
    int on = *c.key && *c.secret;
    if (on && strspn(c.key, "0123456789abcdefABCDEF-") != strlen(c.key)) {
        LOGE("[turn] cloudflare_key is not a TURN key ID");
        on = 0;
    } else if (!on && (*c.key || *c.secret)) {
        LOGE("[turn] set both cloudflare_key and cloudflare_secret");
    }
    if (!C.inited) {
        ev_async_init(&C.done, on_done);
        ev_async_start(S.loop, &C.done);
        ev_timer_init(&C.timer, on_timer, 0., 0.);
        C.inited = 1;
    } else if (on == C.on && !memcmp(&c, &C.cfg, sizeof c)) {
        return;
    }
    C.cfg = c;
    C.on = on;
    C.backoff = 0;
    ev_timer_stop(S.loop, &C.timer);
    cJSON_Delete(C.servers); /* they came with other settings */
    C.servers = NULL;
    ask();
}

/* The servers, or NULL while there are none. */
const cJSON *cloudflare_servers(void) { return C.servers && rd_now_ms() < C.until ? C.servers : NULL; }
