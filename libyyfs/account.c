#include "account.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>

#include "conf.h"
#include "httpc.h"
#include "msg.h"
#include "plat.h"
#include "rd.h"

int account_fail(account_t *a, const char *m)
{
    snprintf(a->why, sizeof a->why, "%s", m);
    if (a->prog)
        fprintf(stderr, "%s: %s\n", a->prog, m);
    return 1;
}

static int no_file(account_t *a) /* says which file and why, so that it can be put right */
{
    char m[300];
    snprintf(m, sizeof m, "Cannot write %.200s: %s", a->conf, strerror(errno));
    return account_fail(a, m);
}

int account_load(account_t *a)
{
    int line = 0;
    if (!a->conf[0])
        snprintf(a->conf, sizeof a->conf, "%s/.config/yyfs/client.ini", rd_home_dir());
    rd_conf_t *c = rd_conf_load(a->conf, &line);
    if (!c)
        return -1;
    snprintf(a->hub, sizeof a->hub, "%s", rd_conf_get(c, "hub", "url", ""));
    snprintf(a->cookie, sizeof a->cookie, "%s", rd_conf_get(c, "hub", "session", ""));
    snprintf(a->ca, sizeof a->ca, "%s", rd_conf_get(c, "hub", "ca_file", ""));
    rd_conf_free(c);
    return a->hub[0] && a->cookie[0] ? 0 : -1;
}

cJSON *account_api(account_t *a, const char *method, const char *path, cJSON *body, char *cookie_out, size_t cap)
{
    char url[500], err[300] = "";
    snprintf(url, sizeof url, "%s%s", a->hub, path);
    httpc_t *h = httpc_new(a->ca, "yyfs/" RD_VERSION);
    httpc_set_cookie(h, a->cookie);
    char *b = body ? cJSON_PrintUnformatted(body) : NULL;
    cJSON_Delete(body);
    httpc_resp_t r;
    cJSON *out = NULL;
    if (httpc_request(h, method, url, b ? "application/json" : NULL, b, &r, err, sizeof err) < 0) {
        account_fail(a, err);
    } else {
        out = cJSON_Parse(r.body);
        if (r.status != 200) {
            a->need_code = !strcmp(msg_str(out, "error", ""), "code_needed");
            if (a->need_code)
                snprintf(a->why, sizeof a->why, "%s", msg_str(out, "msg", "")); /* a question, not a failure */
            else
                account_fail(a, msg_str(out, "msg", "unexpected answer from the hub"));
            cJSON_Delete(out);
            out = NULL;
        } else if (cookie_out) {
            snprintf(cookie_out, cap, "%s", r.cookie);
        }
        httpc_resp_free(&r);
    }
    free(b);
    httpc_free(h);
    return out;
}

void account_ask(const char *prompt, char *out, size_t cap, int hidden)
{
    struct termios t, old;
    int tty = isatty(0) && tcgetattr(0, &old) == 0;
    if (tty) {
        fprintf(stderr, "%s: ", prompt);
        t = old;
        if (hidden)
            t.c_lflag &= (tcflag_t)~ECHO;
        tcsetattr(0, TCSANOW, &t);
    }
    if (!fgets(out, (int)cap, stdin))
        out[0] = 0;
    if (tty) {
        tcsetattr(0, TCSANOW, &old);
        if (hidden)
            fprintf(stderr, "\n");
    }
    out[strcspn(out, "\r\n")] = 0;
}

int account_enter(account_t *a, const char *hub, const char *user, const char *pass, const char *code, const char *ca)
{
    char cookie[256];
    snprintf(a->hub, sizeof a->hub, "%s%s", strstr(hub, "://") ? "" : "https://", hub);
    while (strlen(a->hub) > 8 && a->hub[strlen(a->hub) - 1] == '/')
        a->hub[strlen(a->hub) - 1] = 0;
    snprintf(a->ca, sizeof a->ca, "%s", ca ? ca : "");
    a->cookie[0] = 0;
    a->need_code = 0;
    cJSON *b = cJSON_CreateObject();
    cJSON_AddStringToObject(b, "user", user);
    cJSON_AddStringToObject(b, "password", pass);
    cJSON_AddStringToObject(b, "code", code);
    cJSON *r = account_api(a, "POST", "/api/v1/login", b, cookie, sizeof cookie);
    if (!r)
        return -1;
    cJSON_Delete(r);
    if (access(a->conf, F_OK) < 0) {
        char dir[400];
        snprintf(dir, sizeof dir, "%s", a->conf);
        char *sl = strrchr(dir, '/');
        if (sl && sl != dir) {
            *sl = 0;
            rd_mkdirs(dir, 0700);
        }
        FILE *f = fopen(a->conf, "w");
        if (!f || fchmod(fileno(f), 0600) < 0 || fclose(f))
            return -no_file(a);
    }
    if (rd_conf_write(a->conf, "hub", "url", a->hub) < 0 || rd_conf_write(a->conf, "hub", "session", cookie) < 0 ||
        rd_conf_write(a->conf, "hub", "user", user) < 0 ||
        rd_conf_write(a->conf, "hub", "ca_file", *a->ca ? a->ca : NULL) < 0)
        return -no_file(a);
    snprintf(a->cookie, sizeof a->cookie, "%s", cookie);
    return 0;
}

int account_login(account_t *a, const char *hub, const char *user, const char *ca)
{
    char pass[256], code[32] = "";
    account_ask("Password", pass, sizeof pass, 1);
    int r = account_enter(a, hub, user, pass, code, ca);
    if (r < 0 && a->need_code) {
        account_ask("Code from your authenticator app", code, sizeof code, 0);
        r = account_enter(a, hub, user, pass, code, ca);
        if (r < 0 && a->need_code)
            fprintf(stderr, "%s: %s\n", a->prog, a->why);
    }
    if (r < 0)
        return 1;
    printf("Logged in to %s as %s.\n", a->hub, user);
    return 0;
}
