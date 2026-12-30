/* Work that may wait for a disk or another program, kept off the event loop. */
#ifndef YY_JOBS_H
#define YY_JOBS_H

#include "ev.h"

enum { Q_OPS, /* one thread: changes happen in the order they were asked for */
       Q_READ, Q_SLOW, Q_COUNT };

void jobs_init(struct ev_loop *loop);
/* work runs on a thread; then done runs on the loop. */
void job_run(int queue, void (*work)(void *arg), void (*done)(void *arg), void *arg);
/* Runs a program to the end, at low priority. fd (or -1) is its descriptor 3. dirfd (or -1) is its
 * working directory. Exit status, or -1. For use on a job thread. */
int  job_exec(char *const argv[], int fd, int dirfd, int seconds);

#endif
