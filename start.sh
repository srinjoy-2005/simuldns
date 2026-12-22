#!/bin/sh
set -eu

cd "$(dirname "$0")"
mkdir -p bin
go build -o bin/dns .
go build -o bin/lab ./cmd/lab
exec ./bin/lab "$@"
