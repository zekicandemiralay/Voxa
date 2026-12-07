#!/usr/bin/env bash
# ============================================================
#  Voxa — data restore. Run on the target server from the project directory:
#    bash restore.sh ./backup_20260101_120000
# ============================================================
set -e

BACKUP_DIR="$1"
if [ -z "$BACKUP_DIR" ] || [ ! -f "$BACKUP_DIR/voxa.db" ] || [ ! -f "$BACKUP_DIR/.env" ]; then
  echo "Usage: bash restore.sh <backup-dir>   (it must contain voxa.db and .env)"
  exit 1
fi

echo "Restoring from $BACKUP_DIR ..."
cp "$BACKUP_DIR/.env" .env

# Create the volume, then write into it while nothing is running.
docker compose up -d --build backend
sleep 3
docker compose stop backend
BACKEND=$(docker compose ps -aq backend)

docker cp "$BACKUP_DIR/voxa.db" "$BACKEND:/app/data/voxa.db"
# A leftover WAL from the container's first start would be replayed over the restored file.
docker run --rm --volumes-from "$BACKEND" alpine sh -c 'rm -f /app/data/voxa.db-wal /app/data/voxa.db-shm; mkdir -p /app/data/files'
if [ -d "$BACKUP_DIR/files" ]; then
  docker cp "$BACKUP_DIR/files/." "$BACKEND:/app/data/files/"
fi

bash deploy.sh
echo "Restore complete. Check status: bash check.sh"
