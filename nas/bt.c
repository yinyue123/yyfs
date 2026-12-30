/* BitTorrent downloads. Transmission does the work, as a separate program with its own port to the world;
 * we talk to it over a socket in state_dir/bt that only this user can open.
 *
 *   bt.list {}                     -> ack {items: [{id, name, state, size, done, down, up, peers, eta, error}]}
 *   bt.add  {magnet} or {path}     -> ack {name}        path: a .torrent file on the NAS
 *   bt.pause / bt.resume / bt.remove {id} -> ack
 *
 * A download is kept in <user>/Downloads/.yyfs/bt/<key>/, where nobody sees it. When it is complete it moves
 * to Downloads under a free name, so it never replaces a file, and is no longer shared. The folder also says
 * whose download it is, so there is nothing else to remember. */
#include <errno.h>
#include <fcntl.h>
#include <dirent.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#include "conf.h"
#include "jobs.h"
#include "msg.h"
#include "nas.h"
#include "rd.h"
#include "session.h"

#define MAX_REPLY (32u * 1024 * 1024)
#define MAX_TORRENT (10 * 1024 * 1024)
#define MAX_ITEMS 200 /* for one person */

static char dir[300], root[400];
static ev_timer sweep_timer;
static int sweeping, unfinished; /* loop only: look now and then whether something is complete */

/* ---------------- Transmission: all of this on the one Q_BT thread ---------------- */

static pid_t pid;
static char token[128];
static uint64_t tried_ms;
static const char *problem;

static int write_settings(void)
{
    char path[340], sock[340];
    snprintf(path, sizeof path, "%s/settings.json", dir);
    snprintf(sock, sizeof sock, "unix:%s/rpc.sock", dir);
    cJSON *j = cJSON_CreateObject();
    long up = rd_conf_int(N.conf, "bt", "up_limit", 0), down = rd_conf_int(N.conf, "bt", "down_limit", 0);
    cJSON_AddBoolToObject(j, "rpc-enabled", 1);
    cJSON_AddStringToObject(j, "rpc-bind-address", sock);
    cJSON_AddStringToObject(j, "rpc-socket-mode", "0600");
    cJSON_AddBoolToObject(j, "rpc-authentication-required", 0);
    cJSON_AddBoolToObject(j, "rpc-whitelist-enabled", 0);
    cJSON_AddBoolToObject(j, "rpc-host-whitelist-enabled", 0);
    cJSON_AddStringToObject(j, "download-dir", dir);
    cJSON_AddBoolToObject(j, "incomplete-dir-enabled", 0);
    cJSON_AddBoolToObject(j, "watch-dir-enabled", 0);
    cJSON_AddBoolToObject(j, "script-torrent-done-enabled", 0);
    cJSON_AddBoolToObject(j, "lpd-enabled", 0);
    cJSON_AddNumberToObject(j, "peer-port", (double)rd_conf_int(N.conf, "bt", "port", 51717));
    cJSON_AddBoolToObject(j, "port-forwarding-enabled", rd_conf_bool(N.conf, "bt", "port_forwarding", 0));
    cJSON_AddBoolToObject(j, "speed-limit-up-enabled", up > 0);
    cJSON_AddNumberToObject(j, "speed-limit-up", (double)up);
    cJSON_AddBoolToObject(j, "speed-limit-down-enabled", down > 0);
    cJSON_AddNumberToObject(j, "speed-limit-down", (double)down);
    cJSON_AddStringToObject(j, "umask", "022");
    char *t = cJSON_Print(j);
    cJSON_Delete(j);
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600), r = fd < 0 || write(fd, t, strlen(t)) != (ssize_t)strlen(t) ? -1 : 0;
    if (fd >= 0)
        close(fd);
    free(t);
    return r;
}

static int connect_rpc(void)
{
    struct sockaddr_un a = { .sun_family = AF_UNIX };
    struct timeval tv = { .tv_sec = 15 };
    if (snprintf(a.sun_path, sizeof a.sun_path, "%s/rpc.sock", dir) >= (int)sizeof a.sun_path) {
        problem = "[nas] state_dir has too long a name for downloads.";
        return -1;
    }
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
    if (fd >= 0 && connect(fd, (struct sockaddr *)&a, sizeof a) == 0)
        return fd;
    if (fd >= 0)
        close(fd);
    return -1;
}

static int start(void)
{
    int fd = connect_rpc(), st;
    if (fd >= 0)
        return fd;
    if (tried_ms && rd_mono_ms() - tried_ms < 5000)
        return -1; /* problem says why */
    tried_ms = rd_mono_ms();
    problem = "Transmission does not start. See the log of yyfsd.";
    if (rd_mkdirs(dir, 0700) < 0 || write_settings() < 0) {
        problem = "The NAS cannot write its settings for downloads.";
        return -1;
    }
    char *argv[] = { (char *)rd_conf_get(N.conf, "bt", "program", "transmission-daemon"), "-f", "-g", dir, NULL };
    char log[340];
    snprintf(log, sizeof log, "%s/log", dir);
    int out = open(log, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    if (pid > 0) { /* it hangs, or has ended */
        kill(pid, SIGKILL);
        waitpid(pid, NULL, 0);
    }
    pid = job_spawn(argv, -1, -1, out, out);
    if (out >= 0)
        close(out);
    for (int i = 0; pid > 0 && i < 100; i++) {
        usleep(100000);
        if ((fd = connect_rpc()) >= 0) {
            LOGI("Transmission runs, process %d", (int)pid);
            return fd;
        }
        if (waitpid(pid, &st, WNOHANG) == pid) {
            pid = 0;
            if (WIFEXITED(st) && WEXITSTATUS(st) == 127)
                problem = "Transmission is not installed on the NAS (package transmission-daemon).";
            break;
        }
    }
    LOGW("downloads: %s (%s)", problem, log);
    return -1;
}

/* One request. Returns "arguments" of the answer, or NULL and *err. Takes args. */
static cJSON *rpc(const char *method, cJSON *args, char *err, size_t cap)
{
    cJSON *q = cJSON_CreateObject(), *res = NULL;
    cJSON_AddStringToObject(q, "method", method);
    cJSON_AddItemToObject(q, "arguments", args);
    char *body = cJSON_PrintUnformatted(q);
    cJSON_Delete(q);
    snprintf(err, cap, "Transmission does not answer.");
    for (int turn = 0; turn < 2 && !res; turn++) {
        int fd = start();
        if (fd < 0) {
            snprintf(err, cap, "%s", problem);
            break;
        }
        rd_buf_t b;
        rd_buf_init(&b);
        rd_buf_printf(&b, "POST /transmission/rpc HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\n"
                          "X-Transmission-Session-Id: %s\r\nContent-Length: %zu\r\n\r\n", token, strlen(body));
        rd_buf_append(&b, body, strlen(body));
        size_t off = 0;
        while (off < b.len) {
            ssize_t n = send(fd, b.p + off, b.len - off, MSG_NOSIGNAL);
            if (n <= 0)
                break;
            off += (size_t)n;
        }
        b.len = 0;
        for (ssize_t n; b.len < MAX_REPLY; b.len += (size_t)n) {
            rd_buf_reserve(&b, 65536);
            if ((n = recv(fd, b.p + b.len, 65535, 0)) <= 0)
                break;
        }
        close(fd);
        rd_buf_append(&b, "", 1);
        char *text = (char *)b.p, *end = strstr(text, "\r\n\r\n");
        int status = 0;
        sscanf(text, "HTTP/%*s %d", &status);
        if (status == 409 && end) { /* its protection against web pages: say this word from now on */
            *end = 0;
            char *h = strcasestr(text, "\r\nX-Transmission-Session-Id:");
            if (h)
                sscanf(h + 28, " %127[A-Za-z0-9]", token);
        } else if (status == 200 && end) {
            cJSON *j = cJSON_Parse(end + 4);
            const char *r = msg_str(j, "result", "");
            if (!strcmp(r, "success")) {
                res = cJSON_DetachItemFromObjectCaseSensitive(j, "arguments");
                if (!res)
                    res = cJSON_CreateObject();
            } else {
                snprintf(err, cap, "Transmission: %s", *r ? r : "no answer");
                turn = 2;
            }
            cJSON_Delete(j);
        }
        rd_buf_free(&b);
    }
    free(body);
    return res;
}

/* ---------------- whose, and where ---------------- */

/* "<root>/anna/Downloads/.yyfs/bt/0123456789abcdef" */
static int parse_dir(const char *path, char user[64], char key[17])
{
    size_t n = strlen(root);
    int end = 0;
    return !strncmp(path, root, n) && sscanf(path + n, "/%63[^/]/Downloads/.yyfs/bt/%16[0-9a-f]%n", user, key, &end) == 2 && end && !path[n + (size_t)end] && strlen(key) == 16;
}

static int open_dir(const char *user, const char *sub)
{
    char p[600];
    snprintf(p, sizeof p, "%s/%s/Downloads%s", root, user, sub);
    return open(p, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

static cJSON *list(char *err, size_t cap)
{
    static const char *const F[] = { "hashString", "name", "status", "totalSize", "sizeWhenDone", "leftUntilDone", "rateDownload", "rateUpload",
                                     "peersConnected", "eta", "error", "errorString", "downloadDir", "metadataPercentComplete" };
    cJSON *a = cJSON_CreateObject();
    cJSON_AddItemToObject(a, "fields", cJSON_CreateStringArray(F, RD_ARRAY_LEN(F)));
    if (!(a = rpc("torrent-get", a, err, cap)))
        return NULL;
    cJSON *l = cJSON_DetachItemFromObjectCaseSensitive(a, "torrents");
    cJSON_Delete(a);
    return l ? l : cJSON_CreateArray();
}

static int act(const char *method, const char *hash, int delete_data, char *err, size_t cap)
{
    cJSON *a = cJSON_CreateObject();
    cJSON_AddItemToObject(a, "ids", cJSON_CreateStringArray(&hash, 1));
    if (delete_data)
        cJSON_AddBoolToObject(a, "delete-local-data", 1);
    if (!(a = rpc(method, a, err, cap)))
        return -1;
    cJSON_Delete(a);
    return 0;
}

/* Everything in the hidden folder goes to Downloads. 0 when nothing is left there. */
static int deliver(const char *user, const char *key)
{
    char sub[60];
    snprintf(sub, sizeof sub, "/.yyfs/bt/%s", key);
    int from = open_dir(user, sub), to = open_dir(user, ""), bad = to < 0;
    DIR *d = from < 0 ? NULL : fdopendir(dup(from));
    struct dirent *e;
    while (d && to >= 0 && (e = readdir(d))) {
        char name[300], check[300];
        if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
            continue;
        snprintf(name, sizeof name, "%s", e->d_name);
        snprintf(check, sizeof check, "/%s", name);
        if (!space_path_ok(check)) /* a name we would not show */
            snprintf(name, sizeof name, "Download");
        const char *dot = strrchr(name, '.');
        struct stat st;
        int file = fstatat(from, e->d_name, &st, AT_SYMLINK_NOFOLLOW) == 0 && S_ISREG(st.st_mode);
        size_t stem = file && dot && dot != name && strlen(dot) < 12 ? (size_t)(dot - name) : strlen(name);
        char other[340];
        snprintf(other, sizeof other, "%s", name);
        int r = -1;
        for (int i = 2; i < 1000 && (r = renameat2(from, e->d_name, to, other, RENAME_NOREPLACE)) < 0 && errno == EEXIST; i++) {
            size_t cut = RD_MIN(stem, 240 - strlen(name + stem));
            while (cut && cut < stem && ((unsigned char)name[cut] & 0xC0) == 0x80)
                cut--; /* not within a letter */
            snprintf(other, sizeof other, "%.*s %d%s", (int)cut, name, i, name + stem);
        }
        if (r < 0) {
            LOGW("a finished download cannot be moved to Downloads: %s", strerror(errno));
            bad = 1;
        } else {
            LOGI("downloaded for %s: %s", user, other);
        }
    }
    if (d)
        closedir(d);
    if (to >= 0) {
        fsync(to);
        close(to);
    }
    if (from >= 0) {
        close(from);
        int up = open_dir(user, "/.yyfs/bt");
        if (up >= 0) {
            unlinkat(up, key, AT_REMOVEDIR);
            close(up);
        }
    }
    return bad ? -1 : 0;
}

/* ---------------- requests ---------------- */

typedef struct bt {
    unsigned serial;
    long id;
    char user[64], type[16];
    cJSON *d, *reply;
    space_t *space;
    char err[300];
    int unfinished; /* -1: not known */
} bt_t;

static void finish_complete(bt_t *b, cJSON *l)
{
    cJSON *t, *next;
    b->unfinished = 0;
    for (t = l->child; t; t = next) {
        char user[64], key[17], e[300];
        const char *hash = msg_str(t, "hashString", "");
        next = t->next;
        b->unfinished++;
        if (msg_num(t, "metadataPercentComplete", 0) < 1 || msg_num(t, "sizeWhenDone", 0) <= 0 || msg_num(t, "leftUntilDone", 1) > 0 ||
            msg_num(t, "status", 0) == 1 || msg_num(t, "status", 0) == 2 || !parse_dir(msg_str(t, "downloadDir", ""), user, key))
            continue;
        /* This order, so that after a crash in between it is simply done again. */
        if (act("torrent-stop", hash, 0, e, sizeof e) == 0 && deliver(user, key) == 0 && act("torrent-remove", hash, 0, e, sizeof e) == 0) {
            b->unfinished--;
            cJSON_Delete(cJSON_DetachItemViaPointer(l, t));
        }
    }
}

static void do_list(bt_t *b)
{
    cJSON *l = list(b->err, sizeof b->err), *t, *items = cJSON_CreateArray();
    if (l)
        finish_complete(b, l);
    cJSON_ArrayForEach(t, l) {
        char user[64], key[17];
        if (!parse_dir(msg_str(t, "downloadDir", ""), user, key) || strcmp(user, b->user))
            continue;
        int st = (int)msg_num(t, "status", 0);
        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "id", msg_str(t, "hashString", ""));
        cJSON_AddStringToObject(o, "name", msg_str(t, "name", ""));
        cJSON_AddStringToObject(o, "state", st == 0 ? "paused" : st <= 2 ? "checking" : st == 3 ? "waiting" : msg_num(t, "metadataPercentComplete", 0) < 1 ? "looking" : "loading");
        cJSON_AddNumberToObject(o, "size", msg_num(t, "sizeWhenDone", 0));
        cJSON_AddNumberToObject(o, "done", msg_num(t, "sizeWhenDone", 0) - msg_num(t, "leftUntilDone", 0));
        cJSON_AddNumberToObject(o, "down", msg_num(t, "rateDownload", 0));
        cJSON_AddNumberToObject(o, "up", msg_num(t, "rateUpload", 0));
        cJSON_AddNumberToObject(o, "peers", msg_num(t, "peersConnected", 0));
        cJSON_AddNumberToObject(o, "eta", msg_num(t, "eta", -1));
        cJSON_AddStringToObject(o, "error", msg_num(t, "error", 0) > 0 ? msg_str(t, "errorString", "") : "");
        cJSON_AddItemToArray(items, o);
    }
    cJSON_AddItemToObject(b->reply, "items", items);
    if (l)
        b->err[0] = 0;
    cJSON_Delete(l);
}

static int magnet_ok(const char *m)
{
    if (strncasecmp(m, "magnet:?", 8) || strlen(m) > 8000 || !(strcasestr(m, "xt=urn:btih:") || strcasestr(m, "xt=urn:btmh:")))
        return 0;
    for (; *m; m++)
        if ((unsigned char)*m <= ' ')
            return 0;
    return 1;
}

static void do_add(bt_t *b)
{
    const char *magnet = msg_str(b->d, "magnet", NULL), *path = msg_str(b->d, "path", NULL);
    cJSON *a = cJSON_CreateObject(), *l = list(b->err, sizeof b->err), *t;
    int mine = 0;
    char user[64], key[17], full[600];
    if (!l) {
        cJSON_Delete(a);
        return;
    }
    cJSON_ArrayForEach(t, l)
        mine += parse_dir(msg_str(t, "downloadDir", ""), user, key) && !strcmp(user, b->user);
    cJSON_Delete(l);
    b->err[0] = 0;
    if (mine >= MAX_ITEMS) {
        snprintf(b->err, sizeof b->err, "There are too many downloads already.");
    } else if (magnet) {
        if (!magnet_ok(magnet))
            snprintf(b->err, sizeof b->err, "This is not a magnet link.");
        cJSON_AddStringToObject(a, "filename", magnet);
    } else {
        struct stat st;
        int fd = space_open(b->space, path, O_RDONLY | O_NONBLOCK, 0);
        if (fd < 0 || fstat(fd, &st) < 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 || st.st_size > MAX_TORRENT) {
            snprintf(b->err, sizeof b->err, "This is not a torrent file.");
        } else {
            size_t n = (size_t)st.st_size, cap = n * 4 / 3 + 8;
            char *raw = malloc(n), *text = malloc(cap);
            if (pread(fd, raw, n, 0) != (ssize_t)n || raw[0] != 'd')
                snprintf(b->err, sizeof b->err, "This is not a torrent file.");
            else {
                rd_b64_encode(raw, n, text, cap);
                cJSON_AddStringToObject(a, "metainfo", text);
            }
            free(raw);
            free(text);
        }
        if (fd >= 0)
            close(fd);
    }
    if (b->err[0]) {
        cJSON_Delete(a);
        return;
    }
    uint8_t r[8];
    rd_random(r, sizeof r);
    rd_hex(r, sizeof r, key);
    int d = space_meta(b->space, "/Downloads/x", "bt");
    if (d < 0 || mkdirat(d, key, 0755) < 0) {
        snprintf(b->err, sizeof b->err, "The NAS cannot make a folder: %s", strerror(errno));
        if (d >= 0)
            close(d);
        cJSON_Delete(a);
        return;
    }
    snprintf(full, sizeof full, "%s/%s/Downloads/.yyfs/bt/%s", root, b->user, key);
    cJSON_AddStringToObject(a, "download-dir", full);
    a = rpc("torrent-add", a, b->err, sizeof b->err);
    cJSON *added = cJSON_GetObjectItemCaseSensitive(a, "torrent-added");
    if (added) {
        cJSON_AddStringToObject(b->reply, "name", msg_str(added, "name", ""));
        b->err[0] = 0;
        b->unfinished = 1;
    } else {
        if (a)
            snprintf(b->err, sizeof b->err, "The NAS is downloading this already.");
        else if (strcasestr(b->err, "invalid or corrupt"))
            snprintf(b->err, sizeof b->err, "This is not a torrent file.");
        unlinkat(d, key, AT_REMOVEDIR);
    }
    close(d);
    cJSON_Delete(a);
}

static void do_change(bt_t *b)
{
    const char *hash = msg_str(b->d, "id", "");
    cJSON *l = list(b->err, sizeof b->err), *t, *hit = NULL;
    char user[64], key[17];
    if (!l)
        return;
    cJSON_ArrayForEach(t, l)
        if (*hash && !strcmp(msg_str(t, "hashString", ""), hash) && parse_dir(msg_str(t, "downloadDir", ""), user, key) && !strcmp(user, b->user)) {
            hit = t;
            break;
        }
    if (!hit) {
        snprintf(b->err, sizeof b->err, "This download is not there any more.");
    } else {
        int gone = !strcmp(b->type, "bt.remove");
        const char *m = gone ? "torrent-remove" : !strcmp(b->type, "bt.pause") ? "torrent-stop" : "torrent-start";
        if (act(m, hash, gone, b->err, sizeof b->err) == 0)
            b->err[0] = 0;
        int d = gone && !b->err[0] ? open_dir(user, "/.yyfs/bt") : -1;
        if (d >= 0) { /* also what it leaves behind */
            char *argv[] = { "rm", "-rf", "--", key, NULL };
            job_exec(argv, -1, d, 300);
            close(d);
        }
        b->unfinished = 1;
    }
    cJSON_Delete(l);
}

static void work(void *arg)
{
    bt_t *b = arg;
    if (!b->type[0] || !strcmp(b->type, "bt.list"))
        do_list(b);
    else if (!strcmp(b->type, "bt.add"))
        do_add(b);
    else
        do_change(b);
}

static void done(void *arg)
{
    bt_t *b = arg;
    session_t *s = b->serial ? session_by_serial(b->serial) : NULL;
    if (!b->type[0])
        sweeping = 0;
    if (b->unfinished >= 0)
        unfinished = b->unfinished > 0;
    if (s && b->err[0]) {
        session_error(s, b->id, "failed", b->err);
    } else if (s) {
        session_ctrl(s, msg_ack(b->id, b->reply));
        b->reply = NULL;
    }
    cJSON_Delete(b->reply);
    cJSON_Delete(b->d);
    free(b);
}

static void run(session_t *s, const char *type, long id, cJSON *d)
{
    bt_t *b = calloc(1, sizeof *b);
    if (s) {
        b->serial = s->serial;
        b->space = s->space;
        snprintf(b->user, sizeof b->user, "%s", s->user);
    }
    b->id = id;
    b->unfinished = -1;
    b->reply = cJSON_CreateObject();
    b->d = cJSON_Duplicate(d, 1);
    snprintf(b->type, sizeof b->type, "%s", type);
    job_run(Q_BT, work, done, b);
}

int bt_request(session_t *s, const char *t, long id, cJSON *d)
{
    if (strncmp(t, "bt.", 3))
        return 0;
    if (strcmp(t, "bt.list") && strcmp(t, "bt.add") && strcmp(t, "bt.pause") && strcmp(t, "bt.resume") && strcmp(t, "bt.remove")) {
        session_error(s, id, "unsupported", t);
        return 1;
    }
    const char *path = msg_str(d, "path", NULL);
    if (!strcmp(t, "bt.add") && !msg_str(d, "magnet", NULL) && (!space_path_ok(path) || !path[1])) {
        session_error(s, id, "bad_request", "Give a magnet link or a torrent file.");
        return 1;
    }
    if (files_space(s, id))
        run(s, t, id, d);
    return 1;
}

static void on_sweep(struct ev_loop *loop, ev_timer *w, int revents)
{
    if (unfinished && !sweeping++)
        run(NULL, "", 0, NULL);
}

void bt_init(void)
{
    char t[340], real[4096];
    const char *r = rd_conf_get(N.conf, "files", "root", "/srv/yyfs");
    snprintf(dir, sizeof dir, "%s/bt", rd_conf_get(N.conf, "nas", "state_dir", "/var/lib/yyfs"));
    if (rd_mkdirs(dir, 0700) == 0 && realpath(dir, real)) /* it runs with another working directory */
        snprintf(dir, sizeof dir, "%s", real);
    snprintf(root, sizeof root, "%s", realpath(r, real) ? real : r);
    /* Downloads from before go on without anybody signing in. */
    snprintf(t, sizeof t, "%s/torrents", dir);
    unfinished = 0;
    DIR *d = opendir(t);
    for (struct dirent *e; d && (e = readdir(d));)
        unfinished |= e->d_name[0] != '.';
    if (d)
        closedir(d);
    ev_timer_init(&sweep_timer, on_sweep, 1., 5.);
    ev_timer_start(N.loop, &sweep_timer);
}

static void end_work(void *arg)
{
    if (pid > 0) {
        kill(pid, SIGTERM); /* it saves how far it is */
        for (int i = 0; i < 80; i++) {
            if (waitpid(pid, NULL, WNOHANG) == pid) {
                pid = 0;
                break;
            }
            usleep(100000);
        }
        if (pid > 0)
            kill(pid, SIGKILL);
        pid = 0;
        return;
    }
    int fd = connect_rpc(); /* left by a yyfsd that crashed */
    if (fd >= 0) {
        char err[300];
        close(fd);
        cJSON_Delete(rpc("session-close", cJSON_CreateObject(), err, sizeof err));
    }
}

static void end_done(void *arg) { ev_break(N.loop, EVBREAK_ALL); }

/* Ends the loop once Transmission has. */
void bt_end(void)
{
    ev_timer_stop(N.loop, &sweep_timer);
    job_run(Q_BT, end_work, end_done, NULL);
}
