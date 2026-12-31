/* Files as lists of blocks, cut where the contents say so: a change in the middle of a file
 * leaves the blocks before and after it as they were. Both sides cut the same way. */
#ifndef YY_BLOCKS_H
#define YY_BLOCKS_H

#include <stddef.h>
#include <stdint.h>

#define YY_REC 36 /* one block in a list: length (32 bits, big-endian), SHA-256 */
#define YY_BLOCK_MAX (4u * 1024 * 1024)
#define YY_LIST_MAX (64u * 1024 * 1024)

/* Reads the whole file, which must have this size. A malloc'd list of *n records, or NULL (errno; EAGAIN = the
 * size is another one by now). *stop, if given, ends it early. */
uint8_t *yy_blocks_of(int fd, int64_t size, size_t *n, const volatile int *stop);
/* Whether a list can be right for a file of this size. */
int      yy_blocks_ok(const uint8_t *recs, size_t n, int64_t size);

/* Finds a block by its hash: where it starts in the file the list belongs to, or -1. */
typedef struct yy_find yy_find_t;
yy_find_t *yy_find_new(const uint8_t *recs, size_t n); /* keeps recs */
int64_t    yy_find(const yy_find_t *f, const uint8_t rec[YY_REC]);
void       yy_find_free(yy_find_t *f);

/* A path on the NAS: "/a/b", UTF-8, no "..", no ".yyfs". */
int yy_path_ok(const char *path);
int yy_utf8_ok(const char *s);

#endif
