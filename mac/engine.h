/* libyyfs inside a File Provider extension: started once, with the settings the app wrote. */
#ifndef YY_ENGINE_H
#define YY_ENGINE_H

/* dir holds client.ini, status and state/. Both functions are called on other threads and must return at once.
 * 0, -EAUTH: not logged in, or -errno. */
int  engine_start(const char *dir, void (*on_change)(void), void (*on_online)(int));
void engine_stop(void); /* for good: after this only the end of the process */
int  engine_ready(int ms); /* 1: there is a list of files */
/* "anna@hub.example.com", for names of folders and domains. -1: not logged in. */
int  engine_who(const char *dir, char *out, int cap);
/* Logs in and writes client.ini. 0; 1: the account also wants a code; or -1. Why is in why. */
int  engine_login(const char *dir, const char *hub, const char *user, const char *pass, const char *code, const char *ca, char *why, int cap);
/* The address and "yyfs_session=…" for the web desktop. -1: not logged in. */
int  engine_session(const char *dir, char *hub, int hub_cap, char *session, int session_cap);
void engine_logout(const char *dir);

#endif
