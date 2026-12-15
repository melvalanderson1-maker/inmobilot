#!/bin/sh
set -e
# Corre como root solo estos segundos: arregla el dueño del volumen y baja de privilegios
find /app/app/static ! -user appuser -exec chown appuser:appuser {} +
exec gosu appuser "$@"