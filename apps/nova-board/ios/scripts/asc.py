#!/usr/bin/env python3
"""App Store Connect automation for NOVA Board (App Store Connect API, Admin key).

  asc.py prepare     register the bundle ID, wait for the app record, set category + TestFlight info
  asc.py distribute  wait until the uploaded build is processed, then give it to the internal group "Owner"

Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, BUNDLE_ID, BUILD_NUMBER, VERSION, WAIT_MINUTES, PRIVACY_URL, FEEDBACK_EMAIL
Nothing here can create the App Store Connect app record itself — Apple only allows that on the website.
"""
import json, os, sys, time, urllib.request, urllib.error, urllib.parse
import jwt  # pyjwt

KEY_ID, ISSUER = os.environ["ASC_KEY_ID"], os.environ["ASC_ISSUER_ID"]
KEY = open(os.environ["ASC_KEY_PATH"]).read()
BUNDLE = os.environ.get("BUNDLE_ID", "com.haigoune.novaboard")
NAME = os.environ.get("APP_NAME", "NOVA Board")
OUT = os.environ.get("GITHUB_OUTPUT", "/dev/null")


def token():
    now = int(time.time())
    return jwt.encode({"iss": ISSUER, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}, KEY,
                      algorithm="ES256", headers={"kid": KEY_ID, "typ": "JWT"})


def call(method, path, body=None, ok=(200, 201, 204), soft=False):
    url = path if path.startswith("http") else "https://api.appstoreconnect.apple.com" + path
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        msg = e.read().decode()
        if e.code == 409 or soft:
            print(f"  (ASC {method} {path} → {e.code}: {msg[:300]})")
            return {"error": e.code, "detail": msg}
        print(f"::error::ASC {method} {path} → {e.code}: {msg[:800]}")
        sys.exit(1)


def out(k, v):
    with open(OUT, "a") as f:
        f.write(f"{k}={v}\n")


def find_app():
    r = call("GET", f"/v1/apps?filter[bundleId]={urllib.parse.quote(BUNDLE)}&limit=5")
    return next((a for a in r.get("data", []) if a["attributes"]["bundleId"] == BUNDLE), None)


def prepare():
    found = call("GET", f"/v1/bundleIds?filter[identifier]={BUNDLE}&limit=5")
    ids = [d for d in found.get("data", []) if d["attributes"]["identifier"] == BUNDLE]
    if ids:
        print(f"Bundle ID exists: {BUNDLE}")
    else:
        call("POST", "/v1/bundleIds", {"data": {"type": "bundleIds", "attributes": {"identifier": BUNDLE, "name": NAME, "platform": "IOS"}}})
        print(f"Registered bundle ID {BUNDLE}")

    wait = int(os.environ.get("WAIT_MINUTES", "0"))
    deadline = time.time() + wait * 60
    app = find_app()
    if not app and wait:
        print(f"::warning::في انتظار إنشاء التطبيق في App Store Connect (Bundle ID: {BUNDLE}) — حتى {wait} دقيقة…")
    while not app and time.time() < deadline:
        time.sleep(60)
        app = find_app()
    if not app:
        print(f"::error::لا يوجد تطبيق في App Store Connect بمعرّف {BUNDLE}. أنشئه مرة واحدة: Apps → + → New App → iOS → NOVA Board → Primary language: Arabic → Bundle ID {BUNDLE} → SKU novaboard001.")
        out("app_exists", "false")
        sys.exit(1)
    app_id = app["id"]
    print(f"App record: {app['attributes']['name']} ({app_id}), primary locale {app['attributes'].get('primaryLocale')}")
    out("app_exists", "true")
    out("app_id", app_id)

    # Category: Education (on the editable app info).
    infos = call("GET", f"/v1/apps/{app_id}/appInfos").get("data", [])
    for info in infos:
        state = info["attributes"].get("appStoreState") or info["attributes"].get("state")
        r = call("PATCH", f"/v1/appInfos/{info['id']}", {"data": {"type": "appInfos", "id": info["id"], "relationships": {
            "primaryCategory": {"data": {"type": "appCategories", "id": "EDUCATION"}}}}}, soft=True)
        print(f"  category Education on appInfo ({state}):", "ok" if "error" not in r else "skipped")

    # TestFlight test information (beta app localization) — factual text only.
    desc_ar = ("NOVA Board سبورة رقمية ودفتر للأساتذة على iPad: أقلام متعددة مع Apple Pencil، خلفيات وقوالب، استيراد PDF والكتابة عليه، "
               "وعرض مستقل على الشاشة الخارجية (USB-C / HDMI / AirPlay) بلا أدوات، مع وضع المقدِّم والتجميد والإظلام والليزر.")
    feedback = os.environ.get("FEEDBACK_EMAIL", "")
    privacy = os.environ.get("PRIVACY_URL", "")
    locs = call("GET", f"/v1/apps/{app_id}/betaAppLocalizations").get("data", [])
    attrs = {"description": desc_ar}
    if feedback: attrs["feedbackEmail"] = feedback
    if privacy: attrs["privacyPolicyUrl"] = privacy
    if locs:
        for l in locs:
            call("PATCH", f"/v1/betaAppLocalizations/{l['id']}", {"data": {"type": "betaAppLocalizations", "id": l["id"], "attributes": attrs}}, soft=True)
        print("  TestFlight test information updated")
    else:
        for locale in ("ar-SA", "en-US"):
            r = call("POST", "/v1/betaAppLocalizations", {"data": {"type": "betaAppLocalizations", "attributes": {**attrs, "locale": locale},
                     "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}}, soft=True)
            if "error" not in r:
                print(f"  TestFlight test information created ({locale})")
                break


def distribute():
    app = find_app()
    if not app:
        print("::error::app record missing"); sys.exit(1)
    app_id = app["id"]
    build_no = os.environ["BUILD_NUMBER"]
    version = os.environ.get("VERSION", "1.0.0")
    build = None
    deadline = time.time() + 45 * 60
    print(f"Waiting for build {version} ({build_no}) to finish processing…")
    while time.time() < deadline:
        r = call("GET", f"/v1/builds?filter[app]={app_id}&filter[version]={build_no}&filter[preReleaseVersion.version]={version}&limit=5")
        data = r.get("data", [])
        if data:
            build = data[0]
            st = build["attributes"]["processingState"]
            print("  processingState:", st)
            if st == "VALID": break
            if st in ("FAILED", "INVALID"):
                print(f"::error::Apple rejected the build: {st}"); sys.exit(1)
        time.sleep(45)
    if not build or build["attributes"]["processingState"] != "VALID":
        print("::warning::Build still processing after 45 min — it will appear in TestFlight once Apple finishes."); return
    bid = build["id"]
    out("build_id", bid)

    # Export compliance (the Info.plist already declares no non-exempt encryption; set it explicitly if still empty).
    if build["attributes"].get("usesNonExemptEncryption") is None:
        call("PATCH", f"/v1/builds/{bid}", {"data": {"type": "builds", "id": bid, "attributes": {"usesNonExemptEncryption": False}}}, soft=True)

    # What to test.
    note = os.environ.get("WHAT_TO_TEST", "جديد في العرض على الشاشة الخارجية: «عرض نظيف» يملأ عرض الشاشة بالصفحة العمودية ويتبع قلمك، «مطابق» يمتد ليملأ الشاشة، إطار أزرق على صفحتك يبيّن ما يراه الجمهور، و«سبورة» بمقاس الشاشة. وأيضًا: استوديو البث (زر الموجات في الشريط العلوي). وصّل كاميرا USB بالآيباد لتظهر صورتك يسار السبورة في إطار واحد، ثم شارك شاشة الآيباد في Zoom. جرّب: التخطيطات الأربعة، زر + لصفحة بمقاس البث، وزر «تسجيل» لحفظ الحصة MP4 ثم تشغيلها من قائمة التسجيلات. المطلوب تجربته على الجهاز: الكاميرا والصوت أثناء مشاركة الشاشة في Zoom، والصوت داخل التسجيل.")
    locs = call("GET", f"/v1/builds/{bid}/betaBuildLocalizations").get("data", [])
    if locs:
        for l in locs:
            call("PATCH", f"/v1/betaBuildLocalizations/{l['id']}", {"data": {"type": "betaBuildLocalizations", "id": l["id"], "attributes": {"whatsNew": note}}}, soft=True)
    else:
        for locale in ("ar-SA", "en-US"):
            r = call("POST", "/v1/betaBuildLocalizations", {"data": {"type": "betaBuildLocalizations", "attributes": {"locale": locale, "whatsNew": note},
                     "relationships": {"build": {"data": {"type": "builds", "id": bid}}}}}, soft=True)
            if "error" not in r: break

    # Internal group "Owner" with access to all builds, containing the account's admins.
    groups = call("GET", f"/v1/apps/{app_id}/betaGroups?limit=50").get("data", [])
    internal = [g for g in groups if g["attributes"].get("isInternalGroup")]
    if internal:
        group = internal[0]
    else:
        group = call("POST", "/v1/betaGroups", {"data": {"type": "betaGroups", "attributes": {"name": "Owner", "isInternalGroup": True, "hasAccessToAllBuilds": True},
                     "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}})["data"]
        print("  created internal group Owner")
    gid = group["id"]
    if not group["attributes"].get("hasAccessToAllBuilds"):
        call("POST", f"/v1/betaGroups/{gid}/relationships/builds", {"data": [{"type": "builds", "id": bid}]}, soft=True)
    users = call("GET", "/v1/users?limit=50", soft=True).get("data", [])
    existing = {t["attributes"].get("email", "").lower() for t in call("GET", f"/v1/betaGroups/{gid}/betaTesters?limit=200").get("data", [])}
    for u in users:
        a = u["attributes"]
        email = (a.get("username") or "").lower()
        if not email or email in existing: continue
        if not set(a.get("roles", [])) & {"ACCOUNT_HOLDER", "ADMIN"}: continue
        r = call("POST", "/v1/betaTesters", {"data": {"type": "betaTesters", "attributes": {"email": email, "firstName": a.get("firstName", ""), "lastName": a.get("lastName", "")},
                 "relationships": {"betaGroups": {"data": [{"type": "betaGroups", "id": gid}]}}}}, soft=True)
        print(f"  tester {email[:3]}…: {'added' if 'error' not in r else 'already/failed'}")
    print(f"::notice::Build {version} ({build_no}) جاهز في TestFlight — مجموعة {group['attributes']['name']} الداخلية")


if __name__ == "__main__":
    {"prepare": prepare, "distribute": distribute}[sys.argv[1]]()
