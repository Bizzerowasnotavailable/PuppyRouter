#!/bin/sh
#: Hello - copy me to /root/bin and change me
echo "Hello from $(hostname)! I have been awake for$(uptime | sed 's/.*up//;s/, *load.*//')."
printf 'What is your name? '; read -r name
echo "Woof, ${name:-stranger}!"
