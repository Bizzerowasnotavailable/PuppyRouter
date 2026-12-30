#!/bin/sh
# WAN address handling, called by udhcpc
. /rom/etc/puppy.conf 2>/dev/null; . /etc/puppy.conf
W=/tmp/run/wan
case $1 in
deconfig)
	ifconfig "$interface" 0.0.0.0; rm -f $W; : >/tmp/resolv.conf ;;
bound|renew)
	if [ "${ip%.*}" = "${LAN_IP%.*}" ]; then
		echo "wan clash $ip" >$W
		logger -t puppy "WAN address $ip is in the LAN's own network. Change LAN_IP."
		exit 0
	fi
	ifconfig "$interface" "$ip" netmask "${subnet:-255.255.255.0}" ${broadcast:+broadcast $broadcast}
	while route del default dev "$interface" 2>/dev/null; do :; done
	for r in $router; do route add default gw "$r" dev "$interface"; break; done
	for d in $dns; do echo "nameserver $d"; done >/tmp/resolv.conf.new
	mv /tmp/resolv.conf.new /tmp/resolv.conf
	echo "wan $ip ${router%% *} $dns" >$W ;;
esac
