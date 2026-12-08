// Protège tout le site par mot de passe : SITE_PASSWORD, un second mot de passe facultatif SITE_PASSWORD_2,
// et un mot de passe invité SITE_PASSWORD_INVITE qui exige l'e-mail du visiteur.
// Chaque mot de passe a son propre jeton : retirer un secret déconnecte ceux qui sont entrés avec.
// Entrée d'un invité : son e-mail devient un contact Nexudus, et une alerte part par e-mail
// via Resend (variables RESEND_API_KEY, ALERTE_EMAIL, ALERTE_DE), sinon via le Worker bdl-notif.
// Sans cookie valide, chaque page affiche l'écran de connexion ; les appels /api/* répondent 401.
// Les images de /img/ restent servies pour que l'écran de connexion puisse les afficher.
// /portail/ contient l'habillage chargé par le portail membre Nexudus : il doit rester public.

const COOKIE = "bdl_acces";
const DUREE = 60 * 60 * 24 * 30; // 30 jours

import { contact } from "../lib/nexudus.mjs";
import { TURNSTILE_SITEKEY, cookieEmail, lireCookieEmail, demanderAcces, suivre, injecter, relaisVu, estPageHtml } from "../lib/demo-acces.mjs";
// Accès visiteur (déc. 2026) : un e-mail suffit, avec anti-robot Turnstile vérifié par workplay.fr, qui enregistre la visite,
// envoie l'e-mail avec les liens des deux démonstrateurs et suit la lecture de la vidéo. Les mots de passe restent pour l'équipe.

const env = k => (globalThis.Netlify && Netlify.env.get(k)) || (globalThis.process && process.env[k]) || "";

async function jeton(secret) {
  const cle = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cle, new TextEncoder().encode("bdl-acces-v1"));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function egal(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const lireCookie = (req, nom) => (req.headers.get("cookie") || "").split(/;\s*/).map(c => c.split("=")).find(([k]) => k === nom)?.[1] || "";
const sur = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const versInterne = s => (typeof s === "string" && s.startsWith("/") && !s.startsWith("//") ? s : "/");

const emailValide = e => /^[^\s@<>"]{1,64}@[^\s@<>"]+\.[a-z]{2,}$/i.test(e) && e.length <= 160;

// Alerte d'entrée d'un invité : contact Nexudus + e-mail via le Worker bdl-notif. Ne bloque jamais l'entrée.
async function signaler(context, req, email, suite) {
  const quand = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full", timeStyle: "short" });
  let nouveau = null;
  try {
    const local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, "").trim();
    const nom = local ? local.replace(/\b\p{L}/gu, c => c.toUpperCase()) : email;
    const c = await contact({ nom, email, note: `Visiteur du site démo bdl.workplay.fr (accès invité). Entrée le ${quand}.` });
    nouveau = c.nouveau;
  } catch (e) { console.error("Contact visiteur non créé :", e.status || e.message); }
  const cf = req.cf || {};
  const lieu = [cf.city, cf.country].filter(Boolean).join(", ") || "inconnu";
  const nav = (req.headers.get("user-agent") || "").slice(0, 200);
  const lignes = [`${email} vient d'entrer sur bdl.workplay.fr avec le mot de passe invité.`, "", `Quand : ${quand}`, `Page demandée : ${suite}`, `Lieu approximatif : ${lieu}`, `Navigateur : ${nav}`, "",
    nouveau === true ? "Un nouveau contact a été créé dans Nexudus." : nouveau === false ? "Ce contact existait déjà dans Nexudus." : ""];
  // Alerte par Resend (domaine d'envoi déjà vérifié chez Resend). Variables Cloudflare : RESEND_API_KEY (secret),
  // ALERTE_EMAIL (destinataire) et ALERTE_DE (expéditeur, sur le domaine vérifié).
  const lire = k => (context.env && context.env[k]) || env(k);
  const cle = lire("RESEND_API_KEY"), dest = lire("ALERTE_EMAIL"), de = lire("ALERTE_DE");
  if (cle && dest && de) {
    try {
      const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${cle}`, "content-type": "application/json" },
        body: JSON.stringify({ from: `Bureau des Légendes <${de}>`, to: dest.split(",").map(x => x.trim()).filter(Boolean), reply_to: email,
          subject: `Visite du site BDL : ${email}`, text: lignes.join("\n"),
          html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#19110B"><p><b>${sur(email)}</b> vient d'entrer sur <a href="https://bdl.workplay.fr">bdl.workplay.fr</a> avec le mot de passe invité.</p><table style="border-collapse:collapse;font-size:14px">${[["Quand", quand], ["Page demandée", suite], ["Lieu approximatif", lieu], ["Navigateur", nav]].map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6B635C">${k}</td><td style="padding:3px 0">${sur(v)}</td></tr>`).join("")}</table><p style="color:#6B635C">${sur(lignes[7])}</p></div>` }) });
      if (!r.ok) console.error("Alerte Resend refusée :", r.status, (await r.text()).slice(0, 200));
    } catch (e) { console.error("Alerte Resend non envoyée :", e.message); }
    return;
  }
  // Sinon, relais par le Worker bdl-notif (service binding NOTIF)
  const notif = context.env && context.env.NOTIF;
  if (notif) {
    try {
      await notif.fetch("https://bdl-notif/", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, quand, page: suite, ville: cf.city || "", pays: cf.country || "", navigateur: nav, nouveau }) });
    } catch (e) { console.error("Alerte e-mail non envoyée :", e.message); }
  }
}

export default async (req, context) => {
  const url = new URL(req.url);
  const p = url.pathname;
  if (p.startsWith("/img/email/")) {
    // Modèles d'e-mails : lisibles depuis l'éditeur de Flow, y compris à travers la redirection .html → sans extension
    const r = await context.next();
    const h = new Headers(r.headers); h.set("access-control-allow-origin", "*");
    return new Response(r.body, { status: r.status, headers: h });
  }
  if (p.startsWith("/img/") || p.startsWith("/portail/")) return context.next();

  const secrets = ["SITE_PASSWORD", "SITE_PASSWORD_2"].map(env).filter(Boolean);
  const invite = env("SITE_PASSWORD_INVITE");
  const secret = secrets.length > 0 || !!invite;
  const jetons = await Promise.all(secrets.map(jeton));
  const jetonInvite = invite ? await jeton(invite) : null;
  const cleSite = secrets[0] || invite || "bdl";
  if (jetonInvite) jetons.push(jetonInvite);

  if (p === "/deconnexion") {
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }

  if (p === "/connexion" && req.method === "POST") {
    const f = await req.formData().catch(() => null);
    const mdp = f ? String(f.get("mot_de_passe") || "") : "";
    const email = f ? String(f.get("email") || "").trim().toLowerCase() : "";
    const suite = versInterne(f && f.get("suite"));
    if (!mdp) {
      // Visiteur : e-mail + anti-robot
      if (!emailValide(email)) return page(suite, "Indiquez votre adresse e-mail pour entrer.", 400, email);
      const r = await demanderAcces({ email, site: "bdl", ts: f ? String(f.get("cf-turnstile-response") || "") : "", page: suite, req });
      if (!r.ok) return page(suite, r.erreur === "robot" ? "La vérification anti-robot n'a pas abouti. Réessayez." : "L'accès est momentanément indisponible. Réessayez dans un instant.", 403, email);
      const tache = signaler(context, req, email, suite);
      if (context.waitUntil) context.waitUntil(tache); else await tache;
      return new Response(null, { status: 303, headers: { location: suite, "set-cookie": `${COOKIE}=${await cookieEmail(cleSite, email, r.jeton)}; Path=/; Max-Age=${DUREE}; HttpOnly; Secure; SameSite=Lax`, "x-robots-tag": "noindex, nofollow" } });
    }
    if (!secret) return page(suite, "L'accès n'est pas encore configuré. Revenez un peu plus tard.", 503, email);
    const saisi = await jeton(mdp);
    const attendu = jetons.find(j => egal(saisi, j));
    if (attendu && jetonInvite && egal(attendu, jetonInvite)) {
      // Mot de passe invité : l'e-mail est obligatoire
      if (!emailValide(email)) return page(suite, "Indiquez votre adresse e-mail pour entrer.", 400, email);
      const tache = signaler(context, req, email, suite);
      if (context.waitUntil) context.waitUntil(tache); else await tache;
    }
    if (attendu) {
      return new Response(null, { status: 303, headers: { location: suite, "set-cookie": `${COOKIE}=${attendu}; Path=/; Max-Age=${DUREE}; HttpOnly; Secure; SameSite=Lax`, "x-robots-tag": "noindex, nofollow" } });
    }
    await new Promise(r => setTimeout(r, 700));
    return page(suite, "Ce mot de passe n'est pas le bon.", 401, email);
  }

  const recu = lireCookie(req, COOKIE);
  const acces = recu.startsWith("v2.") ? await lireCookieEmail(cleSite, recu) : null;
  if (acces || (recu && jetons.some(j => egal(recu, j)))) {
    if (acces && p === "/__vu" && req.method === "POST") return relaisVu(req, acces, "bdl");
    if (acces && estPageHtml(req, p) && context.waitUntil) context.waitUntil(suivre(acces, "bdl", { type: "page", chemin: p }));
    let r = await context.next();
    if (acces && typeof HTMLRewriter !== "undefined") r = injecter(r);
    const h = new Headers(r.headers); h.set("x-robots-tag", "noindex, nofollow");
    return new Response(r.body, { status: r.status, headers: h });
  }

  if (p.startsWith("/api/")) {
    return new Response(JSON.stringify({ ok: false, erreur: "Session expirée. Rechargez la page pour vous reconnecter." }), { status: 401, headers: { "content-type": "application/json; charset=utf-8" } });
  }
  let suiteInit = p === "/connexion" ? "/" : p + url.search;
  // Première visite sur l'accueil depuis un navigateur qui n'est pas en français : écran et site en anglais.
  if ((suiteInit === "/" || suiteInit === "/plateau/") && !/^fr\b/i.test(req.headers.get("accept-language") || "fr")) suiteInit = versEn(suiteInit);
  return page(suiteInit, "", 401);
};

// Écran d'accès : même gabarit que celui de StockBox (carte vitrée sur la photo), aux couleurs du Bureau des Légendes.
// Version anglaise pour les pages /en/ et /plateau/en/, et proposée d'office aux navigateurs qui ne sont pas en français.
const ERREURS_EN = { "La vérification anti-robot n'a pas abouti. Réessayez.": "The anti-bot check failed. Please try again.", "L'accès est momentanément indisponible. Réessayez dans un instant.": "Access is temporarily unavailable. Please try again shortly.", "Ce mot de passe n'est pas le bon.": "Incorrect password.", "Indiquez votre adresse e-mail pour entrer.": "Please enter your email address to come in.", "L'accès n'est pas encore configuré. Revenez un peu plus tard.": "Access is not set up yet. Please come back a little later." };
const estEn = s => /^\/(en|plateau\/en)(\/|$|\?)/.test(String(s || ""));
const versEn = s => (/^\/plateau(\/|$|\?)/.test(s) ? "/plateau/en/" : "/en/");
const versFr = s => (/^\/plateau(\/|$|\?)/.test(s) ? "/plateau/" : "/");
function page(suite, erreur, status, email = "") {
  const en = estEn(suite), T = (fr, an) => (en ? an : fr);
  const equipe = /mot de passe|configuré/.test(erreur);
  if (en && erreur) erreur = ERREURS_EN[erreur] || erreur;
  const html = `<!doctype html><html lang="${en ? "en" : "fr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#140D08"><title>Bureau des Légendes · ${T("Accès à la démo", "Demo access")}</title><link rel="icon" type="image/png" href="/img/mark-noir.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Jost:wght@300;400;500&display=swap">
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<style>
:root{--noir:#140D08;--creme:#F6F1EB;--gris:#C9C0B6;--bleu:#7FA6D6;--f:"Jost","Futura","Century Gothic","Avenir Next",system-ui,sans-serif}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;font:400 16px/1.55 var(--f);color:#fff;background:var(--noir) url(/img/entree.webp) center/cover no-repeat;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;background:linear-gradient(180deg,rgba(20,13,8,.6),rgba(20,13,8,.3) 45%,rgba(20,13,8,.85))}
main{position:relative;min-height:100%;display:grid;place-items:center;padding:24px}
.carte{position:relative;width:min(460px,100%);padding:34px 30px 28px;border-radius:28px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.26);backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);box-shadow:0 30px 80px rgba(0,0,0,.4);animation:up .8s cubic-bezier(.22,1,.36,1) both}
.logo{display:flex;align-items:center}.logo img{height:40px;width:auto;display:block}
.langue{position:absolute;top:26px;right:26px;display:flex;gap:2px;font:500 11px/1 var(--f);letter-spacing:.16em}
.langue a{color:rgba(255,255,255,.6);text-decoration:none;padding:7px 8px;border-radius:999px}.langue a:hover{color:#fff}.langue a[aria-current]{color:var(--noir);background:var(--creme)}
h1{font:300 clamp(28px,5vw,34px)/1.12 var(--f);letter-spacing:.06em;text-transform:uppercase;margin:24px 0 10px}
p{margin:0 0 22px;color:rgba(255,255,255,.82)}
.champ{display:flex;background:#fff;border-radius:999px;padding:5px 5px 5px 20px;gap:6px}
input{flex:1;min-width:0;border:0;outline:none;font:400 16px/1 var(--f);color:var(--noir);background:transparent}
button{border:0;border-radius:999px;background:var(--noir);color:var(--creme);font:500 12.5px/1 var(--f);letter-spacing:.16em;text-transform:uppercase;padding:15px 22px;cursor:pointer;transition:transform .2s,background .2s;white-space:nowrap}
button:hover{background:#2a1d13;transform:translateY(-1px)}
.ts{margin-top:12px;min-height:0}
.err{min-height:1.4em;margin:10px 4px 0;color:#F3C9A8;font-size:14px}
.rgpd{margin:4px 4px 0;font-size:12.5px;color:rgba(255,255,255,.66)}
.equipe{background:none;border:0;padding:0;margin-top:14px;color:rgba(255,255,255,.7);font:400 13px/1.4 var(--f);letter-spacing:0;text-transform:none;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.equipe:hover{color:#fff;transform:none;background:none}
.mdp{display:none;margin-top:14px}.mdp.on{display:flex}
.note{margin-top:22px;padding-top:18px;border-top:1px solid rgba(255,255,255,.2);font-size:13px;color:rgba(255,255,255,.72)}
.note b{color:#fff;font-weight:500}.note a{color:var(--bleu)}
.autre{display:flex;align-items:center;gap:12px;margin-top:16px;padding:8px 12px 8px 8px;border-radius:16px;background:rgba(255,255,255,.07);color:rgba(255,255,255,.78);font-size:13px;text-decoration:none;transition:background .2s}
.autre+.autre{margin-top:8px}
.autre:hover{background:rgba(255,255,255,.14);color:#fff}.autre img{width:56px;height:38px;object-fit:cover;border-radius:10px;flex:none}.autre b{color:#fff;font-weight:500}.autre i{margin-left:auto;font-style:normal;color:var(--bleu)}
@keyframes up{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.carte{animation:none}}
</style></head><body><main><form class="carte" method="post" action="/connexion" id="f">
<nav class="langue" aria-label="${T("Langue", "Language")}"><a href="${sur(en ? versFr(suite) : suite)}" lang="fr" ${en ? "" : 'aria-current="true"'}>FR</a><a href="${sur(en ? suite : versEn(suite))}" lang="en" ${en ? 'aria-current="true"' : ""}>EN</a></nav>
<div class="logo"><img src="/img/logo-blanc.png" alt="Bureau des Légendes"></div>
<h1>${T("Accès à la démo", "Demo access")}</h1><p>${T("Indiquez votre e-mail professionnel pour visiter le site et voir la vidéo côté exploitant.", "Enter your work email to visit the site and watch the operator-side video.")}</p>
<div class="champ"><input name="email" type="email" value="${sur(email)}" placeholder="${T("nom@entreprise.fr", "name@company.com")}" autocomplete="email" inputmode="email" aria-label="E-mail" ${equipe ? "" : "required autofocus"}><button type="submit">${T("Entrer", "Enter")}</button></div>
<div class="ts cf-turnstile" data-sitekey="${TURNSTILE_SITEKEY}" data-theme="dark" data-appearance="interaction-only" data-size="flexible"></div>
<input type="hidden" name="suite" value="${sur(suite)}"><p class="err" role="alert">${sur(erreur)}</p>
<p class="rgpd">${T("Votre e-mail sert uniquement à vous donner accès à la démonstration et à vous recontacter à ce sujet. Vous recevrez un e-mail avec les liens des deux démonstrateurs.", "Your email is only used to give you access to the demo and to contact you about it. You will receive an email with links to both demos.")}</p>
<button class="equipe" type="button" id="eq">${T("Accès équipe : mot de passe", "Team access: password")}</button>
<div class="champ mdp ${equipe ? "on" : ""}" id="mdp"><input name="mot_de_passe" type="password" placeholder="${T("Mot de passe", "Password")}" autocomplete="current-password" aria-label="${T("Mot de passe", "Password")}"><button type="submit">OK</button></div>
<div class="note"><b>${T("Un lieu imaginaire.", "An imaginary place.")}</b> ${T("Le Bureau des Légendes est un coworking fictif, au 312, boulevard Haussmann. Disponibilités, réservations, devis et contrats fonctionnent avec", "Bureau des Légendes is a fictional coworking space at 312, boulevard Haussmann. Availability, bookings, quotes and contracts run on")} <b>Nexudus</b>${T(", la plateforme de gestion utilisée par plus de 4 000 espaces dans 90 pays.", ", the management platform used by more than 4,000 spaces in 90 countries.")} <a href="https://nexudus.com" target="_blank" rel="noopener">${T("Découvrir Nexudus", "Discover Nexudus")}</a></div>
<a class="autre" href="https://stockbox.workplay.fr/${en ? "en/" : ""}" target="_blank" rel="noopener"><img src="https://stockbox.workplay.fr/img/facade.webp" alt="" width="64" height="44"><span>${T("Voir aussi", "See also")} <b>${T("StockBox, la démo self-stockage", "StockBox, the self-storage demo")}</b></span><i aria-hidden="true">→</i></a>
<a class="autre" href="https://atrium.workplay.fr/" target="_blank" rel="noopener"><img src="https://atrium.workplay.fr/img/batiment.webp" alt="" width="64" height="44"><span>${T("Voir aussi", "See also")} <b>${T("Atrium, la démo flex office", "Atrium, the flex office demo")}</b></span><i aria-hidden="true">→</i></a>
</form></main>
<script>document.getElementById("eq").addEventListener("click",()=>{const m=document.getElementById("mdp");m.classList.toggle("on");if(m.classList.contains("on")){document.querySelector("[name=email]").removeAttribute("required");m.querySelector("input").focus()}})</script>
</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}

export const config = { path: "/*" };
