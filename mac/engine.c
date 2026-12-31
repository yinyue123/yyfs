#include "engine.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <unistd.h>

#include "account.h"
#include "cJSON.h"
#include "conf.h"
#include "msg.h"
#include "net.h"
#include "plat.h"
#include "rd.h"
#include "store.h"

static struct {
    char dir[400], conf[420];
    void (*on_online)(int);
    pthread_t status;
    volatile int over, running;
} E;

static void on_known(const char *nas, const char *fingerprint) /* from now on only this NAS with this key */
{
    rd_conf_write(E.conf, "nas", "id", nas);
    rd_conf_write(E.conf, "known_nas", nas, fingerprint);
}

static void on_online(int online)
{
    yy_on_online(online);
    if (E.on_online)
        E.on_online(online);
}

static void *write_status(void *arg)
{
    char path[440], tmp[440], *last = NULL;
    snprintf(path, sizeof path, "%s/status", E.dir);
    snprintf(tmp, sizeof tmp, "%s/status~", E.dir);
    while (!E.over) {
        char *t = yy_status();
        cJSON *j = cJSON_Parse(t);
        free(t);
        cJSON_AddNumberToObject(j, "pid", (double)getpid());
        t = cJSON_PrintUnformatted(j);
        cJSON_Delete(j);
        FILE *f = !last || strcmp(t, last) ? fopen(tmp, "w") : NULL;
        if (f) {
            fputs(t, f);
            if (fclose(f) == 0)
                rename(tmp, path);
        }
        free(last);
        last = t;
        rd_sleep_ms(500);
    }
    free(last);
    unlink(path);
    return NULL;
}

static int load(const char *dir, account_t *a, rd_conf_t **c)
{
    snprintf(a->conf, sizeof a->conf, "%.380s/client.ini", dir);
    if (account_load(a) < 0)
        return -1;
    *c = rd_conf_load(a->conf, NULL);
    return *c ? 0 : -1;
}

static void who(const account_t *a, const rd_conf_t *c, char *out, size_t cap)
{
    const char *host = strstr(a->hub, "://");
    snprintf(out, cap, "%s@%s", rd_conf_get(c, "hub", "user", "me"), host ? host + 3 : a->hub);
    for (char *p = out; *p; p++)
        if (*p == '/' || *p == ':')
            *p = '_';
}

int engine_who(const char *dir, char *out, int cap)
{
    account_t a = { 0 };
    rd_conf_t *c;
    if (load(dir, &a, &c) < 0)
        return -1;
    who(&a, c, out, (size_t)cap);
    rd_conf_free(c);
    return 0;
}

int engine_start(const char *dir, void (*on_change)(void), void (*online)(int))
{
    account_t a = { 0 };
    rd_conf_t *c;
    char name[200], path[600];
    if (E.running)
        return 0;
    if (load(dir, &a, &c) < 0)
        return -EAUTH;
    signal(SIGPIPE, SIG_IGN);
    snprintf(E.dir, sizeof E.dir, "%s", dir);
    snprintf(E.conf, sizeof E.conf, "%s", a.conf);
    E.on_online = online;
    who(&a, c, name, sizeof name);
    /* macOS keeps the copies people open; ours are only on their way, or there to compare with */
    yy_conf_t s = { .cache_bytes = atof(rd_conf_get(c, "cache", "size_mb", "200")) * 1048576, .keep_s = atof(rd_conf_get(c, "cache", "keep_days", "7")) * 86400,
                    .min_free = atof(rd_conf_get(c, "cache", "min_free_mb", "500")) * 1048576, .local = rd_conf_get(c, "sync", "local", ""), .on_change = on_change };
    snprintf(s.state, sizeof s.state, "%s/state/%s", dir, name);
    net_conf_t n = { .on_known = on_known, .on_online = on_online, .on_changed = yy_on_changed };
    snprintf(n.hub, sizeof n.hub, "%s", a.hub);
    snprintf(n.cookie, sizeof n.cookie, "%s", a.cookie);
    snprintf(n.ca, sizeof n.ca, "%s", a.ca);
    snprintf(n.nas, sizeof n.nas, "%s", rd_conf_get(c, "nas", "id", ""));
    snprintf(n.known, sizeof n.known, "%s", n.nas[0] ? rd_conf_get(c, "known_nas", n.nas, "") : "");
    int r = rd_mkdirs(s.state, 0700) < 0 ? -errno : 0;
    if (!r) { /* the one before us may still be ending; the lock is held as long as we run */
        snprintf(path, sizeof path, "%s/lock", s.state);
        int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        r = fd < 0 ? -errno : -EBUSY;
        for (int i = 0; fd >= 0 && r && i < 100; i++) {
            if (flock(fd, LOCK_EX | LOCK_NB) == 0)
                r = 0;
            else
                rd_sleep_ms(100);
        }
        if (r && fd >= 0)
            close(fd);
    }
    if (!r)
        r = yy_start(&s);
    if (!r && net_start(&n) < 0)
        r = -EIO;
    rd_conf_free(c);
    if (r)
        return r;
    E.running = 1;
    pthread_create(&E.status, NULL, write_status, NULL);
    return 0;
}

void engine_stop(void)
{
    if (!E.running)
        return;
    E.over = 1;
    pthread_join(E.status, NULL);
    net_stop();
    yy_stop();
}

int engine_ready(int ms)
{
    for (uint64_t end = rd_mono_ms() + (uint64_t)ms; !yy_ready(); rd_sleep_ms(50))
        if (rd_mono_ms() >= end)
            return 0;
    return 1;
}

int engine_login(const char *dir, const char *hub, const char *user, const char *pass, const char *code, const char *ca, char *why, int cap)
{
    account_t a = { 0 };
    snprintf(a.conf, sizeof a.conf, "%.380s/client.ini", dir);
    int r = account_enter(&a, hub, user, pass, code, ca);
    snprintf(why, (size_t)cap, "%s", a.why);
    return r < 0 && a.need_code ? 1 : r;
}

int engine_session(const char *dir, char *hub, int hub_cap, char *session, int session_cap)
{
    account_t a = { 0 };
    rd_conf_t *c;
    if (load(dir, &a, &c) < 0)
        return -1;
    rd_conf_free(c);
    snprintf(hub, (size_t)hub_cap, "%s", a.hub);
    snprintf(session, (size_t)session_cap, "%s", a.cookie);
    return 0;
}

void engine_logout(const char *dir)
{
    char conf[420];
    snprintf(conf, sizeof conf, "%.380s/client.ini", dir);
    rd_conf_write(conf, "hub", "session", NULL);
}
