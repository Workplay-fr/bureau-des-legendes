// Cloudflare Pages : /api/broker, même logique que la fonction Netlify.
import handler from "../../netlify/functions/broker.mjs";
export const onRequest = (ctx) => handler(ctx.request, ctx);
