#!/usr/bin/env bash
# Usage:
#   bash deploy.sh          — rebuild both frontend and backend
#   bash deploy.sh frontend — rebuild frontend only
#   bash deploy.sh backend  — rebuild backend only
set -e

TARGET=${1:-all}

if [ ! -f .env ]; then
  echo "No .env file. Copy .env.example to .env and set JWT_SECRET (the same value as quarc-auth)."
  exit 1
fi

echo "Pulling latest code..."
git pull

build() {
  echo "Building $1..."
  docker compose up -d --build --no-deps "$1"
  echo "$1 updated."
}

case "$TARGET" in
  frontend) build frontend ;;
  backend)  build backend ;;
  all)      build backend; build frontend ;;
  *)        echo "Usage: bash deploy.sh [frontend|backend|all]"; exit 1 ;;
esac

echo "Done."
