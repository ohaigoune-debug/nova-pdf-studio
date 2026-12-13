import express, { type Response } from "express";
import crypto from "node:crypto";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { DB, now } from "./db.js";
import { hashToken, randomToken, safeEqual } from "./storage.js";
import type { Config } from "./config.js";

export const SCOPE = "studio";

/**
 * OAuth 2.1 (PKCE + dynamic client registration) for Claude's custom connector.
 * The owner approves each connection by typing OWNER_PASSWORD on the consent page;
 * tokens are stored only as SHA-256 hashes.
 */
export class StudioOAuthProvider implements OAuthServerProvider {
  private attempts = new Map<string, { n: number; until: number }>();

  constructor(private db: DB, private cfg: Config) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (id: string) => {
        const r = this.db.get("SELECT data FROM oauth_clients WHERE client_id=?", id);
        return r ? (JSON.parse(r.data) as OAuthClientInformationFull) : undefined;
      },
      registerClient: (client: any) => {
        const full = { ...client, client_id: client.client_id ?? crypto.randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) };
        this.db.run("INSERT INTO oauth_clients (client_id,data,created_at) VALUES (?,?,?)", full.client_id, JSON.stringify(full), now());
        return full as OAuthClientInformationFull;
      },
    };
  }

  /** Signed, short-lived blob carrying the authorization request through the consent form. */
  private seal(o: object): string {
    const body = Buffer.from(JSON.stringify({ ...o, exp: Date.now() + 10 * 60_000 })).toString("base64url");
    const mac = crypto.createHmac("sha256", this.cfg.signingSecret).update("oauth:" + body).digest("base64url");
    return `${body}.${mac}`;
  }

  unseal(s: string): any | null {
    const [body, mac] = String(s).split(".");
    if (!body || !mac) return null;
    const exp = crypto.createHmac("sha256", this.cfg.signingSecret).update("oauth:" + body).digest("base64url");
    if (!safeEqual(exp, mac)) return null;
    const o = JSON.parse(Buffer.from(body, "base64url").toString());
    return o.exp > Date.now() ? o : null;
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const req = this.seal({
      client_id: client.client_id,
      redirect_uri: params.redirectUri,
      challenge: params.codeChallenge,
      state: params.state,
      scopes: params.scopes?.length ? params.scopes : [SCOPE],
      resource: params.resource?.toString(),
    });
    res.status(200).type("html").send(consentPage(client.client_name ?? "Claude", new URL(params.redirectUri).host, req));
  }

  /** Called by POST /oauth/approve. */
  approve(sealed: string, password: string, ip: string): { redirect: string } | { error: string; status: number } {
    const a = this.attempts.get(ip);
    if (a && a.until > Date.now()) return { error: "محاولات كثيرة. انتظر 15 دقيقة.", status: 429 };
    const r = this.unseal(sealed);
    if (!r) return { error: "انتهت صلاحية الطلب. أعد الربط من Claude.", status: 400 };
    if (!safeEqual(password ?? "", this.cfg.ownerPassword)) {
      const n = (a?.n ?? 0) + 1;
      this.attempts.set(ip, { n, until: n >= 5 ? Date.now() + 15 * 60_000 : 0 });
      return { error: "كلمة المرور غير صحيحة.", status: 401 };
    }
    this.attempts.delete(ip);
    const code = randomToken();
    this.db.run(
      "INSERT INTO oauth_codes (code_hash,client_id,challenge,redirect_uri,scopes,resource,expires_at) VALUES (?,?,?,?,?,?,?)",
      hashToken(code), r.client_id, r.challenge, r.redirect_uri, JSON.stringify(r.scopes), r.resource ?? null, Date.now() + 5 * 60_000);
    const u = new URL(r.redirect_uri);
    u.searchParams.set("code", code);
    if (r.state) u.searchParams.set("state", r.state);
    return { redirect: u.toString() };
  }

  async challengeForAuthorizationCode(_client: OAuthClientInformationFull, code: string): Promise<string> {
    const r = this.db.get("SELECT challenge FROM oauth_codes WHERE code_hash=?", hashToken(code));
    if (!r) throw new InvalidGrantError("Invalid authorization code");
    return r.challenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _v?: string, redirectUri?: string): Promise<OAuthTokens> {
    const h = hashToken(code);
    const r = this.db.get("SELECT * FROM oauth_codes WHERE code_hash=?", h);
    this.db.run("DELETE FROM oauth_codes WHERE code_hash=?", h); // single use
    if (!r || r.client_id !== client.client_id || r.expires_at < Date.now()) throw new InvalidGrantError("Invalid or expired code");
    if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError("redirect_uri mismatch");
    return this.issue(client.client_id, JSON.parse(r.scopes), r.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refresh: string): Promise<OAuthTokens> {
    const h = hashToken(refresh);
    const r = this.db.get("SELECT * FROM oauth_tokens WHERE token_hash=? AND kind='refresh'", h);
    if (!r || r.revoked || r.client_id !== client.client_id || r.expires_at < Date.now()) throw new InvalidGrantError("Invalid refresh token");
    this.db.run("UPDATE oauth_tokens SET revoked=1 WHERE token_hash=?", h); // rotation
    return this.issue(client.client_id, JSON.parse(r.scopes), r.resource);
  }

  private issue(clientId: string, scopes: string[], resource: string | null): OAuthTokens {
    const access = randomToken(), refresh = randomToken();
    const t = Date.now();
    this.db.run("INSERT INTO oauth_tokens (token_hash,kind,client_id,scopes,resource,expires_at) VALUES (?,?,?,?,?,?)",
      hashToken(access), "access", clientId, JSON.stringify(scopes), resource, t + this.cfg.accessTokenTtl * 1000);
    this.db.run("INSERT INTO oauth_tokens (token_hash,kind,client_id,scopes,resource,expires_at) VALUES (?,?,?,?,?,?)",
      hashToken(refresh), "refresh", clientId, JSON.stringify(scopes), resource, t + this.cfg.refreshTokenTtl * 1000);
    this.db.run("DELETE FROM oauth_tokens WHERE expires_at < ?", t - 86400_000);
    return { access_token: access, token_type: "Bearer", expires_in: this.cfg.accessTokenTtl, refresh_token: refresh, scope: scopes.join(" ") };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const r = this.db.get("SELECT * FROM oauth_tokens WHERE token_hash=? AND kind='access'", hashToken(token));
    if (!r || r.revoked || r.expires_at < Date.now()) throw new InvalidTokenError("Invalid or expired token");
    return {
      token, clientId: r.client_id, scopes: JSON.parse(r.scopes), expiresAt: Math.floor(r.expires_at / 1000),
      resource: r.resource ? new URL(r.resource) : undefined,
    };
  }

  async revokeToken(_client: OAuthClientInformationFull, req: { token: string }): Promise<void> {
    this.db.run("UPDATE oauth_tokens SET revoked=1 WHERE token_hash=?", hashToken(req.token));
  }

  router(): express.Router {
    const r = express.Router();
    r.post("/oauth/approve", express.urlencoded({ extended: false, limit: "16kb" }), (req, res) => {
      const out = this.approve(String(req.body?.request ?? ""), String(req.body?.password ?? ""), req.ip ?? "?");
      if ("redirect" in out) return res.redirect(302, out.redirect);
      res.status(out.status).type("html").send(consentPage("Claude", "", String(req.body?.request ?? ""), out.error));
    });
    return r;
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function consentPage(clientName: string, host: string, sealed: string, error?: string) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nova Studio — ربط Claude</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0B0B14;color:#F8FAFC;font-family:"IBM Plex Sans Arabic",system-ui,sans-serif}
.card{background:#191827;border:1px solid #2a2840;border-radius:20px;padding:28px;width:min(420px,90vw);box-shadow:0 20px 60px #0008}
h1{font-size:22px;margin:0 0 6px}p{color:#b9b6cf;line-height:1.7;margin:0 0 16px}
input{width:100%;box-sizing:border-box;padding:14px;border-radius:12px;border:1px solid #3a3756;background:#0B0B14;color:#F8FAFC;font-size:16px}
button{margin-top:14px;width:100%;padding:14px;border:0;border-radius:12px;background:#8B5CF6;color:#fff;font-size:17px;font-weight:700}
.err{color:#FF6B61;margin-bottom:12px}.dot{color:#A78BFA}
</style></head><body><form class="card" method="post" action="/oauth/approve">
<h1><span class="dot">●</span> Nova Studio</h1>
<p>يطلب <b>${esc(clientName)}</b>${host ? ` (${esc(host)})` : ""} الوصول إلى سكريبتاتك وتسجيلاتك ومشاريعك.</p>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<input type="hidden" name="request" value="${esc(sealed)}">
<input type="password" name="password" placeholder="كلمة مرور المالك" autocomplete="current-password" required autofocus>
<button type="submit">السماح بالوصول</button>
</form></body></html>`;
}
