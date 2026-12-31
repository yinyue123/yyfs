/* yyfs-hub entry point. See usage(). */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>

#include "hub.h"

hub_t S;

static void set_str(char **dst, const char *v)
{
    free(*dst);
    *dst = rd_strdup(v);
}

static void count_key(const char *k, const char *v, void *ud) { ++*(int *)ud; }

/* The hub's own TURN addresses, from [server] host and the ports it listens on. */
static void default_turn_urls(const rd_conf_t *c)
{
    char host[128], port[16] = "3478", urls[600] = "", tp[16];
    const char *listen = rd_conf_get(c, "turn", "listen", "");
    if (*listen && *S.host) {
        rd_split_hostport(listen, host, sizeof host, port, sizeof port, "3478");
        int n = snprintf(urls, sizeof urls, "turn:%s:%s?transport=udp,turn:%s:%s?transport=tcp", S.host, port, S.host, port);
        if (*S.tls_listen && rd_split_hostport(S.tls_listen, host, sizeof host, tp, sizeof tp, "443") == 0)
            snprintf(urls + n, sizeof urls - (size_t)n, ",turns:%s:%s?transport=tcp", S.host, tp);
    }
    set_str(&S.turn_urls, rd_conf_get(c, "turn", "urls", urls));
}

static int load_config(void)
{
    int line = 0;
    rd_conf_t *c = rd_conf_load(S.conf_path, &line);
    if (!c) {
        if (line > 0)
            LOGE("%s: syntax error on line %d", S.conf_path, line);
        else
            LOGE("%s: cannot read the file", S.conf_path);
        return -1;
    }
    rd_conf_free(S.conf);
    S.conf = c;
    rd_log_level = rd_log_parse_level(rd_conf_get(c, "log", "level", NULL), rd_log_level);
    snprintf(S.state_dir, sizeof S.state_dir, "%s", rd_conf_get(c, "server", "state_dir", "/var/lib/yyfs-hub"));
    set_str(&S.host, rd_conf_get(c, "server", "host", ""));
    S.session_days = RD_MAX(1, (int)rd_conf_int(c, "auth", "session_days", 30));
    S.max_failed = RD_MAX(1, (int)rd_conf_int(c, "auth", "max_failed_logins", 10));
    S.lockout_sec = (int)rd_conf_int(c, "auth", "lockout_seconds", 60);
    S.ping_s = RD_MAX(1, (int)rd_conf_int(c, "keepalive", "ping_seconds", 20));
    S.timeout_s = (int)rd_conf_int(c, "keepalive", "timeout_seconds", 60);
    set_str(&S.web_root, rd_conf_get(c, "http", "web_root", "/usr/share/yyfs-hub/web"));
    set_str(&S.origins, rd_conf_get(c, "http", "allowed_origins", ""));
    int acme = *rd_conf_get(c, "acme", "domains", "") != 0;
    set_str(&S.tls_listen, rd_conf_get(c, "tls", "listen", acme ? "0.0.0.0:443" : ""));
    set_str(&S.tls_cert, rd_conf_get(c, "tls", "cert", ""));
    set_str(&S.tls_key, rd_conf_get(c, "tls", "key", ""));
    S.tls_redirect = strcmp(rd_conf_get(c, "tls", "plain_http", "redirect"), "allow") != 0;
    if (*S.tls_listen && !acme && (!*S.tls_cert || !*S.tls_key)) {
        LOGE("[tls] listen is set: also set [acme] domains, or [tls] cert and key");
        return -1;
    }
    S.turn_ttl_min = RD_MAX(5, (int)rd_conf_int(c, "turn", "credential_ttl_minutes", 60));
    const char *secret = rd_conf_get(c, "turn", "shared_secret", "");
    if (*secret) {
        set_str(&S.turn_secret, secret);
    } else if (!S.turn_secret) { /* only this process checks it, so a new one each start is fine */
        uint8_t r[24];
        char hex[49];
        rd_random(r, sizeof r);
        rd_hex(r, sizeof r, hex);
        set_str(&S.turn_secret, hex);
    }
    default_turn_urls(c);
    return 0;
}

int hub_conf_set(const char *sec, const char *key, const char *val)
{
    if (rd_conf_write(S.conf_path, sec, key, val) < 0) {
        LOGE("cannot write %s", S.conf_path);
        return -1;
    }
    return load_config();
}

static void on_ping(struct ev_loop *loop, ev_timer *w, int revents) { hub_tick_ping(); }
static void on_sweep(struct ev_loop *loop, ev_timer *w, int revents) { auth_sweep(); }
static void on_term(struct ev_loop *loop, ev_signal *w, int revents) { ev_break(loop, EVBREAK_ALL); }

static void on_hup(struct ev_loop *loop, ev_signal *w, int revents)
{
    if (load_config() < 0)
        return;
    if (*rd_conf_get(S.conf, "acme", "domains", ""))
        acme_reload();
    else if (*S.tls_cert)
        tls_load(S.tls_cert, S.tls_key);
    cloudflare_config();
    auth_sweep(); /* people taken out of [users] are logged out */
    LOGI("reloaded %s (listen addresses need a restart)", S.conf_path);
}

static int read_password(char *buf, size_t cap)
{
    struct termios t, old;
    int tty = isatty(0) && tcgetattr(0, &old) == 0;
    if (tty) {
        fprintf(stderr, "Password (at least 6 characters): ");
        t = old;
        t.c_lflag &= (tcflag_t)~ECHO;
        tcsetattr(0, TCSANOW, &t);
    }
    char *r = fgets(buf, (int)cap, stdin);
    if (tty) {
        tcsetattr(0, TCSANOW, &old);
        fprintf(stderr, "\n");
    }
    if (!r)
        return -1;
    buf[strcspn(buf, "\r\n")] = 0;
    return 0;
}

#define RELOAD "If the hub is running, reload it: sudo systemctl reload yyfs-hub\n"

/* Accounts are only made here, by someone with a shell on the hub. */
static int add_user(const char *name)
{
    char pw[256];
    if (!auth_name_ok(name)) {
        fprintf(stderr, "a user name has up to 40 letters, digits, dots, dashes and underscores\n");
        return 2;
    }
    if (read_password(pw, sizeof pw) < 0 || strlen(pw) < 6) {
        fprintf(stderr, "the password needs at least 6 characters\n");
        return 2;
    }
    char *hash = auth_hash_password(pw);
    memset(pw, 0, sizeof pw);
    if (!hash || rd_conf_write(S.conf_path, "users", name, hash) < 0) {
        fprintf(stderr, "cannot write %s\n", S.conf_path);
        free(hash);
        return 1;
    }
    free(hash);
    printf("Saved %s. " RELOAD, name);
    return 0;
}

/* Off unless someone turns it on. */
static int two_step(const char *name, const char *what)
{
    char secret[33];
    int on = !strcmp(what, "on");
    if (!on && strcmp(what, "off")) {
        fprintf(stderr, "say on or off\n");
        return 2;
    }
    if (!rd_conf_get(S.conf, "users", name, NULL)) {
        fprintf(stderr, "there is no user %s\n", name);
        return 1;
    }
    totp_new_secret(secret);
    if (rd_conf_write(S.conf_path, "totp", name, on ? secret : NULL) < 0) {
        fprintf(stderr, "cannot write %s\n", S.conf_path);
        return 1;
    }
    if (on)
        printf("Enter this key in your authenticator app (it is not shown again):\n\n  %s\n\n"
               "or open it as a link:\n\n  otpauth://totp/yyfs:%s?secret=%s&issuer=yyfs\n\n", secret, name, secret);
    printf("%s now logs in with the password%s. " RELOAD, name, on ? " and a code" : " only");
    return 0;
}

static void usage(void)
{
    fprintf(stderr, "usage: yyfs-hub [-c hub.ini] [-v]             run the hub\n"
                    "       yyfs-hub [-c hub.ini] -t              check the configuration\n"
                    "       yyfs-hub [-c hub.ini] adduser NAME    add a user, or give one a new password\n"
                    "       yyfs-hub [-c hub.ini] twostep NAME on|off   also ask for a code from an authenticator app (default: off)\n");
}

int main(int argc, char **argv)
{
    int opt, test_only = 0;
    S.conf_path = "/etc/yyfs/hub.ini";
    rd_log_init("hub", RD_LOG_INFO);
    signal(SIGPIPE, SIG_IGN);
    while ((opt = getopt(argc, argv, "c:tvh")) != -1) {
        switch (opt) {
        case 'c': S.conf_path = optarg; break;
        case 't': test_only = 1; break;
        case 'v': rd_log_level++; break;
        default: usage(); return opt == 'h' ? 0 : 2;
        }
    }
    if (load_config() < 0)
        return 1;
    if (optind + 1 < argc && !strcmp(argv[optind], "adduser"))
        return add_user(argv[optind + 1]);
    if (optind + 2 < argc && !strcmp(argv[optind], "twostep"))
        return two_step(argv[optind + 1], argv[optind + 2]);
    if (optind < argc) {
        usage();
        return 2;
    }
    int acme = *rd_conf_get(S.conf, "acme", "domains", "") != 0, users = 0;
    if (test_only) {
        if (*S.tls_cert && !acme && tls_load(S.tls_cert, S.tls_key) < 0)
            return 1;
        printf("%s: configuration OK\n", S.conf_path);
        return 0;
    }
    if (rd_mkdirs(S.state_dir, 0700) < 0) {
        LOGE("cannot create %s", S.state_dir);
        return 1;
    }
    rd_conf_each(S.conf, "users", count_key, &users);
    if (!users)
        LOGW("no users yet: run yyfs-hub adduser NAME");
    if (!*S.tls_listen)
        LOGW("no [tls] or [acme]: passwords travel unencrypted; use this only for testing");
    S.loop = EV_DEFAULT;
    hub_init_devices();
    auth_load();
    if (hub_listen(rd_conf_get(S.conf, "http", "listen", "0.0.0.0:80"), 0, 0) < 0)
        return 1;
    if (*S.tls_listen && (hub_listen(S.tls_listen, 1, 0) < 0 || (acme ? acme_start() : tls_load(S.tls_cert, S.tls_key)) < 0))
        return 1;
    if (turn_start() < 0)
        return 1;
    cloudflare_config();
    ev_timer_init(&S.ping_timer, on_ping, S.ping_s, S.ping_s);
    ev_timer_start(S.loop, &S.ping_timer);
    ev_timer_init(&S.sweep_timer, on_sweep, 600., 600.);
    ev_timer_start(S.loop, &S.sweep_timer);
    ev_signal_init(&S.sig_hup, on_hup, SIGHUP);
    ev_signal_start(S.loop, &S.sig_hup);
    ev_signal_init(&S.sig_term, on_term, SIGTERM);
    ev_signal_start(S.loop, &S.sig_term);
    ev_signal_init(&S.sig_int, on_term, SIGINT);
    ev_signal_start(S.loop, &S.sig_int);
    LOGI("yyfs-hub %s: %d NAS, web client from %s", RD_VERSION, S.ndevices, S.web_root);
    ev_run(S.loop, 0);
    auth_save();
    LOGI("stopped");
    return 0;
}
