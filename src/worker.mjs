import { handle } from "./api.mjs";

export default {
  async fetch(req, env, ctx) {
    globalThis.__R2 = env.BUCKET;
    globalThis.__ASSETS = env.ASSETS;
    // نسجّل كل متغيرات البيئة/الأسرار (env binding الحقيقي حق Cloudflare — موجود دايماً بغض النظر عن طريقة
    // النشر) بمتغيّر عام تقرأ منه getEnv() بـ api.mjs. هذا يحل مشكلة اختفاء متغيرات الديسكورد بعد بعض عمليات
    // النشر لما process.env (عبر nodejs_compat_populate_process_env) ما ينعبّى صح.
    globalThis.__ENV = env;
    const { pathname } = new URL(req.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return handle(req);
    return env.ASSETS.fetch(req);
  },
};
