/* yyfs, the Linux app: the NAS as a folder. */
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "account.h"
#include "cJSON.h"
#include "conf.h"
#include "mount.h"
#include "msg.h"
#include "net.h"
#include "plat.h"
#include "rd.h"
#include "store.h"

static account_t A = { .prog = "yyfs" };
static char state[512], dir[512];
static volatile int over;

static int usage(void)
{
    fprintf(stderr,
            "usage: yyfs [-c client.ini] [-v] COMMAND\n"
            "  login HUB USER [CA_FILE]  log in; asks for the password and the authenticator code\n"
            "  mount [FOLDER]            show the files in FOLDER (default ~/yyfs) until it is stopped\n"
            "  status [--json]           connection, uploads that wait, transfers, cache\n"
            "  free                      remove all copies from this computer that the NAS has too\n");
    return 2;
}

/* First contact: from now on only this NAS with this key. */
static void on_known(const char *nas, const char *fingerprint)
{
    rd_conf_write(A.conf, "nas", "id", nas);
    rd_conf_write(A.conf, "known_nas", nas, fingerprint);
}

static void file_in_state(const char *name, char out[600]) { snprintf(out, 600, "%s/%s", state, name); }

static void *write_status(void *arg)
{
    char path[600], tmp[600], ask[600], *last = NULL;
    file_in_state("status", path);
    file_in_state("status~", tmp);
    file_in_state("free", ask);
    while (!over) {
        char *t = yy_status();
        cJSON *j = cJSON_Parse(t);
        cJSON_AddNumberToObject(j, "pid", (double)getpid());
        cJSON_AddStringToObject(j, "folder", dir);
        free(t);
        t = cJSON_PrintUnformatted(j);
        cJSON_Delete(j);
        FILE *f = !last || strcmp(t, last) ? fopen(tmp, "we") : NULL;
        if (f) {
            fputs(t, f);
            if (fclose(f) == 0)
                rename(tmp, path);
        }
        free(last);
        last = t;
        if (unlink(ask) == 0)
            yy_free_up();
        usleep(300000);
    }
    free(last);
    unlink(path);
    return NULL;
}

/* The lock is held as long as the app runs. */
static int take_lock(void)
{
    char path[600];
    file_in_state("lock", path);
    int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) < 0) {
        close(fd);
        return -1;
    }
    return fd;
}

static int do_mount(rd_conf_t *c, const char *where)
{
    struct stat st;
    if (where)
        snprintf(dir, sizeof dir, "%s", where);
    else
        snprintf(dir, sizeof dir, "%s/yyfs", rd_home_dir());
    if (mkdir(dir, 0755) < 0 && errno != EEXIST && errno != ENOTCONN) {
        fprintf(stderr, "yyfs: cannot make %s: %s\n", dir, strerror(errno));
        return 1;
    }
    if (stat(dir, &st) < 0 && errno == ENOTCONN) { /* left by one that crashed */
        pid_t p = fork();
        if (!p) {
            execlp("fusermount3", "fusermount3", "-u", dir, NULL);
            _exit(127);
        }
        while (p > 0 && waitpid(p, NULL, 0) < 0 && errno == EINTR)
            ;
    }
    char *full = realpath(dir, NULL);
    if (full)
        snprintf(dir, sizeof dir, "%s", full);
    free(full);
    if (rd_mkdirs(state, 0700) < 0) {
        fprintf(stderr, "yyfs: cannot make %s\n", state);
        return 1;
    }
    if (take_lock() < 0)
        return account_fail(&A, "it is running already: yyfs status");

    yy_conf_t s = { .cache_bytes = atof(rd_conf_get(c, "cache", "size_mb", "1024")) * 1048576, .keep_s = atof(rd_conf_get(c, "cache", "keep_days", "7")) * 86400,
                    .min_free = atof(rd_conf_get(c, "cache", "min_free_mb", "500")) * 1048576, .local = rd_conf_get(c, "sync", "local", "") };
    snprintf(s.state, sizeof s.state, "%s", state);
    net_conf_t n = { .on_known = on_known, .on_online = yy_on_online, .on_changed = yy_on_changed };
    snprintf(n.hub, sizeof n.hub, "%s", A.hub);
    snprintf(n.cookie, sizeof n.cookie, "%s", A.cookie);
    snprintf(n.ca, sizeof n.ca, "%s", A.ca);
    snprintf(n.nas, sizeof n.nas, "%s", rd_conf_get(c, "nas", "id", ""));
    snprintf(n.known, sizeof n.known, "%s", n.nas[0] ? rd_conf_get(c, "known_nas", n.nas, "") : "");
    int r = yy_start(&s);
    if (r < 0) {
        fprintf(stderr, "yyfs: cannot use %s: %s\n", state, strerror(-r));
        return 1;
    }
    if (net_start(&n) < 0)
        return account_fail(&A, "cannot start the connection");
    pthread_t t;
    pthread_create(&t, NULL, write_status, NULL);
    for (int i = 0; !yy_ready(); i++) { /* the first time: without a list there is nothing to show */
        char path[40], nas[64], problem[200];
        if (i == 100) {
            net_status(path, sizeof path, nas, sizeof nas, problem, sizeof problem);
            fprintf(stderr, "yyfs: waiting for the NAS. %s\n", problem);
        }
        usleep(50000);
    }
    printf("Your files are in %s\n", dir);
    fflush(stdout);
    r = mount_run(dir);
    over = 1;
    pthread_join(t, NULL);
    net_stop();
    yy_stop();
    return r;
}

static void amount(double n, char out[32])
{
    static const char *const U[] = { "B", "KB", "MB", "GB", "TB" };
    int u = 0;
    while (n >= 1000 && u < 4) {
        n /= 1000;
        u++;
    }
    snprintf(out, 32, n < 10 && u ? "%.1f %s" : "%.0f %s", n, U[u]);
}

static int do_status(int json)
{
    char path[600], text[65536], a[32], b[32];
    file_in_state("status", path);
    int fd = open(path, O_RDONLY | O_CLOEXEC), l = take_lock();
    ssize_t n = fd < 0 ? 0 : read(fd, text, sizeof text - 1);
    if (l >= 0 || n <= 0) {
        printf(json ? "{\"running\":false}\n" : "Not running. Start it with: yyfs mount\n");
        return 1;
    }
    text[n] = 0;
    if (json) {
        puts(text);
        return 0;
    }
    cJSON *j = cJSON_Parse(text), *e;
    const char *p = msg_str(j, "path", ""), *why = msg_str(j, "problem", "");
    printf("Folder:     %s\n", msg_str(j, "folder", ""));
    printf("Connection: %s%s%s\n", *p ? msg_str(j, "nas", "") : "not connected; changes are kept and sent later", *p ? ", " : "",
           !*p ? "" : !strcmp(p, "direct") ? "direct" : !strcmp(p, "relay/udp") ? "through TURN (UDP)" : !strcmp(p, "relay/tcp") ? "through TURN (TCP)" : "through TURN (TLS)");
    int waiting = (int)msg_num(j, "waiting", 0), changes = (int)msg_num(j, "changes", 0);
    amount(msg_num(j, "waiting_bytes", 0), a);
    if (waiting || changes)
        printf("To send:    %d file%s (%s), %d other change%s\n", waiting, waiting == 1 ? "" : "s", a, changes, changes == 1 ? "" : "s");
    else
        printf("To send:    nothing, the NAS has everything\n");
    amount(msg_num(j, "cached", 0), a);
    amount(msg_num(j, "limit", 0), b);
    printf("Copies here: %s (aim: %s)\n", a, b);
    cJSON_ArrayForEach(e, cJSON_GetObjectItemCaseSensitive(j, "moving")) {
        amount(msg_num(e, "done", 0), a);
        amount(msg_num(e, "size", 0), b);
        printf("  %s %s  %s of %s\n", msg_bool(e, "up", 0) ? "sending" : "getting", msg_str(e, "path", ""), a, b);
    }
    if (*why)
        printf("Last problem: %s\n", why);
    cJSON_Delete(j);
    return 0;
}

int main(int argc, char **argv)
{
    int i = 1;
    signal(SIGPIPE, SIG_IGN);
    rd_log_init("yyfs", RD_LOG_WARN);
    for (; i < argc && argv[i][0] == '-'; i++) {
        if (!strcmp(argv[i], "-c") && i + 1 < argc)
            snprintf(A.conf, sizeof A.conf, "%s", argv[++i]);
        else if (!strcmp(argv[i], "-v"))
            rd_log_level++;
        else
            return usage();
    }
    if (!A.conf[0])
        snprintf(A.conf, sizeof A.conf, "%s/.config/yyfs/client.ini", rd_home_dir());
    int left = argc - i;
    char **a = argv + i;
    if (left < 1)
        return usage();
    if (!strcmp(a[0], "login") && left >= 3)
        return account_login(&A, a[1], a[2], left > 3 ? a[3] : NULL);
    if (account_load(&A) < 0)
        return account_fail(&A, "log in first: yyfs login HUB USER");
    rd_conf_t *c = rd_conf_load(A.conf, NULL);
    snprintf(state, sizeof state, "%s", rd_conf_get(c, "cache", "dir", ""));
    if (!state[0])
        snprintf(state, sizeof state, "%s/.local/share/yyfs", rd_home_dir());
    /* for each account its own: nobody's unsent files may end up with somebody else */
    char who[340];
    snprintf(who, sizeof who, "/%s@%s", rd_conf_get(c, "hub", "user", "me"), strstr(A.hub, "://") ? strstr(A.hub, "://") + 3 : A.hub);
    for (char *p = who + 1; *p; p++)
        if (*p == '/' || *p == ':')
            *p = '_';
    strncat(state, who, sizeof state - strlen(state) - 1);
    int r;
    if (!strcmp(a[0], "mount")) {
        r = do_mount(c, left > 1 ? a[1] : NULL);
    } else if (!strcmp(a[0], "status")) {
        r = do_status(left > 1 && !strcmp(a[1], "--json"));
    } else if (!strcmp(a[0], "free")) {
        char path[600];
        file_in_state("free", path);
        int fd = open(path, O_WRONLY | O_CREAT | O_CLOEXEC, 0600);
        r = fd < 0;
        if (fd >= 0)
            close(fd);
    } else {
        r = usage();
    }
    rd_conf_free(c);
    return r;
}
