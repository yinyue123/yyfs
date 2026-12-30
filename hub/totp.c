/* Second factor: the codes authenticator apps show. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "hub.h"

static const char B32[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

typedef struct used {
    char user[64];
    uint64_t step;
    struct used *next;
} used_t;

static used_t *used;

void totp_new_secret(char out[33])
{
    uint8_t r[32];
    rd_random(r, sizeof r);
    for (int i = 0; i < 32; i++) /* 160 bits */
        out[i] = B32[r[i] & 31];
    out[32] = 0;
}

int totp_code(const char *secret, uint64_t step, char out[7])
{
    uint8_t key[64], msg[8], mac[20];
    size_t n = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (const char *p = secret; *p; p++) {
        const char *c = strchr(B32, *p >= 'a' && *p <= 'z' ? *p - 32 : *p);
        if (!c || n == sizeof key)
            return -1;
        acc = acc << 5 | (uint32_t)(c - B32);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            key[n++] = (uint8_t)(acc >> bits);
        }
    }
    if (n < 10)
        return -1;
    for (int i = 0; i < 8; i++)
        msg[i] = (uint8_t)(step >> (56 - 8 * i));
    rd_hmac_sha1(key, n, msg, 8, mac);
    uint32_t v = rd_get_be32(mac + (mac[19] & 15)) & 0x7fffffff;
    snprintf(out, 7, "%06u", v % 1000000);
    return 0;
}

int totp_check(const char *user, const char *secret, const char *code)
{
    uint64_t t = rd_now_ms() / 30000, hit = 0;
    if (strlen(code) != 6)
        return 0;
    for (uint64_t s = t - 1; s <= t + 1; s++) { /* clocks may be half a minute apart */
        char want[7];
        unsigned diff = 0;
        if (totp_code(secret, s, want) < 0)
            return 0;
        for (int i = 0; i < 6; i++)
            diff |= (unsigned)(want[i] ^ code[i]);
        if (!diff)
            hit = s;
    }
    if (!hit)
        return 0;
    used_t *u = used;
    while (u && strcmp(u->user, user))
        u = u->next;
    if (u && u->step >= hit)
        return 0; /* seen over a shoulder: each code works once */
    if (!u) {
        u = calloc(1, sizeof *u);
        snprintf(u->user, sizeof u->user, "%s", user);
        u->next = used;
        used = u;
    }
    u->step = hit;
    return 1;
}
