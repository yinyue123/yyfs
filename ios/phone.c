#include "phone.h"

#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "account.h"
#include "blocks.h"
#include "cJSON.h"
#include "conf.h"
#include "net.h"
#include "rd.h"

static struct {
    char conf[420];
    void (*online)(int);
    void (*changed)(const char *);
} P;

static void on_known(const char *nas, const char *fingerprint) /* from now on only this NAS with this key */
{
    rd_conf_write(P.conf, "nas", "id", nas);
    rd_conf_write(P.conf, "known_nas", nas, fingerprint);
}

static void on_online(int online) { P.online(online); }

static void on_changed(cJSON *d)
{
    char *t = cJSON_PrintUnformatted(d);
    cJSON_Delete(d);
    if (t)
        P.changed(t);
    free(t);
}

int phone_start(const char *dir, void (*online)(int), void (*changed)(const char *))
{
    account_t a = { 0 };
    snprintf(a.conf, sizeof a.conf, "%.380s/client.ini", dir);
    if (account_load(&a) < 0)
        return -1;
    rd_conf_t *c = rd_conf_load(a.conf, NULL);
    if (!c)
        return -1;
    signal(SIGPIPE, SIG_IGN);
    snprintf(P.conf, sizeof P.conf, "%s", a.conf);
    P.online = online;
    P.changed = changed;
    net_conf_t n = { .on_known = on_known, .on_online = on_online, .on_changed = on_changed };
    snprintf(n.hub, sizeof n.hub, "%s", a.hub);
    snprintf(n.cookie, sizeof n.cookie, "%s", a.cookie);
    snprintf(n.ca, sizeof n.ca, "%s", a.ca);
    snprintf(n.nas, sizeof n.nas, "%s", rd_conf_get(c, "nas", "id", ""));
    snprintf(n.known, sizeof n.known, "%s", n.nas[0] ? rd_conf_get(c, "known_nas", n.nas, "") : "");
    rd_conf_free(c);
    return net_start(&n);
}

void phone_stop(void) { net_stop(); }
int  phone_wait(int ms) { return net_wait(ms); }
void phone_poke(void) { net_poke(); }
void phone_moved(void) { net_moved(); }

void phone_status(char *path, int pcap, char *problem, int cap)
{
    char nas[64];
    net_status(path, (size_t)pcap, nas, sizeof nas, problem, (size_t)cap);
}

static cJSON *for_path(const char *path)
{
    cJSON *d = cJSON_CreateObject();
    cJSON_AddStringToObject(d, "path", path);
    return d;
}

static double number(const cJSON *d, const char *k)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(d, k);
    return cJSON_IsNumber(v) ? v->valuedouble : 0;
}

int phone_tree(char **json, double *total, double *free_bytes, char *why, int cap)
{
    uint8_t *mem = NULL;
    size_t n = 0;
    cJSON *ack = NULL;
    int r = net_read("fs.tree", NULL, -1, 0, &mem, &n, &ack, why, (size_t)cap);
    if (r != NET_OK)
        return r;
    *total = number(ack, "total");
    *free_bytes = number(ack, "free");
    cJSON_Delete(ack);
    *json = malloc(n + 1);
    memcpy(*json, mem, n);
    (*json)[n] = 0;
    free(mem);
    return 0;
}

int phone_read(const char *path, int preview, int64_t from, int64_t len, uint8_t **mem, size_t *n, char *why, int cap)
{
    cJSON *d = for_path(path);
    if (preview)
        cJSON_AddNumberToObject(d, "preview", preview);
    if (from)
        cJSON_AddNumberToObject(d, "offset", (double)from);
    if (len >= 0)
        cJSON_AddNumberToObject(d, "length", (double)len);
    return net_read("fs.read", d, -1, 0, mem, n, NULL, why, (size_t)cap);
}

int phone_fetch(const char *path, int fd, char *why, int cap)
{
    return net_read("fs.read", for_path(path), fd, 0, NULL, NULL, NULL, why, (size_t)cap);
}

static void digest_of(const uint8_t *recs, size_t n, char out[65])
{
    uint8_t h[32];
    rd_sha256(recs, n * YY_REC, h);
    rd_hex(h, 32, out);
}

int phone_send(const char *path, int fd, int64_t mtime, int64_t base, const char *same, int64_t *sent, const int *stop,
               char digest[65], char *placed, int pcap, char *why, int cap)
{
    struct stat st;
    size_t n = 0;
    uint8_t *recs = NULL;
    snprintf(placed, (size_t)pcap, "%s", path);
    if (fstat(fd, &st) < 0 || (st.st_size && !(recs = yy_blocks_of(fd, st.st_size, &n, stop)))) {
        snprintf(why, (size_t)cap, "%s", *stop ? "Stopped." : "The photo cannot be read.");
        return *stop ? NET_LOST : NET_NO;
    }
    digest_of(recs, n, digest);
    if (same[0] && !strcmp(same, digest)) {
        free(recs);
        return 1;
    }
    cJSON *d = for_path(path), *node = NULL;
    cJSON_AddNumberToObject(d, "mtime", (double)mtime);
    cJSON_AddNumberToObject(d, "base", (double)base);
    int r = net_write(d, fd, st.st_size, recs, n, &node, sent, stop, why, (size_t)cap);
    const cJSON *p = cJSON_GetArrayItem(node, 0);
    if (r == NET_OK && cJSON_IsString(p))
        snprintf(placed, (size_t)pcap, "%s", p->valuestring);
    cJSON_Delete(node);
    free(recs);
    return r;
}

int phone_preview(const char *path, int px, int64_t mtime, int fd, char *why, int cap)
{
    struct stat st;
    cJSON *node = NULL;
    if (fstat(fd, &st) < 0)
        return NET_NO;
    cJSON *d = for_path(path);
    cJSON_AddNumberToObject(d, "mtime", (double)mtime);
    cJSON_AddNumberToObject(d, "px", px);
    int r = net_write(d, fd, st.st_size, NULL, 0, &node, NULL, NULL, why, (size_t)cap);
    cJSON_Delete(node);
    return r;
}

int phone_check(const char *path, const char *digest, char *why, int cap)
{
    uint8_t *recs = NULL;
    size_t bytes = 0;
    char now[65];
    cJSON *d = for_path(path);
    cJSON_AddBoolToObject(d, "check", 1);
    int r = net_read("fs.blocks", d, -1, 0, &recs, &bytes, NULL, why, (size_t)cap);
    if (r != NET_OK)
        return r;
    digest_of(recs, bytes / YY_REC, now);
    free(recs);
    return !strcmp(now, digest);
}

int phone_call(const char *type, const char *json, char *why, int cap)
{
    return net_call(type, cJSON_Parse(json), NULL, why, (size_t)cap);
}
