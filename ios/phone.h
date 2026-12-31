/* The connection to the NAS for the iPhone app. The calls block: not on the main thread.
 * They return 0, or NET_LOST (-1: not connected, try again later) or NET_NO (-2: refused), with why. */
#ifndef YY_PHONE_H
#define YY_PHONE_H

#include <stddef.h>
#include <stdint.h>

int  phone_start(const char *dir, void (*online)(int), void (*changed)(const char *json)); /* both on another thread */
void phone_stop(void);
int  phone_wait(int ms); /* 1: connected */
void phone_moved(void); /* on another network now */
void phone_status(char *path, int pcap, char *problem, int cap);

int  phone_tree(char **json, double *total, double *free_bytes, char *why, int cap); /* free() json */
/* preview: 0, 400 or 2048. len -1: all. free() mem. */
int  phone_read(const char *path, int preview, int64_t from, int64_t len, uint8_t **mem, size_t *n, char *why, int cap);
int  phone_fetch(const char *path, int fd, char *why, int cap);
/* A file to the NAS. Goes on where it was interrupted. base: the mtime of the version it replaces, 0 = a new file.
 * 1: nothing was sent, since digest came out as same ("" = send anyway). placed: where it is now.
 * digest identifies the contents, for phone_check. *stop ends it, after phone_poke. */
int  phone_send(const char *path, int fd, int64_t mtime, int64_t base, const char *same, int64_t *sent, const int *stop,
                char digest[65], char *placed, int pcap, char *why, int cap);
void phone_poke(void);
int  phone_preview(const char *path, int px, int64_t mtime, int fd, char *why, int cap);
/* The NAS reads the file from its disk. 1: it has these contents, 0: it does not. */
int  phone_check(const char *path, const char *digest, char *why, int cap);
int  phone_call(const char *type, const char *json, char *why, int cap); /* fs.mkdir, fs.move, … */

#endif
