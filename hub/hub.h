/* yyfs-hub: login, signaling, STUN and TURN on a public server. It introduces clients to
 * their NAS and relays packets when it must; it never sees files. */
#ifndef YY_HUB_H
#define YY_HUB_H

#include <unistd.h>

#include "cJSON.h"
#include "conf.h"
#include "ev.h"
#include "plat.h"
#include "rd.h"
#include "ws.h"

enum { CONN_HTTP, CONN_WS, CONN_TURN };
enum { ROLE_NONE, ROLE_CLIENT, ROLE_NAS };

typedef struct device device_t;
typedef struct conn conn_t;

struct conn {
    ev_io rio, wio;
    int fd;
    char ip[INET6_ADDRSTRLEN];
    struct sockaddr_storage peer;
    rd_buf_t in, out;
    int kind, role;
    int close_after_write, doomed;
    int file_fd;       /* static file being sent (sendfile(), or read into out on TLS) */
    off_t file_off, file_end;
    ws_asm_t wsa;
    void *ssl;         /* TLS state on HTTPS connections (tls.c), else NULL */
    int tls;           /* accepted on the HTTPS listener */
    int turn_only;     /* accepted on the TURN over TCP listener */
    int ssl_rd_wants_w, ssl_wr_wants_r; /* TLS read blocked on writability / write on readability */
    ev_tstamp opened, last_rx;
    char user[64];     /* client: user name; NAS: device id */
    char login[33];    /* client: its login session */
    device_t *dev;     /* NAS: its device */
    conn_t *prev, *next;
};

struct device {
    char *id, *name, *owner;
    conn_t *conn;
    cJSON *hello;
};

typedef struct {
    int fd, tls, turn_only;
    ev_io io;
} listener_t;

typedef struct {
    struct ev_loop *loop;
    rd_conf_t *conf;
    const char *conf_path;
    listener_t listeners[3]; /* [http] listen, [tls] listen, [turn] listen (TCP) */
    int nlisteners;
    ev_timer ping_timer, sweep_timer;
    ev_signal sig_hup, sig_term, sig_int;
    conn_t *conns;
    device_t **devices;
    int ndevices;
    char state_dir[256]; /* [server] state_dir: logins, TURN lists, ACME files */
    int session_days, max_failed, lockout_sec, ping_s, timeout_s;
    char *web_root, *origins, *host, *turn_urls, *turn_secret;
    int turn_ttl_min;
    char *tls_listen, *tls_cert, *tls_key;
    int tls_port, tls_redirect;
} hub_t;

extern hub_t S;

/* http.c */
void conn_send(conn_t *c, const void *data, size_t n);
void conn_close(conn_t *c);
void http_respond(conn_t *c, int status, const char *ctype, const void *body, size_t n, const char *extra_headers);
void http_json(conn_t *c, int status, cJSON *body, const char *extra_headers); /* frees body */
void http_error(conn_t *c, int status, const char *code, const char *text);
void ws_send_json(conn_t *c, cJSON *m); /* frees m */
int  hub_listen(const char *addr, int tls, int turn_only);
void hub_tick_ping(void);

struct phr_header;
typedef struct {
    const char *method, *path, *query;
    size_t method_len, path_len, query_len;
    struct phr_header *headers;
    size_t nheaders;
    const uint8_t *body;
    size_t body_len;
} http_req_t;

const char *req_header(const http_req_t *r, const char *name, size_t *len);
int         req_is(const http_req_t *r, const char *method, const char *path);
int         http_origin_ok(const http_req_t *r); /* no Origin, or this host, or [http] allowed_origins */

/* auth.c: passwords and one-time codes, login sessions, the per-IP lockout */
char       *auth_hash_password(const char *password); /* malloc'd bcrypt hash */
int         auth_name_ok(const char *name);           /* letters, digits, . - _, up to 40 */
const char *auth_cookie_session(const http_req_t *r, char *name_out, size_t name_cap);
int         auth_basic_device(const http_req_t *r, conn_t *c, char *name_out, size_t name_cap); /* 1 ok, 0 bad, -1 none, -2 locked */
void        auth_login_request(conn_t *c, const http_req_t *r);
void        auth_log_in(conn_t *c, const char *name); /* a new session, as the answer */
void        auth_logout(conn_t *c, const char *id);
int         auth_session_live(const char *id);
void        auth_sweep(void);
void        auth_save(void);
void        auth_load(void);
int         auth_fail(conn_t *c);
int         auth_locked(conn_t *c);

/* totp.c (RFC 6238: SHA-1, 6 digits, 30 s) */
void totp_new_secret(char out[33]);                       /* base32 */
int  totp_code(const char *secret, uint64_t step, char out[7]); /* 0, or -1 for a bad secret */
int  totp_check(const char *user, const char *secret, const char *code); /* 1 ok; each code works once */

/* hub.c */
void      hub_init_devices(void);
device_t *hub_device(const char *id);
device_t *hub_add_device(const char *id, const char *name, const char *owner);
void      hub_device_changed(device_t *d); /* tells the clients of its people */
void      hub_remove_device(device_t *d);
cJSON    *hub_device_json(const device_t *d, const char *user); /* as this user may see it */
void      hub_end_user(device_t *d, const char *user); /* no longer allowed: ends their sessions */
void      hub_client_open(conn_t *c);
void      hub_nas_open(conn_t *c);
void      hub_on_message(conn_t *c, cJSON *m);
void      hub_conn_closed(conn_t *c);
void      hub_drop_login(const char *login); /* closes its connections */
int       hub_turn_user_live(const char *turn_user);
void      hub_tick_sessions(void); /* ends those nobody came back to */
void      hub_turn_api(conn_t *c, const http_req_t *r, const char *user); /* /api/v1/turn: the user's own servers */

/* family.c: other people on a NAS */
int  family_member(const char *device, const char *user);
int  family_api(conn_t *c, const http_req_t *r, const char *user); /* 0: not one of its requests */
void family_join(conn_t *c, const http_req_t *r);
void family_json(const char *device, cJSON *out);
void family_forget(const char *device);

/* tls.c: HTTPS on the [tls] listener (mbedTLS) */
enum { TLS_AGAIN = -2 };
int     tls_load(const char *cert_file, const char *key_file); /* (re)loads; 0 ok, keeps the old one on error */
int     tls_ready(void);
int     tls_conn_start(conn_t *c);
/* > 0 bytes, 0 = closed, TLS_AGAIN = wait (sets c->ssl_rd_wants_w / c->ssl_wr_wants_r), -1 = error */
ssize_t tls_read(conn_t *c, void *buf, size_t n);
int       tls_pending(conn_t *c);
ssize_t tls_write(conn_t *c, const void *buf, size_t n);
void    tls_conn_free(conn_t *c);

/* acme.c: automatic certificates ([acme] domains) */
int  acme_start(void);
void cloudflare_config(void);
const cJSON *cloudflare_servers(void);
void acme_reload(void);
int  acme_challenge(const char *token, size_t token_len, char *out, size_t cap);

/* main.c */
int  hub_conf_set(const char *sec, const char *key, const char *val); /* writes the file, reloads */

/* enroll.c: adding a NAS with a one-time code */
void enroll_public(conn_t *c, const http_req_t *r);                /* POST /api/v1/enroll: the code is the proof */
int  enroll_api(conn_t *c, const http_req_t *r, const char *user); /* 1 if handled */

/* turn.c: STUN and TURN, over UDP, TCP and TLS */
int  turn_start(void);
void turn_on_stream(conn_t *c);    /* c->in has new bytes */
void turn_conn_closed(conn_t *c);

#endif
