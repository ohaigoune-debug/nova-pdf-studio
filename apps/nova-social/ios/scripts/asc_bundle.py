#!/usr/bin/env python3
"""يسجّل معرّف الحزمة com.haigoune.novasocial في حساب Apple ويفعّل الإشعارات عليه (App Store Connect API)."""
import json, os, sys, time, urllib.request, urllib.error
import jwt  # pyjwt

KEY_ID, ISSUER = os.environ["ASC_KEY_ID"], os.environ["ASC_ISSUER_ID"]
KEY = open(os.environ["ASC_KEY_PATH"]).read()
BUNDLE = os.environ.get("BUNDLE_ID", "com.haigoune.novasocial")
NAME = os.environ.get("APP_NAME", "Nova Social")

def token():
    now = int(time.time())
    return jwt.encode({"iss": ISSUER, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}, KEY,
                      algorithm="ES256", headers={"kid": KEY_ID, "typ": "JWT"})

def call(method, path, body=None):
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        msg = e.read().decode()
        if e.code == 409:
            return {"conflict": msg}
        print(f"::error::ASC {method} {path} → {e.code}: {msg[:600]}")
        sys.exit(1)

found = call("GET", f"/v1/bundleIds?filter[identifier]={BUNDLE}&limit=5")
ids = [d for d in found.get("data", []) if d["attributes"]["identifier"] == BUNDLE]
if ids:
    bid = ids[0]["id"]
    print(f"Bundle ID exists: {BUNDLE} ({bid})")
else:
    r = call("POST", "/v1/bundleIds", {"data": {"type": "bundleIds",
             "attributes": {"identifier": BUNDLE, "name": NAME, "platform": "IOS"}}})
    bid = r["data"]["id"]
    print(f"Registered bundle ID {BUNDLE} ({bid})")

caps = call("GET", f"/v1/bundleIds/{bid}/bundleIdCapabilities")
have = {c["attributes"]["capabilityType"] for c in caps.get("data", [])}
if "PUSH_NOTIFICATIONS" not in have:
    call("POST", "/v1/bundleIdCapabilities", {"data": {"type": "bundleIdCapabilities",
         "attributes": {"capabilityType": "PUSH_NOTIFICATIONS"},
         "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bid}}}}})
    print("Enabled PUSH_NOTIFICATIONS")
else:
    print("Push notifications already enabled")

apps = call("GET", f"/v1/apps?filter[bundleId]={BUNDLE}&limit=5")
if not apps.get("data"):
    print(f"::warning::لا يوجد تطبيق في App Store Connect بمعرّف {BUNDLE}. أنشئه مرة واحدة: App Store Connect → Apps → + New App → اختر {BUNDLE}. ثم أعد التشغيل.")
    with open(os.environ.get("GITHUB_OUTPUT", "/dev/null"), "a") as f:
        f.write("app_exists=false\n")
else:
    print("App record:", apps["data"][0]["attributes"]["name"])
    with open(os.environ.get("GITHUB_OUTPUT", "/dev/null"), "a") as f:
        f.write("app_exists=true\n")
