/* yyfs-cli: log in, list and add NAS, and test the connection to one. It is also the
 * first user of the client side of rtc/, which the native apps will share. */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>

#include "conf.h"
#include "httpc.h"
#include "msg.h"
#include "peer.h"
#include "plat.h"
#include "rd.h"
#include "wsc.h"

#define MAX_TURN 12

static struct {
    char conf_path[400], hub[300], cookie[256], ca[256];
    struct ev_loop *loop;
    char nas[64], sid[64], known[100], path[32];
    peer_t *peer;
    cJSON *ice, *turn;
    const char *then;
    int relay_only, ret, asked, switched, rtt_done, done;
    double bytes, got, t0, ping_at;
    ev_timer timer;
} C;

static int fail(const char *m)
{
    fprintf(stderr, "yyfs-cli: %s\n", m);
    return 1;
}

/* ---------------- hub API ---------------- */

static cJSON *api(const char *method, const char *path, cJSON *body, char *cookie_out, size_t cap)
{
    char url[500], err[300] = "";
    snprintf(url, sizeof url, "%s%s", C.hub, path);
    httpc_t *h = httpc_new(C.ca, "yyfs-cli/" RD_VERSION);
    httpc_set_cookie(h, C.cookie);
    char *b = body ? cJSON_PrintUnformatted(body) : NULL;
    cJSON_Delete(body);
    httpc_resp_t r;
    cJSON *out = NULL;
    if (httpc_request(h, method, url, b ? "application/json" : NULL, b, &r, err, sizeof err) < 0) {
        fail(err);
    } else {
        out = cJSON_Parse(r.body);
        if (r.status != 200) {
            fail(msg_str(out, "msg", "unexpected answer from the hub"));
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

static void ask(const char *prompt, char *out, size_t cap, int hidden)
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

static int login(const char *hub, const char *user, const char *ca)
{
    char pass[256], code[32], cookie[256];
    snprintf(C.hub, sizeof C.hub, "%s%s", strstr(hub, "://") ? "" : "https://", hub);
    while (strlen(C.hub) > 8 && C.hub[strlen(C.hub) - 1] == '/')
        C.hub[strlen(C.hub) - 1] = 0;
    snprintf(C.ca, sizeof C.ca, "%s", ca ? ca : "");
    C.cookie[0] = 0;
    ask("Password", pass, sizeof pass, 1);
    ask("Code from your authenticator app", code, sizeof code, 0);
    cJSON *b = cJSON_CreateObject();
    cJSON_AddStringToObject(b, "user", user);
    cJSON_AddStringToObject(b, "password", pass);
    cJSON_AddStringToObject(b, "code", code);
    cJSON *r = api("POST", "/api/v1/login", b, cookie, sizeof cookie);
    if (!r)
        return 1;
    cJSON_Delete(r);
    if (access(C.conf_path, F_OK) < 0) {
        char dir[400];
        snprintf(dir, sizeof dir, "%s", C.conf_path);
        char *sl = strrchr(dir, '/');
        if (sl && sl != dir) {
            *sl = 0;
            rd_mkdirs(dir, 0700);
        }
        FILE *f = fopen(C.conf_path, "w");
        if (!f || fchmod(fileno(f), 0600) < 0 || fclose(f))
            return fail("cannot create the settings file");
    }
    if (rd_conf_write(C.conf_path, "hub", "url", C.hub) < 0 || rd_conf_write(C.conf_path, "hub", "session", cookie) < 0 ||
        rd_conf_write(C.conf_path, "hub", "ca_file", *C.ca ? C.ca : NULL) < 0)
        return fail("cannot write the settings file");
    printf("Logged in to %s as %s.\n", C.hub, user);
    return 0;
}

/* ---------------- connection test ---------------- */

static void finish(int ret, const char *why)
{
    if (C.done)
        return;
    if (why)
        fail(why);
    C.ret = ret;
    C.done = 1;
    if (C.sid[0])
        wsc_send(msg_new("session.end", 0, C.sid));
    ev_break(C.loop, EVBREAK_ALL);
}

static void ctrl(const char *type, long id, double bytes)
{
    cJSON *m = msg_new(type, id, NULL);
    if (bytes > 0)
        cJSON_AddNumberToObject(msg_d(m), "bytes", bytes);
    char *s = msg_print(m);
    cJSON_Delete(m);
    peer_send(C.peer, "ctrl", 0, s, strlen(s));
    free(s);
}

static void on_signal(void *ud, cJSON *d)
{
    cJSON *m = msg_new("signal", 0, C.sid);
    cJSON_ReplaceItemInObjectCaseSensitive(m, "d", d);
    wsc_send(m);
}

static void on_state(void *ud, int st, const char *reason)
{
    if (st == PEER_CLOSED)
        finish(1, reason);
    else if (st == PEER_INTERRUPTED)
        printf("interrupted\n");
}

static void on_path(void *ud)
{
    ice_info_t i;
    peer_info(C.peer, &i);
    snprintf(C.path, sizeof C.path, "%s", i.path);
    printf("path %s %s %s\n", i.path, i.remote_type, i.relay_url[0] ? i.relay_url : "-");
    fflush(stdout);
}

static void on_open(void *ud, const char *label)
{
    if (!strcmp(label, "ctrl")) {
        /* first contact: remember this NAS's key; peer_expect refuses another one from now on */
        if (!C.known[0])
            rd_conf_write(C.conf_path, "known_nas", C.nas, peer_remote_fingerprint(C.peer));
        printf("connected\n");
        peer_open(C.peer, "bulk");
    } else if (!strcmp(label, "bulk")) {
        C.ping_at = ev_time();
        ctrl("ping", 1, 0);
    }
}

static void want_turn(cJSON *d)
{
    if (C.turn)
        cJSON_AddItemToObject(d, "turn", cJSON_Duplicate(C.turn, 1));
    cJSON_AddBoolToObject(d, "relay_only", C.relay_only);
}

static void on_message(void *ud, const char *label, int binary, const uint8_t *d, size_t n)
{
    if (!strcmp(label, "bulk")) {
        if (!C.got)
            C.t0 = ev_time();
        C.got += (double)n;
        if (C.then && !C.switched && C.got > C.bytes / 4) { /* another TURN server, in the middle of a transfer */
            C.switched = 1;
            cJSON_Delete(C.turn);
            C.turn = cJSON_CreateArray();
            cJSON_AddItemToArray(C.turn, cJSON_CreateString(C.then));
            cJSON *m = msg_new("session.turn", 0, C.sid);
            C.relay_only = 1;
            want_turn(msg_d(m));
            wsc_send(m);
        }
        if (C.got >= C.bytes) {
            double t = ev_time() - C.t0;
            printf("speed %.1f Mbit/s, %.0f bytes over %s\n", C.got * 8 / 1e6 / (t > 0.001 ? t : 0.001), C.got, C.path);
            finish(C.got == C.bytes ? 0 : 1, C.got == C.bytes ? NULL : "received more than was asked for");
        }
        return;
    }
    cJSON *m = cJSON_ParseWithLength((const char *)d, n);
    if (!strcmp(msg_type(m), "ack") && msg_id(m) == 1 && !C.rtt_done) {
        C.rtt_done = 1;
        printf("rtt %.1f ms\n", (ev_time() - C.ping_at) * 1000);
        ctrl("speed", 2, C.bytes);
    } else if (!strcmp(msg_type(m), "error")) {
        finish(1, msg_str(msg_d(m), "msg", "the NAS refused"));
    }
    cJSON_Delete(m);
}

static void hub_open(void *ud)
{
    if (C.sid[0])
        wsc_send(msg_new("session.resume", 0, C.sid));
}

static void hub_message(void *ud, cJSON *m)
{
    if (C.done)
        return;
    const char *t = msg_type(m);
    cJSON *d = msg_d(m), *e;
    if (!strcmp(t, "devices") && !C.asked) {
        cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(d, "devices"))
            if (!strcmp(msg_str(e, "id", ""), C.nas)) {
                C.asked = 1;
                cJSON *q = msg_new("session.request", 1, NULL);
                cJSON_AddStringToObject(msg_d(q), "device", C.nas);
                want_turn(msg_d(q));
                wsc_send(q);
            }
        if (!C.asked)
            finish(1, "you have no NAS with that name");
    } else if (!strcmp(t, "ack")) {
        snprintf(C.sid, sizeof C.sid, "%s", msg_str(d, "sid", ""));
    } else if (!strcmp(t, "error")) {
        finish(1, msg_str(d, "msg", "the hub refused"));
    } else if (!strcmp(t, "session.ice")) {
        cJSON *ice = cJSON_GetObjectItemCaseSensitive(d, "ice_servers");
        int relay = msg_bool(d, "relay_only", 0);
        if (C.peer) {
            peer_set_servers(C.peer, ice, relay, 1);
            return;
        }
        C.peer = peer_new(C.loop, 0, ice, relay, C.ca, (peer_cb_t){ on_signal, on_state, on_path, on_open, on_message, NULL }, NULL);
        if (C.known[0])
            peer_expect(C.peer, C.known);
    } else if (!strcmp(t, "signal") && C.peer) {
        peer_signal(C.peer, d);
    } else if (!strcmp(t, "session.unknown")) {
        if (!C.peer || peer_state(C.peer) != PEER_CONNECTED)
            finish(1, "the hub no longer knows this session");
    } else if (!strcmp(t, "session.end")) {
        C.sid[0] = 0;
        finish(1, msg_str(d, "reason", "ended"));
    }
}

static void hub_state(void *ud, int online, const char *problem)
{
    static int tries; /* a name can have several addresses, and each try takes the next one */
    if (problem && !C.peer && (++tries >= 3 || !strcmp(problem, "log in again")))
        finish(1, problem);
}

static void on_timeout(struct ev_loop *l, ev_timer *w, int revents) { finish(1, "timed out"); }

static int test(void)
{
    wsc_conf_t w = { 0 };
    if (peer_global_init(NULL) < 0)
        return fail("cannot create a key");
    C.loop = EV_DEFAULT;
    snprintf(w.url, sizeof w.url, "ws%s/ws/client", C.hub + 4); /* http -> ws, https -> wss */
    snprintf(w.cookie, sizeof w.cookie, "%s", C.cookie);
    snprintf(w.ca_file, sizeof w.ca_file, "%s", C.ca);
    snprintf(w.user_agent, sizeof w.user_agent, "yyfs-cli/" RD_VERSION);
    wsc_init(C.loop, (wsc_cb_t){ .on_open = hub_open, .on_message = hub_message, .on_state = hub_state }, NULL);
    wsc_configure(&w);
    ev_timer_init(&C.timer, on_timeout, 120., 0.);
    ev_timer_start(C.loop, &C.timer);
    ev_run(C.loop, 0);
    peer_free(C.peer);
    ev_run(C.loop, EVRUN_NOWAIT);
    wsc_stop();
    cJSON_Delete(C.turn);
    return C.ret;
}

static int usage(void)
{
    fprintf(stderr,
            "usage: yyfs-cli [-c client.ini] [-v] COMMAND\n"
            "  login HUB USER [CA_FILE]   log in; asks for the password and the authenticator code\n"
            "  code [NAME]                make a pairing code for a new NAS\n"
            "  turn                       list your own TURN servers\n"
            "  turn add URL USER          add one; asks for its password\n"
            "  test NAS [options]         connect, then measure delay and speed\n"
            "       --turn URL            use only this TURN server (repeat for more)\n"
            "       --relay               never connect directly\n"
            "       --then URL            change to this TURN server in the middle of the transfer\n"
            "       --bytes N             how much to transfer (default 20000000)\n");
    return 2;
}

int main(int argc, char **argv)
{
    int i = 1, line = 0;
    signal(SIGPIPE, SIG_IGN);
    setvbuf(stdout, NULL, _IOLBF, 0);
    rd_log_init("cli", RD_LOG_WARN);
    snprintf(C.conf_path, sizeof C.conf_path, "%s/.config/yyfs/client.ini", rd_home_dir());
    for (; i < argc && argv[i][0] == '-'; i++) {
        if (!strcmp(argv[i], "-c") && i + 1 < argc)
            snprintf(C.conf_path, sizeof C.conf_path, "%s", argv[++i]);
        else if (!strcmp(argv[i], "-v"))
            rd_log_level++;
        else
            return usage();
    }
    int left = argc - i;
    char **a = argv + i;
    if (left < 1)
        return usage();
    if (!strcmp(a[0], "login") && left >= 3)
        return login(a[1], a[2], left > 3 ? a[3] : NULL);
    rd_conf_t *c = rd_conf_load(C.conf_path, &line);
    if (!c)
        return fail("log in first: yyfs-cli login HUB USER");
    snprintf(C.hub, sizeof C.hub, "%s", rd_conf_get(c, "hub", "url", ""));
    snprintf(C.cookie, sizeof C.cookie, "%s", rd_conf_get(c, "hub", "session", ""));
    snprintf(C.ca, sizeof C.ca, "%s", rd_conf_get(c, "hub", "ca_file", ""));
    snprintf(C.nas, sizeof C.nas, "%s", left > 1 ? a[1] : "");
    snprintf(C.known, sizeof C.known, "%s", rd_conf_get(c, "known_nas", C.nas, ""));
    rd_conf_free(c);
    if (!strcmp(a[0], "code")) {
        cJSON *b = cJSON_CreateObject();
        cJSON_AddStringToObject(b, "name", left > 1 ? a[1] : "");
        cJSON *r = api("POST", "/api/v1/enroll/codes", b, NULL, 0);
        if (r)
            printf("On the NAS, within 10 minutes, run:\n  yyfsd pair %s %s\n", C.hub, msg_str(r, "code", ""));
        int ok = r != NULL;
        cJSON_Delete(r);
        return !ok;
    }
    if (!strcmp(a[0], "turn")) {
        cJSON *r = api("GET", "/api/v1/turn", NULL, NULL, 0), *e;
        if (r && left == 4 && !strcmp(a[1], "add")) {
            char pass[256];
            ask("TURN password", pass, sizeof pass, 1);
            e = cJSON_CreateObject();
            cJSON_AddStringToObject(e, "url", a[2]);
            cJSON_AddStringToObject(e, "username", a[3]);
            cJSON_AddStringToObject(e, "credential", pass);
            cJSON_AddItemToArray(cJSON_GetObjectItemCaseSensitive(r, "servers"), e);
            r = api("PUT", "/api/v1/turn", r, NULL, 0);
        }
        cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(r, "servers"))
            printf("%s  %s\n", msg_str(e, "url", ""), msg_str(e, "username", ""));
        int ok = r != NULL;
        cJSON_Delete(r);
        return !ok;
    }
    if (strcmp(a[0], "test") || left < 2)
        return usage();
    C.bytes = 20e6;
    for (int k = 2; k < left; k++) {
        if (!strcmp(a[k], "--relay")) {
            C.relay_only = 1;
        } else if (!strcmp(a[k], "--turn") && k + 1 < left) {
            if (!C.turn)
                C.turn = cJSON_CreateArray();
            cJSON_AddItemToArray(C.turn, cJSON_CreateString(a[++k]));
        } else if (!strcmp(a[k], "--then") && k + 1 < left) {
            C.then = a[++k];
        } else if (!strcmp(a[k], "--bytes") && k + 1 < left) {
            C.bytes = atof(a[++k]);
        } else {
            return usage();
        }
    }
    return test();
}
