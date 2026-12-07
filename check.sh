#!/usr/bin/env bash
# ============================================================
#  Voxa — system check. Run from the project directory: bash check.sh
# ============================================================
GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; NC='\033[0m'
FAIL=0
ok()   { printf "  ${GREEN}✓${NC} %s\n" "$1"; }
warn() { printf "  ${YELLOW}⚠${NC} %s\n" "$1"; }
fail() { printf "  ${RED}✗${NC} %s\n" "$1"; FAIL=$((FAIL+1)); }

BASE="${VOXA_URL:-https://localhost:4012}"
code() { curl -sk -o /dev/null -w "%{http_code}" --max-time 5 "$@" 2>/dev/null || echo 0; }

echo "Containers"
for svc in backend frontend; do
  [ -n "$(docker compose ps -q --status running "$svc" 2>/dev/null)" ] && ok "$svc is running" || fail "$svc is not running"
done
[ -n "$(docker ps -q --filter name=quarc-auth)" ] && ok "quarc-auth (shared login) is running" || fail "quarc-auth is not running: logins will fail"

echo "Web"
[ "$(code "$BASE/")" = "200" ] && ok "the app is served on port 4012" || fail "port 4012 does not answer"
[ "$(code "$BASE/standard_fonts/FoxitSans.pfb")" = "200" ] && ok "PDF fonts are bundled" || fail "PDF fonts are missing: rebuild the frontend"
curl -sk --max-time 5 "$BASE/api/health" 2>/dev/null | grep -q '"ok":true' && ok "the backend answers" || fail "/api/health does not answer"
for p in /api/cases /api/files/usage; do
  [ "$(code "$BASE$p")" = "401" ] && ok "$p requires a login" || fail "$p did not answer 401 without a login"
done
[ "$(code -H 'Origin: https://example.com' "$BASE/api/cases")" = "403" ] && ok "other websites are refused" || fail "a foreign website was not refused"

echo "Login secret"
MINE=$(docker compose exec -T backend printenv JWT_SECRET 2>/dev/null)
AUTH=$(docker exec quarc-auth printenv JWT_SECRET 2>/dev/null)
if [ -z "$AUTH" ]; then warn "could not read quarc-auth's JWT_SECRET to compare"
elif [ "$MINE" = "$AUTH" ]; then ok "JWT_SECRET matches quarc-auth"
else fail "JWT_SECRET differs from quarc-auth's: every request will be rejected"; fi

echo "Data"
CHECK=$(docker compose exec -T backend node -e "console.log(require('/app/src/db').getDb().pragma('integrity_check',{simple:true}))" 2>/dev/null)
[ "$CHECK" = "ok" ] && ok "database is intact" || fail "database check: ${CHECK:-unreadable}"
BAD=$(docker compose exec -T backend node -e "
const fs=require('fs');const {filePath}=require('/app/src/services/fileStore');let bad=0;
for(const f of require('/app/src/db').getDb().prepare('SELECT user_id,sha256,size FROM files').all()){
  try{if(fs.statSync(filePath(f.user_id,f.sha256)).size!==f.size)bad++}catch{bad++}
}
console.log(bad)" 2>/dev/null)
[ "$BAD" = "0" ] && ok "every stored file is on disk" || fail "${BAD:-?} stored file(s) are missing or damaged"
FREE=$(docker compose exec -T backend sh -c "df -P /app/data | awk 'NR==2{print \$5}'" 2>/dev/null | tr -d '%\r')
if [ -n "$FREE" ] && [ "$FREE" -ge 90 ]; then fail "the disk is ${FREE}% full"; elif [ -n "$FREE" ]; then ok "disk ${FREE}% full"; fi

[ "$FAIL" -eq 0 ] && printf "\n${GREEN}All good.${NC}\n" || printf "\n${RED}%d problem(s).${NC}\n" "$FAIL"
exit $((FAIL > 0))
