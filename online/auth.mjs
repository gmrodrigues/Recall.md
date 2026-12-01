import { isTutoringRoute, tutoringRoutes } from "./tutoring.mjs";
import { isInterfaceRoute, recallInterface } from "./interface.mjs";

const WEEK = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const master = env => env.MASTER_LOGIN?.trim().toLowerCase();
export const emailPattern = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
export const escape = value => value.replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
export const base64url = bytes => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const digest = async token => base64url(new Uint8Array(
  await crypto.subtle.digest("SHA-256", encoder.encode(token)),
));

export function page(title, body, status = 200, { wide = false } = {}) {
  return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Recall Online</title><style>
body{font:1rem system-ui;background:#f5f7fb;color:#16243d;margin:0;padding:2rem 1rem}
main{max-width:${wide ? "80rem" : "36rem"};margin:4vh auto;background:white;padding:2rem;border-radius:.75rem}
input,button{font:inherit;padding:.55rem;margin:.5rem 0}input{max-width:95%}
li{overflow-wrap:anywhere;margin-bottom:1rem}a{color:#214a98}
textarea{font:inherit;width:min(100%,50rem);box-sizing:border-box}
.tutoring-board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:.75rem}
.tutoring-board section{padding:.75rem;border-radius:.5rem;background:#f5f7fb}
.tutoring-board h2{font-size:1.05rem;margin-top:0}
.tutoring-board ul{padding-left:1.2rem}
</style><main><h1>${title}</h1>${body}</main></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "strict-origin",
      "X-Frame-Options": "DENY",
    },
  });
}

export function redirect(path, cookie) {
  const headers = new Headers({ Location: path, "Cache-Control": "no-store", "Referrer-Policy": "strict-origin" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function signingKey(env, usage) {
  return crypto.subtle.importKey(
    "raw", encoder.encode(env.LOGIN_JWT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, [usage],
  );
}

async function sign(value, env) {
  return base64url(new Uint8Array(await crypto.subtle.sign(
    "HMAC", await signingKey(env, "sign"), encoder.encode(value),
  )));
}

export async function session(request, env) {
  const cookie = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-recall=([^;]+)/)?.[1];
  if (!cookie || cookie.length > 2048) return null;
  try {
    const [header, payload, signature, extra] = cookie.split(".");
    if (extra !== undefined || !signature) return null;
    if (!/^[\w-]{43}$/.test(signature)) return null;
    const valid = await crypto.subtle.verify("HMAC", await signingKey(env, "verify"),
      Uint8Array.from(atob(signature.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0)),
      encoder.encode(`${header}.${payload}`));
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(
      atob(payload.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0),
    )));
    if (!Number.isInteger(claims.exp) || claims.exp <= now() || claims.aud !== env.PUBLIC_ORIGIN || !emailPattern.test(claims.sub)) return null;
    return claims.sub;
  } catch {
    return null;
  }
}

async function send(env, to, subject, text) {
  await env.EMAIL.send({ from: env.LOGIN_EMAIL_FROM, to, subject, text });
}

export async function approvedAccount(email, env) {
  if (email === master(env)) return true;
  return Boolean(await env.DB.prepare("SELECT 1 FROM accounts WHERE email = ? AND approved_at IS NOT NULL").bind(email).first());
}

async function sendLink(email, env, oauthTicket = null, tutorTicket = null) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await digest(token);
  await env.DB.prepare("INSERT INTO login_links (digest, email, expires_at, oauth_ticket, tutor_ticket) VALUES (?, ?, ?, ?, ?)")
    .bind(hash, email, now() + 900, oauthTicket, tutorTicket).run();
  try {
    await send(env, email, "Seu link para o Recall Online",
      `Abra o link e confirme a entrada. Ele expira em 15 minutos e pode ser usado uma vez.\n\n${env.PUBLIC_ORIGIN}/login/confirm?token=${token}`);
  } catch (error) {
    await env.DB.prepare("DELETE FROM login_links WHERE digest = ?").bind(hash).run();
    throw error;
  }
}

async function requestLink(request, env) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const oauthTicket = String(form.get("oauth") ?? "");
  const tutorTicket = String(form.get("tutor") ?? "");
  if (email.length > 254 || !emailPattern.test(email)) {
    return page("E-mail inválido", '<p><a href="/login">Voltar ao login</a></p>', 400);
  }
  await env.DB.prepare("INSERT OR IGNORE INTO accounts (email) VALUES (?)").bind(email).run();
  const time = now();
  const reserved = await env.DB.prepare(`UPDATE accounts SET last_link_at = ?
    WHERE email = ? AND last_link_at <= ? AND (approved_at IS NOT NULL OR email = ?) RETURNING email`)
    .bind(time, email, time - 60, master(env)).first();
  if (reserved) {
    try {
      await sendLink(email, env, /^[a-f0-9-]{36}$/.test(oauthTicket) ? oauthTicket : null,
        /^[\w-]{43}$/.test(tutorTicket) ? tutorTicket : null);
    } catch (error) {
      await env.DB.prepare("UPDATE accounts SET last_link_at = 0 WHERE email = ? AND last_link_at = ?")
        .bind(email, time).run();
      throw error;
    }
  }
  return page("Pedido recebido", "<p>Se seu acesso estiver autorizado, você receberá um link por e-mail. Novos acessos ficam em análise.</p>");
}

async function confirm(request, env) {
  const token = String((await request.formData()).get("token") ?? "");
  if (!/^[\w-]{43}$/.test(token)) return page("Link inválido", '<a href="/login">Pedir outro link</a>', 400);
  const result = await env.DB.prepare(`DELETE FROM login_links WHERE digest = ? AND expires_at > ?
    AND (email = ? OR EXISTS (SELECT 1 FROM accounts
      WHERE accounts.email = login_links.email AND approved_at IS NOT NULL)) RETURNING email, oauth_ticket, tutor_ticket`)
    .bind(await digest(token), now(), master(env)).first();
  if (!result) return page("Link usado ou expirado", '<a href="/login">Pedir outro link</a>', 400);
  const header = base64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = base64url(encoder.encode(JSON.stringify({
    sub: result.email, aud: env.PUBLIC_ORIGIN, iat: now(), exp: now() + WEEK,
  })));
  const unsigned = `${header}.${payload}`;
  const jwt = `${unsigned}.${await sign(unsigned, env)}`;
  const next = result.oauth_ticket ? "/oauth/resume?ticket=" + encodeURIComponent(result.oauth_ticket)
    : result.tutor_ticket ? "/tutoria/convite/" + encodeURIComponent(result.tutor_ticket) : "/";
  return redirect(next, `__Host-recall=${jwt}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${WEEK}`);
}

async function approvals(request, env, viewer) {
  if (!viewer && request.method === "GET") return redirect("/login");
  if (viewer !== master(env)) return page("Acesso restrito", '<a href="/login">Entrar</a>', 403);
  if (request.method === "POST") {
    const email = String((await request.formData()).get("email") ?? "");
    const approved = await env.DB.prepare(`UPDATE accounts SET approved_at = ?
      WHERE email = ? AND email <> ? AND approved_at IS NULL RETURNING email`)
      .bind(now(), email, master(env)).first();
    if (approved) {
      try {
        await sendLink(email, env);
      } catch {
        return page("Acesso aprovado", '<p>O envio falhou. A pessoa já pode pedir um novo link na tela de login.</p><a href="/admin/approvals">Voltar</a>', 502);
      }
    }
    return redirect("/admin/approvals");
  }
  const { results } = await env.DB.prepare(`SELECT email FROM accounts
    WHERE approved_at IS NULL AND email <> ? ORDER BY email`).bind(master(env)).all();
  const list = results.map(({ email }) => `<li><form method="post"><span>${escape(email)}</span>
  <input type="hidden" name="email" value="${escape(email)}">
  <button type="submit">Autorizar</button></form></li>`).join("");
  return page("Autorizações", `<a href="/">Voltar</a>${list ? `<ul>${list}</ul>` : "<p>Nenhum acesso pendente.</p>"}`);
}

export async function authRoutes(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!isTutoringRoute(path) && !isInterfaceRoute(path) && !["/login", "/login/confirm", "/logout", "/admin/approvals"].includes(path)) return null;
  if (!master(env) || !env.PUBLIC_ORIGIN || (env.LOGIN_JWT_SECRET?.length ?? 0) < 32) {
    return page("Login indisponível", "<p>Tente novamente mais tarde.</p>", 503);
  }
  if (!["GET", "HEAD"].includes(request.method) && request.headers.get("Origin") !== env.PUBLIC_ORIGIN) {
    return page("Solicitação inválida", "", 403);
  }
  if (request.method === "POST" && path === "/login") return requestLink(request, env);
  if (request.method === "POST" && path === "/login/confirm") return confirm(request, env);
  if (request.method === "POST" && path === "/logout") {
    return redirect("/login", "__Host-recall=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
  }
  if (path === "/admin/approvals" && ["GET", "POST"].includes(request.method)) {
    return approvals(request, env, await session(request, env));
  }
  if (isTutoringRoute(path)) return tutoringRoutes(request, env, await session(request, env));
  if (isInterfaceRoute(path)) {
    const viewer = await session(request, env);
    return recallInterface(request, env, viewer, viewer === master(env));
  }
  if (request.method !== "GET") return page("Método indisponível", "", 405);
  if (path === "/login/confirm") {
    const token = url.searchParams.get("token") ?? "";
    if (!/^[\w-]{43}$/.test(token)) return page("Link inválido", '<a href="/login">Pedir outro link</a>', 400);
    return page("Confirmar entrada", `<form method="post" action="/login/confirm">
<input type="hidden" name="token" value="${token}"><button>Entrar</button></form>`);
  }
  if (path === "/login") {
    const oauthTicket = url.searchParams.get("oauth") ?? "";
    const tutorTicket = url.searchParams.get("tutor") ?? "";
    return page("Entrar no Recall Online", `<form method="post"><label for="email">E-mail</label><br>
<input id="email" type="email" name="email" autocomplete="email" required maxlength="254">
${/^[a-f0-9-]{36}$/.test(oauthTicket) ? `<input type="hidden" name="oauth" value="${oauthTicket}">` : ""}
${/^[\w-]{43}$/.test(tutorTicket) ? `<input type="hidden" name="tutor" value="${tutorTicket}">` : ""}
<button>Solicitar link</button></form>`);
  }
  return null;
}

export async function remindApprovals(env, scheduledTime) {
  if (!master(env)) return;
  await env.DB.prepare("DELETE FROM login_links WHERE expires_at <= ?").bind(now()).run();
  await env.DB.prepare("DELETE FROM oauth_continuations WHERE expires_at <= ?").bind(now()).run();
  await env.DB.prepare("DELETE FROM oauth_storage WHERE expires_at <= ?").bind(now()).run();
  const pending = await env.DB.prepare(`SELECT count(*) AS total FROM accounts
    WHERE approved_at IS NULL AND email <> ?`).bind(master(env)).first();
  if (!pending.total) return;
  const day = new Date(scheduledTime).toISOString().slice(0, 10);
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO approval_reminders VALUES (?) RETURNING day").bind(day).first();
  if (!claim) return;
  try {
    await send(env, master(env), "Acessos pendentes no Recall Online",
      `Solicitações pendentes: ${pending.total}.\n\n${env.PUBLIC_ORIGIN}/admin/approvals`);
  } catch (error) {
    await env.DB.prepare("DELETE FROM approval_reminders WHERE day = ?").bind(day).run();
    throw error;
  }
}
