#!/usr/bin/env bash
# تثبيت/تحديث خادم Nova Social — آمن للتشغيل عدة مرات (يحافظ على .env والبيانات)
set -euo pipefail
cd "$(dirname "$0")"
echo "=== Nova Social setup $(date) ==="
command -v docker >/dev/null || { echo "Docker غير مثبت"; exit 1; }

if [ ! -f .env ]; then
  echo "• إنشاء .env"
  cp .env.example .env
  ADMIN=$(openssl rand -hex 24)
  ENC=$(openssl rand -hex 32)
  sed -i "s|^ADMIN_TOKEN=.*|ADMIN_TOKEN=$ADMIN|; s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=$ENC|" .env
fi
setv() { # setv KEY VALUE — يكتب القيمة إن مُرّرت
  local k="$1" v="${2:-}"; [ -z "$v" ] && return 0
  grep -q "^$k=" .env && sed -i "s|^$k=.*|$k=$v|" .env || echo "$k=$v" >> .env
}
setv PUBLIC_URL "${PUBLIC_URL:-}"
setv META_APP_ID "${META_APP_ID:-}"
setv META_APP_SECRET "${META_APP_SECRET:-}"
setv CLOUDFLARE_TUNNEL_TOKEN "${CLOUDFLARE_TUNNEL_TOKEN:-}"
setv META_CONFIG_ID "${META_CONFIG_ID:-}"
# كلمة سر موصل Claude — تُولَّد مرة واحدة فقط
if ! grep -q "^MCP_PASSWORD=." .env; then
  setv MCP_PASSWORD "$(openssl rand -hex 16)"
  echo "• وُلّدت كلمة سر موصل Claude"
fi

# إعادة استعمال مفتاح إشعارات آبل الموجود في منصة مدرسة (نفس الفريق VN2768K4UH) — قراءة فقط
MENV=${MADRASA_ENV:-/opt/madrasa/platform/.env}
if ! grep -q "^APNS_KEY_P8=." .env && [ -f "$MENV" ]; then
  KID=$(grep -E '^APNS_KEY_ID=' "$MENV" | head -1 | cut -d= -f2- | tr -d '"'"'" || true)
  TID=$(grep -E '^APNS_TEAM_ID=' "$MENV" | head -1 | cut -d= -f2- | tr -d '"'"'" || true)
  PK=$(grep -E '^APNS_PRIVATE_KEY=' "$MENV" | head -1 | cut -d= -f2- | sed 's/^"//; s/"$//; s/^'"'"'//; s/'"'"'$//' || true)
  if [ -n "$KID" ] && [ -n "$TID" ] && echo "$PK" | grep -q "BEGIN PRIVATE KEY"; then
    B64=$(printf '%b' "$PK" | base64 -w0)
    setv APNS_KEY_ID "$KID"; setv APNS_TEAM_ID "$TID"; setv APNS_KEY_P8 "$B64"
    echo "• أُعيد استعمال مفتاح إشعارات آبل من منصة مدرسة ($KID)"
  else
    echo "• لم يُعثر على مفتاح APNs صالح في مدرسة — الإشعارات تبقى معطّلة حتى تُضاف APNS_* في .env"
  fi
fi
chmod 600 .env
mkdir -p data

missing=""
for k in PUBLIC_URL META_APP_ID META_APP_SECRET; do grep -q "^$k=." .env || missing="$missing $k"; done
if [ -n "$missing" ]; then echo "!! قيم ناقصة في /opt/nova-social/.env:$missing — أضفها ثم أعد التشغيل"; exit 1; fi

echo "• بناء الصورة وتشغيل الخادم…"
PROFILE=""
grep -q "^CLOUDFLARE_TUNNEL_TOKEN=." .env && PROFILE="--profile tunnel"
docker compose -p nova-social $PROFILE up -d --build
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:8787/health >/dev/null 2>&1 && break; sleep 2
done
curl -fsS http://127.0.0.1:8787/health && echo "  ← الخادم يعمل محليًا ✓"
PUB=$(grep '^PUBLIC_URL=' .env | cut -d= -f2-)
sleep 8
if curl -fsS "$PUB/health" >/dev/null 2>&1; then echo "• العنوان العام يعمل: $PUB ✓"; else echo "!! العنوان العام $PUB لا يستجيب بعد (تحقق من النفق في Cloudflare)"; fi
grep '^ADMIN_TOKEN=' .env | cut -d= -f2- > ADMIN_TOKEN.txt; chmod 600 ADMIN_TOKEN.txt
echo
echo "================ انسخ هذا المفتاح إلى التطبيق ================"
cat ADMIN_TOKEN.txt
echo "=============================================================="
grep '^MCP_PASSWORD=' .env | cut -d= -f2- > MCP_PASSWORD.txt; chmod 600 MCP_PASSWORD.txt
if curl -fsS "$PUB/.well-known/oauth-authorization-server" >/dev/null 2>&1; then echo "• موصل Claude يعمل: $PUB/mcp ✓"; else echo "!! موصل Claude لا يستجيب على $PUB/mcp"; fi
echo
echo "================ موصل Claude ================"
echo "الرابط:      $PUB/mcp"
echo "كلمة السر:   $(cat MCP_PASSWORD.txt)"
echo "============================================="
echo "=== انتهى $(date) ==="
