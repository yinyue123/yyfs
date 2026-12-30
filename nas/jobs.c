#include "jobs.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "rd.h"

typedef struct job {
    void (*work)(void *), (*done)(void *);
    void *arg;
    struct job *next;
} job_t;

typedef struct {
    job_t *head, **tail;
    pthread_cond_t more;
} queue_t;

static queue_t queues[Q_COUNT];
static queue_t finished;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static struct ev_loop *loop;
static ev_async wake;

static void push(queue_t *q, job_t *j)
{
    j->next = NULL;
    *q->tail = j;
    q->tail = &j->next;
}

static void *worker(void *arg)
{
    queue_t *q = arg;
    sigset_t all;
    sigfillset(&all); /* signals are for the loop */
    pthread_sigmask(SIG_BLOCK, &all, NULL);
    pthread_mutex_lock(&mu);
    for (;;) {
        while (!q->head)
            pthread_cond_wait(&q->more, &mu);
        job_t *j = q->head;
        if (!(q->head = j->next))
            q->tail = &q->head;
        pthread_mutex_unlock(&mu);
        j->work(j->arg);
        pthread_mutex_lock(&mu);
        push(&finished, j);
        ev_async_send(loop, &wake);
    }
    return NULL;
}

static void on_wake(struct ev_loop *l, ev_async *w, int revents)
{
    pthread_mutex_lock(&mu);
    job_t *j = finished.head;
    finished.head = NULL;
    finished.tail = &finished.head;
    pthread_mutex_unlock(&mu);
    while (j) {
        job_t *n = j->next;
        j->done(j->arg);
        free(j);
        j = n;
    }
}

void jobs_init(struct ev_loop *l)
{
    static const int threads[Q_COUNT] = { [Q_OPS] = 1, [Q_READ] = 3, [Q_SLOW] = 3, [Q_BT] = 1 };
    loop = l;
    finished.tail = &finished.head;
    ev_async_init(&wake, on_wake);
    ev_async_start(loop, &wake);
    for (int i = 0; i < Q_COUNT; i++) {
        queues[i].tail = &queues[i].head;
        pthread_cond_init(&queues[i].more, NULL);
        for (int k = 0; k < threads[i]; k++) {
            pthread_t t;
            if (pthread_create(&t, NULL, worker, &queues[i]) == 0)
                pthread_detach(t);
        }
    }
}

void job_run(int queue, void (*work)(void *), void (*done)(void *), void *arg)
{
    job_t *j = calloc(1, sizeof *j);
    j->work = work;
    j->done = done;
    j->arg = arg;
    pthread_mutex_lock(&mu);
    push(&queues[queue], j);
    pthread_cond_signal(&queues[queue].more);
    pthread_mutex_unlock(&mu);
}

pid_t job_spawn(char *const argv[], int fd, int dirfd, int out, int err)
{
    pid_t pid = fork();
    if (pid == 0) { /* only async-signal-safe calls from here */
        sigset_t none;
        sigemptyset(&none);
        sigprocmask(SIG_SETMASK, &none, NULL);
        setpgid(0, 0);
        setpriority(PRIO_PROCESS, 0, 10);
        if (dirfd >= 0 && fchdir(dirfd) < 0)
            _exit(127);
        int null = open("/dev/null", O_RDWR);
        dup2(null, 0);
        dup2(out >= 0 ? out : null, 1);
        dup2(err >= 0 ? err : null, 2);
        if (fd == 3)
            fcntl(3, F_SETFD, 0);
        else if (fd >= 0)
            dup2(fd, 3);
        close_range(fd >= 0 ? 4 : 3, ~0U, 0);
        execvp(argv[0], argv);
        _exit(127);
    }
    if (pid > 0)
        setpgid(pid, pid); /* whoever is first */
    return pid;
}

int job_exec(char *const argv[], int fd, int dirfd, int seconds) { return job_exec_log(argv, fd, dirfd, seconds, -1); }

int job_exec_log(char *const argv[], int fd, int dirfd, int seconds, int err)
{
    pid_t pid = job_spawn(argv, fd, dirfd, -1, err);
    int st;
    if (pid < 0)
        return -1;
    for (uint64_t end = rd_mono_ms() + (uint64_t)seconds * 1000;;) {
        pid_t r = waitpid(pid, &st, WNOHANG);
        if (r == pid)
            return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
        if (r < 0 && errno != EINTR)
            return -1;
        if (rd_mono_ms() > end) {
            kill(-pid, SIGKILL);
            kill(pid, SIGKILL);
            waitpid(pid, &st, 0);
            return -1;
        }
        nanosleep(&(struct timespec){ .tv_nsec = 5000000 }, NULL);
    }
}
