#!/usr/bin/env bash
# تثبيت/تحديث خادم Nova Studio — آمن للتشغيل عدة مرات (يحافظ على .env والبيانات)
set -euo pipefail
cd "$(dirname "$0")"
echo "=== Nova Studio setup $(date) ==="
command -v docker >/dev/null || { echo "Docker غير مثبت"; exit 1; }

if [ ! -f .env ]; then
  echo "• إنشاء .env وتوليد الأسرار"
  cp .env.example .env
  sed -i "s|^SIGNING_SECRET=.*|SIGNING_SECRET=$(openssl rand -hex 32)|; s|^APP_TOKEN=.*|APP_TOKEN=$(openssl rand -hex 24)|; s|^OWNER_PASSWORD=.*|OWNER_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)|" .env
fi
setv() { local k="$1" v="${2:-}"; [ -z "$v" ] && return 0
  grep -q "^$k=" .env && sed -i "s|^$k=.*|$k=$v|" .env || echo "$k=$v" >> .env; }
setv PUBLIC_URL "${PUBLIC_URL:-}"
setv CLOUDFLARE_TUNNEL_TOKEN "${CLOUDFLARE_TUNNEL_TOKEN:-}"
setv SUPPORT_EMAIL "${SUPPORT_EMAIL:-}"
chmod 600 .env
mkdir -p data models
# المجلد يُكتب من داخل الحاوية بمستخدم غير root (uid 10001)
chown -R 10001 data 2>/dev/null || true

# نموذج التعرّف على الكلام (whisper large-v3-turbo مضغوط، ~570MB) — مرة واحدة
MODEL=models/ggml-large-v3-turbo-q5_0.bin
if [ ! -s "$MODEL" ]; then
  echo "• تنزيل نموذج التعرف على الكلام العربي…"
  wget -q -O "$MODEL.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin \
    && mv "$MODEL.part" "$MODEL" && echo "  ← النموذج جاهز ✓" \
    || echo "!! تعذّر تنزيل النموذج — الترجمة ستعمل بمحاذاة نص السكريبت إلى أن يُنزَّل"
fi

echo "• بناء الصورة وتشغيل الخادم (أول مرة قد تستغرق 5–10 دقائق)…"
PROFILE=""
grep -q "^CLOUDFLARE_TUNNEL_TOKEN=." .env && PROFILE="--profile tunnel"
docker compose -p nova-studio $PROFILE up -d --build

# بدون رمز نفق خاص: نربط الخادم بشبكة نفق Nova Social الموجود (يكفي إضافة Public hostname في Cloudflare)
if [ -z "$PROFILE" ] && docker network inspect nova-social_default >/dev/null 2>&1; then
  docker network connect nova-social_default nova-studio 2>/dev/null || true
  echo "• الخادم موصول بنفق Nova Social الحالي (الوجهة في Cloudflare: http://nova-studio:8788)"
fi

for i in $(seq 1 40); do curl -fsS http://127.0.0.1:8788/health >/dev/null 2>&1 && break; sleep 3; done
curl -fsS http://127.0.0.1:8788/health && echo "  ← الخادم يعمل محليًا ✓"
PUB=$(grep '^PUBLIC_URL=' .env | cut -d= -f2-)
sleep 5
if curl -fsS "$PUB/health" >/dev/null 2>&1; then echo "• العنوان العام يعمل: $PUB ✓"; else echo "!! $PUB لا يستجيب بعد — أضف Public hostname في Cloudflare (انظر README)"; fi

{ echo "عنوان الخادم (للتطبيق): $PUB"
  echo "مفتاح التطبيق APP_TOKEN: $(grep '^APP_TOKEN=' .env | cut -d= -f2-)"
  echo "رابط Claude (Custom connector): $PUB/mcp"
  echo "كلمة مرور المالك (عند ربط Claude): $(grep '^OWNER_PASSWORD=' .env | cut -d= -f2-)"; } > CREDENTIALS.txt
chmod 600 CREDENTIALS.txt
echo; echo "================ احفظ هذه البيانات ================"; cat CREDENTIALS.txt; echo "==================================================="
echo "=== انتهى $(date) ==="
