#!/bin/sh
set -e

export BACKEND_URL="${BACKEND_URL:-backend:3000}"

ESCAPED_BACKEND_URL=$(printf '%s\n' "$BACKEND_URL" | sed 's/[\/&]/\\&/g')
BACKEND_RESOLVER_CONFIG=""
BACKEND_RESOLVE=""
if awk '$1 == "nameserver" && $2 == "127.0.0.11" { found = 1 } END { exit !found }' /etc/resolv.conf; then
    BACKEND_RESOLVER_CONFIG="resolver 127.0.0.11 valid=5s ipv6=off;"
    BACKEND_RESOLVE="resolve"
fi

sed -e "s/__BACKEND_URL__/${ESCAPED_BACKEND_URL}/g" \
    -e "s/__BACKEND_RESOLVER_CONFIG__/${BACKEND_RESOLVER_CONFIG}/g" \
    -e "s/__BACKEND_RESOLVE__/${BACKEND_RESOLVE}/g" \
    /etc/nginx/nginx.conf.template > /tmp/nginx.conf

nginx -t -c /tmp/nginx.conf
exec "$@"
