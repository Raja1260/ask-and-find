#!/bin/sh
set -e

ollama serve &
server_pid=$!

until ollama list >/dev/null 2>&1; do
  sleep 1
done

ollama pull nomic-embed-text

wait "$server_pid"
