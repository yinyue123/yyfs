/* What File Provider needs from libyyfs/store.c, without a NAS: lasting ids, the history, writing whole files. */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#include "plat.h"
#include "rd.h"
#include "store.h"

static char dir[200], place[40];
static int failed, seen, gone;
static volatile int calls;
static uint64_t ids[8];

static void check(const char *what, int ok)
{
    printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    failed += !ok;
}

static void on_change(void) { calls++; }

static void up(void)
{
    yy_conf_t c = { .cache_bytes = 1e9, .keep_s = 1e6, .on_change = on_change };
    snprintf(c.state, sizeof c.state, "%s", dir);
    if (yy_start(&c) < 0)
        exit(1);
}

static uint64_t id(const char *path)
{
    yy_info_t i = { 0 };
    return yy_stat(path, &i) == 0 ? i.ino : 0;
}

static void one(void *ud, uint64_t ino, const char *path, const yy_info_t *i)
{
    seen += i != NULL;
    gone += i == NULL;
    if (ud && i)
        snprintf(ud, 300, "%s", path);
}

static int changes(char *last)
{
    seen = gone = 0;
    return yy_changes(place, one, last, place);
}

/* Each part runs in a process of its own, as after a restart. */
static void part(int (*fn)(void))
{
    fflush(stdout);
    int st = 0, fd[2];
    if (pipe(fd) < 0)
        exit(1);
    pid_t p = fork();
    if (!p) {
        up();
        int r = fn();
        if (write(fd[1], place, sizeof place) < 0 || write(fd[1], ids, sizeof ids) < 0)
            r = 1;
        fflush(stdout);
        _exit(r);
    }
    waitpid(p, &st, 0);
    if (read(fd[0], place, sizeof place) < 0 || read(fd[0], ids, sizeof ids) < 0)
        exit(1);
    close(fd[0]);
    close(fd[1]);
    failed += WIFEXITED(st) ? WEXITSTATUS(st) : 100;
}

static int source(const char *text)
{
    char f[300];
    snprintf(f, sizeof f, "%s/src", dir);
    int fd = open(f, O_RDWR | O_CREAT | O_TRUNC, 0600);
    if (write(fd, text, strlen(text)) < 0)
        exit(1);
    return fd;
}

static int first(void)
{
    char last[300] = "", path[300], text[20] = "";
    yy_info_t i;
    failed = 0;
    yy_place(place);
    ids[0] = id("/Documents");
    ids[1] = id("/Documents/a.txt");
    check("everything has an id of its own", ids[0] && ids[1] && ids[0] != ids[1] && id("/") == 1);
    check("and is found by it", yy_by_id(ids[1], path, sizeof path, &i) == 0 && !strcmp(path, "/Documents/a.txt") && i.up == ids[0] && i.size == 5);
    check("the root too", yy_by_id(1, path, sizeof path, &i) == 0 && !strcmp(path, "/") && i.dir && !i.up);
    check("nothing has changed", changes(NULL) == 0 && !seen && !gone);
    calls = 0;
    yy_rename("/Documents/a.txt", "/Documents/b.txt", 1);
    check("a moved file is the same file", id("/Documents/b.txt") == ids[1] && calls);
    check("and is in the history", changes(last) == 0 && seen == 1 && !gone && !strcmp(last, "/Documents/b.txt"));
    int fd = source("new contents");
    check("a file is written at once", yy_put("/Documents/a.txt", fd, 0, 1600000000000, 0) == 0 && yy_stat("/Documents/a.txt", &i) == 0 && i.size == 12 && i.mtime == 1600000000000);
    ids[2] = i.ino;
    check("another file with an old name is another file", ids[2] && ids[2] != ids[1]);
    check("it waits for the NAS", yy_waiting("/Documents/a.txt") && !yy_waiting("/Documents/b.txt"));
    check("a new file does not replace one", yy_put("/Documents/a.txt", fd, 0, 1, 0) == -EEXIST);
    yy_file_t *f;
    check("and it can be read", yy_open("/Documents/a.txt", 0, 0, &f) == 0 && yy_read(f, text, sizeof text, 0) == 12 && !strcmp(text, "new contents"));
    yy_close(f);
    ids[3] = id("/Documents/old");
    yy_unlink("/Documents/old");
    check("a removed file is reported as gone", changes(NULL) == 0 && gone == 1 && seen == 1);
    yy_stop();
    return failed;
}

static int second(void)
{
    char last[300] = "";
    failed = 0;
    if (getenv("V"))
        printf("%llu %llu %llu, before %llu %llu %llu, old %llu\n", (unsigned long long)id("/Documents"), (unsigned long long)id("/Documents/b.txt"), (unsigned long long)id("/Documents/a.txt"),
               (unsigned long long)ids[0], (unsigned long long)ids[1], (unsigned long long)ids[2], (unsigned long long)id("/Documents/old"));
    check("ids are the same after a restart", id("/Documents") == ids[0] && id("/Documents/b.txt") == ids[1] && id("/Documents/a.txt") == ids[2] && !id("/Documents/old"));
    int r = changes(last);
    check("the history goes on", r == 0 && !gone && seen <= 1 && (!seen || !strcmp(last, "/Documents/a.txt")));
    char next[40];
    check("an unknown place is refused", yy_changes("0123456789abcdef-1", one, NULL, next) == -ESTALE && yy_changes("", one, NULL, next) == -ESTALE);
    rd_sleep_ms(500); /* the list is written now, and the next time in some seconds */
    yy_mkdir("/Documents/dir");
    yy_place(place);
    return failed; /* stopped without yy_stop, before the list was written */
}

static int third(void)
{
    failed = 0;
    int r = changes(NULL);
    check("after a crash nothing is left out", r == -ESTALE);
    check("and what was done is still there", id("/Documents/dir") != 0 && id("/Documents/b.txt") == ids[1]);
    yy_stop();
    return failed;
}

int main(void)
{
    char f[300];
    rd_log_init("keep", RD_LOG_ERR);
    snprintf(dir, sizeof dir, "%s/yyfs-keep-XXXXXX", getenv("TMPDIR") ? getenv("TMPDIR") : "/tmp");
    if (!mkdtemp(dir))
        return 1;
    snprintf(f, sizeof f, "%s/tree", dir);
    FILE *t = fopen(f, "w"); /* as written by the version before this one */
    fputs("{\"n\":0,\"total\":1000,\"free\":500}\n[\"/Documents\",-1,1500000000000]\n[\"/Documents/a.txt\",5,1500000000000]\n[\"/Documents/old\",3,1500000000000,null,1]\n", t);
    fclose(t);
    part(first);
    part(second);
    part(third);
    snprintf(f, sizeof f, "rm -rf '%s'", dir);
    if (system(f))
        failed++;
    printf("%d failed\n", failed);
    return failed != 0;
}
