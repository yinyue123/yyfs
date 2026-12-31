/* Signaling: introduces a client to its NAS and passes their messages on.
 *
 *   client → hub  session.request {device, turn?, relay_only?}   hub → client  ack {sid}, session.ice {ice_servers}
 *                                                                hub → NAS     session.start {ice_servers, relay_only, user}
 *   both          signal {offer | answer | candidate}            passed to the other side
 *   client → hub  session.turn {turn?, relay_only?}              new servers for both; the NAS restarts ICE
 *   both          session.end
 *   both          session.resume                               after reconnecting to the hub
 *   NAS → hub     session.refresh                              its link broke: fresh TURN logins
 *                 both answered with session.ice / session.servers; session.unknown if it is gone
 *
 * A lost hub connection does not end a session: the two sides may still be talking directly, and
 * they need the hub to find each other again. It is kept for a while for both to come back.
 *
 * turn: the TURN URLs to keep, a list from session.ice's choices; absent = automatic. */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "msg.h"
#include "hub.h"

#define MAX_SESSIONS_PER_CLIENT 8
#define MAX_TURN 20
#define KEEP_S 90

typedef struct sess {
    char sid[24];
    char tag[13];        /* names the session in its TURN logins */
    char user[64];
    device_t *dev;
    conn_t *client;      /* NULL while the client is away */
    ev_tstamp away_since; /* one side is not connected to the hub; 0 = both are */
    cJSON *choice;       /* the last {turn, relay_only} */
    struct sess *next;
} sess_t;

static sess_t *sessions;

/* ---------------- devices ---------------- */

device_t *hub_device(const char *id)
{
    for (int i = 0; i < S.ndevices; i++)
        if (!strcmp(S.devices[i]->id, id))
            return S.devices[i];
    return NULL;
}

device_t *hub_add_device(const char *id, const char *name, const char *owner)
{
    device_t *d = calloc(1, sizeof *d);
    d->id = rd_strdup(id);
    d->name = rd_strdup(name);
    d->owner = rd_strdup(owner);
    S.devices = realloc(S.devices, sizeof *S.devices * (size_t)(S.ndevices + 1));
    return S.devices[S.ndevices++] = d;
}

static void add_device(const char *key, const char *val, void *ud)
{
    if (!hub_device(key))
        hub_add_device(key, rd_conf_get(S.conf, "device_names", key, key), rd_conf_get(S.conf, "device_owners", key, ""));
}

void hub_init_devices(void) { rd_conf_each(S.conf, "devices", add_device, NULL); }

static int online(const device_t *d) { return d->conn && d->hello; }

static int allowed(const device_t *d, const char *user) { return !strcmp(d->owner, user) || family_member(d->id, user); }

cJSON *hub_device_json(const device_t *d, const char *user)
{
    cJSON *j = cJSON_CreateObject();
    cJSON_AddStringToObject(j, "id", d->id);
    cJSON_AddStringToObject(j, "name", d->name);
    cJSON_AddBoolToObject(j, "online", online(d));
    cJSON_AddBoolToObject(j, "owner", !strcmp(d->owner, user));
    if (!strcmp(d->owner, user))
        family_json(d->id, j);
    if (online(d)) {
        cJSON_AddStringToObject(j, "version", msg_str(d->hello, "version", ""));
        cJSON_AddStringToObject(j, "fingerprint", msg_str(d->hello, "fingerprint", ""));
    }
    return j;
}

void hub_device_changed(device_t *d)
{
    for (conn_t *c = S.conns, *n; c; c = n) {
        n = c->next;
        if (c->role == ROLE_CLIENT && allowed(d, c->user)) {
            cJSON *m = msg_new("device", 0, NULL);
            cJSON_ReplaceItemInObjectCaseSensitive(m, "d", hub_device_json(d, c->user));
            ws_send_json(c, m);
        }
    }
}

/* ---------------- sessions ---------------- */

static sess_t *find_sess(const char *sid)
{
    for (sess_t *s = sessions; s && sid; s = s->next)
        if (!strcmp(s->sid, sid))
            return s;
    return NULL;
}

int hub_turn_user_live(const char *u)
{
    const char *tag = strchr(u, ':');
    for (sess_t *s = sessions; s && tag; s = s->next)
        if (!strcmp(s->tag, tag + 1))
            return 1;
    return 0;
}

static void end_session(sess_t *s, const char *reason, int tell_client, int tell_nas)
{
    for (sess_t **pp = &sessions; *pp; pp = &(*pp)->next)
        if (*pp == s) {
            *pp = s->next;
            break;
        }
    conn_t *to[2] = { tell_client ? s->client : NULL, tell_nas ? s->dev->conn : NULL };
    for (int i = 0; i < 2; i++)
        if (to[i]) {
            cJSON *m = msg_new("session.end", 0, s->sid);
            cJSON_AddStringToObject(msg_d(m), "reason", reason);
            ws_send_json(to[i], m);
        }
    LOGI("session %s ended: %s", s->sid, reason);
    cJSON_Delete(s->choice);
    free(s);
}

void hub_tick_sessions(void)
{
    for (sess_t *s = sessions, *n; s; s = n) {
        n = s->next;
        if (s->away_since && ev_now(S.loop) - s->away_since > KEEP_S)
            end_session(s, s->client ? "the NAS went offline" : "the client left", 1, 1);
    }
}

void hub_end_user(device_t *d, const char *user)
{
    for (sess_t *s = sessions, *n; s; s = n) {
        n = s->next;
        if (s->dev == d && !strcmp(s->user, user))
            end_session(s, "you no longer have access to this NAS", 1, 1);
    }
    for (conn_t *c = S.conns, *n; c; c = n) {
        n = c->next;
        if (c->role == ROLE_CLIENT && !strcmp(c->user, user))
            hub_client_open(c); /* the list without it */
    }
}

void hub_remove_device(device_t *d)
{
    for (sess_t *s = sessions, *n; s; s = n) {
        n = s->next;
        if (s->dev == d)
            end_session(s, "the NAS was removed", 1, 0);
    }
    if (d->conn) {
        conn_t *c = d->conn;
        d->conn = NULL;
        c->dev = NULL;
        conn_close(c);
    }
    for (int i = 0; i < S.ndevices; i++)
        if (S.devices[i] == d) {
            S.devices[i] = S.devices[--S.ndevices];
            break;
        }
    cJSON_Delete(d->hello);
    free(d->id);
    free(d->name);
    free(d->owner);
    free(d);
}

/* ---------------- STUN and TURN servers ---------------- */

static void turn_file(const char *user, char *out, size_t cap) { snprintf(out, cap, "%s/turn-%s.json", S.state_dir, user); }

/* The servers this user added: [{url, username, credential}] */
static cJSON *own_servers(const char *user)
{
    char path[400], buf[16384];
    turn_file(user, path, sizeof path);
    FILE *f = fopen(path, "r");
    size_t n = f ? fread(buf, 1, sizeof buf, f) : 0;
    if (f)
        fclose(f);
    cJSON *a = n ? cJSON_ParseWithLength(buf, n) : NULL;
    if (!cJSON_IsArray(a)) {
        cJSON_Delete(a);
        a = cJSON_CreateArray();
    }
    return a;
}

static void add_ice(cJSON *arr, const char *url, const char *user, const char *cred)
{
    cJSON *o = cJSON_CreateObject(), *urls = cJSON_AddArrayToObject(o, "urls");
    cJSON_AddItemToArray(urls, cJSON_CreateString(url));
    if (user) {
        cJSON_AddStringToObject(o, "username", user);
        cJSON_AddStringToObject(o, "credential", cred);
    }
    cJSON_AddItemToArray(arr, o);
}

static cJSON *ice_servers(sess_t *s)
{
    cJSON *arr = cJSON_CreateArray();
    uint8_t mac[20];
    char login[64], cred[40];
    snprintf(login, sizeof login, "%llu:%s", (unsigned long long)(rd_now_ms() / 1000 + (uint64_t)S.turn_ttl_min * 60), s->tag);
    rd_hmac_sha1(S.turn_secret, strlen(S.turn_secret), login, strlen(login), mac);
    rd_b64_encode(mac, sizeof mac, cred, sizeof cred);
    char *list = rd_strdup(S.turn_urls), *save = NULL;
    for (char *u = strtok_r(list, ", ", &save); u; u = strtok_r(NULL, ", ", &save))
        add_ice(arr, u, strncmp(u, "stun:", 5) ? login : NULL, cred);
    free(list);
    const cJSON *cf;
    cJSON_ArrayForEach(cf, cloudflare_servers()) {
        const char *u = msg_str(cf, "url", "");
        add_ice(arr, u, strncmp(u, "stun:", 5) ? msg_str(cf, "username", "") : NULL, msg_str(cf, "credential", ""));
    }
    cJSON *own = own_servers(s->user), *e;
    cJSON_ArrayForEach(e, own) {
        const char *u = msg_str(e, "url", "");
        add_ice(arr, u, strncmp(u, "stun:", 5) ? msg_str(e, "username", "") : NULL, msg_str(e, "credential", ""));
    }
    cJSON_Delete(own);
    return arr;
}

/* Keeps the TURN servers the client picked. STUN stays, so a direct path can still be found. */
static cJSON *pick(const cJSON *all, const cJSON *want)
{
    cJSON *out = cJSON_CreateArray(), *s, *w;
    cJSON_ArrayForEach(s, all) {
        const char *u = cJSON_GetArrayItem(cJSON_GetObjectItemCaseSensitive(s, "urls"), 0)->valuestring;
        int keep = !cJSON_IsArray(want) || !cJSON_GetArraySize(want) || !strncmp(u, "stun:", 5);
        cJSON_ArrayForEach(w, want)
            keep |= cJSON_IsString(w) && !strcmp(w->valuestring, u);
        if (keep)
            cJSON_AddItemToArray(out, cJSON_Duplicate(s, 1));
    }
    return out;
}

static void send_servers(sess_t *s, const char *nas_type)
{
    const cJSON *d = s->choice;
    cJSON *all = ice_servers(s), *use = pick(all, cJSON_GetObjectItemCaseSensitive(d, "turn")), *e;
    int relay_only = msg_bool(d, "relay_only", 0);
    cJSON *m = msg_new("session.ice", 0, s->sid), *md = msg_d(m);
    cJSON_AddItemToObject(md, "ice_servers", cJSON_Duplicate(use, 1));
    cJSON_AddBoolToObject(md, "relay_only", relay_only);
    cJSON_AddStringToObject(md, "fingerprint", msg_str(s->dev->hello, "fingerprint", ""));
    cJSON *choices = cJSON_AddArrayToObject(md, "choices");
    cJSON_ArrayForEach(e, all) {
        const char *u = cJSON_GetArrayItem(cJSON_GetObjectItemCaseSensitive(e, "urls"), 0)->valuestring;
        if (strncmp(u, "stun:", 5))
            cJSON_AddItemToArray(choices, cJSON_CreateString(u));
    }
    if (s->client)
        ws_send_json(s->client, m); /* first: it needs them before the offer comes */
    else
        cJSON_Delete(m);
    m = msg_new(nas_type, 0, s->sid);
    md = msg_d(m);
    cJSON_AddItemToObject(md, "ice_servers", use);
    cJSON_AddBoolToObject(md, "relay_only", relay_only);
    cJSON_AddStringToObject(md, "user", s->user);
    cJSON_AddBoolToObject(md, "owner", !strcmp(s->dev->owner, s->user));
    if (s->dev->conn)
        ws_send_json(s->dev->conn, m);
    else
        cJSON_Delete(m);
    cJSON_Delete(all);
}

void hub_turn_api(conn_t *c, const http_req_t *r, const char *user)
{
    cJSON *own = own_servers(user), *e;
    if (r->method_len == 3 && !memcmp(r->method, "PUT", 3)) {
        cJSON *in = cJSON_ParseWithLength((const char *)r->body, r->body_len), *list = cJSON_GetObjectItemCaseSensitive(in, "servers");
        cJSON *out = cJSON_CreateArray();
        const char *bad = !cJSON_IsArray(list) || cJSON_GetArraySize(list) > MAX_TURN ? "expected up to 20 servers" : NULL;
        cJSON_ArrayForEach(e, list) {
            const char *u = msg_str(e, "url", ""), *n = msg_str(e, "username", ""), *k = msg_str(e, "credential", NULL);
            int stun = !strncmp(u, "stun:", 5);
            if ((!stun && strncmp(u, "turn:", 5) && strncmp(u, "turns:", 6)) || strlen(u) < 8 || strlen(u) > 250 || strpbrk(u, " \t\r\n,\"\\"))
                bad = "a server address looks like turn:turn.example.com:3478?transport=udp";
            else if (strlen(n) > 200 || (k && strlen(k) > 200) || (!stun && !*n))
                bad = "a TURN server needs a user name and a password";
            const cJSON *o;
            cJSON_ArrayForEach(o, own) /* the list goes out without passwords: absent = unchanged */
                if (!k && !strcmp(msg_str(o, "url", ""), u) && !strcmp(msg_str(o, "username", ""), n))
                    k = msg_str(o, "credential", "");
            cJSON *x = cJSON_CreateObject();
            cJSON_AddStringToObject(x, "url", u);
            cJSON_AddStringToObject(x, "username", n);
            cJSON_AddStringToObject(x, "credential", k ? k : "");
            cJSON_AddItemToArray(out, x);
        }
        cJSON_Delete(in);
        char path[400], tmp[410], *s = cJSON_Print(out);
        turn_file(user, path, sizeof path);
        snprintf(tmp, sizeof tmp, "%s.tmp", path);
        if (!bad) {
            int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
            size_t n = strlen(s);
            int ok = fd >= 0 && write(fd, s, n) == (ssize_t)n && fsync(fd) == 0;
            if (fd >= 0)
                close(fd);
            if (!ok || rename(tmp, path) < 0) {
                free(s);
                cJSON_Delete(out);
                cJSON_Delete(own);
                http_error(c, 500, "io_error", "could not save the list");
                return;
            }
        }
        free(s);
        if (bad) {
            http_error(c, 400, "bad_request", bad);
            cJSON_Delete(out);
            cJSON_Delete(own);
            return;
        }
        cJSON_Delete(own);
        own = out;
    }
    cJSON *b = cJSON_CreateObject(), *a = cJSON_AddArrayToObject(b, "servers");
    cJSON_ArrayForEach(e, own) {
        cJSON *x = cJSON_CreateObject();
        cJSON_AddStringToObject(x, "url", msg_str(e, "url", ""));
        cJSON_AddStringToObject(x, "username", msg_str(e, "username", ""));
        cJSON_AddItemToArray(a, x);
    }
    cJSON_Delete(own);
    http_json(c, 200, b, NULL);
}

/* ---------------- messages ---------------- */

static void take_choice(sess_t *s, cJSON *d)
{
    cJSON_Delete(s->choice);
    s->choice = cJSON_Duplicate(d, 1);
}

static void resume(sess_t *s, conn_t *c, long id, const char *sid)
{
    if (!s) {
        ws_send_json(c, msg_new("session.unknown", id, sid));
        return;
    }
    if (c->role == ROLE_CLIENT)
        s->client = c;
    if (s->client && s->dev->conn)
        s->away_since = 0;
    send_servers(s, "session.servers");
}

static void forward(conn_t *to, const char *type, const char *sid, cJSON *m)
{
    if (!to)
        return;
    cJSON *f = msg_new(type, 0, sid);
    cJSON_ReplaceItemInObjectCaseSensitive(f, "d", cJSON_Duplicate(msg_d(m), 1));
    ws_send_json(to, f);
}

static void session_request(conn_t *c, cJSON *m)
{
    long id = msg_id(m);
    device_t *d = hub_device(msg_str(msg_d(m), "device", ""));
    if (!d || !allowed(d, c->user)) {
        ws_send_json(c, msg_error(id, "not_found", "unknown NAS"));
        return;
    }
    if (!online(d)) {
        ws_send_json(c, msg_error(id, "offline", "the NAS is offline"));
        return;
    }
    int n = 0;
    for (sess_t *s = sessions; s; s = s->next)
        n += s->client == c;
    if (n >= MAX_SESSIONS_PER_CLIENT) {
        ws_send_json(c, msg_error(id, "busy", "too many sessions"));
        return;
    }
    sess_t *s = calloc(1, sizeof *s);
    uint8_t r[10];
    rd_random(r, sizeof r);
    memcpy(s->sid, "s_", 2);
    rd_hex(r, sizeof r, s->sid + 2);
    rd_random(r, 6);
    rd_hex(r, 6, s->tag);
    snprintf(s->user, sizeof s->user, "%s", c->user);
    s->dev = d;
    s->client = c;
    take_choice(s, msg_d(m));
    s->next = sessions;
    sessions = s;
    cJSON *a = cJSON_CreateObject();
    cJSON_AddStringToObject(a, "sid", s->sid);
    ws_send_json(c, msg_ack(id, a));
    send_servers(s, "session.start");
    LOGI("session %s: %s -> %s", s->sid, c->user, d->id);
}

static void client_message(conn_t *c, cJSON *m)
{
    const char *t = msg_type(m);
    if (!strcmp(t, "session.request")) {
        session_request(c, m);
        return;
    }
    if (!strcmp(t, "ping")) {
        ws_send_json(c, msg_new("pong", msg_id(m), NULL));
        return;
    }
    sess_t *s = find_sess(msg_sid(m));
    if (!strcmp(t, "session.resume")) {
        resume(s && !strcmp(s->user, c->user) ? s : NULL, c, msg_id(m), msg_sid(m));
        return;
    }
    if (!s || s->client != c)
        ws_send_json(c, msg_error(msg_id(m), "not_found", "no such session"));
    else if (!strcmp(t, "signal"))
        forward(s->dev->conn, "signal", s->sid, m);
    else if (!strcmp(t, "session.turn")) {
        take_choice(s, msg_d(m));
        send_servers(s, "session.turn");
    } else if (!strcmp(t, "session.end"))
        end_session(s, "the client left", 0, 1);
    else
        ws_send_json(c, msg_error(msg_id(m), "unsupported", t));
}

static void nas_message(conn_t *c, cJSON *m)
{
    device_t *d = c->dev;
    const char *t = msg_type(m);
    if (!d)
        return;
    if (!strcmp(t, "hello")) {
        cJSON_Delete(d->hello);
        d->hello = cJSON_Duplicate(msg_d(m), 1);
        cJSON *w = msg_new("welcome", 0, NULL);
        cJSON_AddNumberToObject(msg_d(w), "proto", RD_PROTO);
        cJSON_AddNumberToObject(msg_d(w), "ping_s", S.ping_s);
        cJSON_AddNumberToObject(msg_d(w), "timeout_s", S.timeout_s);
        ws_send_json(c, w);
        LOGI("NAS %s online (%s)", d->id, c->ip);
        hub_device_changed(d);
        return;
    }
    sess_t *s = find_sess(msg_sid(m));
    if (s && s->dev != d)
        s = NULL;
    if (!strcmp(t, "session.resume")) {
        resume(s, c, msg_id(m), msg_sid(m));
        return;
    }
    if (!s)
        return;
    if (!strcmp(t, "signal"))
        forward(s->client, "signal", s->sid, m);
    else if (!strcmp(t, "session.refresh"))
        send_servers(s, "session.servers");
    else if (!strcmp(t, "session.end"))
        end_session(s, msg_str(msg_d(m), "reason", "the NAS ended it"), 1, 0);
}

void hub_on_message(conn_t *c, cJSON *m)
{
    if (c->role == ROLE_CLIENT)
        client_message(c, m);
    else if (c->role == ROLE_NAS)
        nas_message(c, m);
}

void hub_client_open(conn_t *c)
{
    cJSON *m = msg_new("devices", 0, NULL), *a = cJSON_AddArrayToObject(msg_d(m), "devices");
    for (int i = 0; i < S.ndevices; i++)
        if (allowed(S.devices[i], c->user))
            cJSON_AddItemToArray(a, hub_device_json(S.devices[i], c->user));
    ws_send_json(c, m);
}

void hub_nas_open(conn_t *c)
{
    device_t *d = c->dev;
    if (d->conn && d->conn != c) {
        conn_t *old = d->conn;
        LOGI("NAS %s reconnected; closing the old connection", d->id);
        conn_close(old);
    }
    d->conn = c;
}

void hub_conn_closed(conn_t *c)
{
    device_t *d = c->role == ROLE_NAS && c->dev && c->dev->conn == c ? c->dev : NULL;
    if (d)
        d->conn = NULL;
    int logged_out = c->role == ROLE_CLIENT && !auth_session_live(c->login);
    for (sess_t *s = sessions, *n; s; s = n) {
        n = s->next;
        if (s->client != c && !(d && s->dev == d))
            continue;
        if (s->client == c)
            s->client = NULL;
        if (logged_out)
            end_session(s, "logged out", 0, 1);
        else if (!s->away_since)
            s->away_since = ev_now(S.loop);
    }
    if (d) {
        cJSON_Delete(d->hello);
        d->hello = NULL;
        LOGI("NAS %s offline", d->id);
        hub_device_changed(d);
    }
}

void hub_drop_login(const char *login)
{
    for (conn_t *c = S.conns, *n; c; c = n) {
        n = c->next;
        if (c->role == ROLE_CLIENT && !strcmp(c->login, login))
            conn_close(c);
    }
}
