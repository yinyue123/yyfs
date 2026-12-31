#!/bin/bash
# The real situation, in network namespaces (needs root):
#
#   office client -- office NAT --+-- internet -- hub
#   NAS           -- home NAT   --+      delay on the internet side: 15 ms each way
#
# Everything is torn down at the end; the machine's own network is not touched.
set -u
B=$(realpath "${1:-build}"); D=$(mktemp -d); P=yt$$; fails=0
ns() { ip netns exec "$P-$1" "${@:2}"; }
cleanup() {
    for n in hub nas client; do kill $(ip netns pids "$P-$n" 2>/dev/null) 2>/dev/null; done
    wait 2>/dev/null
    for n in net hub onat home client nas; do ip netns del "$P-$n" 2>/dev/null; done
    rm -rf "$D"
}
trap cleanup EXIT
check() { if grep -qE "$2" "$D/out"; then echo "ok   $1   ($(grep -oE 'rtt .*|speed [0-9.]+ Mbit/s' "$D/out" | tr '\n' ' '))"; else echo "FAIL $1"; sed 's/^/     /' "$D/out"; fails=$((fails+1)); fi; }

for n in net hub onat home client nas; do ip netns add "$P-$n"; ns $n ip link set lo up; done
link() { # ns1 addr1 ns2 addr2 name
    ip link add "a$5" netns "$P-$1" type veth peer name "b$5" netns "$P-$3"
    ns "$1" ip addr add "$2" dev "a$5"; ns "$1" ip link set "a$5" up
    ns "$3" ip addr add "$4" dev "b$5"; ns "$3" ip link set "b$5" up
}
link net 50.0.1.1/24 hub 50.0.1.2/24 1
link net 50.0.2.1/24 onat 50.0.2.2/24 2
link net 50.0.3.1/24 home 50.0.3.2/24 3
link onat 10.1.0.1/24 client 10.1.0.2/24 4
link home 192.168.7.1/24 nas 192.168.7.2/24 5
ns hub ip route add default via 50.0.1.1
ns onat ip route add default via 50.0.2.1
ns home ip route add default via 50.0.3.1
ns client ip route add default via 10.1.0.1
ns nas ip route add default via 192.168.7.1
for n in net onat home; do ns $n sysctl -qw net.ipv4.ip_forward=1; done
for x in onat:b2 home:b3; do # home routers: outgoing only, port preserved
    ns ${x%:*} iptables -t nat -A POSTROUTING -o ${x#*:} -j MASQUERADE
    ns ${x%:*} iptables -A FORWARD -i ${x#*:} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ns ${x%:*} iptables -A FORWARD -i ${x#*:} -j DROP
    ns ${x%:*} iptables -A INPUT -i ${x#*:} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ns ${x%:*} iptables -A INPUT -i ${x#*:} -j DROP
done
if ns net tc qdisc add dev a2 root netem delay 15ms limit 20000 2>/dev/null; then ns onat tc qdisc add dev b2 root netem delay 15ms limit 20000; else echo "note: no netem here, so no added delay"; fi

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=hub.test -addext subjectAltName=DNS:hub.test -keyout "$D/key" -out "$D/crt" 2>/dev/null
for n in client nas hub; do mkdir -p "/etc/netns/$P-$n"; echo "50.0.1.2 hub.test" > "/etc/netns/$P-$n/hosts"; done
trap 'cleanup; rm -rf /etc/netns/'"$P"'-*; rmdir /etc/netns 2>/dev/null' EXIT
cat > "$D/hub.ini" <<I
[server]
host = hub.test
state_dir = $D/hub
[http]
listen = 0.0.0.0:80
[tls]
listen = 0.0.0.0:443
cert = $D/crt
key = $D/key
[turn]
listen = 0.0.0.0:3478
public_ip = 50.0.1.2
I
echo "a long password" | "$B/yyfs-hub" -c "$D/hub.ini" adduser anna > /dev/null
key=$("$B/yyfs-hub" -c "$D/hub.ini" twostep anna on | grep -oE '^  [A-Z2-7]{32}$' | tr -d ' ')
ns hub "$B/yyfs-hub" -c "$D/hub.ini" -v 2> "$D/hub.log" &
sleep 0.5
code=$(python3 -I - "$key" <<'Y'
import base64,hmac,struct,sys,time
h=hmac.new(base64.b32decode(sys.argv[1]),struct.pack(">Q",int(time.time())//30),"sha1").digest()
print("%06d"%((struct.unpack(">I",h[h[19]&15:][:4])[0]&0x7fffffff)%10**6))
Y
)
cli() { ns client timeout 100 "$B/yyfs-cli" -c "$D/client.ini" "$@"; }
printf 'a long password\n%s\n' "$code" | cli login https://hub.test anna "$D/crt" || exit 1
pair=$(cli code home | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}$')
printf '[nas]\nstate_dir = %s/nas\n[hub]\nca_file = %s/crt\n' "$D" "$D" > "$D/nas.ini"
ns nas "$B/yyfsd" -c "$D/nas.ini" pair https://hub.test "$pair" > /dev/null || exit 1
ns nas "$B/yyfsd" -c "$D/nas.ini" -v 2> "$D/nas.log" &
for i in $(seq 100); do grep -q "NAS home online" "$D/hub.log" && break; sleep 0.1; done

cli test home > "$D/out" 2>&1;                                check "both behind NAT: hole punching" "over direct"
ns onat iptables -t nat -F POSTROUTING; ns onat iptables -t nat -A POSTROUTING -o b2 -p udp -j MASQUERADE --random-fully; ns onat iptables -t nat -A POSTROUTING -o b2 -j MASQUERADE
ns home iptables -t nat -F POSTROUTING; ns home iptables -t nat -A POSTROUTING -o b3 -p udp -j MASQUERADE --random-fully; ns home iptables -t nat -A POSTROUTING -o b3 -j MASQUERADE
cli test home > "$D/out" 2>&1;                                check "both NATs strict (random ports): TURN over UDP" "over relay/udp|over direct"
grep -q "over direct" "$D/out" && sed 's/^/     /' "$D/out"
ns onat iptables -I FORWARD -p udp -j DROP
cli test home > "$D/out" 2>&1;                                check "office blocks UDP: still connects" "over (relay/tcp|relay/tls|direct)"; grep path "$D/out" | sed 's/^/     /'
ns onat iptables -I FORWARD -p tcp ! --dport 443 -i a4 -j DROP
cli test home > "$D/out" 2>&1;                                check "office allows only port 443: TURN over TLS" "over (relay/tls|direct)"; grep path "$D/out" | sed 's/^/     /'
ns onat iptables -D FORWARD 1; ns onat iptables -D FORWARD 1
(sleep 3; ns onat ip link set b2 down; sleep 12; ns onat ip link set b2 up; ns onat ip route add default via 50.0.2.1) &
cli test home --bytes 400000000 > "$D/out" 2>&1;              check "the office line drops for 12 s: the transfer goes on" "speed"
kill $(ip netns pids "$P-nas") $(ip netns pids "$P-hub"); sleep 1.5 # so that leaks are reported too
grep -E 'Sanitizer|runtime error' "$D"/*.log && fails=$((fails+1))
[ $fails = 0 ] && echo "all passed" || { echo "$fails failed"; tail -30 "$D/nas.log"; }
exit $fails
