/* iOS has this interface but not the header. Only what usrsctp needs; from Apple's xnu, bsd/net/route.h. */
#ifndef YY_ROUTE_H
#define YY_ROUTE_H
#include <stdint.h>
#include <sys/types.h>
struct rt_metrics {
    u_int32_t rmx_locks, rmx_mtu, rmx_hopcount;
    int32_t rmx_expire;
    u_int32_t rmx_recvpipe, rmx_sendpipe, rmx_ssthresh, rmx_rtt, rmx_rttvar, rmx_pksent, rmx_state, rmx_filler[3];
};
struct rt_msghdr {
    u_short rtm_msglen;
    u_char rtm_version, rtm_type;
    u_short rtm_index;
    int rtm_flags, rtm_addrs;
    pid_t rtm_pid;
    int rtm_seq, rtm_errno, rtm_use;
    u_int32_t rtm_inits;
    struct rt_metrics rtm_rmx;
};
#define RTM_NEWADDR 0xc
#define RTM_DELADDR 0xd
#define RTM_IFINFO 0xe
#define RTAX_IFA 5
#define RTAX_MAX 8
#endif
