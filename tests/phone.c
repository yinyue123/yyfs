/* The library of the iPhone app, without an iPhone: phone FOLDER COMMAND..., see tests/backend.mjs. */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "../ios/phone.h"
#include "plat.h"
#include "rd.h"

static volatile int listed;
static void online(int on) { listed = on; }
static void changed(const char *json) { (void)json; }

int main(int argc, char **argv)
{
    char why[300] = "", digest[65] = "", at[3200];
    int r = -9, stop = 0;
    if (argc < 4 || phone_start(argv[1], online, changed) < 0 || !phone_wait(20000))
        return 9;
    const char *cmd = argv[2], *path = argv[3];
    int fd = argc > 4 ? open(argv[4], O_RDONLY) : -1;
    if (!strcmp(cmd, "send")) { /* PATH FILE MTIME BASE SAME */
        int64_t sent = 0;
        r = phone_send(path, fd, atoll(argv[5]), atoll(argv[6]), argv[7], &sent, &stop, digest, at, sizeof at, why, sizeof why);
        printf("%d %s %s %lld\n", r, digest, at, (long long)sent);
    } else if (!strcmp(cmd, "preview")) { /* PATH FILE MTIME PX */
        printf("%d\n", r = phone_preview(path, atoi(argv[6]), atoll(argv[5]), fd, why, sizeof why));
    } else if (!strcmp(cmd, "check")) { /* PATH "" DIGEST */
        printf("%d\n", r = phone_check(path, argv[5], why, sizeof why));
    } else if (!strcmp(cmd, "read")) { /* PATH "" PREVIEW FROM LENGTH */
        uint8_t *m = NULL;
        size_t n = 0;
        r = phone_read(path, atoi(argv[5]), atoll(argv[6]), atoll(argv[7]), &m, &n, why, sizeof why);
        if (r == 0)
            fwrite(m, 1, n, stdout);
        free(m);
    } else if (!strcmp(cmd, "frozen")) { /* waits until someone stopped this process for a while, as iOS does: ms until the NAS answers again */
        uint64_t last = rd_now_ms(), t;
        char *list = NULL;
        double a, b;
        printf("ready\n");
        fflush(stdout);
        for (; (t = rd_now_ms()) - last < 5000; last = t)
            rd_sleep_ms(100);
        while ((r = phone_tree(&list, &a, &b, why, sizeof why)) != 0 && rd_now_ms() - t < 90000)
            rd_sleep_ms(50);
        printf("%d %d\n", r, (int)(rd_now_ms() - t));
        free(list);
    } else if (!strcmp(cmd, "again")) { /* logs out and in: the connection starts a second time */
        phone_stop();
        listed = 0;
        r = phone_start(argv[1], online, changed) == 0 && phone_wait(20000) && listed ? 0 : 1;
        printf("%d\n", r);
    }
    fprintf(stderr, "%s\n", why);
    phone_stop();
    return r < 0;
}
