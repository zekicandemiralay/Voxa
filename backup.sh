#!/usr/bin/env bash
# ============================================================
#  Voxa — data backup. Run from the project directory:
#    bash backup.sh
#  Creates ./backup_YYYYMMDD_HHMMSS/ with voxa.db, files/ and .env.
#  The folder holds PATIENT RECORDS and secrets: keep it private and encrypted.
# ============================================================
set -e
umask 077

BACKUP_DIR="./backup_$(date +%Y%m%d_%H%M%S)"
mkdir -p "$BACKUP_DIR"
echo "Backing up to $BACKUP_DIR ..."

BACKEND=$(docker compose ps -q backend)
if [ -z "$BACKEND" ]; then
  echo "ERROR: backend container not running. Start it first: docker compose up -d backend"
  exit 1
fi

# The database runs in WAL mode: fold recent writes into the main file first.
docker exec "$BACKEND" node -e "require('/app/src/db').getDb().pragma('wal_checkpoint(TRUNCATE)')"
docker cp "$BACKEND:/app/data/voxa.db" "$BACKUP_DIR/voxa.db"
echo "  · Copying uploaded files (this can take a while) ..."
docker cp "$BACKEND:/app/data/files" "$BACKUP_DIR/files" 2>/dev/null || mkdir -p "$BACKUP_DIR/files"
cp .env "$BACKUP_DIR/.env"

echo ""
echo "Backup complete: $BACKUP_DIR"
echo "  voxa.db : $(du -sh "$BACKUP_DIR/voxa.db" | awk '{print $1}')"
echo "  files/  : $(du -sh "$BACKUP_DIR/files" | awk '{print $1}')"
echo "It contains patient records. Keep it private."
