/* Terminals: a real shell, as the user yyfsd runs as. They outlive a lost connection.
 *
 *   term.open {cols, rows, id?}  -> ack {id}; with the id of a running one, its recent output comes again
 *   term.list {}                 -> ack {terms: [{id, attached}]}
 *   term.resize {id, cols, rows}   term.close {id}
 *   term.exit {id}                  from the NAS, when the shell ends
 *
 * Only for the owner of the NAS. What is typed and shown travels on "term" as [terminal id, 32 bits][bytes]. */
#include <errno.h>
#include <fcntl.h>
#include <pty.h>
#include <pwd.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>

#include "conf.h"
#include "msg.h"
#include "nas.h"
#include "rd.h"
#include "session.h"

#define MAX_TERMS 32
#define KEEP (256 * 1024)
#define MAX_TYPED (1024 * 1024)

typedef struct term {
    uint32_t id;
    char user[64];
    session_t *s;       /* who is looking, or NULL */
    int fd;
    pid_t pid;
    ev_io rio, wio;
    rd_buf_t recent, typed;
    struct term *next;
} term_t;

static term_t *terms;
static uint32_t last_id;
static pid_t ended[256]; /* shells that were told to go, until their exit status is collected */
static ev_signal chld;

static void reap(void)
{
    for (size_t i = 0; i < RD_ARRAY_LEN(ended); i++)
        if (ended[i] && waitpid(ended[i], NULL, WNOHANG) != 0)
            ended[i] = 0;
}

static void on_chld(struct ev_loop *loop, ev_signal *w, int revents) { reap(); }

static term_t *find(session_t *s, uint32_t id)
{
    for (term_t *t = terms; t; t = t->next)
        if (t->id == id && !strcmp(t->user, s->user))
            return t;
    return NULL;
}

static void show(term_t *t, const uint8_t *d, size_t n)
{
    uint8_t msg[8192];
    while (t->s && n) {
        size_t k = RD_MIN(n, sizeof msg - 4);
        rd_put_be32(msg, t->id);
        memcpy(msg + 4, d, k);
        peer_send(t->s->peer, "term", 1, msg, k + 4);
        d += k;
        n -= k;
    }
}

static void term_free(term_t *t)
{
    for (term_t **pp = &terms; *pp; pp = &(*pp)->next)
        if (*pp == t) {
            *pp = t->next;
            break;
        }
    ev_io_stop(N.loop, &t->rio);
    ev_io_stop(N.loop, &t->wio);
    kill(-t->pid, SIGHUP);
    close(t->fd); /* what runs in it gets SIGHUP too */
    for (size_t i = 0; i < RD_ARRAY_LEN(ended); i++)
        if (!ended[i]) {
            ended[i] = t->pid;
            break;
        }
    reap();
    if (t->s) {
        cJSON *m = msg_new("term.exit", 0, NULL);
        cJSON_AddNumberToObject(msg_d(m), "id", t->id);
        session_ctrl(t->s, m);
    }
    LOGI("terminal %u of %s ended", t->id, t->user);
    rd_buf_free(&t->recent);
    rd_buf_free(&t->typed);
    free(t);
}

static void on_read(struct ev_loop *loop, ev_io *w, int revents)
{
    term_t *t = w->data;
    uint8_t buf[8188];
    /* `yes` must wait for a slow line, as on a real terminal */
    if (t->s && peer_buffered(t->s->peer) >= PEER_BULK_LIMIT) {
        ev_io_stop(loop, w);
        return;
    }
    ssize_t n = read(t->fd, buf, sizeof buf);
    if (n < 0 && (errno == EAGAIN || errno == EINTR))
        return;
    if (n <= 0) {
        term_free(t);
        return;
    }
    rd_buf_append(&t->recent, buf, (size_t)n);
    if (rd_buf_avail(&t->recent) > KEEP)
        rd_buf_consume(&t->recent, rd_buf_avail(&t->recent) - KEEP);
    show(t, buf, (size_t)n);
}

static void flush_typed(term_t *t)
{
    while (rd_buf_avail(&t->typed)) {
        ssize_t n = write(t->fd, rd_buf_data(&t->typed), rd_buf_avail(&t->typed));
        if (n <= 0)
            break;
        rd_buf_consume(&t->typed, (size_t)n);
    }
    if (rd_buf_avail(&t->typed))
        ev_io_start(N.loop, &t->wio);
    else
        ev_io_stop(N.loop, &t->wio);
}

static void on_write(struct ev_loop *loop, ev_io *w, int revents) { flush_typed(w->data); }

static void size_of(cJSON *d, struct winsize *ws)
{
    double c = msg_num(d, "cols", 80), r = msg_num(d, "rows", 24);
    ws->ws_col = (unsigned short)(c >= 2 && c <= 1000 ? c : 80);
    ws->ws_row = (unsigned short)(r >= 2 && r <= 1000 ? r : 24);
}

static void open_term(session_t *s, long id, cJSON *d)
{
    struct winsize ws = { 0 };
    size_of(d, &ws);
    uint32_t want = (uint32_t)msg_num(d, "id", 0);
    term_t *t = want ? find(s, want) : NULL;
    if (want && !t) {
        session_error(s, id, "gone", "That terminal has ended.");
        return;
    }
    if (!t) {
        int n = 0;
        for (t = terms; t; t = t->next)
            n++;
        if (geteuid() == 0) {
            session_error(s, id, "root", "yyfsd runs as root, so it gives no terminal. Set User= in yyfsd.service.");
            return;
        }
        char err[300] = "Too many terminals are open.";
        if (n < MAX_TERMS && !s->space)
            s->space = space_get(N.loop, rd_conf_get(N.conf, "files", "root", "/srv/yyfs"), s->user, err, sizeof err);
        if (n >= MAX_TERMS || !s->space) {
            session_error(s, id, "failed", err);
            return;
        }
        struct passwd *pw = getpwuid(geteuid());
        char home[300], user[100], logname[100], shell[300], shvar[320], arg0[320], cwd[512];
        const char *sh = rd_conf_get(N.conf, "terminal", "shell", pw && *pw->pw_shell ? pw->pw_shell : "/bin/sh");
        snprintf(shell, sizeof shell, "%s", sh);
        snprintf(shvar, sizeof shvar, "SHELL=%s", sh);
        snprintf(home, sizeof home, "HOME=%s", pw ? pw->pw_dir : "/");
        snprintf(user, sizeof user, "USER=%s", pw ? pw->pw_name : "user");
        snprintf(logname, sizeof logname, "LOGNAME=%s", pw ? pw->pw_name : "user");
        snprintf(arg0, sizeof arg0, "-%s", strrchr(shell, '/') ? strrchr(shell, '/') + 1 : shell); /* a login shell */
        snprintf(cwd, sizeof cwd, "%s", s->space->root);
        char *envp[] = { home, user, logname, shvar, "TERM=xterm-256color", "COLORTERM=truecolor", "LANG=C.UTF-8",
                         "PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin", NULL };
        char *argv[] = { arg0, NULL };
        int fd;
        pid_t pid = forkpty(&fd, NULL, NULL, &ws);
        if (pid == 0) {
            sigset_t none;
            sigemptyset(&none);
            sigprocmask(SIG_SETMASK, &none, NULL);
            for (int i = 1; i < NSIG; i++)
                signal(i, SIG_DFL);
            close_range(3, ~0U, 0);
            if (chdir(cwd) < 0 && chdir("/") < 0)
                _exit(126);
            execve(shell, argv, envp);
            _exit(127);
        }
        if (pid < 0) {
            session_error(s, id, "failed", strerror(errno));
            return;
        }
        if (!ev_is_active(&chld)) {
            ev_signal_init(&chld, on_chld, SIGCHLD);
            ev_signal_start(N.loop, &chld);
        }
        fcntl(fd, F_SETFD, FD_CLOEXEC);
        rd_set_nonblock(fd);
        t = calloc(1, sizeof *t);
        t->id = ++last_id;
        t->fd = fd;
        t->pid = pid;
        snprintf(t->user, sizeof t->user, "%s", s->user);
        ev_io_init(&t->rio, on_read, fd, EV_READ);
        ev_io_init(&t->wio, on_write, fd, EV_WRITE);
        t->rio.data = t->wio.data = t;
        t->next = terms;
        terms = t;
        LOGI("terminal %u for %s", t->id, s->user);
    } else {
        ioctl(t->fd, TIOCSWINSZ, &ws);
    }
    t->s = s;
    ev_io_start(N.loop, &t->rio);
    cJSON *a = cJSON_CreateObject();
    cJSON_AddNumberToObject(a, "id", t->id);
    session_ctrl(s, msg_ack(id, a));
    show(t, rd_buf_data(&t->recent), rd_buf_avail(&t->recent));
}

int term_request(session_t *s, const char *type, long id, cJSON *d)
{
    if (strncmp(type, "term.", 5))
        return 0;
    if (!s->owner) { /* the shell can read everyone's files */
        session_error(s, id, "not_owner", "Only the owner of the NAS can use the terminal.");
        return 1;
    }
    term_t *t = find(s, (uint32_t)msg_num(d, "id", 0));
    if (!strcmp(type, "term.open")) {
        open_term(s, id, d);
    } else if (!strcmp(type, "term.list")) {
        cJSON *a = cJSON_CreateObject(), *l = cJSON_AddArrayToObject(a, "terms");
        for (t = terms; t; t = t->next)
            if (!strcmp(t->user, s->user)) {
                cJSON *e = cJSON_CreateObject();
                cJSON_AddNumberToObject(e, "id", t->id);
                cJSON_AddBoolToObject(e, "attached", t->s != NULL);
                cJSON_AddItemToArray(l, e);
            }
        session_ctrl(s, msg_ack(id, a));
    } else if (!t) {
        session_error(s, id, "gone", "That terminal has ended.");
    } else if (!strcmp(type, "term.resize")) {
        struct winsize ws = { 0 };
        size_of(d, &ws);
        ioctl(t->fd, TIOCSWINSZ, &ws);
        session_ctrl(s, msg_ack(id, NULL));
    } else if (!strcmp(type, "term.close")) {
        t->s = NULL;
        term_free(t);
        session_ctrl(s, msg_ack(id, NULL));
    } else {
        session_error(s, id, "unsupported", type);
    }
    return 1;
}

void term_data(session_t *s, const uint8_t *d, size_t n)
{
    term_t *t = s->owner && n > 4 ? find(s, rd_get_be32(d)) : NULL;
    if (!t || rd_buf_avail(&t->typed) + n > MAX_TYPED)
        return;
    rd_buf_append(&t->typed, d + 4, n - 4);
    flush_typed(t);
}

void term_resume(session_t *s)
{
    for (term_t *t = terms; t; t = t->next)
        if (t->s == s)
            ev_io_start(N.loop, &t->rio);
}

void term_drop(session_t *s)
{
    for (term_t *t = terms; t; t = t->next)
        if (t->s == s) {
            t->s = NULL;
            ev_io_start(N.loop, &t->rio);
        }
}

void term_end_all(void)
{
    while (terms) {
        terms->s = NULL;
        term_free(terms);
    }
}
