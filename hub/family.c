/* Other people on a NAS. Its owner invites them:
 *
 *   owner   POST   /api/v1/nas/home/members {user}  -> {code, expires_in}, or {added: true} if the account exists
 *           DELETE /api/v1/nas/home/members/mom        also takes back an open invitation
 *   guest   opens  https://hub.example.com/#join=CODE
 *           POST   /api/v1/join {code}                 -> {user, secret}   (for the authenticator app)
 *           POST   /api/v1/join {code, password, totp} -> logged in; the invitation is used up
 *
 * hub.ini: [device_members] home = mom dad
 *          [invites] <hash of the code> = mom|home|<expires, ms>|<authenticator secret> */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "msg.h"
#include "hub.h"

#define INVITE_MS (7 * 86400000ull)
#define MAX_MEMBERS 20

typedef struct {
    char key[33], user[64], device[64], secret[40];
    unsigned long long expires;
} invite_t;

static int parse(const char *key, const char *val, invite_t *v)
{
    memset(v, 0, sizeof *v);
    snprintf(v->key, sizeof v->key, "%s", key);
    return sscanf(val, "%63[^|]|%63[^|]|%llu|%39s", v->user, v->device, &v->expires, v->secret) == 4 && v->expires > rd_now_ms();
}

static void code_key(const char *code, char key[33])
{
    uint8_t h[32];
    rd_sha256(code, strlen(code), h); /* so that reading hub.ini does not give a working link */
    rd_hex(h, 16, key);
}

int family_member(const char *device, const char *user)
{
    char list[1024], *save = NULL;
    snprintf(list, sizeof list, "%s", rd_conf_get(S.conf, "device_members", device, ""));
    for (char *u = strtok_r(list, " ", &save); u; u = strtok_r(NULL, " ", &save))
        if (!strcmp(u, user))
            return 1;
    return 0;
}

static int set_member(const char *device, const char *user, int on)
{
    char old[1024], list[1024] = "", *save = NULL;
    int n = 0;
    snprintf(old, sizeof old, "%s", rd_conf_get(S.conf, "device_members", device, ""));
    for (char *u = strtok_r(old, " ", &save); u; u = strtok_r(NULL, " ", &save))
        if (strcmp(u, user)) {
            size_t l = strlen(list);
            snprintf(list + l, sizeof list - l, "%s%s", l ? " " : "", u);
            n++;
        }
    if (on) {
        size_t l = strlen(list);
        if (n >= MAX_MEMBERS)
            return -1;
        snprintf(list + l, sizeof list - l, "%s%s", l ? " " : "", user);
    }
    return hub_conf_set("device_members", device, *list ? list : NULL);
}

typedef struct {
    const char *device, *user;
    cJSON *names;
    char keys[64][33]; /* invitations that match */
    int n;
} look_t;

static void look(const char *key, const char *val, void *ud)
{
    look_t *l = ud;
    invite_t v;
    int ok = parse(key, val, &v);
    if (!ok || (!strcmp(v.device, l->device) && l->user && !strcmp(v.user, l->user))) {
        if (l->n < 64) /* also the ones that ran out */
            snprintf(l->keys[l->n++], 33, "%s", key);
    } else if (!strcmp(v.device, l->device) && l->names) {
        cJSON_AddItemToArray(l->names, cJSON_CreateString(v.user));
    }
}

static void drop_invites(const char *device, const char *user)
{
    look_t l = { .device = device, .user = user };
    rd_conf_each(S.conf, "invites", look, &l);
    for (int i = 0; i < l.n; i++)
        hub_conf_set("invites", l.keys[i], NULL);
}

/* For the owner's list: members, and who was invited and has not come yet. */
void family_json(const char *device, cJSON *out)
{
    char list[1024], *save = NULL;
    cJSON *m = cJSON_AddArrayToObject(out, "members");
    snprintf(list, sizeof list, "%s", rd_conf_get(S.conf, "device_members", device, ""));
    for (char *u = strtok_r(list, " ", &save); u; u = strtok_r(NULL, " ", &save))
        cJSON_AddItemToArray(m, cJSON_CreateString(u));
    look_t l = { .device = device, .names = cJSON_AddArrayToObject(out, "invited") };
    rd_conf_each(S.conf, "invites", look, &l);
}

void family_forget(const char *device)
{
    cJSON *o = cJSON_CreateObject(), *e;
    family_json(device, o);
    cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(o, "invited"))
        drop_invites(device, e->valuestring);
    cJSON_Delete(o);
    hub_conf_set("device_members", device, NULL);
}

int family_api(conn_t *c, const http_req_t *r, const char *user)
{
    char path[200], id[64], who[64] = "";
    snprintf(path, sizeof path, "%.*s", (int)RD_MIN(r->path_len, sizeof path - 1), r->path);
    int end = 0, del = r->method_len == 6 && !memcmp(r->method, "DELETE", 6), post = r->method_len == 4 && !memcmp(r->method, "POST", 4);
    if (sscanf(path, "/api/v1/nas/%63[^/]/members%n", id, &end) != 1 || !end)
        return 0;
    if (!(post && !path[end]) && !(del && sscanf(path + end, "/%63s", who) == 1))
        return 0;
    device_t *d = hub_device(id);
    if (!d || strcmp(d->owner, user)) {
        http_error(c, 404, "not_found", "unknown NAS");
        return 1;
    }
    if (del && !strcmp(who, user)) {
        http_error(c, 400, "bad_request", "You are the owner.");
        return 1;
    }
    if (del) {
        drop_invites(d->id, who);
        if (family_member(d->id, who) && set_member(d->id, who, 0) < 0) {
            http_error(c, 500, "io_error", "could not write the configuration file");
            return 1;
        }
        hub_end_user(d, who);
        LOGI("%s removed %s from NAS %s", user, who, d->id);
        hub_device_changed(d);
        http_json(c, 200, cJSON_CreateObject(), NULL);
        return 1;
    }
    cJSON *in = cJSON_ParseWithLength((const char *)r->body, r->body_len), *b = cJSON_CreateObject();
    snprintf(who, sizeof who, "%s", msg_str(in, "user", ""));
    cJSON_Delete(in);
    if (!auth_name_ok(who) || !strcmp(who, user)) {
        cJSON_Delete(b);
        http_error(c, 400, "bad_request", "Use up to 40 letters, digits, dots, dashes and underscores for the user name.");
        return 1;
    }
    drop_invites(d->id, who); /* a new link replaces the old one */
    if (rd_conf_get(S.conf, "users", who, NULL)) {
        if (set_member(d->id, who, 1) < 0) {
            cJSON_Delete(b);
            http_error(c, 500, "io_error", "could not add this person");
            return 1;
        }
        cJSON_AddBoolToObject(b, "added", 1);
        LOGI("%s added %s to NAS %s", user, who, d->id);
    } else {
        uint8_t rnd[16];
        char code[33], key[33], secret[33], val[240];
        rd_random(rnd, sizeof rnd);
        rd_hex(rnd, sizeof rnd, code);
        code_key(code, key);
        totp_new_secret(secret);
        snprintf(val, sizeof val, "%s|%s|%llu|%s", who, d->id, (unsigned long long)(rd_now_ms() + INVITE_MS), secret);
        if (hub_conf_set("invites", key, val) < 0) {
            cJSON_Delete(b);
            http_error(c, 500, "io_error", "could not write the configuration file");
            return 1;
        }
        cJSON_AddStringToObject(b, "code", code);
        cJSON_AddNumberToObject(b, "expires_in", (double)(INVITE_MS / 1000));
        LOGI("%s invited %s to NAS %s", user, who, d->id);
    }
    hub_device_changed(d);
    http_json(c, 200, b, NULL);
    return 1;
}

void family_join(conn_t *c, const http_req_t *r)
{
    cJSON *in = cJSON_ParseWithLength((const char *)r->body, r->body_len);
    const char *code = msg_str(in, "code", ""), *pass = msg_str(in, "password", NULL);
    char key[33];
    invite_t v;
    code_key(code, key);
    const char *val = rd_conf_get(S.conf, "invites", key, NULL);
    device_t *d = val && parse(key, val, &v) ? hub_device(v.device) : NULL;
    if (auth_locked(c)) {
        http_error(c, 429, "rate_limited", "Too many tries. Wait a few minutes.");
    } else if (!d) {
        auth_fail(c);
        http_error(c, 404, "not_found", "This invitation was used already or has run out. Ask for a new one.");
    } else if (rd_conf_get(S.conf, "users", v.user, NULL)) {
        http_error(c, 409, "exists", "This user name was taken meanwhile. Ask for a new invitation.");
    } else if (!pass) {
        cJSON *b = cJSON_CreateObject();
        cJSON_AddStringToObject(b, "user", v.user);
        cJSON_AddStringToObject(b, "secret", v.secret);
        http_json(c, 200, b, NULL);
    } else if (strlen(pass) < 10 || strlen(pass) > 200) {
        http_error(c, 400, "bad_request", "The password needs at least 10 characters.");
    } else if (!totp_check(v.user, v.secret, msg_str(in, "totp", ""))) {
        auth_fail(c);
        http_error(c, 401, "unauthorized", "This code is not right. Wait for the next one and try again.");
    } else {
        char *hash = auth_hash_password(pass);
        /* the secret first: a user without one cannot log in */
        if (!hash || hub_conf_set("totp", v.user, v.secret) < 0 || hub_conf_set("users", v.user, hash) < 0 || set_member(d->id, v.user, 1) < 0) {
            http_error(c, 500, "io_error", "The account could not be saved.");
        } else {
            drop_invites(d->id, v.user);
            LOGI("%s joined NAS %s from %s", v.user, d->id, c->ip);
            hub_device_changed(d);
            auth_log_in(c, v.user);
        }
        free(hash);
    }
    cJSON_Delete(in);
}
