/* Paths: 0 is our own UDP socket, 1…n are the relays. A pair is a path and a remote
 * candidate. One 20 ms tick paces checks, retransmissions and consent. */
#include "ice.h"

#include <ifaddrs.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "plat.h"
#include "rd.h"
#include "stun.h"
#include "turnc.h"

#define MAX_LOCAL 24
#define MAX_REMOTE 32
#define MAX_RELAYS 6
#define MAX_PAIRS 128
#define TICK 0.02
#define DIRECT_GRACE 2.0 /* how long a relayed pair that works waits for a direct one still being checked */
#define GATHER_MAX 8.0

enum { C_HOST, C_SRFLX, C_PRFLX, C_RELAY };
static const char *CTYPE[] = { "host", "srflx", "prflx", "relay" };
static const int TYPE_PREF[] = { 126, 100, 110, 0 };
static const char *PATH_NAME[] = { "relay/udp", "relay/tcp", "relay/tls" };

enum { P_WAITING, P_INPROGRESS, P_SUCCEEDED, P_FAILED };

typedef struct {
    int type, path;
    struct sockaddr_storage addr;
    uint32_t prio;
} lcand_t;

typedef struct {
    int type;
    struct sockaddr_storage addr;
    uint32_t prio;
} rcand_t;

typedef struct {
    int path, remote, state, tries, nominating, use, triggered; /* use: the far end nominated it */
    uint64_t prio;
    uint8_t tid[12];
    ev_tstamp next_tx, sent_at;
    int rtt_ms;
    struct sockaddr_storage seen; /* where our checks come from, says the far end */
} pair_t;

struct ice {
    struct ev_loop *loop;
    ice_cb_t cb;
    void *ud;
    int fd, controlling, force_relay, freeing;
    ev_io io;
    ev_timer tick;
    char ufrag[9], pwd[25], rufrag[64], rpwd[128];
    uint64_t tiebreak;
    lcand_t local[MAX_LOCAL];
    rcand_t remote[MAX_REMOTE];
    pair_t pairs[MAX_PAIRS];
    turnc_t *relays[MAX_RELAYS];
    int nlocal, nremote, npairs, nrelays;
    int selected, state, gathering, gather_done;
    /* server-reflexive address */
    char stun_host[256];
    int stun_port, stun_state, stun_tries; /* 0 none, 1 looking up, 2 asking, 3 done or given up */
    resolve_t *stun_res;
    struct sockaddr_storage stun;
    uint8_t stun_tid[12], consent_tid[12];
    ev_tstamp stun_tx, gather_deadline, nominate_at, consent_rx, consent_tx, checking_since, first_ok;
};

static ev_tstamp now(const ice_t *ice) { return ev_now(ice->loop); }

static void set_state(ice_t *ice, int st)
{
    static const char *names[] = { "new", "checking", "connected", "disconnected", "failed" };
    if (ice->state == st)
        return;
    ice->state = st;
    LOGD("ice %s: %s", ice->ufrag, names[st]);
    ice->cb.on_state(ice->ud, ice, st);
}

static void rand_str(char *out, size_t n)
{
    static const char a[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/";
    uint8_t r[64];
    rd_random(r, n);
    for (size_t i = 0; i < n; i++)
        out[i] = a[r[i] & 63];
    out[n] = 0;
}

static int send_path(ice_t *ice, int path, const struct sockaddr_storage *to, const void *d, size_t n)
{
    if (path)
        return turnc_send(ice->relays[path - 1], to, d, n);
    return ice->fd < 0 || sendto(ice->fd, d, n, MSG_NOSIGNAL, (const struct sockaddr *)to, addr_len(to)) < 0 ? -1 : 0;
}

/* ---------------- candidates ---------------- */

static uint32_t cand_prio(int type, int local_pref) { return (uint32_t)TYPE_PREF[type] << 24 | (uint32_t)local_pref << 8 | 255; }

static void trickle(ice_t *ice, const lcand_t *c)
{
    char ip[INET6_ADDRSTRLEN], line[300], a[64];
    inet_ntop(AF_INET, &((const struct sockaddr_in *)&c->addr)->sin_addr, ip, sizeof ip);
    addr_str(&c->addr, a, sizeof a);
    uint32_t found = stun_crc32((const uint8_t *)a, strlen(a)) ^ (uint32_t)(c->type | c->path << 8);
    snprintf(line, sizeof line, "candidate:%u 1 udp %u %s %d typ %s%s ufrag %s", found, c->prio, ip, addr_port(&c->addr),
             CTYPE[c->type], c->type == C_HOST ? "" : " raddr 0.0.0.0 rport 0", ice->ufrag);
    LOGD("ice %s: local %s", ice->ufrag, line);
    ice->cb.on_candidate(ice->ud, ice, line);
}

static void add_pair(ice_t *ice, int path, int ri)
{
    uint32_t lp = 0;
    for (int i = 0; i < ice->npairs; i++)
        if (ice->pairs[i].path == path && ice->pairs[i].remote == ri)
            return;
    for (int i = 0; i < ice->nlocal; i++)
        if (ice->local[i].path == path)
            lp = RD_MAX(lp, ice->local[i].prio);
    if (!lp || ice->npairs == MAX_PAIRS)
        return;
    pair_t *p = &ice->pairs[ice->npairs++];
    memset(p, 0, sizeof *p);
    p->path = path;
    p->remote = ri;
    uint64_t g = ice->controlling ? lp : ice->remote[ri].prio, d = ice->controlling ? ice->remote[ri].prio : lp;
    p->prio = (RD_MIN(g, d) << 32) + 2 * RD_MAX(g, d) + (g > d);
    if (ice->state == ICE_NEW && ice->rufrag[0]) {
        ice->checking_since = now(ice);
        set_state(ice, ICE_CHECKING);
    }
}

static void add_pairs(ice_t *ice)
{
    for (int r = 0; r < ice->nremote; r++)
        for (int p = 0; p <= ice->nrelays; p++)
            add_pair(ice, p, r); /* a path without a local candidate yet is skipped */
}

static void add_local(ice_t *ice, int type, int path, const struct sockaddr_storage *a)
{
    if (a->ss_family != AF_INET || ice->nlocal == MAX_LOCAL)
        return;
    for (int i = 0; i < ice->nlocal; i++)
        if (ice->local[i].path == path && addr_equal(&ice->local[i].addr, a))
            return;
    lcand_t *c = &ice->local[ice->nlocal];
    c->type = type;
    c->path = path;
    c->addr = *a;
    /* among relays: UDP before TCP before TLS, then the order of the list */
    int pref = path ? 30000 - 10000 * turnc_transport(ice->relays[path - 1]) - path : 65535 - ice->nlocal;
    c->prio = cand_prio(type, pref);
    ice->nlocal++;
    trickle(ice, c);
    add_pairs(ice);
}

static int find_remote(const ice_t *ice, const struct sockaddr_storage *a)
{
    for (int i = 0; i < ice->nremote; i++)
        if (addr_equal(&ice->remote[i].addr, a))
            return i;
    return -1;
}

static int add_remote(ice_t *ice, int type, const struct sockaddr_storage *a, uint32_t prio)
{
    int i = find_remote(ice, a);
    if (i >= 0 && ice->remote[i].type == C_PRFLX)
        ice->remote[i].type = type; /* a check was faster than its announcement */
    if (i >= 0 || a->ss_family != AF_INET || ice->nremote == MAX_REMOTE)
        return i;
    rcand_t *r = &ice->remote[ice->nremote++];
    r->type = type;
    r->addr = *a;
    r->prio = prio;
    add_pairs(ice);
    return ice->nremote - 1;
}

void ice_add_remote(ice_t *ice, const char *cand)
{
    if (!strncmp(cand, "a=", 2))
        cand += 2;
    char proto[16], ip[256], typ[16], ctype[16];
    unsigned comp, prio;
    int port;
    if (sscanf(cand, "candidate:%*63s %u %15s %u %255s %d %15s %15s", &comp, proto, &prio, ip, &port, typ, ctype) != 7 ||
        strcmp(typ, "typ") || comp != 1 || !rd_streq_nocase(proto, "udp"))
        return;
    struct sockaddr_storage a;
    if (addr_parse(ip, port, &a) < 0)
        return; /* a browser's .local name: its checks reach us and show the address (prflx) */
    int t = !strcmp(ctype, "host") ? C_HOST : !strcmp(ctype, "srflx") ? C_SRFLX : !strcmp(ctype, "relay") ? C_RELAY : C_PRFLX;
    add_remote(ice, t, &a, prio);
}

/* ---------------- gathering ---------------- */

static void check_gathered(ice_t *ice)
{
    if (ice->gather_done || !ice->gathering)
        return;
    int busy = ice->stun_state == 1 || ice->stun_state == 2;
    for (int i = 0; i < ice->nrelays; i++)
        busy |= turnc_state(ice->relays[i]) == TURNC_WAITING;
    if (!busy || now(ice) > ice->gather_deadline) {
        ice->gather_done = 1;
        ice->cb.on_candidate(ice->ud, ice, NULL);
    }
}

static int relay_path(const ice_t *ice, const turnc_t *t)
{
    for (int i = 0; i < ice->nrelays; i++)
        if (ice->relays[i] == t)
            return i + 1;
    return -1;
}

static void relay_state(void *ud, turnc_t *t, int st)
{
    ice_t *ice = ud;
    int path = relay_path(ice, t);
    if (st == TURNC_READY) {
        add_local(ice, C_RELAY, path, turnc_relay(t));
    } else {
        for (int i = 0; i < ice->npairs; i++)
            if (ice->pairs[i].path == path)
                ice->pairs[i].state = P_FAILED;
        if (ice->selected >= 0 && ice->pairs[ice->selected].path == path)
            set_state(ice, ICE_FAILED); /* the owner restarts ICE */
    }
}

static void deliver(ice_t *ice, int path, const struct sockaddr_storage *from, const uint8_t *d, size_t n);

static void relay_data(void *ud, turnc_t *t, const struct sockaddr_storage *peer, const uint8_t *d, size_t n)
{
    deliver(ud, relay_path(ud, t), peer, d, n);
}

static void ask_stun(ice_t *ice)
{
    stun_msg_t m;
    stun_new(&m, STUN_BINDING, NULL);
    memcpy(ice->stun_tid, stun_tid(&m), 12);
    stun_add_fingerprint(&m);
    send_path(ice, 0, &ice->stun, m.buf, m.len);
    ice->stun_tx = now(ice);
}

static void stun_resolved(void *ud, const struct sockaddr_storage *a)
{
    ice_t *ice = ud;
    ice->stun_res = NULL;
    ice->stun_state = 3;
    if (a) {
        ice->stun = *a;
        ice->stun_state = 2;
        ask_stun(ice);
    }
}

static void add_hosts(ice_t *ice)
{
    struct sockaddr_in me;
    socklen_t ml = sizeof me;
    struct ifaddrs *ifs, *i;
    if (getsockname(ice->fd, (struct sockaddr *)&me, &ml) < 0 || getifaddrs(&ifs) < 0)
        return;
    int have = 0;
    for (int lo = 0; lo < 2 && !have; lo++) /* loopback only when there is no network at all */
        for (i = ifs; i; i = i->ifa_next) {
            if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET || !(i->ifa_flags & IFF_UP) ||
                !(i->ifa_flags & IFF_LOOPBACK) != !lo || !strncmp(i->ifa_name, "docker", 6) ||
                !strncmp(i->ifa_name, "br-", 3) || !strncmp(i->ifa_name, "virbr", 5))
                continue;
            struct sockaddr_storage a = { 0 };
            memcpy(&a, i->ifa_addr, sizeof(struct sockaddr_in));
            ((struct sockaddr_in *)&a)->sin_port = me.sin_port;
            add_local(ice, C_HOST, 0, &a);
            have = 1;
        }
    freeifaddrs(ifs);
}

void ice_gather(ice_t *ice)
{
    if (ice->gathering)
        return;
    ice->gathering = 1;
    ice->gather_deadline = now(ice) + GATHER_MAX;
    if (ice->fd >= 0)
        add_hosts(ice);
}

/* ---------------- connectivity checks ---------------- */

static void send_check(ice_t *ice, pair_t *p, int nominate)
{
    stun_msg_t m;
    char user[200];
    stun_new(&m, STUN_BINDING, NULL);
    memcpy(p->tid, stun_tid(&m), 12);
    int ul = snprintf(user, sizeof user, "%s:%s", ice->rufrag, ice->ufrag);
    stun_add(&m, STUN_A_USERNAME, user, (size_t)ul);
    stun_add_u32(&m, STUN_A_PRIORITY, cand_prio(p->path ? C_RELAY : C_PRFLX, 65535));
    stun_add_u64(&m, ice->controlling ? STUN_A_ICE_CONTROLLING : STUN_A_ICE_CONTROLLED, ice->tiebreak);
    if (nominate)
        stun_add(&m, STUN_A_USE_CANDIDATE, NULL, 0);
    stun_add_integrity(&m, ice->rpwd, strlen(ice->rpwd));
    stun_add_fingerprint(&m);
    p->sent_at = now(ice);
    p->next_tx = p->sent_at + RD_MIN(0.1 * (1 << RD_MIN(p->tries, 4)), 1.6);
    p->tries++;
    send_path(ice, p->path, &ice->remote[p->remote].addr, m.buf, m.len);
}

static int relayed(const ice_t *ice, const pair_t *p) { return p->path || ice->remote[p->remote].type == C_RELAY; }

static void nominate(ice_t *ice)
{
    int best = -1, direct_pending = 0;
    for (int i = 0; i < ice->npairs; i++) {
        const pair_t *q = &ice->pairs[i];
        if (q->state == P_SUCCEEDED && (best < 0 || q->prio > ice->pairs[best].prio))
            best = i;
        direct_pending |= (q->state == P_WAITING || q->state == P_INPROGRESS) && !relayed(ice, q);
    }
    if (best < 0)
        return;
    pair_t *p = &ice->pairs[best];
    /* a relay answers first when a direct path still needs both NATs opened: give that a moment */
    if (relayed(ice, p) && direct_pending && now(ice) - ice->first_ok < DIRECT_GRACE) {
        ice->nominate_at = now(ice) + 0.1;
        return;
    }
    p->nominating = 1;
    p->tries = 0;
    send_check(ice, p, 1);
}

static void select_pair(ice_t *ice, int i)
{
    pair_t *p = &ice->pairs[i];
    if (ice->selected == i)
        return;
    ice->selected = i;
    ice->consent_rx = now(ice);
    ice->consent_tx = now(ice) + 4.0;
    if (p->path)
        turnc_bind(ice->relays[p->path - 1], &ice->remote[p->remote].addr);
    char s[64];
    addr_str(&ice->remote[p->remote].addr, s, sizeof s);
    LOGI("ice: using %s to %s %s (%d ms)", p->path ? PATH_NAME[turnc_transport(ice->relays[p->path - 1])] : "a direct path",
         CTYPE[ice->remote[p->remote].type], s, p->rtt_ms);
    set_state(ice, ICE_CONNECTED);
}

static void check_response(ice_t *ice, const stun_view_t *v, int path, const struct sockaddr_storage *from)
{
    if (!stun_check_integrity(v, ice->rpwd, strlen(ice->rpwd)))
        return;
    for (int i = 0; i < ice->npairs; i++) {
        pair_t *p = &ice->pairs[i];
        if (memcmp(p->tid, v->tid, 12))
            continue;
        if (p->path != path || !addr_equal(&ice->remote[p->remote].addr, from))
            return; /* not from where we asked */
        if (stun_class(v->type) == STUN_ERROR) {
            if (stun_error_code(v) == 487)
                rd_random(&ice->tiebreak, sizeof ice->tiebreak);
            return;
        }
        p->rtt_ms = (int)((now(ice) - p->sent_at) * 1000);
        stun_get_xaddr(v, STUN_A_XOR_MAPPED_ADDRESS, &p->seen);
        if (p->state != P_SUCCEEDED) {
            p->state = P_SUCCEEDED;
            if (!ice->first_ok)
                ice->first_ok = now(ice);
            if (ice->controlling && !ice->nominate_at && ice->selected < 0)
                ice->nominate_at = now(ice) + 0.12; /* a better pair may follow */
        }
        if (i == ice->selected) {
            ice->consent_rx = now(ice);
            if (ice->state == ICE_DISCONNECTED)
                set_state(ice, ICE_CONNECTED);
        } else if ((p->nominating && ice->selected < 0) || p->use) {
            select_pair(ice, i);
        }
        return;
    }
}

static void check_request(ice_t *ice, const stun_view_t *v, int path, const struct sockaddr_storage *from)
{
    size_t ul, ufl = strlen(ice->ufrag);
    const uint8_t *user = stun_attr(v, STUN_A_USERNAME, &ul);
    if (!user || ul <= ufl || memcmp(user, ice->ufrag, ufl) || user[ufl] != ':' ||
        !stun_check_integrity(v, ice->pwd, strlen(ice->pwd)) || !stun_check_fingerprint(v))
        return;
    stun_msg_t m;
    /* The roles are fixed by who offers; a peer that claims ours is told to switch. */
    int conflict = stun_attr(v, ice->controlling ? STUN_A_ICE_CONTROLLING : STUN_A_ICE_CONTROLLED, NULL) != NULL;
    if (conflict) {
        uint8_t ec[4] = { 0, 0, 4, 87 };
        stun_new(&m, STUN_BINDING | STUN_ERROR, v->tid);
        stun_add(&m, STUN_A_ERROR_CODE, ec, 4);
    } else {
        stun_new(&m, STUN_BINDING | STUN_SUCCESS, v->tid);
        stun_add_xaddr(&m, STUN_A_XOR_MAPPED_ADDRESS, from);
    }
    stun_add_integrity(&m, ice->pwd, strlen(ice->pwd));
    stun_add_fingerprint(&m);
    send_path(ice, path, from, m.buf, m.len);
    if (conflict)
        return;
    int ri = find_remote(ice, from);
    if (ri < 0) {
        uint32_t prio = cand_prio(C_PRFLX, 65535);
        stun_get_u32(v, STUN_A_PRIORITY, &prio);
        ri = add_remote(ice, C_PRFLX, from, prio);
        if (ri < 0)
            return;
    }
    int use = !ice->controlling && stun_attr(v, STUN_A_USE_CANDIDATE, NULL);
    for (int i = 0; i < ice->npairs; i++) {
        pair_t *p = &ice->pairs[i];
        if (p->remote != ri || p->path != path)
            continue;
        if (use) {
            p->use = 1;
            if (p->state == P_SUCCEEDED) {
                select_pair(ice, i);
                return;
            }
        }
        if (p->state == P_WAITING || p->state == P_FAILED) { /* triggered check */
            p->state = P_WAITING;
            p->tries = 0;
            p->next_tx = now(ice);
        } else if (p->state == P_INPROGRESS && !p->triggered) { /* the far end got through: ask again now */
            p->triggered = 1;
            p->next_tx = now(ice);
        }
    }
}

static void deliver(ice_t *ice, int path, const struct sockaddr_storage *from, const uint8_t *d, size_t n)
{
    if (stun_is(d, n)) {
        stun_view_t v;
        if (stun_parse(d, n, &v) < 0 || stun_method(v.type) != STUN_BINDING)
            return;
        if (stun_class(v.type) == STUN_REQUEST)
            check_request(ice, &v, path, from);
        else if (stun_class(v.type) != STUN_INDICATION)
            check_response(ice, &v, path, from);
        return;
    }
    for (int i = 0; i < ice->npairs; i++) { /* any validated pair: the far end may switch before we do */
        pair_t *p = &ice->pairs[i];
        if (p->path == path && p->state == P_SUCCEEDED && addr_equal(&ice->remote[p->remote].addr, from)) {
            ice->cb.on_data(ice->ud, ice, d, n);
            return;
        }
    }
}

static void on_read(struct ev_loop *loop, ev_io *w, int revents)
{
    ice_t *ice = w->data;
    uint8_t buf[2048];
    for (int k = 0; k < 256; k++) {
        struct sockaddr_storage from;
        socklen_t fl = sizeof from;
        ssize_t n = recvfrom(ice->fd, buf, sizeof buf, 0, (struct sockaddr *)&from, &fl);
        if (n < 0)
            return;
        stun_view_t v;
        if (ice->stun_state >= 2 && addr_equal(&from, &ice->stun) && stun_is(buf, (size_t)n) &&
            stun_parse(buf, (size_t)n, &v) == 0 && !memcmp(v.tid, ice->stun_tid, 12)) {
            struct sockaddr_storage mapped;
            if (ice->stun_state == 2 && stun_get_xaddr(&v, STUN_A_XOR_MAPPED_ADDRESS, &mapped) == 0) {
                ice->stun_state = 3;
                add_local(ice, C_SRFLX, 0, &mapped);
            }
            continue;
        }
        deliver(ice, 0, &from, buf, (size_t)n);
    }
}

/* ---------------- tick ---------------- */

static void checks_tick(ice_t *ice)
{
    ev_tstamp tn = now(ice);
    pair_t *next = NULL;
    int alive = 0;
    for (int i = 0; i < ice->npairs; i++) {
        pair_t *p = &ice->pairs[i];
        if (p->state == P_WAITING && p->path) {
            int ok = turnc_permit(ice->relays[p->path - 1], &ice->remote[p->remote].addr);
            if (ok < 0)
                p->state = P_FAILED;
            if (ok <= 0)
                goto count;
        }
        if ((p->state == P_WAITING || p->state == P_INPROGRESS || (p->nominating && p->state == P_SUCCEEDED)) &&
            tn >= p->next_tx && (!next || p->prio > next->prio))
            next = p;
    count:
        alive |= p->state != P_FAILED;
    }
    if (next && next->tries >= 9) {
        next->nominating = 0;
        next->state = P_FAILED;
        ice->nominate_at = tn;
    } else if (next) {
        if (next->state == P_WAITING)
            next->state = P_INPROGRESS;
        send_check(ice, next, next->nominating);
    }
    if (ice->controlling && ice->nominate_at && tn >= ice->nominate_at) {
        int busy = 0;
        for (int i = 0; i < ice->npairs; i++)
            busy |= ice->pairs[i].nominating;
        ice->nominate_at = 0;
        if (!busy)
            nominate(ice);
    }
    if (ice->state == ICE_CHECKING && ((ice->gather_done && !alive && tn - ice->checking_since > 5.) || tn - ice->checking_since > 30.))
        set_state(ice, ICE_FAILED);
}

static void on_tick(struct ev_loop *loop, ev_timer *w, int revents)
{
    ice_t *ice = w->data;
    ev_tstamp tn = now(ice);
    if (ice->stun_state == 2 && tn - ice->stun_tx > 0.5) {
        if (++ice->stun_tries > 6)
            ice->stun_state = 3;
        else
            ask_stun(ice);
    }
    check_gathered(ice);
    if (!ice->rufrag[0] || ice->state == ICE_FAILED)
        return;
    if (ice->selected < 0) {
        checks_tick(ice);
        return;
    }
    /* connected: consent freshness (RFC 7675), which also keeps NAT mappings open */
    pair_t *sel = &ice->pairs[ice->selected];
    if (tn >= ice->consent_tx) {
        uint8_t r;
        rd_random(&r, 1);
        send_check(ice, sel, 0);
        ice->consent_tx = tn + (tn - ice->consent_rx > 6. ? 1.0 : 4.0) + r / 512.0;
    }
    if (tn - ice->consent_rx > 25.)
        set_state(ice, ICE_FAILED);
    else if (tn - ice->consent_rx > 8. && ice->state == ICE_CONNECTED)
        set_state(ice, ICE_DISCONNECTED);
}

/* ---------------- API ---------------- */

static void add_server(ice_t *ice, const char *url, const char *user, const char *cred, const char *ca_file)
{
    int is_turn, transport, port;
    char host[256];
    if (turnc_parse_url(url, &is_turn, &transport, host, sizeof host, &port) < 0) {
        LOGW("ice: skipping server %s", url);
        return;
    }
    if (!ice->force_relay && !ice->stun_state && transport == TURNC_UDP) { /* TURN servers answer STUN too */
        snprintf(ice->stun_host, sizeof ice->stun_host, "%s", host);
        ice->stun_port = port;
        ice->stun_state = 1;
        ice->stun_res = resolve_start(ice->loop, host, port, stun_resolved, ice);
    }
    if (is_turn && user && cred && ice->nrelays < MAX_RELAYS) {
        turnc_t *t = turnc_new(ice->loop, url, user, cred, ca_file, (turnc_cb_t){ relay_state, relay_data }, ice);
        if (t)
            ice->relays[ice->nrelays++] = t;
    }
}

ice_t *ice_new(struct ev_loop *loop, int controlling, const cJSON *servers, int force_relay, const char *ca_file,
               ice_cb_t cb, void *ud)
{
    ice_t *ice = calloc(1, sizeof *ice);
    ice->loop = loop;
    ice->cb = cb;
    ice->ud = ud;
    ice->controlling = controlling;
    ice->force_relay = force_relay;
    ice->selected = ice->fd = -1;
    rand_str(ice->ufrag, 8);
    rand_str(ice->pwd, 24);
    rd_random(&ice->tiebreak, sizeof ice->tiebreak);
    if (!force_relay) {
        struct sockaddr_in any = { .sin_family = AF_INET };
        int sz = 2 * 1024 * 1024;
        ice->fd = rd_socket(AF_INET, SOCK_DGRAM, 0);
        if (ice->fd >= 0 && bind(ice->fd, (struct sockaddr *)&any, sizeof any) == 0) {
            setsockopt(ice->fd, SOL_SOCKET, SO_RCVBUF, &sz, sizeof sz);
#ifdef SO_RCVBUFFORCE /* past net.core.rmem_max, if allowed */
            setsockopt(ice->fd, SOL_SOCKET, SO_RCVBUFFORCE, &sz, sizeof sz);
#endif
            setsockopt(ice->fd, SOL_SOCKET, SO_SNDBUF, &sz, sizeof sz);
            ev_io_init(&ice->io, on_read, ice->fd, EV_READ);
            ice->io.data = ice;
            ev_io_start(loop, &ice->io);
        } else {
            LOGE("ice: cannot open a UDP socket: %s", rd_sock_strerror(rd_sock_error()));
            if (ice->fd >= 0)
                rd_sock_close(ice->fd);
            ice->fd = -1;
        }
    }
    const cJSON *srv, *u;
    cJSON_ArrayForEach(srv, servers) {
        const cJSON *urls = cJSON_GetObjectItemCaseSensitive(srv, "urls");
        const char *user = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(srv, "username"));
        const char *cred = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(srv, "credential"));
        if (cJSON_IsString(urls))
            add_server(ice, urls->valuestring, user, cred, ca_file);
        else
            cJSON_ArrayForEach(u, urls)
                if (cJSON_IsString(u))
                    add_server(ice, u->valuestring, user, cred, ca_file);
    }
    ev_timer_init(&ice->tick, on_tick, TICK, TICK);
    ice->tick.data = ice;
    ev_timer_start(loop, &ice->tick);
    return ice;
}

void ice_free(ice_t *ice)
{
    if (!ice)
        return;
    ev_timer_stop(ice->loop, &ice->tick);
    resolve_cancel(ice->stun_res);
    for (int i = 0; i < ice->nrelays; i++)
        turnc_free(ice->relays[i]);
    if (ice->fd >= 0) {
        ev_io_stop(ice->loop, &ice->io);
        rd_sock_close(ice->fd);
    }
    free(ice);
}

const char *ice_ufrag(const ice_t *ice) { return ice->ufrag; }
const char *ice_pwd(const ice_t *ice) { return ice->pwd; }
const char *ice_remote_ufrag(const ice_t *ice) { return ice->rufrag; }
int ice_state(const ice_t *ice) { return ice->state; }

void ice_set_remote(ice_t *ice, const char *ufrag, const char *pwd)
{
    snprintf(ice->rufrag, sizeof ice->rufrag, "%s", ufrag);
    snprintf(ice->rpwd, sizeof ice->rpwd, "%s", pwd);
    if (ice->npairs && ice->state == ICE_NEW) {
        ice->checking_since = now(ice);
        set_state(ice, ICE_CHECKING);
    }
}

int ice_send(ice_t *ice, const void *d, size_t n)
{
    if (ice->selected < 0)
        return -1;
    pair_t *p = &ice->pairs[ice->selected];
    return send_path(ice, p->path, &ice->remote[p->remote].addr, d, n);
}

void ice_info(const ice_t *ice, ice_info_t *o)
{
    memset(o, 0, sizeof *o);
    o->path = o->remote_type = "none";
    if (ice->selected < 0)
        return;
    const pair_t *p = &ice->pairs[ice->selected];
    o->path = p->path ? PATH_NAME[turnc_transport(ice->relays[p->path - 1])] : "direct";
    o->remote_type = CTYPE[ice->remote[p->remote].type];
    if (!p->path && ice->remote[p->remote].type == C_RELAY)
        o->path = "relay";
    o->rtt_ms = p->rtt_ms;
    o->silent = now((ice_t *)ice) - ice->consent_rx;
    addr_str(&ice->remote[p->remote].addr, o->remote, sizeof o->remote);
    if (p->seen.ss_family)
        addr_str(&p->seen, o->seen, sizeof o->seen);
    if (p->path)
        snprintf(o->relay_url, sizeof o->relay_url, "%s", turnc_url(ice->relays[p->path - 1]));
    for (int i = 0; i < ice->nlocal; i++)
        if (ice->local[i].path == p->path) {
            addr_str(&ice->local[i].addr, o->local, sizeof o->local);
            break;
        }
}
