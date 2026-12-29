#!/bin/sh
# Put sources' icons (<source id>.webp, square, 192 px) on a server: copied into its
# data, nothing else there changes. Phones get them on their next opening.
#
#   npm run logos -- <folder> [container]    container: offlinepress-staging (default) or offlinepress
set -eu
from=${1:?the folder with the icons}
to=${2:-offlinepress-staging}
cd "$from"
ls ./*.webp >/dev/null
tar -cf - ./*.webp | docker exec -i "$to" sh -c 'mkdir -p /data/logos && tar --no-same-owner -xf - -C /data/logos && ls /data/logos | wc -l'
