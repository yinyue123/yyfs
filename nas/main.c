/* yyfsd entry point. See usage(). */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "enroll.h"
#include "jobs.h"
#include "msg.h"
#include "nas.h"
#include "peer.h"
#include "plat.h"
#include "rd.h"
#include "session.h"
#include "wsc.h"

nas_t N;

static void on_open(void *ud)
{
    cJSON *m = msg_new("hello", 0, NULL), *d = msg_d(m);
    cJSON_AddNumberToObject(d, "proto", RD_PROTO);
    cJSON_AddStringToObject(d, "version", RD_VERSION);
    cJSON_AddStringToObject(d, "arch", rd_machine());
    cJSON_AddStringToObject(d, "fingerprint", peer_fingerprint());
    wsc_send(m);
    session_resume_all();
}

static void on_message(void *ud, cJSON *m) { session_hub_message(m); }
static void on_lost(void *ud) { LOGW("hub connection lost"); }
static void on_state(void *ud, int online, const char *problem)
{
    if (problem)
        LOGW("hub: %s", problem);
}

static void on_term(struct ev_loop *loop, ev_signal *w, int revents)
{
    static int ending;
    if (ending++) {
        ev_break(loop, EVBREAK_ALL);
        return;
    }
    term_end_all();
    session_end_all();
    bt_end();
}

static void usage(void)
{
    fprintf(stderr, "usage: yyfsd [-c nas.ini] [-v]                    run the NAS daemon\n"
                    "       yyfsd [-c nas.ini] pair HUB_ADDRESS CODE   add this NAS to a hub\n"
                    "       yyfsd [-c nas.ini] fingerprint            show this NAS's key, to compare with a client\n");
}

static int pair(const char *conf, const char *hub, const char *code)
{
    rd_enroll_t e;
    char err[300], name[128];
    rd_hostname(name, sizeof name);
    if (access(conf, F_OK) < 0) { /* the secret goes in here: nobody else may read it */
        FILE *f = fopen(conf, "w");
        if (!f || fchmod(fileno(f), 0600) < 0 || fclose(f)) {
            fprintf(stderr, "cannot create %s: %s\n", conf, strerror(errno));
            return 1;
        }
    }
    if (rd_enroll(hub, code, name, "linux", N.ca_file, "yyfsd/" RD_VERSION, &e, err, sizeof err) < 0) {
        fprintf(stderr, "pairing failed: %s\n", err);
        return 1;
    }
    if (rd_conf_write(conf, "hub", "url", e.ws_url) < 0 || rd_conf_write(conf, "hub", "device_id", e.device_id) < 0 ||
        rd_conf_write(conf, "hub", "device_secret", e.device_secret) < 0) {
        fprintf(stderr, "cannot write %s\n", conf);
        return 1;
    }
    printf("Paired as %s (%s). Start or restart yyfsd now.\n", e.name, e.device_id);
    return 0;
}

int main(int argc, char **argv)
{
    const char *path = "/etc/yyfs/nas.ini";
    int opt, line = 0;
    rd_log_init("nas", RD_LOG_INFO);
    signal(SIGPIPE, SIG_IGN);
    while ((opt = getopt(argc, argv, "c:vh")) != -1) {
        switch (opt) {
        case 'c': path = optarg; break;
        case 'v': rd_log_level++; break;
        default: usage(); return opt == 'h' ? 0 : 2;
        }
    }
    const char *cmd = optind < argc ? argv[optind] : "";
    int is_pair = !strcmp(cmd, "pair") && optind + 3 == argc, is_fp = !strcmp(cmd, "fingerprint");
    if (*cmd && !is_pair && !is_fp) {
        usage();
        return 2;
    }
    N.conf = rd_conf_load(path, &line);
    if (!N.conf && !(is_pair && line <= 0)) {
        fprintf(stderr, line > 0 ? "%s: syntax error\n" : "%s: cannot read the file; pair this NAS first\n", path);
        return 1;
    }
    if (N.conf)
        snprintf(N.ca_file, sizeof N.ca_file, "%s", rd_conf_get(N.conf, "hub", "ca_file", ""));
    if (is_pair)
        return pair(path, argv[optind + 1], argv[optind + 2]);

    char key[300];
    const char *dir = rd_conf_get(N.conf, "nas", "state_dir", "/var/lib/yyfs");
    snprintf(key, sizeof key, "%s/identity.pem", dir);
    if (rd_mkdirs(dir, 0700) < 0 || peer_global_init(key) < 0) {
        LOGE("cannot use the key in %s", key);
        return 1;
    }
    if (is_fp) {
        printf("%s\n", peer_fingerprint());
        return 0;
    }
    N.loop = EV_DEFAULT;
    jobs_init(N.loop);
    bt_init();
    wsc_conf_t w = { 0 };
    snprintf(w.url, sizeof w.url, "%s", rd_conf_get(N.conf, "hub", "url", ""));
    snprintf(w.device_id, sizeof w.device_id, "%s", rd_conf_get(N.conf, "hub", "device_id", ""));
    snprintf(w.device_secret, sizeof w.device_secret, "%s", rd_conf_get(N.conf, "hub", "device_secret", ""));
    snprintf(w.ca_file, sizeof w.ca_file, "%s", N.ca_file);
    snprintf(w.user_agent, sizeof w.user_agent, "yyfsd/" RD_VERSION);
    if (!*w.url || !*w.device_id) {
        LOGE("this NAS is not paired yet: yyfsd pair HUB_ADDRESS CODE");
        return 1;
    }
    wsc_init(N.loop, (wsc_cb_t){ .on_open = on_open, .on_message = on_message, .on_lost = on_lost, .on_state = on_state }, NULL);
    wsc_configure(&w);
    ev_signal term, intr;
    ev_signal_init(&term, on_term, SIGTERM);
    ev_signal_start(N.loop, &term);
    ev_signal_init(&intr, on_term, SIGINT);
    ev_signal_start(N.loop, &intr);
    LOGI("yyfsd %s, key %.23s…", RD_VERSION, peer_fingerprint());
    ev_run(N.loop, 0);
    return 0;
}
