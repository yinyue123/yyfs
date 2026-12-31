/* The settings file ~/.config/yyfs/client.ini, and requests to the hub's web address. */
#ifndef YY_ACCOUNT_H
#define YY_ACCOUNT_H

#include <stddef.h>

#include "cJSON.h"

typedef struct {
    char conf[400], hub[300], cookie[256], ca[256];
    const char *prog; /* for messages; NULL: print nothing, a window shows why */
    char why[300];
    int need_code;    /* the password is right, and this account also wants a code */
} account_t;

int    account_fail(account_t *a, const char *m); /* prints it; 1 */
int    account_load(account_t *a);                      /* 0, or -1: not logged in */
/* Takes body. NULL after printing what went wrong. */
cJSON *account_api(account_t *a, const char *method, const char *path, cJSON *body, char *cookie_out, size_t cap);
void   account_ask(const char *prompt, char *out, size_t cap, int hidden);
/* The same with everything given; code is "" unless need_code asked for it. 0, or -1 and a->why. */
int    account_enter(account_t *a, const char *hub, const char *user, const char *pass, const char *code, const char *ca);
int    account_login(account_t *a, const char *hub, const char *user, const char *ca); /* asks; an exit code */

#endif
