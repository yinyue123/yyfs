/* Logins: password, and an authenticator code for those who turned that on (yyfs-hub twostep), session cookies, the per-IP lockout.
 * NAS connections use Basic auth with the secret they got when pairing. */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "crypt_blowfish.h"
#include "msg.h"
#include "hub.h"

#define COOKIE "yyfs_session"

typedef struct asess {
    char id[33], name[64];
    uint64_t created_ms;
    struct asess *next;
} asess_t;

typedef struct fail {
    char ip[INET6_ADDRSTRLEN];
    int count;
    uint64_t until_ms, last_ms;
    struct fail *next;
} fail_t;

static asess_t *sessions;
static fail_t *fails;

static int check_password(const char *hash, const char *password)
{
    /* an unknown name takes as long as a wrong password */
    static const char dummy[] = "$2b$10$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW";
    char out[64];
    int known = hash && !strncmp(hash, "$2", 2);
    const char *h = known ? hash : dummy;
    if (!_crypt_blowfish_rn(password, h, out, sizeof out) || strlen(out) != strlen(h))
        return 0;
    unsigned diff = 0;
    for (size_t i = 0; h[i]; i++)
        diff |= (unsigned)(out[i] ^ h[i]);
    return known && diff == 0;
}

char *auth_hash_password(const char *password)
{
    char rnd[16], setting[32], out[64];
    rd_random(rnd, sizeof rnd);
    /* Cost 10 (~80 ms): the hub is single-threaded, and logins are rare thanks to sessions and the lockout. */
    if (!_crypt_gensalt_blowfish_rn("$2b$", 10, rnd, sizeof rnd, setting, sizeof setting) ||
        !_crypt_blowfish_rn(password, setting, out, sizeof out))
        return NULL;
    return rd_strdup(out);
}

int auth_name_ok(const char *n)
{
    size_t l = strlen(n);
    return l && l <= 40 && n[0] != '.' &&
           strspn(n, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-") == l;
}

/* ---------------- sessions ---------------- */

static uint64_t ttl_ms(void) { return (uint64_t)S.session_days * 86400000ull; }
static int valid(const asess_t *s) { return rd_now_ms() < s->created_ms + ttl_ms() && rd_conf_get(S.conf, "users", s->name, NULL); }

static asess_t *find_session(const char *id)
{
    for (asess_t *s = sessions; s; s = s->next)
        if (!strcmp(s->id, id))
            return valid(s) ? s : NULL;
    return NULL;
}

int auth_session_live(const char *id) { return find_session(id) != NULL; }

static void session_file(char *out, size_t cap) { snprintf(out, cap, "%s/sessions", S.state_dir); }

void auth_save(void)
{
    char path[300], tmp[310];
    session_file(path, sizeof path);
    snprintf(tmp, sizeof tmp, "%s.tmp", path);
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    FILE *f = fd >= 0 ? fdopen(fd, "w") : NULL;
    if (!f) {
        LOGW("cannot save the login sessions to %s", tmp);
        return;
    }
    for (asess_t *s = sessions; s; s = s->next)
        if (valid(s))
            fprintf(f, "%s %llu %s\n", s->id, (unsigned long long)s->created_ms, s->name);
    int bad = fflush(f) || fsync(fd);
    if (fclose(f) || bad || rename(tmp, path) < 0)
        unlink(tmp);
}

void auth_load(void)
{
    char path[300], line[160];
    session_file(path, sizeof path);
    FILE *f = fopen(path, "r");
    while (f && fgets(line, sizeof line, f)) {
        asess_t s = { 0 };
        unsigned long long created;
        if (sscanf(line, "%32s %llu %63s", s.id, &created, s.name) != 3 || strlen(s.id) != 32)
            continue;
        s.created_ms = created;
        s.next = sessions;
        sessions = malloc(sizeof s);
        *sessions = s;
    }
    if (f)
        fclose(f);
}

static const char *new_session(const char *name)
{
    asess_t *s = calloc(1, sizeof *s);
    uint8_t r[16];
    rd_random(r, sizeof r);
    rd_hex(r, sizeof r, s->id);
    snprintf(s->name, sizeof s->name, "%s", name);
    s->created_ms = rd_now_ms();
    s->next = sessions;
    sessions = s;
    auth_save();
    return s->id;
}

static void cookie_header(conn_t *c, const char *id, char *out, size_t cap)
{
    snprintf(out, cap, "Set-Cookie: " COOKIE "=%s; HttpOnly; SameSite=Strict; Path=/; Max-Age=%llu%s\r\n", id ? id : "",
             id ? (unsigned long long)ttl_ms() / 1000 : 0ull, c->tls ? "; Secure" : "");
}

const char *auth_cookie_session(const http_req_t *r, char *name_out, size_t name_cap)
{
    size_t vl, cl = sizeof COOKIE - 1;
    const char *v = req_header(r, "Cookie", &vl);
    if (!v)
        return NULL;
    const char *end = v + vl;
    for (const char *p = v; p < end;) {
        while (p < end && (*p == ' ' || *p == ';'))
            p++;
        const char *e = p;
        while (e < end && *e != ';')
            e++;
        if ((size_t)(e - p) == cl + 33 && !memcmp(p, COOKIE "=", cl + 1)) {
            char id[33];
            memcpy(id, p + cl + 1, 32);
            id[32] = 0;
            asess_t *s = find_session(id);
            if (s) {
                snprintf(name_out, name_cap, "%s", s->name);
                return s->id;
            }
        }
        p = e;
    }
    return NULL;
}

/* ---------------- failures ---------------- */

static fail_t *fail_entry(const char *ip, int create)
{
    for (fail_t *f = fails; f; f = f->next)
        if (!strcmp(f->ip, ip))
            return f;
    if (!create)
        return NULL;
    fail_t *f = calloc(1, sizeof *f);
    snprintf(f->ip, sizeof f->ip, "%s", ip);
    f->next = fails;
    return fails = f;
}

int auth_locked(conn_t *c)
{
    fail_t *f = fail_entry(c->ip, 0);
    return f && f->until_ms > rd_now_ms();
}

int auth_fail(conn_t *c)
{
    fail_t *f = fail_entry(c->ip, 1);
    f->last_ms = rd_now_ms();
    if (++f->count < S.max_failed)
        return 0;
    f->until_ms = f->last_ms + (uint64_t)S.lockout_sec * 1000;
    f->count = 0;
    LOGW("lockout for %s (%d seconds)", c->ip, S.lockout_sec);
    return 1;
}

void auth_sweep(void)
{
    for (asess_t **pp = &sessions; *pp;) {
        asess_t *s = *pp;
        if (valid(s)) {
            pp = &s->next;
        } else {
            *pp = s->next;
            free(s);
        }
    }
    uint64_t now = rd_now_ms();
    for (fail_t **pp = &fails; *pp;) {
        fail_t *f = *pp;
        if (f->until_ms < now && now - f->last_ms > 3600000) {
            *pp = f->next;
            free(f);
        } else {
            pp = &f->next;
        }
    }
}

/* ---------------- logging in ---------------- */

int auth_basic_device(const http_req_t *r, conn_t *c, char *name_out, size_t name_cap)
{
    size_t vl, dl = 0;
    const char *v = req_header(r, "Authorization", &vl);
    if (!v || vl < 6 || strncasecmp(v, "Basic ", 6))
        return -1;
    if (auth_locked(c))
        return -2;
    uint8_t dec[256];
    char *colon = NULL;
    if (rd_b64_decode(v + 6, vl - 6, dec, sizeof dec - 1, &dl) == 0) {
        dec[dl] = 0;
        colon = strchr((char *)dec, ':');
    }
    if (colon) {
        *colon = 0;
        if (check_password(rd_conf_get(S.conf, "devices", (char *)dec, NULL), colon + 1)) {
            snprintf(name_out, name_cap, "%s", (char *)dec);
            return 1;
        }
    }
    LOGW("failed NAS login from %s", c->ip);
    auth_fail(c);
    return 0;
}

void auth_log_in(conn_t *c, const char *name)
{
    char cookie[256];
    fail_t *f = fail_entry(c->ip, 0);
    if (f)
        f->count = 0;
    cookie_header(c, new_session(name), cookie, sizeof cookie);
    cJSON *b = cJSON_CreateObject();
    cJSON_AddStringToObject(b, "user", name);
    http_json(c, 200, b, cookie);
    LOGI("%s logged in from %s", name, c->ip);
}

/* POST /login {"user", "password", "code"}. The code only with two-step login; without it the answer is "code_needed". */
void auth_login_request(conn_t *c, const http_req_t *r)
{
    cJSON *j = cJSON_ParseWithLength((const char *)r->body, r->body_len);
    const char *name = msg_str(j, "user", ""), *pass = msg_str(j, "password", ""), *code = msg_str(j, "code", "");
    if (auth_locked(c)) {
        char m[100];
        fail_t *f = fail_entry(c->ip, 0);
        snprintf(m, sizeof m, "Too many wrong logins. Try again in %d seconds.", (int)((f->until_ms - rd_now_ms()) / 1000) + 1);
        http_error(c, 429, "rate_limited", m);
    } else if (!auth_name_ok(name) || !*pass || strlen(pass) > 200) {
        http_error(c, 400, "bad_request", "user and password required");
    } else {
        int ok = check_password(rd_conf_get(S.conf, "users", name, NULL), pass);
        const char *secret = rd_conf_get(S.conf, "totp", name, "");
        int ask = ok && *secret && !*code;
        ok = ok && (!*secret || totp_check(name, secret, code));
        if (ask) {
            http_error(c, 401, "code_needed", "Enter the code from your authenticator app.");
        } else if (!ok) {
            LOGW("failed login from %s", c->ip);
            auth_fail(c);
            /* one answer for all, so a guesser does not learn which was right */
            http_error(c, 401, "unauthorized", *code ? "wrong user name, password or code" : "wrong user name or password");
        } else {
            auth_log_in(c, name);
        }
    }
    cJSON_Delete(j);
}

void auth_logout(conn_t *c, const char *id)
{
    char cookie[256], gone[33];
    snprintf(gone, sizeof gone, "%s", id);
    for (asess_t **pp = &sessions; *pp; pp = &(*pp)->next)
        if (!strcmp((*pp)->id, gone)) {
            asess_t *s = *pp;
            *pp = s->next;
            free(s);
            break;
        }
    auth_save();
    cookie_header(c, NULL, cookie, sizeof cookie);
    http_json(c, 200, cJSON_CreateObject(), cookie);
    hub_drop_login(gone);
}
