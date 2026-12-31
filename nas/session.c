/* The clients connected to this NAS. The hub introduces them; everything after that goes
 * over their own encrypted link:
 *
 *   ctrl   JSON {"t", "id", "d"}, opened by the NAS
 *          hello (NAS -> client), ping -> ack, info -> ack, speed {bytes} -> ack, then data on bulk
 *   bulk   opened by the client for speed tests
 *   files, term   opened by the client: see files.c and term.c */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "msg.h"
#include "nas.h"
#include "peer.h"
#include "rd.h"
#include "session.h"
#include "wsc.h"

#define MAX_SESSIONS 32
#define SPEED_MAX (4e9)
#define SPEED_CHUNK 16384

static session_t *sessions;
static int nsessions;
static unsigned last_serial;

session_t *session_first(void) { return sessions; }

session_t *session_by_serial(unsigned serial)
{
    for (session_t *s = sessions; s; s = s->next)
        if (s->serial == serial)
            return s;
    return NULL;
}

static session_t *find(const char *sid)
{
    for (session_t *s = sessions; s && sid; s = s->next)
        if (!strcmp(s->sid, sid))
            return s;
    return NULL;
}

static void drop(session_t *s, const char *reason, int tell_hub)
{
    for (session_t **pp = &sessions; *pp; pp = &(*pp)->next)
        if (*pp == s) {
            *pp = s->next;
            break;
        }
    nsessions--;
    if (tell_hub) {
        cJSON *m = msg_new("session.end", 0, s->sid);
        cJSON_AddStringToObject(msg_d(m), "reason", reason);
        wsc_send(m);
    }
    LOGI("session %s (%s) ended: %s", s->sid, s->user, reason);
    files_drop(s);
    media_drop(s);
    term_drop(s);
    peer_free(s->peer);
    free(s);
}

void session_error(session_t *s, long id, const char *code, const char *text) { session_ctrl(s, msg_error(id, code, text)); }

void session_ctrl(session_t *s, cJSON *m)
{
    char *t = msg_print(m);
    cJSON_Delete(m);
    peer_send(s->peer, "ctrl", 0, t, strlen(t));
    free(t);
}

static cJSON *path_json(session_t *s)
{
    ice_info_t i;
    peer_info(s->peer, &i);
    cJSON *d = cJSON_CreateObject();
    cJSON_AddStringToObject(d, "path", i.path);
    cJSON_AddStringToObject(d, "relay", i.relay_url);
    cJSON_AddStringToObject(d, "remote_type", i.remote_type);
    cJSON_AddStringToObject(d, "address", i.seen);
    cJSON_AddNumberToObject(d, "rtt_ms", i.rtt_ms);
    return d;
}

/* ---------------- peer callbacks ---------------- */

static void on_signal(void *ud, cJSON *d)
{
    session_t *s = ud;
    cJSON *m = msg_new("signal", 0, s->sid);
    cJSON_ReplaceItemInObjectCaseSensitive(m, "d", d);
    wsc_send(m);
}

static void on_state(void *ud, int st, const char *reason)
{
    session_t *s = ud;
    if (st == PEER_CLOSED)
        drop(s, reason, 1);
    else if (st == PEER_CONNECTED)
        LOGI("session %s: %s connected", s->sid, s->user);
    else if (st == PEER_INTERRUPTED)
        wsc_send(msg_new("session.refresh", 0, s->sid));
}

static void on_path(void *ud)
{
    session_t *s = ud;
    if (peer_state(s->peer) != PEER_CONNECTED)
        return;
    cJSON *m = msg_new("path", 0, NULL);
    cJSON_ReplaceItemInObjectCaseSensitive(m, "d", path_json(s));
    session_ctrl(s, m);
}

static void on_open(void *ud, const char *label)
{
    session_t *s = ud;
    if (strcmp(label, "ctrl"))
        return;
    cJSON *m = msg_new("hello", 0, NULL);
    cJSON_AddStringToObject(msg_d(m), "version", RD_VERSION);
    session_ctrl(s, m);
}

void session_pump(session_t *s)
{
    static uint8_t chunk[SPEED_CHUNK];
    while (peer_buffered(s->peer) < PEER_BULK_LIMIT && (media_pump(s) || sync_pump(s) || files_pump(s))) /* movies first */
        ;
    while (s->speed_left > 0 && peer_buffered(s->peer) < PEER_BULK_LIMIT) {
        size_t n = (size_t)RD_MIN(s->speed_left, (double)sizeof chunk);
        if (peer_send(s->peer, "bulk", 1, chunk, n) < 0) {
            s->speed_left = 0;
            return;
        }
        s->speed_left -= (double)n;
    }
}

static void on_writable(void *ud)
{
    term_resume(ud);
    session_pump(ud);
}

static void on_message(void *ud, const char *label, int binary, const uint8_t *d, size_t n)
{
    session_t *s = ud;
    if (binary) {
        if (!strcmp(label, "files"))
            files_data(s, d, n);
        else if (!strcmp(label, "term"))
            term_data(s, d, n);
        return;
    }
    if (strcmp(label, "ctrl"))
        return;
    cJSON *m = cJSON_ParseWithLength((const char *)d, n);
    const char *t = msg_type(m);
    long id = msg_id(m);
    if (!cJSON_IsObject(m)) {
        session_ctrl(s, msg_error(0, "bad_request", "expected a JSON object"));
    } else if (!strcmp(t, "ping")) {
        session_ctrl(s, msg_ack(id, NULL));
    } else if (!strcmp(t, "info")) {
        session_ctrl(s, msg_ack(id, path_json(s)));
    } else if (!strcmp(t, "speed")) {
        double b = msg_num(msg_d(m), "bytes", 0);
        s->speed_left = b > 0 ? RD_MIN(b, SPEED_MAX) : 0;
        session_ctrl(s, msg_ack(id, NULL));
        session_pump(s);
    } else if (!files_request(s, t, id, msg_d(m)) && !media_request(s, t, id, msg_d(m)) && !bt_request(s, t, id, msg_d(m)) && !term_request(s, t, id, msg_d(m))) {
        session_ctrl(s, msg_error(id, "unsupported", t));
    }
    cJSON_Delete(m);
}

/* ---------------- from the hub ---------------- */

void session_hub_message(cJSON *m)
{
    const char *t = msg_type(m), *sid = msg_sid(m);
    cJSON *d = msg_d(m), *ice = cJSON_GetObjectItemCaseSensitive(d, "ice_servers");
    int relay_only = msg_bool(d, "relay_only", 0);
    session_t *s = find(sid);
    if (!strcmp(t, "session.start") && sid && !s) {
        if (nsessions >= MAX_SESSIONS) {
            cJSON *e = msg_new("session.end", 0, sid);
            cJSON_AddStringToObject(msg_d(e), "reason", "the NAS has too many clients connected");
            wsc_send(e);
            return;
        }
        s = calloc(1, sizeof *s);
        s->serial = ++last_serial;
        snprintf(s->sid, sizeof s->sid, "%s", sid);
        snprintf(s->user, sizeof s->user, "%s", msg_str(d, "user", "?"));
        s->owner = msg_bool(d, "owner", 0);
        s->next = sessions;
        sessions = s;
        nsessions++;
        s->peer = peer_new(N.loop, 1, ice, relay_only, N.ca_file,
                           (peer_cb_t){ on_signal, on_state, on_path, on_open, on_message, on_writable }, s);
    } else if (!s) {
        return;
    } else if (!strcmp(t, "signal")) {
        peer_signal(s->peer, d);
    } else if (!strcmp(t, "session.turn")) {
        peer_set_servers(s->peer, ice, relay_only, 0);
    } else if (!strcmp(t, "session.servers")) {
        peer_set_servers(s->peer, ice, relay_only, 1);
    } else if (!strcmp(t, "session.unknown")) { /* the hub restarted: a working link goes on, a broken one cannot be repaired */
        if (peer_state(s->peer) != PEER_CONNECTED)
            drop(s, "the hub no longer knows this session", 0);
    } else if (!strcmp(t, "session.end")) {
        drop(s, msg_str(d, "reason", "ended"), 0);
    }
}

void session_resume_all(void)
{
    for (session_t *s = sessions; s; s = s->next)
        wsc_send(msg_new("session.resume", 0, s->sid));
}

void session_end_all(void)
{
    while (sessions)
        drop(sessions, "the NAS is shutting down", 1);
}
