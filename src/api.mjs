// LSPD site API — Netlify Functions (v2) + Netlify Blobs
//
// GET  /api/content[?since=<version>]  -> محتوى الموقع (عام للجميع)
// POST /api/login                      -> {password} => {token}
// GET  /api/me                         -> التحقق من التوكن وإرجاع الدور (admin | affairs)
// PUT  /api/affairs-password           -> الأدمن يضبط كلمة سر الشؤون
// POST /api/strikes                    -> إصدار ستريك (أدمن أو شؤون)
// POST /api/strikes/<id>/cancel        -> إلغاء ستريك (أدمن فقط)
// PUT  /api/content                    -> {baseVersion, content} (أدمن فقط)
// POST /api/upload                     -> رفع صورة (أدمن فقط)
// POST /api/reports                    -> رفع تقرير نقاط (للجميع، يحتاج موافقة الأدمن)
// GET  /api/reports                    -> قائمة التقارير (أدمن)
// POST /api/reports/<id>/accept|reject -> قبول (يوزّع النقاط تلقائياً) أو رفض (أدمن)
// DELETE /api/reports/<id>             -> حذف تقرير منتهٍ (أدمن)
// GET  /api/img/<id>                   -> عرض صورة مرفوعة (عام)
// POST /api/signup                     -> طلب إنشاء حساب (للجميع: الاسم داخل الرول + الديسكورد + الرتبة + كلمة السر)
// GET  /api/signup/list                -> طلبات الحسابات (أدمن)
// POST /api/signup/<id>/accept|reject  -> قبول مع الصلاحيات أو رفض (أدمن) · DELETE /api/signup/<id> حذف طلب منتهٍ
//
// كلمة سر الأدمن تُحفظ في متغير البيئة ADMIN_PASSWORD (Netlify → Site settings → Environment variables)

import { getStore } from "./blobs-shim.mjs";
import crypto from "node:crypto";

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 ساعة
const MAX_CONTENT_BYTES = 1_500_000;
const MAX_IMAGE_BYTES = 4_800_000;
const MAX_FAILS = 8; // محاولات دخول فاشلة
const FAIL_WINDOW_MS = 10 * 60 * 1000; // خلال 10 دقائق

const site = () => getStore({ name: "lspd-site", consistency: "strong" });
const images = () => getStore({ name: "lspd-images", consistency: "strong" });

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extra,
    },
  });

// قراءة متغيرات البيئة: نقرأ أولاً من globalThis.__ENV (الـ env binding الحقيقي حق Cloudflare Workers — يُضبط
// بـ worker.mjs من env الممرّر لـ fetch، موجود دايماً مهما كانت طريقة النشر) وإذا ماكان موجود نرجع لـ
// process.env (يعتمد على compatibility flag "nodejs_compat_populate_process_env" وقد ما ينعبّى بكل طرق النشر/
// الإصدارات — صار يسبب مشكلة تختفي فيها متغيرات الديسكورد بعد بعض عمليات النشر رغم إنها محفوظة بإعدادات
// Cloudflare). هذا يخلي قراءة المتغيرات تشتغل دايماً بغض النظر عن طريقة النشر.
function getEnv(name) {
  try {
    if (globalThis.__ENV && globalThis.__ENV[name] !== undefined && globalThis.__ENV[name] !== null) return String(globalThis.__ENV[name]);
  } catch {}
  return (typeof process !== "undefined" && process.env && process.env[name]) || "";
}
const SCRYPT = (pw, salt) => crypto.scryptSync(pw, salt, 32, { N: Number(getEnv("SCRYPT_N")) || 2048 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => crypto.createHash("sha256").update(s).digest();
const b64u = (buf) => Buffer.from(buf).toString("base64url");

function adminPassword() {
  return getEnv("ADMIN_PASSWORD");
}

function tokenSecret() {
  return getEnv("TOKEN_SECRET") || sha256("lspd-token:" + adminPassword());
}

function sign(exp, role) {
  const mac = crypto.createHmac("sha256", tokenSecret()).update(`${exp}.${role}`).digest();
  return `${exp}.${role}.${b64u(mac)}`;
}

// يرجع "admin" أو "affairs" أو "" حسب التوكن
// ---------- الصلاحيات ----------
const ALL_PERMS = ["site", "roster", "rosterAdd", "rosterDel", "strikes", "reports", "promote", "academy", "cancel", "units", "justice", "detective", "wingsHead", "announce"];
const ROLE_PRESETS = {
  chief: ALL_PERMS,
  affairs: ["roster", "rosterAdd", "rosterDel", "strikes", "reports", "promote"],
  academy: ["academy"],
  units: ["units"],
  justice: ["justice"],
  detective: ["detective"],
};
// "المسؤولية الإدارية" (position) — حقل مستقل تماماً عن role/perms العادية، بطلب العميل: تخويل الشؤون أو الأكاديمية
// (كوماندر/ديبوتي) يُعطى كصلاحية إضافية "فوق" أي صلاحيات الحساب الحالية، بدون لمس إعداداته اليدوية، ويُحسب منه
// لقب "المسؤولية" الظاهر بملف العسكري تلقائياً. يُضبط يدوياً من ملف الحساب، أو تلقائياً من زر "تحديث من الديسكورد".
// IA (الشؤون الداخلية) والأكاديمية: تسلسل هرمي من 5 درجات لكل واحد — بس Commander وDeputy يمنحون صلاحيات فعلية،
// الباقي (Supervisor/Management/Member) ألقاب فقط تظهر بالملف الشخصي بدون أي صلاحية إضافية.
// Wing Commander / Deputy Wing Commander (عامّين، غير مرتبطين بونق محدد): يمنحون "wingsHead" الكاملة (قيادة كل
// الونقات عموماً + صلاحية إضافة أفراد لأي ونق) — تماماً نفس صلاحية "مسؤول الونقات" الموجودة.
// IA Commander/Deputy وAcademy Commander/Deputy يحصلون أيضاً على "wingsHead" (قيادة عليا تشرف على كل الونقات).
// مسؤوليات ونقات LSPD المسمّاة (Air/Motorcycle/Dispatch/Negotiation/Interceptor Wing Commander) لا تمنح صلاحية
// عامة، بل تجعل صاحبها "رئيس" (head) لذلك الونق بالتحديد فقط — تلقائياً، عبر syncPositionWingHead بالأسفل.
const POSITION_PERMS = {
  iaCommander: ["roster", "rosterAdd", "rosterDel", "strikes", "reports", "promote", "wingsHead"],
  iaDeputy: ["roster", "rosterAdd", "rosterDel", "strikes", "reports", "promote", "wingsHead"],
  iaSupervisor: [],
  iaManagement: [],
  iaMember: [],
  academyCommander: ["academy", "wingsHead"],
  academyDeputy: ["academy", "wingsHead"],
  academySupervisor: [],
  academyManagement: [],
  academyMember: [],
  wingCommander: ["wingsHead"],
  deputyWingCommander: ["wingsHead"],
  airWingCommander: [],
  motorcycleWingCommander: [],
  dispatchWingCommander: [],
  negotiationWingCommander: [],
  interceptorWingCommander: [],
};
const POSITION_LABEL = {
  iaCommander: "IA Commander",
  iaDeputy: "IA Deputy",
  iaSupervisor: "IA Supervisor",
  iaManagement: "IA Management",
  iaMember: "IA Member",
  academyCommander: "Academy Commander",
  academyDeputy: "Academy Deputy",
  academySupervisor: "Academy Supervisor",
  academyManagement: "Academy Management",
  academyMember: "Academy Member",
  wingCommander: "Wing Commander",
  deputyWingCommander: "Deputy Wing Commander",
  airWingCommander: "Air Wing Commander",
  motorcycleWingCommander: "Motorcycle Wing Commander",
  dispatchWingCommander: "Dispatch Wing Commander",
  negotiationWingCommander: "Negotiation Wing Commander",
  interceptorWingCommander: "Interceptor Wing Commander",
};
const POSITION_KEYS = Object.keys(POSITION_PERMS);
// توافق قديم: "مسؤول الشؤون" (affairs) انحذف وصار "IA Commander" — أي حساب قديم مخزّن عنده هذا المفتاح
// يستمر يعمل بنفس صلاحيات IA Commander تلقائياً (بدون أي تعديل على البيانات المخزّنة).
const LEGACY_POSITION_ALIAS = { affairs: "iaCommander" };
const normPosition = (pos) => LEGACY_POSITION_ALIAS[pos] || pos || "";
// كل مفتاح مسؤولية ونق مسمّى ← آيدي ونق LSPD المطابق له (من LSPD_WINGS بالأسفل). لما تُضبط/تُسحب هذه المسؤولية
// من حساب، يصير/يتوقف صاحبها تلقائياً "رئيس" (head) لهذا الونق بالتحديد فقط (نفس أثر زر "منح الرئاسة" اليدوي).
const POSITION_LSPD_WING = {
  airWingCommander: "air",
  motorcycleWingCommander: "bikes",
  dispatchWingCommander: "dispatch",
  negotiationWingCommander: "negotiation",
  interceptorWingCommander: "interceptor",
};
// يحدّث (بالذاكرة فقط — الحفظ على المستدعي) جدول رؤساء ونقات LSPD (w.heads) حسب تغيّر مسؤولية حساب من prevPos
// إلى nextPos. يُستدعى من مسار تعديل الحساب اليدوي ومن مزامنة الديسكورد الجماعية.
function syncPositionWingHead(w, accountId, prevPos, nextPos) {
  const prevWing = POSITION_LSPD_WING[normPosition(prevPos)];
  const nextWing = POSITION_LSPD_WING[normPosition(nextPos)];
  if (prevWing && prevWing !== nextWing) w.heads[prevWing] = (w.heads[prevWing] || []).filter((id) => id !== accountId);
  if (nextWing && nextWing !== prevWing) { const list = new Set(w.heads[nextWing] || []); list.add(accountId); w.heads[nextWing] = [...list]; }
}
function accPerms(a) {
  const raw = Array.isArray(a.perms) ? a.perms : ROLE_PRESETS[a.role] || [];
  const set = new Set(raw.filter((p) => ALL_PERMS.includes(p)));
  if (a.role === "chief") set.add("units");
  const pos = normPosition(a.position);
  if (pos && POSITION_PERMS[pos]) for (const p of POSITION_PERMS[pos]) set.add(p);
  return set.has("site") ? new Set(ALL_PERMS) : set;
}

// نوع التوكن: admin (كلمة سر المالك) | acct (حساب شخص) | shared (كلمة سر الشؤون القديمة) | ""
function roleOf(req) {
  const h = req.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!adminPassword() || !token) return "";
  const [expStr, role, sig] = String(token).split(".");
  const exp = Number(expStr);
  if (!exp || !sig || exp < Date.now() || !role || !(role === "admin" || role === "affairs" || /^(affairs|academy|chief|acct)_[a-f0-9]{8}$/.test(role))) return "";
  const good = Buffer.from(sign(exp, role).split(".")[2]);
  const got = Buffer.from(sig);
  const ok = good.length === got.length && crypto.timingSafeEqual(good, got);
  return ok ? (role === "admin" ? "admin" : role === "affairs" ? "shared" : "acct") : "";
}

// معرّف حساب الشخص من التوكن ("" للمالك أو لكلمة السر المشتركة القديمة)
function accountIdOf(req) {
  const h = req.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  const role = String(token).split(".")[1] || "";
  return /^(affairs|academy|chief|acct)_/.test(role) && roleOf(req) === "acct" ? role.split("_")[1] : "";
}
async function accountOf(req) {
  const id = accountIdOf(req);
  return id ? (await loadAccounts()).list.find((a) => a.id === id) || null : null;
}
// مجموعة صلاحيات صاحب الطلب (null = غير مسجّل أو حسابه محذوف)
async function permsOf(req) {
  const r = roleOf(req);
  if (!r) return null;
  if (r === "admin") return new Set(ALL_PERMS);
  if (r === "shared") return new Set(ROLE_PRESETS.affairs);
  const a = await accountOf(req);
  return a && !a.disabled ? accPerms(a) : null;
}
async function can(req, k) {
  const p = await permsOf(req);
  return !!p && p.has(k);
}
const adminOk = (req) => can(req, "site");
const academyOk = (req) => can(req, "academy");
async function actorOf(req) {
  const r = roleOf(req);
  if (r === "admin") return { id: "", name: "الأدمن" };
  if (r === "shared") return { id: "", name: "الشؤون" };
  const a = await accountOf(req);
  return { id: a ? a.id : "", name: a ? a.display : "—" };
}

function passwordOk(input) {
  const pw = adminPassword();
  if (!pw) return false;
  return crypto.timingSafeEqual(sha256(String(input ?? "")), sha256(pw));
}

function clientKey(req) {
  const ip =
    req.headers.get("cf-connecting-ip") || req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown";
  return "auth-" + sha256(ip).toString("hex").slice(0, 24);
}

function sniffImage(buf) {
  const b = new Uint8Array(buf);
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return "image/webp";
  return null;
}

// أرشيف تسجيل الدخول: يحتفظ بآخر 24 ساعة فقط
const LOGIN_LOG_MS = 24 * 60 * 60 * 1000;
async function loadLoginLog() {
  const rec = await site().get("login-log", { type: "json" }).catch(() => null);
  const cut = Date.now() - LOGIN_LOG_MS;
  return (rec && Array.isArray(rec.list) ? rec.list : []).filter((e) => e && e.t > cut);
}
async function logLogin(entry) {
  try {
    const list = await loadLoginLog();
    list.unshift(entry);
    await site().setJSON("login-log", { list: list.slice(0, 500) });
  } catch {}
}
async function handleLoginLog(req) {
  if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
  return json({ hours: 24, list: await loadLoginLog() });
}

async function handleLogin(req) {
  if (!adminPassword()) return json({ error: "not_configured" }, 503);

  const store = site();
  const key = clientKey(req);
  const now = Date.now();
  const rec = (await store.get(key, { type: "json" }).catch(() => null)) || { fails: [] };
  const recent = (rec.fails || []).filter((t) => now - t < FAIL_WINDOW_MS);
  if (recent.length >= MAX_FAILS) {
    const wait = Math.ceil((FAIL_WINDOW_MS - (now - recent[0])) / 60000);
    return json({ error: "locked", minutes: wait }, 429);
  }

  let body = {};
  try {
    body = await req.json();
  } catch {}

  const uname = unameOf(body.username);
  let tokRole = "";
  let who = "";
  let title = "";
  let perms = null;
  let acct = null;
  if (uname) {
    const accs = await loadAccounts();
    const a = accs.list.find((x) => x.username === uname);
    const pw = String(body.password ?? "");
    const h = SCRYPT(pw, a ? Buffer.from(a.salt, "base64") : Buffer.alloc(16));
    if (a) {
      const want = Buffer.from(a.hash, "base64");
      if (h.length === want.length && crypto.timingSafeEqual(h, want)) {
        if (a.disabled) return json({ error: "account_disabled" }, 403);
        tokRole = "acct_" + a.id; who = a.display; title = a.role === "chief" ? "chief" : ""; perms = accPerms(a); acct = a;
      }
    }
  } else if (passwordOk(body.password)) {
    tokRole = "admin"; perms = new Set(ALL_PERMS);
  } else if (await affairsOk(body.password)) {
    tokRole = "affairs"; perms = new Set(ROLE_PRESETS.affairs);
  }
  if (tokRole) {
    if (recent.length) await store.delete(key).catch(() => {});
    const exp = now + TOKEN_TTL_MS;
    await logLogin({ t: now, user: uname || "كلمة السر الرئيسية", who: who || (tokRole === "admin" ? "الأدمن" : "الشؤون"), ok: true });
    // ربط الديسكورد إلزامي لأي حساب شخصي (acct) بعد تفعيل البوت — لا يشمل كلمتي السر الرئيسيتين (أدمن/شؤون)
    // لأنهما مفتاحان مشتركان وما لهما مفهوم "حساب شخصي" يُربط بديسكورد شخص معيّن.
    const discordRequired = acct ? (await loadDiscordConfig()).enabled : false;
    return json({ token: sign(exp, tokRole), role: perms.has("site") ? "admin" : "staff", perms: [...perms], who, title, expires: exp, acct: !!acct, wings: wingRoles(acct, perms), wingHead: await wingHeadOf(acct), trainer: !!(acct && acct.trainer), discordUsername: acct ? acct.discordUsername || "" : "", discordLinked: acct ? !!acct.discordId : false, discordRequired });
  }
  if (uname) {
    const hint = await signupHint(uname, String(body.password ?? "")).catch(() => null);
    if (hint) return json(hint, 403);
  }
  await logLogin({ t: now, user: (uname || "كلمة السر الرئيسية").slice(0, 40), who: "", ok: false });

  recent.push(now);
  await store.setJSON(key, { fails: recent }).catch(() => {});
  await sleep(700);
  return json({ error: "bad_password" }, 401);
}

// ===================== تحديث المحتوى (مرة واحدة) =====================
// يطبَّق تلقائياً على المحتوى المحفوظ أول ما ينفتح الموقع بعد النشر، ويُحفظ معه علامة حتى لا يتكرر.
const MIGRATION_ID = "2026-11-13-ranks";
const MIGRATION_FLT = "2026-11-15-first-lt-transfers";
const R = (from, to, n = "U-") => Array.from({ length: to - from + 1 }, (_, i) => `${n}${from + i}`);
const NEW_ROSTER = [
  { title: "High Command", rows: [["P-0", "Head Of Trooper", 20000], ["T-0", "Deputy Head of Trooper", 16000]] },
  { title: "LSPD Command", rows: [["U-1", "Chief of Police", 14000], ["U-2", "Deputy Chief", 10000], ["U-3", "Assistant Chief", 10000]] },
  { title: "Captain", rank: "Captain", badges: ["U-4", "U-5"], m: 9000 },
  { title: "Lieutenant", rank: "Lieutenant", badges: ["U-6", "U-7", "U-8"], m: 6000 },
  { title: "Staff Sergeant", rank: "Staff Sergeant", badges: R(9, 11), m: 4500 },
  { title: "First Sergeant", rank: "First Sergeant", badges: R(12, 16), m: 3500 },
  { title: "Sergeant", rank: "Sergeant", badges: R(20, 24), m: 2000 },
  { title: "Senior Lead Officer", rank: "Senior Lead Officer", badges: R(30, 39), m: 1250 },
  { title: "Senior Officer", rank: "Senior Officer", badges: R(50, 59), m: 900 },
  { title: "Officer III", rank: "Officer III", badges: R(60, 69), m: 500 },
  { title: "Officer II", rank: "Officer II", badges: R(70, 79), m: 200 },
  { title: "Officer I", rank: "Officer I", badges: R(80, 89), m: 100 },
  { title: "Solo Cadet", rank: "Solo Cadet", badges: R(200, 210, ""), m: 0 },
  { title: "Cadet", rank: "Cadet", badges: R(300, 312, ""), m: 0 },
];
const PROMO_COLS = ["Rank", "Required points", "Wings", "Requirements"];
const NOMINATION = "اثبات جدارة و يتم ترشيحه من قبل رئاسة الشرطة";
const PROMO_ROWS = [
  ["Captain", "9,000", "all", NOMINATION],
  ["Lieutenant", "6,000", "all", NOMINATION],
  ["Staff Sergeant", "4,500", "all", "اثبات جدارة و يتم ترشيحه من قبل رئاسة الشؤون والشرطة"],
  ["First Sergeant", "3,500", "all", "All wings - Watch Commander - FTO or I.A or W.T"],
  ["Sergeant", "2,000", "all", "موافقة رئاسة الشرطة والاجتماع معه + All Wings"],
  ["Senior Lead Officer", "1,250", "all", "Shift Supervisor - إثبات جدارة"],
  ["Senior Officer", "900", "all", "إثبات جدارة"],
  ["Officer III", "500", "3", "Be in Section (FTO - IA - W.I)"],
  ["Officer II", "200", "2", "Dispatch Mission (5) Be in Section (FTO - IA - W.I)"],
  ["Officer I", "100", "1", "Dispatch Wing"],
  ["Solo Cadet", "-", "-", "اجتياز فترة الاستجداد"],
  ["Cadet", "-", "-", "اجتياز المقابلة والدورة"],
];
const CLOTHING_RANKS = ["Cadet", "Solo Cadet", "Officer I", "Officer II", "Officer III", "Senior Officer", "Senior Lead Officer", "Sergeant", "First Sergeant", "Staff Sergeant", "Lieutenant", "Captain"];
const MIGRATION_WC = "2026-11-13-no-watch-commander";
// العميل وضّح أخيراً إنه ما يبي جدول مسطّح أصلاً (لا أعمدة-رتب ولا صفوف-رتب): يبي بطاقة لكل رتبة،
// اسم الرتبة فوق، وبصف واحد تحتها: الصورة يمين (أول عنصر بالـ DOM يطلع يمين بصفحة RTL) والأرقام
// (Item/Textures) يسار — نفس نمط موقع المرجع (شريف) بس بألوان وتصميم موقعنا. فهذا migration يفك
// جدول v3 المسطّح ويعوّضه بـ 13 بلوك من نوع uniformCard (بلوك مستقل لكل رتبة)، كل بلوك فاضي تماماً
// بدون صورة ولا أرقام — العميل بيعبّيها بنفسه.
const MIGRATION_UNIFORM_CARDS = "2026-11-19-uniform-cards-v4";
function migrateUniformCards(content) {
  for (const tab of tabsByTitle(content, "ملابس LSPD")) {
    const blocks = tab.blocks || [];
    const next = [];
    for (const b of blocks) {
      const isFlatUniformTable = b && b.type === "table" && (norm((b.columns || [])[0]) === "الرتبة" || norm((b.columns || [])[0]) === "الفئة") && /الزي الرسمي/.test(b.title || "");
      if (isFlatUniformTable) {
        for (const rank of UNIFORM_RANKS_FINAL) {
          next.push({ type: "uniformCard", rank, rows: UNIFORM_CATS_FINAL.map((c) => [c, "", ""]) });
        }
        continue;
      }
      next.push(b);
    }
    tab.blocks = next;
  }
}
// العميل أوضح أخيراً: يبي جدول «الزي الرسمي» صفوف = نفس رتب الموقع (CLOTHING_RANKS + First Lieutenant قبل
// Captain)، وكل خانة فاضية تماماً — هو بنفسه بيكتب أرقام Item/Textures وبيرفع صورة كل رتبة من صفحة التحرير.
// فهذا الجدول الأخير (v3) يبني الهيكل بس، بدون أي قيم أو صور جاهزة.
const MIGRATION_UNIFORM_V3 = "2026-11-19-uniform-rows-v3";
const UNIFORM_RANKS_FINAL = ["Cadet", "Solo Cadet", "Officer I", "Officer II", "Officer III", "Senior Officer", "Senior Lead Officer", "Sergeant", "First Sergeant", "Staff Sergeant", "Lieutenant", "First Lieutenant", "Captain"];
const UNIFORM_CATS_FINAL = ["Mask", "Scarf And Chains", "Jackets", "Shirt", "Body Armor", "Bags And Parachute", "Hands", "Legs", "Shoes", "Decals"];
function migrateUniformRowsV3(content) {
  for (const tab of tabsByTitle(content, "ملابس LSPD")) {
    for (const b of tab.blocks || []) {
      if (!b || b.type !== "table") continue;
      const c0 = norm((b.columns || [])[0]);
      if (c0 !== "الرتبة" && c0 !== "الفئة") continue;
      const cols = ["الرتبة"];
      for (const cat of UNIFORM_CATS_FINAL) { cols.push(cat + " · Item"); cols.push(cat + " · Textures"); }
      cols.push("PHOTOS");
      b.title = "الزي الرسمي · Class A";
      b.columns = cols;
      b.rows = UNIFORM_RANKS_FINAL.map((rank) => {
        const row = new Array(cols.length).fill("");
        row[0] = rank;
        return row;
      });
      b.colTypes = cols.map((_, i) => (i === cols.length - 1 ? "image" : "text"));
      b.images = {};
      delete b.prog; delete b.bar; delete b.role;
    }
  }
}
// جدول «الزي الرسمي» في ملابس LSPD: نفس أسلوب الموقع (خانة واحدة Drawable:Texture) لكن مقلوب — عمود لكل رتبة
// بدل صف لكل رتبة، وبنفس ترتيب الرتب وفئات القطع اللي أرسلها العميل بالصورة (Mask أولاً، آخرها Decals).
const MIGRATION_UNIFORM = "2026-11-19-uniform-pivot-v1";
const UNIFORM_RANKS = ["Lieutenant", "Staff Sergeant", "First Sergeant", "Sergeant", "Senior Officer", "Officer III", "Officer II", "Officer I", "Solo Cadet", "Cadet"];
const UNIFORM_ROWS = [
  ["Mask", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0"],
  ["Scarf And Chains", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0", "0:0"],
  ["Jackets", "0:0", "991:0", "991:0", "991:0", "991:0", "992:0", "992:0", "992:0", "992:0", "992:0"],
  ["Shirt", "0:0", "71:2", "71:2", "71:2", "71:2", "45:2", "45:2", "63:0", "63:0", "63:0"],
  ["Body Armor", "0:0", "14:0", "14:0", "14:0", "14:0", "14:0", "14:0", "14:0", "34:0", "34:0"],
  ["Bags And Parachute", "0:0", "261:10", "261:9", "261:8", "261:6", "261:5", "261:4", "261:3", "261:2", "261:1"],
  ["Hands", "—", "—", "—", "—", "—", "—", "—", "—", "—", "—"],
  ["Legs", "0:0", "438:4", "438:0", "438:0", "437:0", "437:0", "437:0", "437:0", "437:0", "437:0"],
  ["Shoes", "0:0", "18:0", "18:0", "18:0", "17:0", "17:0", "17:0", "17:0", "17:0", "17:0"],
  ["Decals", "0:0", "247:7", "247:5", "247:4", "247:2", "248:1", "248:0", "0:0", "0:0", "0:0"],
];
// يبدّل جدول «الزي الرسمي» (صفوف = رتب) إلى الشكل المقلوب أعلاه، على أي محتوى محفوظ حالياً — مرة واحدة فقط.
function migrateUniformPivot(content) {
  for (const tab of tabsByTitle(content, "ملابس LSPD")) {
    for (const b of tab.blocks || []) {
      if (!b || b.type !== "table" || norm((b.columns || [])[0]) !== "الرتبة") continue;
      b.title = "الزي الرسمي · Class A";
      b.columns = ["الفئة", ...UNIFORM_RANKS];
      b.rows = UNIFORM_ROWS.map((r) => r.slice());
      delete b.prog; delete b.bar; delete b.role; delete b.colTypes; delete b.images;
    }
  }
}
// العميل ما يبي خانة Drawable:Texture مدموجة بخانة وحدة — يبيها خانتين منفصلتين (Item / Textures) تحت كل رتبة،
// زي الصورة الأصلية اللي أرسلها أول مرة. فصّلت كل قيمة "د:ت" لعمودين، فصار الجدول 21 عمود (الفئة + 10 رتب × عمودين).
const MIGRATION_UNIFORM_SPLIT = "2026-11-19-uniform-split-v2";
function migrateUniformSplit(content) {
  for (const tab of tabsByTitle(content, "ملابس LSPD")) {
    for (const b of tab.blocks || []) {
      if (!b || b.type !== "table" || norm((b.columns || [])[0]) !== "الفئة") continue;
      const cols = ["الفئة"];
      for (const rank of UNIFORM_RANKS) { cols.push(rank + " · Item"); cols.push(rank + " · Textures"); }
      b.columns = cols;
      b.rows = UNIFORM_ROWS.map((r) => {
        const out = [r[0]];
        for (let i = 1; i < r.length; i++) {
          const parts = String(r[i] || "").split(":");
          if (parts.length === 2) { out.push(parts[0]); out.push(parts[1]); }
          else { out.push(r[i]); out.push(r[i]); }
        }
        return out;
      });
    }
  }
}
// العميل أرسل ملف PDF (LSPD-Academy) وطلب إضافته كأول تبويب داخل قسم «القوانين والأنظمة» باسم
// «كتيب الأكاديمية»، مع إرفاق الصور المناسبة بجانب نصها المطابق تماماً مثل الشرائح الأصلية (الغلاف،
// صورة المستجدين، صورة الاستيقاف، صورة المطاردة) — الصور الأربع محفوظة ثابتة في public/academy/*.jpg.
const MIGRATION_ACADEMY_BOOKLET = "2026-11-21-academy-booklet-v1";
function migrateAcademyBooklet(content) {
  const img = (url, caption) => ({ type: "image", url, caption });
  const blocks = [
    heading2("📘 كتيب الأكاديمية — قوانين الأكاديمية"),
    text2("دليلك الميداني للانضباط، التعامل الأمني، وحفظ النظام. «خدمة · انضباط · احتراف»"),
    img("/academy/cover.jpg", "يوم التقديم · دفعة المستجدين — LSPD Academy"),
    heading2("رسالة للمستجدين: لا تخاف.. تعال واسأل"),
    img("/academy/recruits.jpg", "كاديت بالطريق إلى الأكاديمية"),
    text2("أنت كاديت أو سولو كاديت؟ نسيت شي أو ما فهمت قانون؟ روح للأكاديمية، الباب مفتوح لك دايماً."),
    note2("الأكاديمية موجودة عشان تتعلم، والغلط في البداية طبيعي. اسأل قبل ما تتصرف ميدانياً.", "info"),
    text2("📻 الموجة 6 خاصة بالأكاديمية على الراديو لأي استفسار أو تدريب."),
    heading2("السلوك العسكري: أساسيات الانضباط الميداني"),
    cards2(
      [
        { title: "تجهيزات رتبتك", subtitle: "", text: "التزم بملابس ومركبات وأسلحة رتبتك.", image: "" },
        { title: "الشخصية العسكرية", subtitle: "", text: "خذ الوظيفة بجدية وتقمص شخصية العسكري في تصرفاتك وكلامك.", image: "" },
        { title: "الاحترام المتبادل", subtitle: "", text: "الاحترام واجب، وممنوع التسلط على المواطنين أو الرتب الأقل.", image: "" },
        { title: "حماية معدات وسيارات الجهاز", subtitle: "", text: "ممنوع بيع معدات الشرطة أو إعطاؤها للمواطنين، وممنوع استخدام سياراتهم؛ اطلب وحدة نقل.", image: "" },
        { title: "التحية العسكرية الإلزامية", subtitle: "", text: "التحية العسكرية إلزامية من رتبة Sergeant.", image: "" },
      ],
      3
    ),
    heading2("ميثاق استخدام القوة: قوانين إطلاق النار"),
    table2(
      "قوانين إطلاق النار",
      ["#", "القاعدة"],
      [
        ["1", "ممنوع إطلاق النار بدون تحذير لفظي أو طلقة تحذيرية."],
        ["2", "لا تطلق إلا إذا بادر المجرم بإطلاق النار أو رفع السلاح عليك."],
        ["3", "إذا أخرج سلاحه ومرت 5 ثواني من المطاردة: تحذيران، ثم الطلق على الأطراف."],
        ["4", "الكفرات: فقط عند دهس عسكري بشكل متعمد وواضح."],
        ["5", "لا تظهر السلاح الناري أو التيزر إلا في الحالات القصوى."],
      ]
    ),
    heading2("البروتوكول الجنائي: القبض والتعامل مع المجرم (6 خطوات)"),
    table2(
      "خطوات القبض والتعامل مع المجرم",
      ["#", "الخطوة", "التفاصيل"],
      [
        ["01", "ذكر التهمة", "اذكر له التهمة وتأكد أنه سمعها كاملة."],
        ["02", "قراءة الحقوق", "اقرأ عليه حقوقه: حق الصمت وحق المحامي."],
        ["03", "توثيق الأدلة", "جهز الأدلة وصورها قبل الوصول للمركز."],
        ["04", "التفتيش بالقسم", 'قل له "راح يتم تفتيشك" ثم فتشه في القسم.'],
        ["05", "سماع التبرير والـMDT", "اسمع تبريره، وسجل القضية في الـMDT مع الأدلة."],
        ["06", "الحجز والخزنة", "خذ الممنوعات للخزنة، فك الكلبشة، وأرسله للسجن، ولا سجن بدون دليل."],
      ]
    ),
    heading2("الإجراءات الميدانية: الاستيقاف — مروري وجنائي"),
    img("/academy/traffic-stop.jpg", "استيقاف مركبة عند الغروب"),
    cards2(
      [
        { title: "الاستيقاف المروري", subtitle: "", text: "وقّفه وبلّغ 10-3 وتذكر: المركبة، الموقع، العدد، السبب.", image: "" },
        { title: "الاستيقاف الجنائي", subtitle: "", text: "وقّفه طبيعي وأوهمه أنه استيقاف روتيني، وبلّغ 10-3 جنائي بنفس البيانات.", image: "" },
      ],
      2
    ),
    text2("تسلسل الاستيقاف الجنائي:\n1) يجي الدعم ويبدأ العد من 5 إلى 1، ويوقف الدعم أمام سيارة الجاني وتطلعون أسلحتكم.\n2) تبلّغه: خطوتين لليسار، 3 خطوات للخلف، ثم تركّبه وتفتّش المركبة."),
    heading2("السيطرة التكتيكية على الأفراد: النطح والتيزر — متى وكيف؟"),
    cards2(
      [
        {
          title: "النطح — 15 ثانية",
          subtitle: "",
          text: "الشخص هارب بدون سلاح، وبعد 15 ثانية مطاردة، و10 ثواني بين نطحة وأخرى.\nممنوع نطح راكب الدباب.\nيجب عليك مراعاة تأثير النطحة على حياة المواطن قبل تنفيذها (مثال: جبل).\nعند النطح يجب إخبار زميلك (بالراديو: راح اعرقل الشخص).",
          image: "",
        },
        {
          title: "التيزر — 30 ثانية",
          subtitle: "",
          text: "الشخص بيده سلاح أبيض، أو بعد 30 ثانية مطاردة، و10 ثواني بين الطلقات.\nفي حال توجه الشخص إلى مركبة أو قبل يركب الدباب، يتم تيزيره وتيزير السائق.\nفي حال كان متجهاً للبحر أو تأكدت أنه ذاهب للبحر.\nممنوع التيزر على حامل سلاح ناري إلا إذا كان خلفك 3 عساكر.",
          image: "",
        },
      ],
      2
    ),
    heading2("قيادة المطاردات: اصدم باحتراف"),
    img("/academy/pursuit.jpg", "مطاردة في الصحراء"),
    text2("بلّغ بالراديو: 10-1 الموقع والحالة والسبب، واطلب الدعم.\nالصدم بعد 3 دقائق من المطاردة، وبإذن الدسباتش أو مسؤول الحالة.\nممنوع الصدم بدون وحدة دعم خلفك أو في السرعات العالية أو أماكن الزحمة.\n30 ثانية بين كل صدمة والثانية في القضايا الجنائية، ودقيقة في غيرها."),
    heading2("الاتصالات والعمليات: الراديو والدسباتش"),
    table2(
      "دليل موجات الراديو المعتمدة",
      ["الموجة", "الاستخدام"],
      [
        ["موجة 1", "الرئيسية"],
        ["موجة 4", "المجرمين"],
        ["موجة 5", "الصحة"],
        ["موجة 6", "الأكاديمية"],
        ["موجة 7", "الشؤون"],
        ["موجة 10", "التحقيق"],
      ]
    ),
    text2(
      "قواعد الراديو:\n1) يمنع منعاً باتاً مناقشة الأوامر في الراديو.\n2) لا يحق لك توجيه أي بلاغ لعسكري آخر إلا بعد الطلب من مركز العمليات.\n3) لا يحق لك التوجه إلى أي حالة إلا بإذن من الدسباتش، وتوجهك بدون إذن يعرضك للخصم. وعند وصولكم لموقع السرقة، يطلب الدسباتش من جميع الوحدات التوجه إلى موجة اثنين.\n4) يمنع طلب التوجه بالراديو لأي حالة حتى يتم توجيهك من قبل الدسباتش.\n5) يمنع المزح أو الألفاظ النابية بالموجة الأساسية منعاً باتاً.\n6) في حال مباشرتك أي حالة، لا بد أن تذكر جميع تفاصيل الأشخاص والمركبة وعددهم.\n7) عدم مقاطعة البلاغات في الراديو إلا في الحالات المهمة."
    ),
    heading2("القيادة الميدانية وإدارة الأزمات: الاشتباكات ومن يقود الحالة"),
    text2("أمّن المنطقة، حاصر المخارج، وانتظر أوامر مسؤول الحالة بدون اجتهاد فردي. مسؤول الحالة يعيّن:"),
    cards2(
      [
        { title: "المفاوض", subtitle: "", text: "فتح خط التواصل مع الجناة وإدارة المطالب بحذر.", image: "" },
        { title: "الموزع الميداني", subtitle: "", text: "توزيع الأفراد على المواتر (المواقع).", image: "" },
        { title: "وحدة المسعفين", subtitle: "", text: "تأمين مسار آمن للإسعاف للتعامل مع الرهينة.", image: "" },
        { title: "مستخرج الرهائن", subtitle: "", text: "إخلاء الرهائن من الموقع بأمان.", image: "" },
      ],
      2
    ),
    note2("لا تنقل المسقطين: أمّن الموقع وانتظر الإسعاف.", "warn"),
    note2("⭐ نسيت شي؟ ارجع للأكاديمية وتعال ولا تخاف.. بالتوفيق للجميع!", "info"),
  ];
  for (const s of content.sections || []) {
    if (norm(s.title) !== "القوانين والأنظمة") continue;
    s.tabs = Array.isArray(s.tabs) ? s.tabs : [];
    if (s.tabs.some((t) => t.id === "tab-academy-booklet")) continue;
    s.tabs.unshift({ id: "tab-academy-booklet", title: "كتيب الأكاديمية", en: "ACADEMY BOOKLET", blocks });
  }
}
function heading2(t) { return { type: "heading", text: t }; }
function text2(t) { return { type: "text", text: t }; }
function note2(t, tone = "info") { return { type: "note", text: t, tone }; }
function table2(title, columns, rows) { return { type: "table", title, columns, rows }; }
function cards2(items, cols = 3) { return { type: "cards", cols, items }; }

// العميل أرسل رابط جدول جوجل شيتس (مركبات الشرطة + المعدات العامة) وطلب إضافته كتبويب جديد باسم
// «كتيب العتاد الكامل» داخل قسم «القوانين والأنظمة»، بنفس نمط الموقع. قريت الجدول عبر المتصفح
// (gviz + سكرين شوت للتأكد من هيكلية الخلايا المدمجة) وبنيت المحتوى نصياً بنفس تنظيم الجدول تماماً:
// 3 فئات مركبات (الدعم الجوي، الدراجات والمركبات المتوسطة، Interceptor) مع الرتبة المطلوبة لكل مركبة،
// وشبكة المعدات العامة الـ16 قطعة بكمياتها كما وردت بالجدول تماماً بدون أي إضافة أو تخمين.
const MIGRATION_GEAR_BOOKLET = "2026-11-25-gear-booklet-v2";
function migrateGearBooklet(content) {
  const blocks = [
    heading2("🚓 كتيب العتاد الكامل — مركبات ومعدات LSPD"),
    text2("دليل شامل بمركبات الأقسام حسب الوحدة والرتبة، وقائمة العتاد الأساسي لكل عسكري، بحسب الجدول الرسمي المعتمد."),
    heading2("المركبات: الدعم الجوي · Air Support"),
    cards2(
      [
        { title: "Victoria", subtitle: "متاحة لجميع الرتب", text: "", image: "/gear/victoria.png" },
        { title: "Explorer", subtitle: "Officer I", text: "", image: "/gear/explorer.png" },
        { title: "Taurus 2023", subtitle: "Officer II", text: "", image: "/gear/taurus-2023.png" },
      ],
      3
    ),
    heading2("المركبات: الدراجات والمركبات المتوسطة · MotorCycle"),
    cards2(
      [
        { title: "دباب Level One", subtitle: "متاحة لجميع الرتب", text: "", image: "/gear/moto-level-one.png" },
        { title: "دباب Level Two", subtitle: "متاحة لجميع الرتب", text: "", image: "/gear/moto-level-two.png" },
        { title: "Charger", subtitle: "Officer III", text: "", image: "/gear/charger.png" },
        { title: "Caprice", subtitle: "Senior Officer", text: "", image: "/gear/caprice-tier1.png" },
        { title: "Durango", subtitle: "Senior Lead Officer", text: "", image: "/gear/caprice-tier1.png" },
      ],
      3
    ),
    note2("نفس صورة الـCaprice مستخدمة لمركبتي Caprice وDurango بهذه الفئة حسب الجدول الرسمي (الصورتان متطابقتان بالمصدر).", "info"),
    heading2("المركبات: فئة Interceptor"),
    cards2(
      [
        { title: "Porsche", subtitle: "متاحة لجميع الرتب", text: "", image: "/gear/porsche.png" },
        { title: "Mustang", subtitle: "متاحة لجميع الرتب", text: "", image: "/gear/mustang.png" },
        { title: "Caprice", subtitle: "Sergeant", text: "", image: "/gear/caprice-sergeant.png" },
        { title: "Caprice", subtitle: "First Sergeant", text: "", image: "/gear/caprice-sergeant.png" },
        { title: "Caprice", subtitle: "Staff Sergeant", text: "", image: "/gear/caprice-staffsgt.png" },
      ],
      3
    ),
    note2("نفس طراز الـCaprice يتكرر بثلاث دفعات مختلفة عبر الرتب Sergeant / First Sergeant / Staff Sergeant حسب الجدول الرسمي.", "info"),
    heading2("المعدات العامة · General Police Equipment"),
    cards2(
      [
        { title: "🔫 Taser", subtitle: "", text: "1x", image: "" },
        { title: "⛓️ Handcuffs", subtitle: "", text: "1x", image: "" },
        { title: "📻 Radio", subtitle: "", text: "1x", image: "" },
        { title: "🪄 NightStick", subtitle: "", text: "1x", image: "" },
        { title: "🔹 Pistol Ammo", subtitle: "", text: "15x", image: "" },
        { title: "🛡️ Armor", subtitle: "", text: "15x", image: "" },
        { title: "🔦 Flash Light", subtitle: "", text: "1x", image: "" },
        { title: "🧾 Evidence Bag", subtitle: "", text: "25x", image: "" },
        { title: "📷 Bodycam", subtitle: "", text: "1x", image: "" },
        { title: "🎥 Dashcam", subtitle: "", text: "1x", image: "" },
        { title: "🪪 Badge", subtitle: "", text: "", image: "" },
        { title: "📸 PD Camera", subtitle: "", text: "1x", image: "" },
        { title: "🤿 Diving Tube", subtitle: "", text: "", image: "" },
        { title: "🛰️ Police GPS", subtitle: "", text: "", image: "" },
        { title: "🖐️ Finger Prints", subtitle: "", text: "", image: "" },
        { title: "🩹 Medkit", subtitle: "", text: "", image: "" },
      ],
      4
    ),
  ];
  for (const s of content.sections || []) {
    if (norm(s.title) !== "القوانين والأنظمة") continue;
    s.tabs = Array.isArray(s.tabs) ? s.tabs : [];
    // v2: نفس التبويب لكن بصور فعلية للمركبات بدل الجدول النصي البحت — لو كان تبويب v1 القديم
    // موجود (نص فقط) نستبدل بلوكاته بالنسخة الجديدة بدل ما نكرر تبويب ثاني.
    const existing = s.tabs.find((t) => t.id === "tab-gear-booklet");
    if (existing) {
      existing.blocks = blocks;
      continue;
    }
    const newTab = { id: "tab-gear-booklet", title: "كتيب العتاد الكامل", en: "GEAR BOOKLET", blocks };
    const idx = s.tabs.findIndex((t) => norm(t.title) === "عتاد lspd" || /عتاد\s*lspd/i.test(t.title || ""));
    if (idx >= 0) s.tabs.splice(idx + 1, 0, newTab);
    else s.tabs.push(newTab);
  }
}
const isWC = (s) => /^watch\s*commander$/i.test(norm(s));
const OLD_DEFAULT_RANKS = ["Police Commissioner", "Head Of State Police", "Colonel", "Major", "Lieutenant Two", "Sergeant Two"];
const HAS_AR = /[؀-ۿ]/;
// «قيادة LSPD · LSPD Command» ← «LSPD Command» (نبقي الجزء الإنجليزي فقط)
function englishTitle(t) {
  const parts = String(t || "").split("·").map((x) => x.trim()).filter(Boolean);
  const en = parts.filter((p) => !HAS_AR.test(p));
  return en.length ? en.join(" · ") : String(t || "").trim();
}
function tabsByTitle(content, title) {
  const out = [];
  for (const s of content.sections || []) for (const t of s.tabs || []) if (norm(t.title) === title) out.push(t);
  return out;
}
function migrateContent(content) {
  if (!content || !Array.isArray(content.sections)) return false;
  content.migrated = Array.isArray(content.migrated) ? content.migrated : [];
  let changed = false;
  if (!content.migrated.includes(MIGRATION_ID)) { migrateRanks(content); content.migrated.push(MIGRATION_ID); changed = true; }
  if (!content.migrated.includes(MIGRATION_WC)) { removeWatchCommander(content); content.migrated.push(MIGRATION_WC); changed = true; }
  if (!content.migrated.includes(MIGRATION_FLT)) { migrateFirstLtAndTransfers(content); content.migrated.push(MIGRATION_FLT); changed = true; }
  if (!content.migrated.includes(MIGRATION_UNIFORM)) { migrateUniformPivot(content); content.migrated.push(MIGRATION_UNIFORM); changed = true; }
  if (!content.migrated.includes(MIGRATION_UNIFORM_SPLIT)) { migrateUniformSplit(content); content.migrated.push(MIGRATION_UNIFORM_SPLIT); changed = true; }
  if (!content.migrated.includes(MIGRATION_UNIFORM_V3)) { migrateUniformRowsV3(content); content.migrated.push(MIGRATION_UNIFORM_V3); changed = true; }
  if (!content.migrated.includes(MIGRATION_UNIFORM_CARDS)) { migrateUniformCards(content); content.migrated.push(MIGRATION_UNIFORM_CARDS); changed = true; }
  if (!content.migrated.includes(MIGRATION_ACADEMY_BOOKLET)) { migrateAcademyBooklet(content); content.migrated.push(MIGRATION_ACADEMY_BOOKLET); changed = true; }
  if (!content.migrated.includes(MIGRATION_GEAR_BOOKLET)) { migrateGearBooklet(content); content.migrated.push(MIGRATION_GEAR_BOOKLET); changed = true; }
  return changed;
}
// يضيف رتبة First Lieutenant (فوق Lieutenant مباشرة، نقاطها 7500) + جدول «الأفراد المنقولين» — مرة واحدة فقط، على أي محتوى محفوظ حالياً (مهما كانت أسماء الأفراد فيه).
function migrateFirstLtAndTransfers(content) {
  const roster = rosterTables(content);
  const captainT = roster.find((t) => norm(t.title) === "Captain");
  if (!captainT) return;
  const sec = content.sections.find((s) => (s.blocks || []).includes(captainT));
  if (!sec) return;
  const cols = Array.isArray(captainT.columns) && captainT.columns.length ? captainT.columns.slice() : ["الشارة", "الاسم", "الرتبة", "المسؤوليات", "الحالة", "آخر ترقية"];
  let maxM = 0, maxU = 0;
  for (const b of blocksOf(content)) {
    for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) maxM = Math.max(maxM, Number(n[1])); }
    if (isRosterT(b)) { const bi = colIdx(b, "الشارة", 0); for (const r of b.rows || []) { const n = /^U-(\d+)$/.exec(norm(r && r[bi])); if (n) maxU = Math.max(maxU, Number(n[1])); } }
  }
  // 1) جدول First Lieutenant — يُدرَج بعد Captain وقبل Lieutenant مباشرة، 3 خانات فاضية، نقاطها 7500
  if (!roster.some((t) => norm(t.title) === "First Lieutenant")) {
    const badges = [++maxU, ++maxU, ++maxU].map((n) => `U-${n}`);
    const flt = {
      type: "table", title: "First Lieutenant", columns: cols, bar: true, role: "roster",
      rows: badges.map((b) => { const row = cols.map(() => ""); row[colIdx(captainT, "الشارة", 0)] = b; row[colIdx(captainT, "الرتبة", 2)] = "First Lieutenant"; return row; }),
      prog: badges.map(() => ({ id: "m" + ++maxM, v: 0, m: 7500 })),
    };
    const at = sec.blocks.indexOf(captainT) + 1;
    sec.blocks.splice(at, 0, flt);
  }
  // 2) جدول «الأفراد المنقولين» — بنفس أعمدة جدول الأفراد العادي، يُضاف إليه سطر عند قبول كل طلب «قادم بنقل». يوضع آخر قسم الأفراد حتى لا يتعارض مع ترتيب الرتب.
  if (!blocksOf(content).some((b) => b && b.type === "table" && norm(b.title) === "الأفراد المنقولين")) {
    sec.blocks.push({ type: "table", title: "الأفراد المنقولين", columns: cols, bar: true, role: "roster", rows: [], prog: [] });
  }
  // 3) جدول نظام الترقيات: صف First Lieutenant بعد Captain وقبل Lieutenant
  for (const tab of tabsByTitle(content, "نظام الترقيات")) {
    const tbl = (tab.blocks || []).find((b) => b && b.type === "table");
    if (!tbl || !Array.isArray(tbl.rows)) continue;
    if (tbl.rows.some((r) => norm(r && r[0]) === "First Lieutenant")) continue;
    const ci = tbl.rows.findIndex((r) => norm(r && r[0]) === "Captain");
    const row = ["First Lieutenant", "7,500", "all", NOMINATION];
    if (ci >= 0) tbl.rows.splice(ci + 1, 0, row); else tbl.rows.push(row);
  }
}
// يرجع جدول «الأفراد المنقولين» إن وُجد
function transfersTable(content) {
  return blocksOf(content).find((b) => b && b.type === "table" && norm(b.title) === "الأفراد المنقولين") || null;
}
// بدون Watch Commander: Staff Sergeant ثم Lieutenant مباشرة
function removeWatchCommander(content) {
  // جداول Watch Commander الفاضية (بدون أسماء) تنشال من جدول الأفراد
  for (const s of content.sections || []) {
    s.blocks = (s.blocks || []).filter((b) => {
      if (!isRosterT(b)) return true;
      const ki = colIdx(b, "الرتبة", 2), ni = colIdx(b, "الاسم", 1);
      const rows = b.rows || [];
      const allWC = rows.length > 0 && rows.every((r) => isWC(r && r[ki]));
      return !(allWC && rows.every((r) => !norm(r && r[ni])));
    });
  }
  for (const tab of tabsByTitle(content, "نظام الترقيات")) for (const b of tab.blocks || []) if (b && b.type === "table") b.rows = (b.rows || []).filter((r) => !isWC(r && r[0]));
  for (const tab of tabsByTitle(content, "ملابس LSPD")) for (const b of tab.blocks || []) {
    if (!b || b.type !== "table" || norm((b.columns || [])[0]) !== "الرتبة") continue;
    b.rows = (b.rows || []).filter((r) => !isWC(String((r && r[0]) || "").split("·")[0]));
    b.rows.forEach((r, i) => { const m = /^(.*?)\s*·\s*L\d+$/.exec(norm(r[0])); if (m) r[0] = `${m[1]} · L${String(i + 1).padStart(2, "0")}`; });
  }
  for (const title of ["صلاحيات المركبات", "سلم الصلاحيات"]) for (const tab of tabsByTitle(content, title)) for (const b of tab.blocks || []) {
    if (!b || b.type !== "table") continue;
    b.rows = (b.rows || []).map((r) => {
      if (!Array.isArray(r)) return r;
      const k = norm(r[0]);
      if (/^lieutenant\s*&\s*watch\s*commander$/i.test(k)) return ["Lieutenant", ...r.slice(1)];
      if (/^watch\s*commander\s*-\s*lt$/i.test(k)) return ["LT", ...r.slice(1)];
      return r;
    });
  }
}
function migrateRanks(content) {
  // 1) جدول الأفراد الافتراضي القديم (بدون أسماء) ← الرتب الجديدة
  const roster = rosterTables(content);
  const rankOf = (t) => { const ki = colIdx(t, "الرتبة", 2); return (t.rows || []).map((r) => norm(r && r[ki])); };
  const nameless = roster.every((t) => { const ni = colIdx(t, "الاسم", 1); return (t.rows || []).every((r) => !norm(r && r[ni])); });
  if (roster.length && nameless && roster.some((t) => rankOf(t).some((k) => OLD_DEFAULT_RANKS.includes(k)))) {
    const sec = content.sections.find((s) => (s.blocks || []).includes(roster[0]));
    if (sec) {
      let max = 0;
      for (const b of blocksOf(content)) if (!roster.includes(b)) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) max = Math.max(max, Number(n[1])); }
      const tpl = roster[0];
      const made = NEW_ROSTER.map((g) => {
        const rows = g.rows ? g.rows : g.badges.map((b) => [b, g.rank, g.m]);
        return {
          type: "table", title: g.title, columns: Array.isArray(tpl.columns) ? tpl.columns.slice() : ["الشارة", "الاسم", "الرتبة", "المسؤوليات", "الحالة", "آخر ترقية"], bar: true, role: "roster",
          rows: rows.map(([badge, rank]) => { const row = (tpl.columns || [1, 2, 3, 4, 5, 6]).map(() => ""); row[colIdx(tpl, "الشارة", 0)] = badge; row[colIdx(tpl, "الرتبة", 2)] = rank; return row; }),
          prog: rows.map(([, , m]) => ({ id: "m" + ++max, v: 0, m })),
        };
      });
      const at = sec.blocks.indexOf(roster[0]);
      sec.blocks = sec.blocks.filter((b) => !roster.includes(b));
      sec.blocks.splice(at, 0, ...made);
    }
  }
  // 2) عناوين جداول الأفراد بالإنجليزي فقط
  for (const t of rosterTables(content)) t.title = englishTitle(t.title);
  // 3) نظام الترقيات: الجدول الجديد
  for (const tab of tabsByTitle(content, "نظام الترقيات")) {
    tab.blocks = tab.blocks || [];
    let tbl = tab.blocks.find((b) => b && b.type === "table");
    if (!tbl) { tbl = { type: "table" }; tab.blocks.push(tbl); }
    tbl.title = "Ranks · Promotion System"; tbl.columns = PROMO_COLS.slice(); tbl.rows = PROMO_ROWS.map((r) => r.slice());
    delete tbl.prog; delete tbl.bar; delete tbl.role;
    const note = tab.blocks.find((b) => b && b.type === "note");
    if (note) note.text = "من Senior Officer وفوق: جميع الونقات (all). من Staff Sergeant إلى Captain: إثبات جدارة وترشيح من رئاسة الشرطة.";
    const txt = tab.blocks.find((b) => b && b.type === "text");
    if (txt) txt.text = "يحدد نظام الترقيات المسار الوظيفي المبني على الأداء والخبرة والمؤهلات: لكل رتبة نقاط مطلوبة وعدد ونقات ومتطلبات خاصة. 12 رتبة · أعلى نقاط 9,000.";
  }
  // 4) ملابس LSPD: تصفير كل الأرقام (وتحديث الرتب)
  for (const tab of tabsByTitle(content, "ملابس LSPD")) {
    for (const b of tab.blocks || []) {
      if (b && b.type === "note" && /\d+:\d+/.test(b.text || "")) b.text = "♂ Male — القيم بصيغة Drawable:Texture. الأرقام مصفّرة، عبّئ أرقام الملابس الجديدة في الجداول.";
      if (!b || b.type !== "table" || !Array.isArray(b.columns)) continue;
      const zeros = () => b.columns.slice(1).map(() => "0");
      if (norm(b.columns[0]) === "الرتبة") b.rows = CLOTHING_RANKS.map((r, i) => [`${r} · L${String(i + 1).padStart(2, "0")}`, ...zeros()]);
      else b.rows = (b.rows || []).map((r) => [String((r && r[0]) || ""), ...zeros()]);
    }
  }
  // 5) أسماء الرتب المحذوفة في صلاحيات المركبات وسلم الصلاحيات
  const swap = { "Lieutenant & Lieutenant Two": "Lieutenant", "Sergeant Two": "Staff Sergeant", "Cpt - Maj": "Cpt", "LT - 1LT": "LT", "1Sgt - S Sgt": "1Sgt - Staff Sgt" };
  for (const title of ["صلاحيات المركبات", "سلم الصلاحيات"]) {
    for (const tab of tabsByTitle(content, title)) for (const b of tab.blocks || []) {
      if (!b || b.type !== "table") continue;
      const hadOld = (b.rows || []).some((r) => norm(r && r[0]) === "Sergeant Two");
      b.rows = (b.rows || []).map((r) => {
        if (!Array.isArray(r)) return r;
        const k = norm(r[0]);
        if (swap[k]) return [swap[k], ...r.slice(1)];
        if (hadOld && k === "Sergeant") return ["Sergeant to First Sergeant", ...r.slice(1)];
        return r;
      });
    }
  }
  // 6) عنوان الصفحة الرئيسية بالإنجليزي فقط
  content.site = content.site || {};
  if (!content.site.heroTitle || HAS_AR.test(content.site.heroTitle)) content.site.heroTitle = "Los Santos Police Department";
  if (norm(content.site.heroSub).toUpperCase() === "LOS SANTOS POLICE DEPARTMENT") content.site.heroSub = "";
}

async function handleGetContent(url) {
  let rec = await site().get("content", { type: "json" }).catch(() => null);
  if (rec && rec.content && migrateContent(rec.content)) {
    rec = { version: Math.max((rec.version || 0) + 1, Date.now()), updatedAt: new Date().toISOString(), content: rec.content };
    await site().setJSON("content", rec).catch(() => {});
  }
  const ledger = await loadLedger();
  const lp = url.searchParams.get("lsince");
  const ledgerPart = { ledgerVersion: ledger.version, leaves: await leaveMarks(), memberWings: await memberWingsPublic() };
  if (lp === null || Number(lp) !== ledger.version) ledgerPart.ledger = ledger.data;
  if (!rec) return json({ version: 0, content: null, ...ledgerPart });
  const since = Number(url.searchParams.get("since"));
  if (since && since === rec.version) return json({ version: rec.version, unchanged: true, ...ledgerPart });
  return json({ version: rec.version, content: rec.content, ...ledgerPart });
}

// من لا يملك «site» يعدّل صفوف جداول الأفراد فقط حسب صلاحياته: نأخذ من طلبه الصفوف ونطبقها على المحتوى المحفوظ
function rosterTables(content) {
  return blocksOf(content).filter((b) => b && b.type === "table" && (b.role === "roster" || hasCols(b, "الاسم", "الرتبة")));
}
function mergeRosterEdit(base, sub, perms) {
  if (!base || !sub || !Array.isArray(sub.sections)) return null;
  const merged = JSON.parse(JSON.stringify(base));
  const bt = rosterTables(merged);
  const st = rosterTables(sub);
  if (bt.length !== st.length) return null;
  const oldRows = new Map();
  const oldDiscord = new Map(); // الديسكورد: لا يعدّله إلا الأدمن الكامل (site) — نعيد قيمته من المحتوى المحفوظ دائماً بدل أي شيء مُرسَل
  for (const x of bt) (x.rows || []).forEach((r, i) => {
    const pid = String(x.prog && x.prog[i] && x.prog[i].id);
    oldRows.set(pid, JSON.stringify([r, x.prog && x.prog[i] && [x.prog[i].v, x.prog[i].m]]));
    oldDiscord.set(pid, (x.prog && x.prog[i] && x.prog[i].discord) || "");
  });
  const seen = new Set();
  for (let i = 0; i < bt.length; i++) {
    const x = bt[i], y = st[i];
    if (JSON.stringify(x.columns) !== JSON.stringify(y.columns) || norm(x.title) !== norm(y.title)) return null;
    if (!Array.isArray(y.rows) || !Array.isArray(y.prog) || y.rows.length !== y.prog.length || y.rows.length > 400) return null;
    const rows = [];
    for (const r of y.rows) {
      if (!Array.isArray(r)) return null;
      rows.push(x.columns.map((_, k) => String(r[k] == null ? "" : r[k]).slice(0, 500)));
    }
    const prog = [];
    for (const p of y.prog) {
      const id = p && String(p.id);
      const v = Number(p && p.v), m = Number(p && p.m);
      if (!/^[A-Za-z][\w-]{0,15}$/.test(id) || seen.has(id) || !Number.isFinite(v) || !Number.isFinite(m) || m < 0) return null;
      seen.add(id);
      prog.push({ id, v, m, discord: oldDiscord.get(id) || "" });
    }
    x.rows = rows;
    x.prog = prog;
  }
  // فحص الصلاحيات: إضافة / حذف / تعديل
  const added = [...seen].filter((id) => !oldRows.has(id));
  const removed = [...oldRows.keys()].filter((id) => !seen.has(id));
  if (added.length && !perms.has("rosterAdd")) return null;
  if (removed.length && !perms.has("rosterDel")) return null;
  if (!perms.has("roster")) {
    for (const x of bt) (x.rows || []).forEach((r, i) => {
      const id = String(x.prog[i].id);
      if (oldRows.has(id) && oldRows.get(id) !== JSON.stringify([r, [x.prog[i].v, x.prog[i].m]])) added.push("changed:" + id);
    });
    if (added.some((x) => String(x).startsWith("changed:"))) return null;
  }
  return merged;
}

async function handlePutContent(req) {
  const perms = await permsOf(req);
  const isOwner = !!perms && perms.has("site");
  const isAff = !isOwner && !!perms && (perms.has("roster") || perms.has("rosterAdd") || perms.has("rosterDel"));
  if (!isOwner && !isAff) return json({ error: "unauthorized" }, 401);

  const raw = await req.text();
  if (raw.length > MAX_CONTENT_BYTES) return json({ error: "too_large" }, 413);

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const content = body && body.content;
  if (!content || typeof content !== "object" || !Array.isArray(content.sections))
    return json({ error: "bad_content" }, 400);

  const store = site();
  const prev = await store.get("content", { type: "json" }).catch(() => null);
  const currentVersion = prev ? prev.version : 0;
  if (Number(body.baseVersion || 0) !== currentVersion)
    return json({ error: "conflict", currentVersion }, 409);

  let toSave = content;
  if (isAff) {
    const base = prev ? prev.content : (await loadContentRecord(req) || {}).content;
    toSave = mergeRosterEdit(base, content, perms);
    if (!toSave) return json({ error: "forbidden_edit" }, 403);
  }
  const version = Math.max(currentVersion + 1, Date.now());
  await store.setJSON("content", { version, updatedAt: new Date().toISOString(), content: toSave });
  return json({ version });
}

async function handleUpload(req) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_IMAGE_BYTES) return json({ error: "too_large" }, 413);
  const type = sniffImage(buf);
  if (!type) return json({ error: "bad_type" }, 415);

  const id = crypto.randomBytes(16).toString("hex");
  await images().set(id, buf, { metadata: { type } });
  return json({ url: `/api/img/${id}` });
}

async function handleImage(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) return new Response("Not found", { status: 404 });
  const entry = await images().getWithMetadata(id, { type: "arrayBuffer" }).catch(() => null);
  if (!entry || !entry.data) return new Response("Not found", { status: 404 });
  const type = (entry.metadata && entry.metadata.type) || "application/octet-stream";
  return new Response(entry.data, {
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

// ===================== دفتر النقاط والستريكات (Ledger) =====================
// النقاط المضافة/المخصومة والستريكات تُحفظ هنا، منفصلة عن المحتوى،
// عشان ما تتعارض مع تعديلات الأدمن على الموقع.
async function loadLedger() {
  const rec = await site().get("ledger", { type: "json" }).catch(() => null);
  return rec && rec.data ? rec : { version: 0, data: {} };
}
async function saveLedger(rec) {
  rec.version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("ledger", rec);
  return rec;
}
const ledOf = (rec, id) => (rec.data[id] ||= { pts: 0, strikes: [], log: [] });
const trimLog = (L) => {
  if (L.log.length > 40) L.log = L.log.slice(-40);
};

function statusOf(L, now = Date.now()) {
  const act = ((L && L.strikes) || []).filter((s) => s.status === "active");
  let susp = 0, ban = 0;
  for (const s of act) {
    const t = Date.parse(s.at) || 0;
    if (s.effects.suspendDays > 0) susp = Math.max(susp, t + s.effects.suspendDays * 864e5);
    if (s.effects.banDays > 0) ban = Math.max(ban, t + s.effects.banDays * 864e5);
  }
  return {
    dismissed: act.some((s) => s.effects.dismiss),
    suspendedUntil: susp > now ? susp : 0,
    banUntil: ban > now ? ban : 0,
  };
}

// ---------- نظام الستريكات من جداول «بنود LSPD» ----------
// كل جدول مخالفات (الرقم/المخالفة) يليه جدول ستريكات (الستريك/ضباط/كاديت)
function getStrikeSystem(content) {
  const levels = [];
  let cur = null;
  for (const b of blocksOf(content)) {
    if (b.type !== "table") continue;
    const c0 = norm((b.columns || [])[0]);
    if (c0 === "الرقم" && hasCols(b, "المخالفة")) {
      const ti = colIdx(b, "المخالفة", 1);
      cur = { label: norm(b.title), codes: [], penalties: null };
      levels.push(cur);
      (b.rows || []).forEach((row) => {
        const code = norm(row[0]);
        if (code) cur.codes.push({ code, text: norm(row[ti]) });
      });
    } else if (c0 === "الستريك" && cur && !cur.penalties) {
      cur.penalties = (b.rows || []).map((row) => ({
        no: parseInt(norm(row[0]).replace(/\D/g, ""), 10) || 0,
        officer: norm(row[1]),
        cadet: norm(row[2]),
      }));
    }
  }
  return levels.map((l, i) => ({ ...l, index: i })).filter((l) => l.penalties && l.penalties.length);
}

const isDash = (t) => !t || /^[—–\-\s]+$/.test(t);

function penaltyFor(level, no, isCadet) {
  const rows = level.penalties;
  let idx = rows.findIndex((r) => r.no === no);
  if (idx < 0) idx = rows.length - 1;
  for (let i = idx; i >= 0; i--) {
    const t = isCadet ? rows[i].cadet : rows[i].officer;
    if (!isDash(t)) return t;
  }
  return "";
}

function daysFrom(part, defDays = 7) {
  if (/أسبوعين/.test(part)) return 14;
  let m = part.match(/(\d+)\s*(?:أسبوع|اسبوع)/);
  if (m) return 7 * Number(m[1]);
  if (/شهر/.test(part)) return 30;
  if (/أسبوع|اسبوع/.test(part)) return 7;
  return defDays;
}

function parseEffects(text) {
  const e = { deduct: 0, dismiss: false, permanent: false, suspendDays: 0, banDays: 0, manual: [] };
  const s = norm(text).replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
  for (const raw of s.split("+")) {
    const part = norm(raw);
    if (!part) continue;
    let m;
    if ((m = part.match(/خصم\s*(\d+)/))) e.deduct += Number(m[1]);
    else if (/فصل/.test(part)) {
      e.dismiss = true;
      if (/نهائي|أبداً|ابدا/.test(part)) e.permanent = true;
    } else if (/إيقاف عن العمل/.test(part)) e.suspendDays += daysFrom(part);
    else if (/حرمان من الترقي/.test(part)) e.banDays += daysFrom(part);
    else e.manual.push(part);
  }
  return e;
}

// بعض البنود مكتوب فيها عقوبة مباشرة بين [ ] مثل: [ فصل مباشر + بلاك ليست ]
function directPenalty(text) {
  const m = norm(text).match(/\[\s*([^\]]+?)\s*\]/);
  if (!m) return "";
  return /فصل|إيقاف|كسر|حرمان|خصم/.test(m[1]) ? m[1] : "";
}

function penaltyPlan(level, violation, no, isCadet) {
  const direct = directPenalty(violation.text);
  const penaltyText = direct || penaltyFor(level, no, isCadet);
  return { direct: !!direct, penaltyText, effects: parseEffects(penaltyText) };
}

async function handleCreateStrike(req) {
  if (!(await can(req, "strikes"))) return json({ error: "unauthorized" }, 401);
  const raw = await req.text();
  if (raw.length > 10000) return json({ error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;

  const byId = new Map(getMembers(content).map((m) => [m.id, m]));
  const sup = byId.get(String(body.supervisorId));
  const sol = byId.get(String(body.soldierId));
  if (!sup) return json({ error: "bad_supervisor" }, 400);
  if (!sol) return json({ error: "bad_soldier" }, 400);
  if (sup.id === sol.id) return json({ error: "self" }, 400);
  const reason = norm(body.reason).slice(0, 400);
  if (!reason) return json({ error: "no_reason" }, 400);

  const codes = [...new Set((Array.isArray(body.codes) ? body.codes : [body.code]).map((c) => norm(c)).filter(Boolean))].slice(0, 10);
  if (!codes.length) return json({ error: "bad_code" }, 400);
  const sys = getStrikeSystem(content);
  const found = [];
  for (const code of codes) {
    let hit = null;
    for (const l of sys) {
      const v = l.codes.find((c) => c.code === code);
      if (v) { hit = { level: l, violation: v }; break; }
    }
    if (!hit) return json({ error: "bad_code" }, 400);
    found.push(hit);
  }

  const ledger = await loadLedger();
  const L = ledOf(ledger, sol.id);
  if (statusOf(L).dismissed) return json({ error: "already_dismissed" }, 409);

  const entry = rosterEntries(content).get(sol.id);
  let total = Math.max(0, (Number(entry && entry.v) || 0) + (Number(L.pts) || 0));
  const issuer = (await actorOf(req)).name;
  const made = [];
  const skipped = [];
  // كل بند يصبح ستريكاً مستقلاً بالترتيب، فيُحسب رقم الستريك والخصم بعد السابق
  for (const { level, violation } of found) {
    if (statusOf(L).dismissed) { skipped.push(violation.code); continue; }
    const no = L.strikes.filter((x) => x.status === "active" && x.level === level.index).length + 1;
    const plan = penaltyPlan(level, violation, no, /cadet/i.test(sol.rank));
    const deducted = Math.min(plan.effects.deduct, total);
    total = r2(total - deducted);
    L.pts = r2((Number(L.pts) || 0) - deducted);
    const now = new Date();
    const strike = {
      id: `s-${String(now.getTime()).padStart(13, "0")}-${crypto.randomBytes(4).toString("hex")}`,
      at: now.toISOString(),
      level: level.index,
      levelLabel: level.label,
      no,
      code: violation.code,
      text: violation.text,
      reason,
      by: strip(sup),
      issuedBy: issuer,
      soldier: strip(sol),
      penaltyText: plan.penaltyText,
      direct: plan.direct,
      effects: plan.effects,
      deducted,
      status: "active",
    };
    L.strikes.push(strike);
    L.log.push({ t: strike.at, kind: "strike", delta: -deducted, ref: strike.id });
    made.push(strike);
  }
  trimLog(L);
  await saveLedger(ledger);
  await addHist(made.map((s) => ({ memberId: sol.id, t: s.at, delta: -s.deducted, kind: "strike", what: "ستريك " + s.code, by: issuer, ref: s.id })));
  // بوت الديسكورد: إعلان الستريك بروم مخصّص (إن ضُبط) + رسالة خاصة للشخص نفسه بحسابه — صامت الفشل بالكامل
  if (made.length) {
    const accsForNotify = await loadAccounts();
    const linkedSol = accsForNotify.list.find((a) => (memberOfAccount(content, a) || {}).id === sol.id);
    const actorForAnnounce = await actorOf(req);
    const actorAccForAnnounce = await accountOf(req);
    await discordAnnounceStrike({
      actorAcc: actorAccForAnnounce, actorName: actorForAnnounce.name,
      soldierName: sol.name, soldierDiscordId: (linkedSol || {}).discordId || "",
      codes: made.map((s) => s.code), reason,
    });
  }
  return json({ strike: made[0], strikes: made, skipped, ledgerVersion: ledger.version, ledger: ledger.data });
}

async function handleCancelStrike(req, id) {
  if (!(await can(req, "cancel"))) return json({ error: "unauthorized" }, 401);
  const ledger = await loadLedger();
  for (const [mid, L] of Object.entries(ledger.data)) {
    const s = (L.strikes || []).find((x) => x.id === id);
    if (!s) continue;
    if (s.status !== "active") return json({ error: "not_active" }, 409);
    s.status = "cancelled";
    s.cancelledAt = new Date().toISOString();
    if (s.deducted > 0) {
      L.pts = r2((Number(L.pts) || 0) + s.deducted);
      L.log.push({ t: s.cancelledAt, kind: "strike-cancel", delta: s.deducted, ref: s.id });
      trimLog(L);
    }
    await saveLedger(ledger);
    if (s.deducted > 0) await addHist([{ memberId: mid, t: s.cancelledAt, delta: s.deducted, kind: "strike-cancel", what: "إلغاء ستريك " + s.code, by: (await actorOf(req)).name, ref: s.id }]);
    return json({ ok: true, ledgerVersion: ledger.version, ledger: ledger.data });
  }
  return json({ error: "not_found" }, 404);
}

const STRIKE_ID = /^s-\d{13}-[a-f0-9]{8}$/;
function routeStrikes(req, path) {
  const parts = path.split("/");
  if (parts.length === 1 && req.method === "POST") return handleCreateStrike(req);
  if (parts.length === 3 && parts[2] === "cancel" && req.method === "POST" && STRIKE_ID.test(parts[1]))
    return handleCancelStrike(req, parts[1]);
  return null;
}

// ---------- كلمة سر الشؤون (يضبطها الأدمن) ----------
async function affairsOk(input) {
  const rec = await site().get("affairs-auth", { type: "json" }).catch(() => null);
  const pw = String(input ?? "");
  if (rec && rec.salt && rec.hash) {
    const h = SCRYPT(pw, Buffer.from(rec.salt, "base64"));
    const want = Buffer.from(rec.hash, "base64");
    return h.length === want.length && crypto.timingSafeEqual(h, want);
  }
  const aff = getEnv("AFFAIRS_PASSWORD");
  return !!aff && crypto.timingSafeEqual(sha256(pw), sha256(aff));
}

async function handleAffairsPassword(req) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  if (req.method === "GET") {
    const rec = await site().get("affairs-auth", { type: "json" }).catch(() => null);
    return json({ set: !!(rec && rec.hash) || !!getEnv("AFFAIRS_PASSWORD") });
  }
  let body = {};
  try {
    body = await req.json();
  } catch {}
  const pw = String(body.password ?? "");
  if (pw.length < 6 || pw.length > 100) return json({ error: "bad_password" }, 400);
  if (passwordOk(pw)) return json({ error: "same_as_admin" }, 400);
  const salt = crypto.randomBytes(16);
  const hash = SCRYPT(pw, salt);
  await site().setJSON("affairs-auth", { salt: salt.toString("base64"), hash: hash.toString("base64") });
  return json({ ok: true });
}

// ---------- حسابات الشؤون (يديرها الأدمن) ----------
async function loadAccounts() {
  const rec = await site().get("affairs-accounts", { type: "json" }).catch(() => null);
  return rec && Array.isArray(rec.list) ? rec : { list: [] };
}
const cleanCustomPerms = (x) => Array.isArray(x) ? x.slice(0, 40).map((it) => ({ name: norm(it && it.name).slice(0, 60), on: !!(it && it.on) })).filter((it) => it.name) : undefined;
const pubAcc = (a) => ({ id: a.id, username: a.username, display: a.display, rank: a.rank || "", discord: a.discord || "", discordId: a.discordId || "", discordUsername: a.discordUsername || "", memberId: a.memberId || "", teams: Array.isArray(a.teams) ? a.teams : null, wings: wingRoles(a, accPerms(a)) || {}, customPerms: Array.isArray(a.customPerms) ? a.customPerms : [], trainer: !!a.trainer, role: a.role || "affairs", perms: [...accPerms(a)], created: a.created , disabled: !!a.disabled, reqTeams: Array.isArray(a.reqTeams) ? a.reqTeams : [], reqAccounts: !!a.reqAccounts, position: POSITION_KEYS.includes(normPosition(a.position)) ? normPosition(a.position) : "", responsibility: POSITION_LABEL[normPosition(a.position)] || "" });
const cleanPerms = (x) => (Array.isArray(x) ? [...new Set(x.map(String).filter((p) => ALL_PERMS.includes(p)))] : null);
// الونقات في الحساب: { wingId: "member" | "supervisor" | "deputy" | "chief" }  ("lead" القديمة = chief)
const WING_RANK = { member: 1, supervisor: 2, deputy: 3, chief: 4 };
const wingRole = (v) => (v === "lead" ? "chief" : WING_RANK[v] ? v : "");
function cleanWings(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const out = {};
  for (const [k, v] of Object.entries(x).slice(0, 40)) if (/^[a-z0-9_-]{1,24}$/.test(k) && wingRole(v)) out[k] = wingRole(v);
  return out;
}
const cleanMemberId = (x) => { const s = norm(x).slice(0, 24); return /^[A-Za-z0-9_-]+$/.test(s) ? s : ""; };

async function handleAccounts(req, path) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  const parts = path.split("/");
  const id = parts[1] || "";
  const accs = await loadAccounts();
  if (req.method === "GET" && !id) return json({ accounts: accs.list.map(pubAcc) });
  let body = {};
  if (req.method !== "DELETE") {
    try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  }
  const checkPw = (pw) => {
    if (pw.length < 6 || pw.length > 100) return "bad_password";
    if (passwordOk(pw)) return "same_as_admin";
    return "";
  };
  const mk = (pw) => {
    const salt = crypto.randomBytes(16);
    return { salt: salt.toString("base64"), hash: SCRYPT(pw, salt).toString("base64") };
  };
  if (req.method === "POST" && !id) {
    const username = String(body.username ?? "").trim().toLowerCase();
    const display = norm(body.display).slice(0, 60);
    const pw = String(body.password ?? "");
    if (!/^[a-z0-9_.\-\u0600-\u06ff]{3,24}$/.test(username)) return json({ error: "bad_username" }, 400);
    if (!display) return json({ error: "no_display" }, 400);
    const e = checkPw(pw);
    if (e) return json({ error: e }, 400);
    if (accs.list.some((a) => a.username === username)) return json({ error: "exists" }, 409);
    if (accs.list.length >= MAX_ACCOUNTS) return json({ error: "too_many" }, 409);
    const a = { id: crypto.randomBytes(4).toString("hex"), username, display, rank: norm(body.rank).slice(0, 40), role: ROLE_KEYS.includes(body.role) ? body.role : "custom", perms: cleanPerms(body.perms) || ROLE_PRESETS[body.role] || [], created: new Date().toISOString(), ...mk(pw) };
    if (Array.isArray(body.teams)) a.teams = cleanTeamIds(body.teams);
    const w = cleanWings(body.wings);
    if (w) a.wings = w;
    const mid = cleanMemberId(body.memberId);
    if (mid) a.memberId = mid;
    const didRaw0 = String(body.discordId || "").trim();
    if (didRaw0) {
      if (!/^\d{5,25}$/.test(didRaw0)) return json({ error: "bad_discord_id" }, 400);
      if (accs.list.some((x) => x.discordId === didRaw0)) return json({ error: "discord_taken" }, 409);
      a.discordId = didRaw0;
    }
    const cp0 = cleanCustomPerms(body.customPerms);
    if (cp0) a.customPerms = cp0;
    if (Array.isArray(body.reqTeams)) { const rt = cleanTeamIds(body.reqTeams); if (rt.length) a.reqTeams = rt; }
    if (body.reqAccounts) a.reqAccounts = true;
    accs.list.push(a);
    await site().setJSON("affairs-accounts", accs);
    return json({ ok: true, accounts: accs.list.map(pubAcc) });
  }
  const a = accs.list.find((x) => x.id === id);
  if (!a) return json({ error: "not_found" }, 404);
  if (req.method === "DELETE") {
    if (accountIdOf(req) === id) return json({ error: "self" }, 409);
    accs.list = accs.list.filter((x) => x.id !== id);
    await site().setJSON("affairs-accounts", accs);
    return json({ ok: true, accounts: accs.list.map(pubAcc) });
  }
  if (req.method === "PUT") {
    if (body.password !== undefined) {
      const pw = String(body.password);
      const e = checkPw(pw);
      if (e) return json({ error: e }, 400);
      Object.assign(a, mk(pw));
    }
    if (body.display !== undefined) a.display = norm(body.display).slice(0, 60) || a.display;
    if (body.rank !== undefined) a.rank = norm(body.rank).slice(0, 40);
    if (body.customPerms !== undefined) a.customPerms = cleanCustomPerms(body.customPerms) || [];
    if (body.disabled !== undefined) { if (body.disabled) a.disabled = true; else delete a.disabled; }
    if (body.teams !== undefined) { if (Array.isArray(body.teams)) a.teams = cleanTeamIds(body.teams); else delete a.teams; }
    if (body.wings !== undefined) {
      const w = cleanWings(body.wings); if (!w) return json({ error: "bad_wings" }, 400);
      const prevWings = a.wings || {};
      a.wings = w;
      // بوت الديسكورد: هذا المسار (تعديل حساب من الأدمن) ما كان يبلّغ الديسكورد عن تغيير اليونت —
      // نفس الشي اللي تسويه handleWingAccess بالضبط (نشوف الفرق بين اليونتات القديمة والجديدة لكل فرقة).
      if (a.discordId) {
        const ids = new Set([...Object.keys(prevWings), ...Object.keys(w)].filter((k) => k !== "*"));
        for (const wid of ids) {
          const had = !!prevWings[wid], has = !!w[wid];
          if (had !== has) await discordSyncWing(a.discordId, wid, has);
        }
      }
      // مزامنة جوجل شيتس: اليونت الأساسي للعضو تغيّر — نحدّث خانة "Section" بالجدول الخارجي
      if (a.memberId) {
        const recS = await loadContentRecord(req);
        const snapS = recS ? rosterSnapshot(recS.content, a.memberId) : null;
        if (snapS) await sheetSyncPush({ badge: snapS.badge, name: snapS.name, section: await primaryUnitNameOf(a) });
      }
    }
    if (body.reqTeams !== undefined) { if (Array.isArray(body.reqTeams)) a.reqTeams = cleanTeamIds(body.reqTeams); else delete a.reqTeams; }
    if (body.reqAccounts !== undefined) { if (body.reqAccounts) a.reqAccounts = true; else delete a.reqAccounts; }
    if (body.memberId !== undefined) { const mid = cleanMemberId(body.memberId); if (mid) a.memberId = mid; else delete a.memberId; }
    // آيدي ديسكورد يدوي (للأدمن فقط — أصلاً كل handleAccounts محصور بصلاحية site): لمن ما يعرف الشخص كيف
    // يربط حسابه بنفسه بالديسكورد. بعد ما يُضبط هنا، يصير عليه بالضبط كل ما يصير على أي حساب مربوط عادي
    // (رسائل الترقية/الستريك/الفصل، مزامنة الرول، مزامنة المسؤوليات...) — لأن كل تلك الأمور تتحقق من discordId فقط.
    if (body.discordId !== undefined) {
      const didRaw = String(body.discordId || "").trim();
      if (!didRaw) { delete a.discordId; delete a.discordUsername; delete a.discordAvatar; }
      else {
        if (!/^\d{5,25}$/.test(didRaw)) return json({ error: "bad_discord_id" }, 400);
        if (accs.list.some((x) => x.id !== a.id && x.discordId === didRaw)) return json({ error: "discord_taken" }, 409);
        a.discordId = didRaw;
      }
    }
    if (body.perms !== undefined) {
      const np = cleanPerms(body.perms);
      if (!np) return json({ error: "bad_perms" }, 400);
      if (accountIdOf(req) === a.id && !np.includes("site")) return json({ error: "self" }, 409);
      a.perms = np;
      a.role = ROLE_KEYS.includes(body.role) ? body.role : "custom";
    }
    // المسؤولية الإدارية (IA / الأكاديمية / قيادة الونقات) تمنح صلاحيات فعلية، فتُضبط من الأدمن الكامل (site) فقط.
    if (body.position !== undefined) {
      if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
      const prevPos = a.position || "";
      let nextPos = "";
      if (body.position === "" || body.position === null) delete a.position;
      else if (POSITION_KEYS.includes(body.position)) { a.position = body.position; nextPos = body.position; }
      else return json({ error: "bad_position" }, 400);
      if (POSITION_LSPD_WING[normPosition(prevPos)] || POSITION_LSPD_WING[normPosition(nextPos)]) {
        const w = await loadLspdWings();
        syncPositionWingHead(w, a.id, prevPos, nextPos);
        await saveLspdWings(w);
      }
    }
    await site().setJSON("affairs-accounts", accs);
    return json({ ok: true, accounts: accs.list.map(pubAcc) });
  }
  return json({ error: "not_found" }, 404);
}

// ===================== طلبات إنشاء حساب (يقدّمها الشخص ويقبلها الأدمن) =====================
// الشخص يكتب: اسمه داخل الرول + الديسكورد + رتبته + كلمة السر. الأدمن يقبل ويحدد الصلاحيات.
// بعد القبول يدخل باسمه داخل الرول (اسم المستخدم) وكلمة السر. كلمة السر تُحفظ مشفّرة فقط.
const signupStore = () => getStore({ name: "lspd-signup", consistency: "strong" });
// توكنات ربط ديسكورد مؤقتة (صادرة بعد موافقة OAuth2 فعلية من الشخص على discord.com) — تُستهلك مرة واحدة فقط
// (تُحذف فور استخدامها بطلب إنشاء الحساب) وتنتهي صلاحيتها تلقائياً بعد 15 دقيقة (نتحقق من الوقت يدوياً، لا TTL حقيقي هنا).
const discordVerifyStore = () => getStore({ name: "lspd-discord-verify", consistency: "strong" });
const MAX_ACCOUNTS = 200;
const ROLE_KEYS = ["chief", "affairs", "academy", "units", "justice", "detective"];
// اسم الدخول = الاسم داخل الرول بحروف صغيرة ومسافات موحّدة
const unameOf = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const pubSignup = (r) => { const { salt, hash, ...rest } = r; return rest; };
const hashMatches = (pw, salt, hash) => {
  const h = SCRYPT(String(pw ?? ""), Buffer.from(salt, "base64"));
  const want = Buffer.from(hash, "base64");
  return h.length === want.length && crypto.timingSafeEqual(h, want);
};

async function handleSignupSubmit(req) {
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const icName = norm(body.icName).replace(/\s+/g, " ").slice(0, 40);
  const pw = String(body.password ?? "");
  if (icName.length < 3 || !/^[\p{L}\p{N} _.'\-]+$/u.test(icName)) return json({ error: "bad_name" }, 400);
  if (pw.length < 6 || pw.length > 100) return json({ error: "bad_password" }, 400);
  const transferring = norm(body.transferring) === "transfer" ? "transfer" : norm(body.transferring) === "local" ? "local" : "";
  if (!transferring) return json({ error: "bad_transferring" }, 400);
  // ربط الديسكورد إلزامي بطلب إنشاء الحساب نفسه (قبل القبول حتى): verifyToken يصدر فقط من OAuth2 فعلي
  // كاملة موافقته من الشخص نفسه على discord.com (راجع handleDiscordIdentify) — يُستهلك مرة واحدة ويُحذف فوراً،
  // فما يقدر أي شخص يزوّر آيدي ديسكورد ثاني بمجرد كتابة نص بالطلب.
  const verifyToken = String(body.verifyToken || "");
  const dv = verifyToken ? await discordVerifyStore().get(verifyToken, { type: "json" }).catch(() => null) : null;
  if (!dv || Date.now() - new Date(dv.at).getTime() > 15 * 60 * 1000) return json({ error: "bad_discord" }, 400);
  await discordVerifyStore().delete(verifyToken);
  const discordId = String(dv.discordId || "");
  const discord = norm(dv.discordUsername).slice(0, 60);
  if (!discordId || !discord) return json({ error: "bad_discord" }, 400);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const rank = signupRankList(rec.content).find((r) => r === norm(body.rank));
  if (!rank) return json({ error: "bad_rank" }, 400);
  const username = unameOf(icName);
  if ((await loadAccounts()).list.some((a) => a.username === username)) return json({ error: "exists" }, 409);
  const all = await listBy(signupStore(), "u-");
  if (all.some((a) => a.status === "pending" && a.username === username)) return json({ error: "already_pending" }, 409);
  if (all.length >= 300) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "signup", 5, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  const salt = crypto.randomBytes(16);
  const id = newId("u");
  await signupStore().setJSON(id, {
    id, at: new Date().toISOString(), status: "pending", icName, discord, discordId, rank, username, transferring,
    salt: salt.toString("base64"), hash: SCRYPT(pw, salt).toString("base64"),
  });
  return json({ ok: true });
}

async function handleSignupList(req) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  const members = rec ? getMembers(rec.content) : [];
  const all = await listBy(signupStore(), "u-");
  const pending = await migrateDecidedToLog(all, signupStore(), "signup");
  const requests = pending.map((r) => {
    const m = members.find((x) => lc(x.name) === lc(r.icName));
    return { ...pubSignup(r), inRoster: m ? m.rank || "—" : "" };
  });
  return json({ requests });
}

async function handleSignupAccept(req, id) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = signupStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status !== "pending") return json({ error: "already_decided", status: r.status }, 409);
  const perms = cleanPerms(body.perms);
  if (!perms) return json({ error: "bad_perms" }, 400);
  const accs = await loadAccounts();
  if (accs.list.some((a) => a.username === r.username)) return json({ error: "exists" }, 409);
  if (accs.list.length >= MAX_ACCOUNTS) return json({ error: "too_many" }, 409);
  const a = {
    id: crypto.randomBytes(4).toString("hex"), username: r.username, display: r.icName, rank: r.rank, discord: r.discord,
    role: ROLE_KEYS.includes(body.role) ? body.role : "custom", perms, created: new Date().toISOString(),
    salt: r.salt, hash: r.hash, fromSignup: r.id,
  };
  // ربط ديسكورد الحساب تلقائياً من لحظة إنشائه — موثّق فعلياً (موافقة OAuth2 حقيقية وقت تقديم الطلب نفسه،
  // راجع handleDiscordIdentify)، مو نص حر. إذا نفس آيدي الديسكورد مربوط بحساب آخر مسبقاً (نادر) نتجاهل الربط هنا
  // صامتاً تجنّباً لتضارب الحسابات — يقدر يربطه يدوياً بعدين من شاشته لو احتاج.
  if (r.discordId && !accs.list.some((x) => x.discordId === r.discordId)) a.discordId = r.discordId;
  if (Array.isArray(body.teams)) a.teams = cleanTeamIds(body.teams);
  const w = cleanWings(body.wings);
  if (w) a.wings = w;
  // ربط الحساب باسمه في جدول الأفراد إذا كان موجوداً، وإلا نضيفه جديداً حسب الرتبة اللي كتبها في طلبه
  const rec = await loadContentRecord(req);
  let linked = rec ? memberOfAccount(rec.content, a) : null;
  // إذا ما لقى memberOfAccount تطابق (مثلاً بسبب تكرار مسافات أو صيغة مختلفة قليلاً)، بس فيه بالضبط صف واحد
  // بنفس الاسم حرفياً (lc) بجدول الأفراد — نربطه مباشرة بدل ما نتركه بدون ربط بصمت. إذا الاسم متكرر على أكثر
  // من صف (أكثر من شخص بنفس الاسم) ما نخاطر، ونسيبه بدون ربط عشان يحدده الأدمن يدوياً.
  if (!linked && rec) {
    const literalHits = getMembers(rec.content).filter((m) => lc(m.name) === lc(a.display));
    if (literalHits.length === 1) linked = literalHits[0];
  }
  if (!linked && rec && !getMembers(rec.content).some((m) => lc(m.name) === lc(a.display))) {
    const content = rec.content;
    const table = tableForRank(content, r.rank);
    if (table) {
      const ni = colIdx(table, "الاسم", 1), bi = colIdx(table, "الشارة", 0);
      const slot = pickSlot(content, table, r.rank, body.badge);
      if (!slot.error) {
        const idx = slot.idx, badge = slot.badge;
        table.rows[idx][ni] = a.display;
        if (badge) table.rows[idx][bi] = badge;
        const dci = colIdx(table, "آخر ترقية", -1);
        if (dci >= 0) table.rows[idx][dci] = todayStr();
        if (table.prog[idx]) table.prog[idx].discord = r.discord;
        const version = Math.max((rec.version || 0) + 1, Date.now());
        await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
        linked = { id: String(table.prog[idx].id) };
      } else {
        // جدول هذي الرتبة مليان (ما فيه خانة فاضية بالأسفل) — نضيف سطراً جديداً بآخر الجدول ونعطيه تلقائياً
        // شارة أعلى بواحد من أعلى شارة موجودة بنفس بادئة الرتبة (مثال: آخر شارة 211 ← الجديد ياخذ 212)،
        // بنفس منطق nextBadge المستخدم أصلاً بالترقيات. إذا الأدمن كتب شارة يدوية بالنموذج (body.badge) نستخدمها.
        const ki = colIdx(table, "الرتبة", 2);
        const row = (table.columns || []).map(() => "");
        const autoBadge = norm(body.badge) || nextBadge(content, table, r.rank);
        row[ni] = a.display; row[ki] = r.rank; if (autoBadge) row[bi] = autoBadge;
        const dci = colIdx(table, "آخر ترقية", -1);
        if (dci >= 0) row[dci] = todayStr();
        table.rows.push(row);
        table.prog = Array.isArray(table.prog) ? table.prog : [];
        let maxId = 0;
        for (const b of rosterTables(content)) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) maxId = Math.max(maxId, Number(n[1])); }
        const newId = "m" + (maxId + 1);
        table.prog.push({ id: newId, v: 0, m: 0, discord: r.discord });
        const version = Math.max((rec.version || 0) + 1, Date.now());
        await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
        linked = { id: newId };
      }
    }
  }
  if (linked) {
    a.memberId = linked.id;
    // إذا كان الاسم موجوداً مسبقاً في جدول الأفراد (بدل إضافة سطر جديد)، نعبّئ خانة الديسكورد على ذلك السطر كذلك
    const rec2 = await loadContentRecord(req);
    if (rec2) {
      const content2 = rec2.content;
      const rt2 = rosterTables(content2);
      let changed = false;
      for (const t of rt2) {
        const i = (t.prog || []).findIndex((p) => p && String(p.id) === String(linked.id));
        if (i >= 0 && t.prog[i].discord !== r.discord) { t.prog[i].discord = r.discord; changed = true; break; }
      }
      if (changed) {
        const version2 = Math.max((rec2.version || 0) + 1, Date.now());
        await site().setJSON("content", { version: version2, updatedAt: new Date().toISOString(), content: content2 });
      }
    }
    // «قادم بنقل»: يُسجَّل أيضاً في جدول «الأفراد المنقولين» (بالإضافة إلى جدول رتبته العادي أعلاه)
    if (r.transferring === "transfer") {
      const rec3 = await loadContentRecord(req);
      const tt = rec3 ? transfersTable(rec3.content) : null;
      if (tt) {
        const content3 = rec3.content;
        let maxM = 0;
        for (const b of blocksOf(content3)) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) maxM = Math.max(maxM, Number(n[1])); }
        const bi = colIdx(tt, "الشارة", 0);
        let maxT = 0;
        for (const row of tt.rows || []) { const n = /^T-(\d+)$/.exec(norm(row && row[bi])); if (n) maxT = Math.max(maxT, Number(n[1])); }
        const ni = colIdx(tt, "الاسم", 1), ki = colIdx(tt, "الرتبة", 2), si = colIdx(tt, "الحالة", -1), dci = colIdx(tt, "آخر ترقية", -1);
        const row = (tt.columns || []).map(() => "");
        row[bi] = `T-${maxT + 1}`; row[ni] = a.display; row[ki] = r.rank;
        if (si >= 0) row[si] = "منقول";
        if (dci >= 0) row[dci] = todayStr();
        tt.rows.push(row);
        tt.prog.push({ id: "m" + (maxM + 1), v: 0, m: 0, discord: r.discord });
        const version3 = Math.max((rec3.version || 0) + 1, Date.now());
        await site().setJSON("content", { version: version3, updatedAt: new Date().toISOString(), content: content3 });
      }
    }
  }
  accs.list.push(a);
  await site().setJSON("affairs-accounts", accs);
  // مزامنة جوجل شيتس: عضو جديد انضاف/انربط بجدول الأفراد — ننعكسه بالجدول الخارجي
  if (a.memberId) {
    const recG = await loadContentRecord(req);
    const snapG = recG ? rosterSnapshot(recG.content, a.memberId) : null;
    if (snapG) await sheetSyncPush({ badge: snapG.badge, name: snapG.name, rank: snapG.rank, section: await primaryUnitNameOf(a), discord: a.discordUsername || "", discordId: a.discordId || "" });
  }
  // بوت الديسكورد: رسالة خاصة (DM) تلقائية لصاحب الطلب عند قبول حسابه — آيدي ديسكورده موثّق فعلياً (OAuth2 وقت
  // التقديم)، فما نحتاج أي مطابقة أسماء. لا نرسل كلمة السر أبداً (محفوظة هاش فقط، ولا نعرفها حتى نحن).
  if (a.discordId) await discordDM(a.discordId, `✅ تم قبول طلب إنشاء حسابك بموقع LSPD\nاسمك بالرول بلاي: **${a.display}**\nاسم المستخدم لتسجيل الدخول: **${a.username}**\nسجّل دخولك بنفس كلمة المرور اللي اخترتها عند تعبئة طلب التسجيل.`);
  delete r.salt; delete r.hash;
  r.status = "accepted"; r.accountId = a.id; r.perms = perms;
  r.decidedAt = new Date().toISOString(); r.decidedBy = (await actorOf(req)).name;
  // ننقله إلى اللوج ونحذفه من مخزن طلبات إنشاء الحساب فور القبول (راجع تعليق اللوج أعلاه) — salt/hash محذوفان بالفعل فوق
  await pushLog({ kind: "signup", ...r });
  await st.delete(id);
  return json({ request: pubSignup(r) });
}

async function handleSignupReject(req, id) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = signupStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status !== "pending") return json({ error: "already_decided", status: r.status }, 409);
  r.status = "rejected"; r.reason = norm(body.reason).slice(0, 400);
  r.decidedAt = new Date().toISOString(); r.decidedBy = (await actorOf(req)).name;
  const { salt, hash, ...safe } = r;
  await pushLog({ kind: "signup", ...safe });
  await st.delete(id);
  return json({ request: pubSignup(r) });
}

async function handleSignupDelete(req, id) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  const st = signupStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status === "pending") return json({ error: "pending" }, 409);
  await st.delete(id);
  return json({ ok: true });
}

// عند دخول فاشل: إذا الاسم وكلمة السر يطابقون طلب حساب لم يُقبل بعد، نخبره بحالة طلبه
async function signupHint(username, pw) {
  const list = (await listBy(signupStore(), "u-")).filter((r) => r.username === username && r.salt && r.hash && (r.status === "pending" || r.status === "rejected"));
  for (const r of list) {
    if (hashMatches(pw, r.salt, r.hash)) return r.status === "pending" ? { error: "signup_pending" } : { error: "signup_rejected", reason: r.reason || "" };
  }
  return null;
}

function routeSignup(req, path) {
  const m = req.method;
  if (path === "signup" && m === "POST") return handleSignupSubmit(req);
  if (path === "signup/list" && m === "GET") return handleSignupList(req);
  const x = /^signup\/(u-\d{13}-[a-f0-9]{8})(?:\/(accept|reject))?$/.exec(path);
  if (!x) return null;
  if (x[2] === "accept" && m === "POST") return handleSignupAccept(req, x[1]);
  if (x[2] === "reject" && m === "POST") return handleSignupReject(req, x[1]);
  if (!x[2] && m === "DELETE") return handleSignupDelete(req, x[1]);
  return null;
}

// ===================== التقديم إلى LSPD =====================
const applyStore = () => getStore({ name: "lspd-apply", consistency: "strong" });
const APPLY_ID = /^a-\d{13}-[a-f0-9]{8}$/;
const DEFAULT_APPLY_RANKS = ["Cadet", "Solo Cadet"];
function applyRanksOf(content) {
  const raw = content && content.settings && content.settings.applyRanks;
  const list = (Array.isArray(raw) ? raw : String(raw || "").split(/[,،\n]/)).map((x) => norm(x)).filter(Boolean).slice(0, 20);
  return list.length ? list : DEFAULT_APPLY_RANKS;
}
async function loadApplyCfg() {
  const c = await site().get("apply-config", { type: "json" }).catch(() => null);
  return { open: !!(c && c.open), cycle: Number((c && c.cycle) || 0) };
}
async function listApplications() {
  const st = applyStore();
  const { blobs } = await st.list({ prefix: "a-" });
  const out = [];
  for (const b of blobs || []) {
    const r = await st.get(b.key, { type: "json" }).catch(() => null);
    if (r) out.push(r);
  }
  out.sort((x, y) => (x.at < y.at ? 1 : -1));
  return out;
}
const lc = (x) => norm(x).toLowerCase();

async function handleApplySubmit(req) {
  const cfg = await loadApplyCfg();
  if (!cfg.open) return json({ error: "closed" }, 403);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const icName = norm(body.icName).slice(0, 40);
  const discord = norm(body.discord).slice(0, 40);
  const age = Number(body.age);
  const experience = norm(body.experience).slice(0, 400);
  const why = norm(body.why).slice(0, 600);
  if (icName.length < 3) return json({ error: "bad_name" }, 400);
  if (discord.length < 2) return json({ error: "bad_discord" }, 400);
  if (!Number.isFinite(age) || age < 10 || age > 90) return json({ error: "bad_age" }, 400);
  const rec = await loadContentRecord(req);
  if (rec && getMembers(rec.content).some((m) => lc(m.name) === lc(icName))) return json({ error: "already_member" }, 409);
  const all = await listApplications();
  const same = (a) => lc(a.icName) === lc(icName) || lc(a.discord) === lc(discord);
  if (all.some((a) => same(a) && a.status === "pending")) return json({ error: "already_pending" }, 409);
  if (all.some((a) => same(a) && a.status === "rejected" && a.cycle === cfg.cycle)) return json({ error: "rejected_this_round" }, 409);
  if (all.length >= 500) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "apply", 5, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  const at = new Date();
  const id = `a-${String(at.getTime()).padStart(13, "0")}-${crypto.randomBytes(4).toString("hex")}`;
  await applyStore().setJSON(id, { id, at: at.toISOString(), status: "pending", cycle: cfg.cycle, icName, discord, age, experience, why });
  return json({ ok: true });
}

async function handleApplyStatus() {
  return json({ open: (await loadApplyCfg()).open });
}

async function handleApplyToggle(req) {
  if (!(await academyOk(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const cfg = await loadApplyCfg();
  const open = !!body.open;
  if (open && !cfg.open) cfg.cycle += 1;
  cfg.open = open;
  await site().setJSON("apply-config", { open: cfg.open, cycle: cfg.cycle, by: (await actorOf(req)).name, at: new Date().toISOString() });
  return json({ open: cfg.open });
}

async function handleApplyList(req) {
  if (!(await academyOk(req))) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  const all = await listApplications();
  const pending = await migrateDecidedToLog(all, applyStore(), "apply");
  return json({ open: (await loadApplyCfg()).open, ranks: applyRanksOf(rec && rec.content), applications: pending });
}

async function handleApplyAccept(req, id) {
  if (!(await academyOk(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = applyStore();
  const app = await st.get(id, { type: "json" }).catch(() => null);
  if (!app) return json({ error: "not_found" }, 404);
  if (app.status !== "pending") return json({ error: "already_decided", status: app.status }, 409);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const rank = applyRanksOf(content).find((r) => r === norm(body.rank));
  if (!rank) return json({ error: "bad_rank" }, 400);
  if (getMembers(content).some((m) => lc(m.name) === lc(app.icName))) return json({ error: "already_member" }, 409);
  let table = null;
  for (const b of blocksOf(content)) {
    if (!isRosterT(b)) continue;
    const ki = colIdx(b, "الرتبة", 2);
    if ((b.rows || []).some((r) => norm(r && r[ki]) === rank)) { table = b; break; }
  }
  if (!table) return json({ error: "no_table" }, 409);
  const ni = colIdx(table, "الاسم", 1), bi = colIdx(table, "الشارة", 0);
  // يلتزم بالجدول: أول خانة فاضية في الرتبة (أو الخانة اللي كتب رقمها المسؤول)
  const slot = pickSlot(content, table, rank, body.badge);
  if (slot.error) return json({ error: slot.error }, 409);
  const idx = slot.idx;
  const memberId = String(table.prog[idx].id);
  table.rows[idx][ni] = app.icName;
  if (slot.badge) table.rows[idx][bi] = slot.badge;
  const dci = colIdx(table, "آخر ترقية", -1);
  if (dci >= 0) table.rows[idx][dci] = todayStr();
  const version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
  app.status = "accepted";
  app.rank = rank;
  app.memberId = memberId;
  app.badge = slot.badge;
  app.decidedAt = new Date().toISOString();
  app.decidedBy = (await actorOf(req)).name;
  // ننقله إلى اللوج ونحذفه من مخزن طلبات إنشاء الحساب فور البتّ فيه (راجع تعليق اللوج أعلاه)
  await pushLog({ kind: "apply", ...app });
  await st.delete(id);
  return json({ application: app });
}

async function handleApplyReject(req, id) {
  if (!(await academyOk(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const reason = norm(body.reason).slice(0, 400);
  if (!reason) return json({ error: "no_reason" }, 400);
  const st = applyStore();
  const app = await st.get(id, { type: "json" }).catch(() => null);
  if (!app) return json({ error: "not_found" }, 404);
  if (app.status !== "pending") return json({ error: "already_decided", status: app.status }, 409);
  app.status = "rejected";
  app.reason = reason;
  app.decidedAt = new Date().toISOString();
  app.decidedBy = (await actorOf(req)).name;
  await pushLog({ kind: "apply", ...app });
  await st.delete(id);
  return json({ application: app });
}

async function handleApplyDelete(req, id) {
  if (!(await can(req, "cancel"))) return json({ error: "unauthorized" }, 401);
  const st = applyStore();
  const app = await st.get(id, { type: "json" }).catch(() => null);
  if (!app) return json({ error: "not_found" }, 404);
  if (app.status === "pending") return json({ error: "pending" }, 409);
  await st.delete(id);
  return json({ ok: true });
}

function routeApply(req, path) {
  const parts = path.split("/");
  const m = req.method;
  if (parts.length === 1 && m === "POST") return handleApplySubmit(req);
  if (parts[1] === "status" && m === "GET") return handleApplyStatus();
  if (parts[1] === "toggle" && m === "POST") return handleApplyToggle(req);
  if (parts[1] === "list" && m === "GET") return handleApplyList(req);
  const id = parts[1] || "";
  if (!APPLY_ID.test(id)) return null;
  if (parts[2] === "accept" && m === "POST") return handleApplyAccept(req, id);
  if (parts[2] === "reject" && m === "POST") return handleApplyReject(req, id);
  if (parts.length === 2 && m === "DELETE") return handleApplyDelete(req, id);
  return null;
}

// ===================== الترقيات =====================
const todayStr = () => new Date().toISOString().slice(0, 10);
// قائمة الرتب بترتيب ظهورها في الجداول (الأعلى أولاً)
function rankList(content) {
  const out = [];
  for (const t of rosterTables(content)) {
    const ki = colIdx(t, "الرتبة", 2);
    for (const r of t.rows || []) { const k = norm(r && r[ki]); if (k && !out.includes(k)) out.push(k); }
  }
  return out;
}
// رتب طلب إنشاء الحساب: Captain وما دونه فقط (بدون LSPD Command / High Command)
function signupRankList(content) {
  const list = rankList(content);
  const i = list.indexOf("Captain");
  return i >= 0 ? list.slice(i) : list;
}
function tableForRank(content, rank) {
  return rosterTables(content).find((t) => { const ki = colIdx(t, "الرتبة", 2); return (t.rows || []).some((r) => norm(r && r[ki]) === rank); }) || null;
}
function nextBadge(content, dst, rank) {
  const bi = colIdx(dst, "الشارة", 0), ki = colIdx(dst, "الرتبة", 2);
  const m = (dst.rows || []).filter((r) => norm(r && r[ki]) === rank).map((r) => /^(.*?)(\d+)$/.exec(norm(r && r[bi]))).find(Boolean);
  if (!m) return "";
  const prefix = m[1];
  let max = 0;
  for (const t of rosterTables(content)) {
    const i = colIdx(t, "الشارة", 0);
    for (const r of t.rows || []) {
      const x = /^(.*?)(\d+)$/.exec(norm(r && r[i]));
      if (x && x[1] === prefix) max = Math.max(max, Number(x[2]));
    }
  }
  return prefix + (max + 1);
}
// اختيار خانة شاغرة من جدول الرتبة نفسه — لا يُولَّد رقم شارة خارج الجدول.
// wanted: رقم شارة كتبه المسؤول (اختياري). بدونه: أول خانة فاضية بالترتيب.
// يرجع { idx, badge } أو { error: "rank_full" | "badge_not_free" | "badge_taken" }
function pickSlot(content, table, rank, wanted) {
  const ni = colIdx(table, "الاسم", 1), ki = colIdx(table, "الرتبة", 2), bi = colIdx(table, "الشارة", 0);
  const prog = Array.isArray(table.prog) ? table.prog : [];
  const free = [];
  (table.rows || []).forEach((r, i) => { if (r && !norm(r[ni]) && norm(r[ki]) === rank && prog[i] && prog[i].id) free.push(i); });
  if (!free.length) return { error: "rank_full" };
  const want = norm(wanted).slice(0, 12);
  const w = want.toLowerCase();
  if (!w) return { idx: free[0], badge: norm(table.rows[free[0]][bi]) };
  const hit = free.find((i) => lc(table.rows[i][bi]) === w);
  if (hit !== undefined) return { idx: hit, badge: norm(table.rows[hit][bi]) };
  // خانات بدون رقم في الجدول (مثل Lieutenant): يُسمح برقم يدوي إن لم يكن مستخدماً
  const blank = free.find((i) => !norm(table.rows[i][bi]));
  if (blank === undefined) return { error: "badge_not_free" };
  for (const t of rosterTables(content)) {
    const i = colIdx(t, "الشارة", 0);
    if ((t.rows || []).some((r) => lc(r && r[i]) === w)) return { error: "badge_taken" };
  }
  return { idx: blank, badge: want };
}
async function loadPromotions() {
  const rec = await site().get("promotions", { type: "json" }).catch(() => null);
  return rec && Array.isArray(rec.list) ? rec.list : [];
}


// ===================== إعادة الهيكلة للقطاع (تدريب وتقييم عسكري بالاختبار الشفهي) =====================
const EXAM_BANK = [{"id": 1, "text": "كم نقطة مطلوبة للترقية إلى Staff Sergeant؟", "options": ["3,500", "4,500", "6,000", "2,000"], "correct": 1}, {"id": 2, "text": "كم نقطة مطلوبة للترقية إلى Lieutenant؟", "options": ["4,500", "9,000", "6,000", "3,500"], "correct": 2}, {"id": 3, "text": "كم الفرق في النقاط المطلوبة بين Officer III و Senior Officer؟", "options": ["300", "400", "500", "700"], "correct": 1}, {"id": 4, "text": "أي رتبة تتطلب «موافقة رئاسة الشرطة والاجتماع معه + All Wings»؟", "options": ["First Sergeant", "Staff Sergeant", "Sergeant", "Senior Lead Officer"], "correct": 2}, {"id": 5, "text": "أي رتبة تتطلب «All wings - Watch Commander - FTO or I.A or W.T»؟", "options": ["First Sergeant", "Sergeant", "Senior Officer", "Staff Sergeant"], "correct": 0}, {"id": 6, "text": "كم مركبة يحق لرتبة Senior Lead Officer استخراجها؟", "options": ["4", "8", "9", "7"], "correct": 3}, {"id": 7, "text": "كم مركبة يحق لرتبة First Sergeant استخراجها؟", "options": ["7", "9", "8", "10"], "correct": 2}, {"id": 8, "text": "كم مركبة يحق لرتبة Solo Cadet استخراجها؟", "options": ["0", "1", "2", "3"], "correct": 1}, {"id": 9, "text": "كم ونق (Wing) مطلوب لرتبة Officer III؟", "options": ["1", "2", "كل الونقات", "3"], "correct": 3}, {"id": 10, "text": "ما الصلاحية الوحيدة المذكورة في سلم الصلاحيات لرتبة Senior Officer؟", "options": ["استلام مسؤولية الفترة إذا كان أعلى رتبة (إجباري)", "إقامة صف دوام للوحدات", "استخراج سلاح ثقيل", "مصادرة المركبات بالأيام"], "correct": 0}, {"id": 11, "text": "ضابط ارتكب مخالفة عادية وهذا الستريك رقم 3. ما العقوبة؟", "options": ["خصم 15 نقطة", "خصم 20 نقطة", "إيقاف عن العمل أسبوع", "فصل"], "correct": 1}, {"id": 12, "text": "كاديت ارتكب مخالفة عادية وهذا الستريك رقم 2. ما العقوبة؟", "options": ["خصم 15 نقطة", "خصم 10 نقاط", "فصل", "إيقاف عن العمل أسبوع"], "correct": 3}, {"id": 13, "text": "ضابط ارتكب مخالفة متوسطة وهذا الستريك رقم 2. ما العقوبة؟", "options": ["خصم 35 نقطة", "خصم 45 نقطة", "إيقاف عن العمل أسبوع", "حرمان من الترقية أسبوعين"], "correct": 1}, {"id": 14, "text": "ضابط ارتكب مخالفة متوسطة وهذا الستريك رقم 3. ما العقوبة؟", "options": ["إيقاف عن العمل أسبوع + سحب وثقة", "تنزيل رتبة", "فصل", "خصم 45 نقطة"], "correct": 0}, {"id": 15, "text": "ضابط ارتكب مخالفة متوسطة وهذا الستريك رقم 5. ما العقوبة؟", "options": ["إيقاف عن العمل أسبوعين", "فصل", "تنزيل رتبة", "حرمان من الترقيات أسبوعين"], "correct": 2}, {"id": 16, "text": "ضابط ارتكب مخالفة عالية وهذا الستريك رقم 2. ما العقوبة؟", "options": ["خصم 50 نقطة + سحب وثقة", "تنزيل رتبة + سحب وثقتين", "تنزيل رتبتين", "فصل"], "correct": 1}, {"id": 17, "text": "ضابط ارتكب مخالفة عالية وهذا الستريك رقم 4. ما العقوبة؟", "options": ["تنزيل رتبة", "حرمان من الترقية شهر كامل", "فصل", "تنزيل رتبتين"], "correct": 3}, {"id": 18, "text": "كاديت ارتكب مخالفة عالية وهذا الستريك رقم 1. ما العقوبة؟", "options": ["خصم 50 نقطة + سحب وثقة", "فصل", "إيقاف عن العمل أسبوع", "تنزيل رتبة"], "correct": 1}, {"id": 19, "text": "كم أقصى عدد للمجرمين المسموح في سرقة المتجر؟", "options": ["2", "5", "3", "4"], "correct": 2}, {"id": 20, "text": "كم عدد العساكر المعتمد في سرقة مجوهرات فانجليكو؟", "options": ["11", "13", "14", "10"], "correct": 1}, {"id": 21, "text": "أي سرقتين لهما نفس عدد العساكر المعتمد (7)؟", "options": ["الفلل الفاخرة ومحل الرهن", "المنازل والمتجر", "الصراف والرقمية", "فليكا وفانجليكو"], "correct": 0}, {"id": 22, "text": "كم عدد العساكر المعتمد في سرقة بوبكات؟", "options": ["13", "15", "12", "14"], "correct": 3}, {"id": 23, "text": "في «الحالة المفتوحة» عدد المجرمين 12. كم عدد العساكر؟", "options": ["14", "15", "13", "12"], "correct": 1}, {"id": 24, "text": "كم الفرق في عدد العساكر المعتمد بين السرقة الرقمية وسرقة المنازل؟", "options": ["2", "4", "3", "5"], "correct": 2}, {"id": 25, "text": "ما سجن وغرامة «سرقة بنك» في دفتر المخالفات؟", "options": ["سجن 55 وغرامة $1700", "سجن 65 وغرامة $2150", "سجن 60 وغرامة $1800", "سجن 15 وغرامة $450"], "correct": 2}, {"id": 26, "text": "ما سجن وغرامة «اختطاف رجل الدولة (العسكري)»؟", "options": ["سجن 25 وغرامة $1800", "سجن 15 وغرامة $200", "سجن 10 وغرامة $200", "سجن 20 وغرامة $500"], "correct": 0}, {"id": 27, "text": "ما سجن وغرامة «الرشوة» (وليس محاولة الرشوة)؟", "options": ["سجن 8 وغرامة $150", "سجن 20 وغرامة $250", "سجن 10 وغرامة $500", "سجن 15 وغرامة $100"], "correct": 1}, {"id": 28, "text": "ما سجن وغرامة «سرقة مجوهرات»؟", "options": ["سجن 60 وغرامة $1800", "سجن 55 وغرامة $1700", "سجن 65 وغرامة $2150", "سجن 20 وغرامة $750"], "correct": 2}, {"id": 29, "text": "ما عقوبة «شهادة الزور»؟", "options": ["سجن 15 وغرامة $500", "غرامة $500 بدون سجن", "سجن 10 وغرامة $200", "غرامة $50"], "correct": 1}, {"id": 30, "text": "أي مخالفة سجنها 35 وغرامتها $1850؟", "options": ["تجارة الممنوعات", "حيازة سلاح غير مرخص", "سلاح غير قانوني - سلاح ثقيل", "اختطاف رجل الدولة"], "correct": 2}, {"id": 31, "text": "كم غرامة «التفحيط»؟", "options": ["$500", "$700", "$1000", "$2000"], "correct": 1}, {"id": 32, "text": "ما سجن وغرامة «الهروب من السجن»؟", "options": ["سجن 25 وغرامة $3000", "سجن 25 وغرامة $1800", "سجن 35 وغرامة $3000", "سجن 15 وغرامة $200"], "correct": 0}, {"id": 33, "text": "أي مما يلي ليس منطقة آمنة؟", "options": ["الحديقة العامة", "مقر FBI", "ورشة شمال", "بنك فليكا"], "correct": 3}, {"id": 34, "text": "كم عدد المناطق الآمنة المسجلة في الموقع؟", "options": ["18", "21", "20", "25"], "correct": 1}, {"id": 35, "text": "كم نقطة يحصل عليها «شرطي الأسبوع»؟", "options": ["15", "20", "50", "10"], "correct": 2}, {"id": 36, "text": "كم نقطة تعطى عن «سرقة البنك المركزي»؟", "options": ["12", "20", "10", "15"], "correct": 1}, {"id": 37, "text": "ما معنى Code 0؟", "options": ["بدون ضوء وصوت", "عموم الوحدات تتوجه للحالة وتبتعد", "سفتي بدون صوت", "المنطقة آمنة وخالية"], "correct": 1}, {"id": 38, "text": "ما معنى Code 2؟", "options": ["سفتي بدون صوت", "سفتي مع صوت", "بدون ضوء وصوت", "جاري التحقق من المكان"], "correct": 0}, {"id": 39, "text": "ما معنى Code 6؟", "options": ["مسح البصمات وتصوير مسرح الجريمة", "المنطقة آمنة وخالية", "جاري التحقق من المكان أو الحالة وتفتيش المنطقة", "تسجيل دخول"], "correct": 2}, {"id": 40, "text": "ما معنى الكود 10-30؟", "options": ["استيقاف مروري", "مطاردة على الأقدام", "احتاج دعم", "استيقاف جنائي"], "correct": 3}, {"id": 41, "text": "ما معنى الكود 10-9؟", "options": ["سرقة Laundromat", "سرقة ATM", "سرقة منزل", "سرقة بقالة"], "correct": 0}, {"id": 42, "text": "ما معنى الكود 10-14؟", "options": ["سرقة Digital-Den", "سرقة Cash-Exchange", "سرقة محل ملابس", "سرقة Jewelry Store"], "correct": 3}, {"id": 43, "text": "ما معنى الكود 0-6؟", "options": ["إلغاء البلاغ", "خبر البلاغ", "الإشارة واضحة", "التأكد من إشارة الراديو"], "correct": 1}, {"id": 44, "text": "تحولت مطاردة مركبية (10-1) إلى مطاردة على الأقدام. ماذا تعلن على الراديو؟", "options": ["«لست 10-1 تحول إلى 10-19»", "«10-23»", "«10-3»", "«Code 4»"], "correct": 0}, {"id": 45, "text": "عسكري برتبة Officer II استخرج مركبة Police Tau (ليست ضمن مركباته). ما التصنيف؟", "options": ["مسموح لأنه ضابط", "مخالفة (6-14): المباشرة بمركبة خارج صلاحيته", "مسموح إذا استأذن زميلاً", "مسموح في الدوام الليلي"], "correct": 1}, {"id": 46, "text": "ضابط ارتكب أول ستريك له في المخالفات العالية (مثل الكذب على المسؤول). ما العقوبة؟", "options": ["خصم 10 نقاط", "خصم 50 نقطة + سحب وثقة", "فصل مباشر", "إيقاف عن العمل أسبوع"], "correct": 1}, {"id": 47, "text": "عسكري ضرب مواطناً داخل النزنات. ما العقوبة؟", "options": ["تنزيل رتبة", "فصل + بلاك ليست", "إيقاف أسبوعين", "خصم 50 نقطة"], "correct": 1}, {"id": 48, "text": "«مناقشة Sergeant (I) / Supervisor (فما فوق)» (4-07) تصنف ضمن:", "options": ["مخالفات عادية", "مخالفات عالية", "مخالفات متوسطة", "لا تعتبر مخالفة"], "correct": 2}, {"id": 49, "text": "«المباشرة أثناء الإيقاف عن العمل» (6-15) تصنف ضمن:", "options": ["مخالفات عادية", "مخالفات متوسطة", "مخالفات عالية", "لا تعتبر مخالفة"], "correct": 2}, {"id": 50, "text": "حسب سلم الصلاحيات، ما أدنى رتبة تملك صلاحية «استخراج سلاح ثقيل»؟", "options": ["Sergeant", "First Sergeant", "Staff Sergeant", "Lieutenant"], "correct": 3}];
const GRADE_TABLE = [
  {"min":97,"max":100,"rank":"Lieutenant"},
  {"min":93,"max":96,"rank":"Staff Sergeant"},
  {"min":90,"max":92,"rank":"First Sergeant"},
  {"min":85,"max":89,"rank":"Sergeant"},
  {"min":80,"max":84,"rank":"Senior Lead Officer"},
  {"min":75,"max":79,"rank":"Senior Officer"},
  {"min":70,"max":74,"rank":"Officer III"},
  {"min":65,"max":69,"rank":"Officer II"},
  {"min":60,"max":64,"rank":"Officer I"},
  {"min":55,"max":59,"rank":"Solo Cadet"},
  {"min":50,"max":54,"rank":"Cadet"}
]
;
const trainingStore = () => getStore({ name: "lspd-training", consistency: "strong" });
const TR_ID = /^tr-\d{13}-[a-f0-9]{8}$/;

function suggestedRankOf(score) {
  for (const g of GRADE_TABLE) if (score >= g.min && score <= g.max) return g.rank;
  return "";
}
async function isTrainer(req) {
  // صاحب الموقع (تسجيل الدخول بكلمة سر المالك) يدخل أي شي دايماً، حتى لو ما عيّن نفسه مدرّباً على حساب معيّن —
  // هذا نفس الشرط اللي تستخدمه الواجهة لإظهار صفحة «تقييم متدرب» (S.admin || S.trainer)، وبدون هذا الشرط هنا
  // كان صاحب الموقع يشوف الصفحة بس يفشل تحميل الأسئلة (401) لأنه ماله حساب مدرّب فعلي بالجدول.
  if (await can(req, "site")) return true;
  const a = await accountOf(req);
  return !!(a && a.trainer && !a.disabled);
}

// فتح/إغلاق الغرفة للعساكر: يتحكم فيه مسؤول الأكاديمية فقط
async function handleTrainingToggle(req) {
  if (!(await can(req, "academy"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const rec = (await site().get("training-settings", { type: "json" }).catch(() => null)) || {};
  rec.open = !!body.open;
  await site().setJSON("training-settings", rec);
  return json({ ok: true, open: rec.open });
}
async function handleTrainingStatus(req) {
  const rec = (await site().get("training-settings", { type: "json" }).catch(() => null)) || {};
  const acc = await accountOf(req);
  return json({ open: !!rec.open, isTrainer: !!(acc && acc.trainer), isAcademy: await can(req, "academy"), isSupervisor: await can(req, "promote") });
}

// قائمة مختصرة بالحسابات لمسؤول الأكاديمية فقط، ليختار منها المدرّبين (بدون كشف كل تفاصيل الحسابات)
async function handleTrainerCandidates(req) {
  if (!(await can(req, "academy"))) return json({ error: "unauthorized" }, 401);
  const accs = await loadAccounts();
  return json({ accounts: accs.list.filter((a) => !a.disabled).map((a) => ({ id: a.id, username: a.username, display: a.display, rank: a.rank || "", trainer: !!a.trainer })) });
}

// تعيين/إلغاء مدرّب: مسؤول الأكاديمية يختار من ضمن الحسابات الموجودة
async function handleSetTrainer(req, id) {
  if (!(await can(req, "academy"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const accs = await loadAccounts();
  const a = accs.list.find((x) => x.id === id);
  if (!a) return json({ error: "not_found" }, 404);
  a.trainer = !!body.trainer;
  await site().setJSON("affairs-accounts", accs);
  return json({ ok: true });
}

// الأسئلة للمدرّب فقط (بدون الإجابة الصحيحة)
async function handleExamQuestions(req) {
  if (!(await isTrainer(req))) return json({ error: "unauthorized" }, 401);
  const qs = EXAM_BANK.map((q) => ({ id: q.id, text: q.text, options: q.options }));
  return json({ questions: qs });
}

// المدرّب يسمع المتدرب ويعبّي إجاباته سؤالاً سؤالاً، ويرسل كل شي آخر شي
async function handleTrainingSubmit(req) {
  if (!(await isTrainer(req))) return json({ error: "unauthorized" }, 401);
  const rec0 = (await site().get("training-settings", { type: "json" }).catch(() => null)) || {};
  if (!rec0.open) return json({ error: "closed" }, 403);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const m = getMembers(rec.content).find((x) => x.id === norm(body.traineeId));
  if (!m) return json({ error: "bad_member" }, 400);
  const answers = Array.isArray(body.answers) ? body.answers : [];
  if (answers.length !== EXAM_BANK.length) return json({ error: "incomplete" }, 400);
  let score = 0;
  const graded = EXAM_BANK.map((q, i) => {
    const chosen = Number(answers[i]);
    const ok = chosen === q.correct;
    if (ok) score += 2;
    return { id: q.id, chosen, correct: q.correct };
  });
  const suggestedRank = suggestedRankOf(score);
  const actor = await actorOf(req);
  const id = newId("tr");
  const item = {
    id, at: new Date().toISOString(), status: "pending",
    trainerName: actor.name, traineeId: m.id, traineeName: m.name, traineeRank: m.rank,
    score, suggestedRank, answers: graded, note: norm(body.note).slice(0, 500),
  };
  await trainingStore().setJSON(id, item);
  return json({ ok: true, report: item });
}

async function listBy2(store, prefix) {
  const { blobs } = await store.list({ prefix });
  const out = (await Promise.all((blobs || []).map((b) => store.get(b.key, { type: "json" }).catch(() => null)))).filter(Boolean);
  out.sort((x, y) => (x.at < y.at ? 1 : -1));
  return out;
}
async function handleTrainingList(req) {
  const acc = await accountOf(req);
  const sup = await can(req, "promote");
  if (!sup && !(acc && acc.trainer)) return json({ error: "unauthorized" }, 401);
  const all = await listBy2(trainingStore(), "tr-");
  const mine = sup ? all : all.filter((r) => r.trainerName === acc.display);
  return json({ reports: mine.slice(0, 200) });
}

// المشرف (صلاحية الترقية) يوافق: يطبّق الرتبة المقترحة فعلياً (ترقية أو تنزيل) بنفس نظام الترقيات
async function handleTrainingAccept(req, id) {
  if (!(await can(req, "promote"))) return json({ error: "unauthorized" }, 401);
  const st = trainingStore();
  const rep = await st.get(id, { type: "json" }).catch(() => null);
  if (!rep) return json({ error: "not_found" }, 404);
  if (rep.status !== "pending") return json({ error: "already_decided" }, 409);
  if (!rep.suggestedRank) return json({ error: "no_rank_for_score" }, 409);
  const r = await handlePromote(req, { memberId: rep.traineeId, toRank: rep.suggestedRank, note: "تقرير تدريب (إعادة الهيكلة) — الدرجة " + rep.score + "/100" });
  const rj = await r.json().catch(() => null);
  if (!rj || !rj.promotion) return json({ error: (rj && rj.error) || "promote_failed" }, r.status || 409);
  rep.status = "accepted"; rep.decidedAt = new Date().toISOString(); rep.decidedBy = (await actorOf(req)).name;
  await st.setJSON(id, rep);
  return json({ ok: true, report: rep, promotion: rj.promotion });
}
async function handleTrainingReject(req, id) {
  if (!(await can(req, "promote"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const reason = norm(body.reason).slice(0, 400);
  if (!reason) return json({ error: "no_reason" }, 400);
  const st = trainingStore();
  const rep = await st.get(id, { type: "json" }).catch(() => null);
  if (!rep) return json({ error: "not_found" }, 404);
  if (rep.status !== "pending") return json({ error: "already_decided" }, 409);
  rep.status = "rejected"; rep.reason = reason; rep.decidedAt = new Date().toISOString(); rep.decidedBy = (await actorOf(req)).name;
  await st.setJSON(id, rep);
  return json({ ok: true, report: rep });
}

function routeTraining(req, path) {
  const m = req.method;
  if (path === "training/status" && m === "GET") return handleTrainingStatus(req);
  if (path === "training/toggle" && m === "PUT") return handleTrainingToggle(req);
  if (path === "training/questions" && m === "GET") return handleExamQuestions(req);
  if (path === "training/trainers" && m === "GET") return handleTrainerCandidates(req);
  if (path === "training" && m === "POST") return handleTrainingSubmit(req);
  if (path === "training" && m === "GET") return handleTrainingList(req);
  let x = /^affairs-accounts\/([a-zA-Z0-9]{6,})\/trainer$/.exec(path);
  if (x && m === "PUT") return handleSetTrainer(req, x[1]);
  x = /^training\/(tr-\d{13}-[a-f0-9]{8})\/(accept|reject)$/.exec(path);
  if (x && m === "POST") return x[2] === "accept" ? handleTrainingAccept(req, x[1]) : handleTrainingReject(req, x[1]);
  return null;
}

// ===================== طلبات داخلية إلى فرقة أو إلى حساب فرد (رسالة/مهمة) =====================
// كل حساب يقدر يُعطى صلاحية "يرسل طلب لفرقة X" (reqTeams) و/أو "يرسل طلب لأي حساب فرد" (reqAccounts).
// قائمة الفرق تُقرأ حيّة من الفرق الموجودة فعلياً، فأي فرقة جديدة تصير متاحة كخيار تلقائياً بدون أي إعداد إضافي.
const requestsStore = () => getStore({ name: "lspd-requests", consistency: "strong" });
function canSendTo(acc, perms, targetType, targetId) {
  if (perms && perms.has("site")) return true;
  if (!acc) return false;
  if (targetType === "team") return Array.isArray(acc.reqTeams) && acc.reqTeams.includes(targetId);
  if (targetType === "account") return !!acc.reqAccounts && targetId !== acc.id;
  return false;
}
async function handleRequestTargets(req) {
  const perms = await permsOf(req);
  if (!perms) return json({ error: "unauthorized" }, 401);
  const acc = await accountOf(req);
  const isAdmin = perms.has("site");
  const allTeams = await loadWings();
  const teams = isAdmin ? allTeams : allTeams.filter((t) => acc && Array.isArray(acc.reqTeams) && acc.reqTeams.includes(t.id));
  let accounts = [];
  if (isAdmin || (acc && acc.reqAccounts)) {
    const list = (await loadAccounts()).list.filter((x) => !x.disabled && x.id !== (acc && acc.id));
    accounts = list.map((x) => ({ id: x.id, display: x.display, rank: x.rank || "" }));
  }
  return json({ teams: teams.map((t) => ({ id: t.id, name: t.name })), accounts, canSend: isAdmin || !!(acc && ((acc.reqTeams || []).length || acc.reqAccounts)) });
}
async function handleRequestSubmit(req) {
  const perms = await permsOf(req);
  if (!perms) return json({ error: "unauthorized" }, 401);
  const acc = await accountOf(req);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const targetType = body.targetType === "account" ? "account" : body.targetType === "team" ? "team" : "";
  const targetId = String(body.targetId || "");
  if (!targetType || !targetId) return json({ error: "bad_target" }, 400);
  if (!canSendTo(acc, perms, targetType, targetId)) return json({ error: "unauthorized" }, 401);
  const title = norm(body.title).slice(0, 120);
  const text = norm(body.text).slice(0, 3000);
  if (title.length < 3) return json({ error: "bad_title" }, 400);
  if (text.length < 5) return json({ error: "bad_text" }, 400);
  let targetLabel = "";
  if (targetType === "team") {
    const t = (await loadWings()).find((x) => x.id === targetId);
    if (!t) return json({ error: "bad_target" }, 400);
    targetLabel = t.name;
  } else {
    const t = (await loadAccounts()).list.find((x) => x.id === targetId && !x.disabled);
    if (!t) return json({ error: "bad_target" }, 400);
    targetLabel = t.display + (t.rank ? " · " + t.rank : "");
  }
  const actor = await actorOf(req);
  const id = newId("rq");
  const item = { id, at: new Date().toISOString(), fromName: actor.name, fromAccountId: acc ? acc.id : "", targetType, targetId, targetLabel, title, text, readBy: [] };
  await requestsStore().setJSON(id, item);
  return json({ ok: true, request: item });
}
async function handleRequestsList(req) {
  const perms = await permsOf(req);
  if (!perms) return json({ error: "unauthorized" }, 401);
  const acc = await accountOf(req);
  const isAdmin = perms.has("site");
  const roles = wingRoles(acc, perms);
  const myId = acc ? acc.id : "";
  const all = await listBy2(requestsStore(), "rq-");
  const mine = all.filter((r) => r.fromAccountId === myId || isAdmin || (r.targetType === "team" && roleIn(roles, r.targetId)) || (r.targetType === "account" && r.targetId === myId));
  const out = mine.slice(0, 200).map((r) => ({ ...r, dir: r.fromAccountId === myId ? "out" : "in", read: isAdmin || r.fromAccountId === myId || r.readBy.includes(myId) }));
  return json({ requests: out });
}
async function handleRequestRead(req, id) {
  const perms = await permsOf(req);
  if (!perms) return json({ error: "unauthorized" }, 401);
  const acc = await accountOf(req);
  const roles = wingRoles(acc, perms);
  const myId = acc ? acc.id : "";
  const st = requestsStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  const applies = (r.targetType === "team" && roleIn(roles, r.targetId)) || (r.targetType === "account" && r.targetId === myId) || perms.has("site");
  if (!applies) return json({ error: "unauthorized" }, 401);
  if (myId && !r.readBy.includes(myId)) { r.readBy.push(myId); await st.setJSON(id, r); }
  return json({ ok: true });
}
function routeRequests(req, path) {
  const m = req.method;
  if (path === "requests/targets" && m === "GET") return handleRequestTargets(req);
  if (path === "requests" && m === "POST") return handleRequestSubmit(req);
  if (path === "requests" && m === "GET") return handleRequestsList(req);
  const x = /^requests\/(rq-\d{13}-[a-f0-9]{8})\/read$/.exec(path);
  if (x && m === "POST") return handleRequestRead(req, x[1]);
  return null;
}

async function handlePromote(req, preBody) {
  if (!(await can(req, "promote"))) return json({ error: "unauthorized" }, 401);
  let body = preBody || {};
  if (!preBody) { try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); } }
  const memberId = String(body.memberId || "");
  const toRank = norm(body.toRank);
  const note = norm(body.note).slice(0, 300);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const tables = rosterTables(content);
  let src = null;
  for (const t of tables) (t.prog || []).forEach((p, i) => { if (p && String(p.id) === memberId) src = { t, i }; });
  if (!src) return json({ error: "bad_member" }, 400);
  const sni = colIdx(src.t, "الاسم", 1), ski = colIdx(src.t, "الرتبة", 2), sbi = colIdx(src.t, "الشارة", 0);
  const name = norm(src.t.rows[src.i][sni]);
  if (!name) return json({ error: "bad_member" }, 400);
  const fromRank = norm(src.t.rows[src.i][ski]);
  const ranks = rankList(content);
  const toIdx = ranks.indexOf(toRank);
  const dst = tableForRank(content, toRank);
  if (toIdx < 0 || !dst) return json({ error: "bad_rank" }, 400);
  if (toRank === fromRank) return json({ error: "same_rank" }, 409);
  const ledger = await loadLedger();
  if (statusOf(ledOf(ledger, memberId)).dismissed) return json({ error: "already_dismissed" }, 409);

  const dni = colIdx(dst, "الاسم", 1), dki = colIdx(dst, "الرتبة", 2), dbi = colIdx(dst, "الشارة", 0);
  const dci = colIdx(dst, "آخر ترقية", -1);
  const oldRow = src.t.rows[src.i];
  const badgeFrom = norm(oldRow[sbi]);
  const carried = {};
  src.t.columns.forEach((c, k) => { const h = norm(c); if (k !== sni && k !== ski && k !== sbi && h !== "آخر ترقية") carried[h] = String(oldRow[k] == null ? "" : oldRow[k]); });
  const fill = (row) => {
    row[dni] = name;
    dst.columns.forEach((c, k) => { const h = norm(c); if (h in carried) row[k] = carried[h]; });
    if (dci >= 0) row[dci] = todayStr();
  };
  const pOld = src.t.prog[src.i];
  dst.prog = Array.isArray(dst.prog) ? dst.prog : [];
  let badgeTo;
  const di = dst.rows.findIndex((r, i) => !norm(r[dni]) && norm(r[dki]) === toRank && dst.prog[i]);
  if (di >= 0) {
    const pNew = dst.prog[di];
    dst.prog[di] = pOld;
    src.t.prog[src.i] = pNew;
    fill(dst.rows[di]);
    badgeTo = norm(dst.rows[di][dbi]);
  } else {
    let max = 0;
    for (const b of tables) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p.id)); if (n) max = Math.max(max, Number(n[1])); }
    const row = dst.columns.map(() => "");
    badgeTo = nextBadge(content, dst, toRank);
    row[dbi] = badgeTo;
    row[dki] = toRank;
    fill(row);
    dst.rows.push(row);
    dst.prog.push(pOld);
    src.t.prog[src.i] = { id: "m" + (max + 1), v: 0, m: Number(pOld.m) || 100 };
  }
  // إفراغ الخانة القديمة (تبقى الشارة والرتبة كخانة شاغرة)
  oldRow.forEach((_, k) => { if (k !== sbi && k !== ski) oldRow[k] = ""; });

  const version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
  const now = new Date();
  const item = {
    id: `p-${String(now.getTime()).padStart(13, "0")}-${crypto.randomBytes(3).toString("hex")}`,
    at: now.toISOString(), memberId, name, from: fromRank, to: toRank,
    kind: toIdx < ranks.indexOf(fromRank) ? "up" : "down",
    badgeFrom, badgeTo, note, by: (await actorOf(req)).name,
  };
  const list = await loadPromotions();
  list.unshift(item);
  await site().setJSON("promotions", { list: list.slice(0, 1000) });
  // بوت الديسكورد: مزامنة الرول (رتبة قديمة → جديدة حسب جدول discord-config) + النيكنيم — صامت الفشل
  const accsForSync = await loadAccounts();
  const linkedForSync = accsForSync.list.filter((a) => (memberOfAccount(content, a) || {}).id === memberId);
  for (const a of linkedForSync) if (a.discordId) await discordSyncRoleAndNick(a.discordId, fromRank, toRank, name, await primaryUnitNameOf(a));
  // بوت الديسكورد: إعلان الترقية بروم مخصّص (إن ضُبط) — يمنشن اللي رقّى واللي تّرقى — صامت الفشل
  const actorForAnnounce = await actorOf(req);
  const actorAccForAnnounce = await accountOf(req);
  const promotedDiscordId = (linkedForSync.find((a) => a.discordId) || {}).discordId || "";
  await discordAnnouncePromotion({
    actorAcc: actorAccForAnnounce, actorName: actorForAnnounce.name, fromRank, toRank,
    promotedName: name, promotedDiscordId,
  });
  // مزامنة جوجل شيتس: الرتبة والشارة تغيّرت بالترقية — ننعكسها بالجدول الخارجي
  {
    const syncAcc = linkedForSync[0];
    await sheetSyncPush({
      badge: badgeTo, name, rank: toRank,
      section: syncAcc ? await primaryUnitNameOf(syncAcc) : undefined,
      discord: syncAcc ? (syncAcc.discordUsername || "") : undefined,
      discordId: syncAcc ? (syncAcc.discordId || "") : undefined,
    });
  }
  return json({ promotion: item });
}

async function routePromotions(req, path) {
  if (path === "promotions" && req.method === "POST") return await handlePromote(req);
  if (path === "promotions" && req.method === "GET") {
    if (!(await can(req, "promote"))) return json({ error: "unauthorized" }, 401);
    return json({ list: await loadPromotions() });
  }
  return json({ error: "not_found" }, 404);
}

// ===================== تقارير النقاط =====================
const reports = () => getStore({ name: "lspd-reports", consistency: "strong" });
const REPORT_ID = /^r-\d{13}-[a-f0-9]{8}$/;
const MAX_REPORTS_TOTAL = 600;
const norm = (s) => String(s ?? "").trim();
const r2 = (n) => Math.round(n * 100) / 100;
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

async function rateLimit(req, name, max, windowMs) {
  const store = site();
  const key = `rl-${name}-` + clientKey(req).slice(5);
  const now = Date.now();
  const rec = (await store.get(key, { type: "json" }).catch(() => null)) || { t: [] };
  const recent = (rec.t || []).filter((x) => now - x < windowMs);
  if (recent.length >= max) return false;
  recent.push(now);
  await store.setJSON(key, { t: recent }).catch(() => {});
  return true;
}

// المحتوى المحفوظ، أو الافتراضي من الموقع نفسه قبل أول حفظ للأدمن
async function loadContentRecord(req) {
  const rec = await site().get("content", { type: "json" }).catch(() => null);
  if (rec && rec.content) { migrateContent(rec.content); return rec; }
  try {
    const res = await (globalThis.__ASSETS ? globalThis.__ASSETS.fetch(new URL("/default-content.json", req.url)) : fetch(new URL("/default-content.json", req.url)));
    if (res.ok) { const content = await res.json(); migrateContent(content); return { version: 0, content }; }
  } catch {}
  return null;
}

function blocksOf(content) {
  const out = [];
  for (const s of content.sections || []) {
    for (const b of s.blocks || []) out.push(b);
    for (const t of s.tabs || []) for (const b of t.blocks || []) out.push(b);
  }
  return out;
}
const hasCols = (b, ...names) => names.every((n) => (b.columns || []).some((c) => norm(c) === n));
const colIdx = (b, name, fb) => {
  const i = (b.columns || []).findIndex((c) => norm(c) === name);
  return i >= 0 ? i : fb;
};
const isRosterT = (b) => b && b.type === "table" && (b.role === "roster" || hasCols(b, "الاسم", "الرتبة"));
const isCasesT = (b) => b && b.type === "table" && (b.role === "cases" || hasCols(b, "السبب", "النقاط"));

function parsePts(v) {
  const t = norm(v).replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : 0;
}

function getMembers(content) {
  const out = [];
  for (const b of blocksOf(content)) {
    if (!isRosterT(b)) continue;
    const ni = colIdx(b, "الاسم", 1), ki = colIdx(b, "الرتبة", 2), bi = colIdx(b, "الشارة", 0);
    (b.rows || []).forEach((row, i) => {
      const p = b.prog && b.prog[i];
      const name = norm(row && row[ni]);
      if (!p || !p.id || !name) return;
      out.push({ id: String(p.id), name, badge: norm(row[bi]), rank: norm(row[ki]) });
    });
  }
  return out;
}

function getCases(content) {
  const out = [];
  for (const b of blocksOf(content)) {
    if (!isCasesT(b)) continue;
    const ri = colIdx(b, "السبب", 1), pi = colIdx(b, "النقاط", 2);
    (b.rows || []).forEach((row, i) => {
      const p = b.prog && b.prog[i];
      const name = norm(row && row[ri]);
      if (!p || !p.id || !name) return;
      const text = norm(row[pi]);
      out.push({ id: String(p.id), name, points: parsePts(text), text });
    });
  }
  return out;
}

// كل صفوف الأفراد (حتى بدون اسم) للوصول إلى عدّاد النقاط
function rosterEntries(content) {
  const map = new Map();
  for (const b of blocksOf(content)) {
    if (!isRosterT(b)) continue;
    (b.prog || []).forEach((p) => p && p.id && map.set(String(p.id), p));
  }
  return map;
}

const settingsOf = (c) => Object.assign({ mode: "each", official: false }, (c && c.settings) || {});
const strip = (m) => ({ id: m.id, name: m.name, badge: m.badge, rank: m.rank });

async function listReports() {
  const store = reports();
  const { blobs } = await store.list({ prefix: "r-" });
  const keys = blobs.map((b) => b.key).sort().reverse().slice(0, 400);
  const items = await Promise.all(keys.map((k) => store.get(k, { type: "json" }).catch(() => null)));
  return items.filter(Boolean);
}

async function handleSubmitReport(req) {
  const raw = await req.text();
  if (raw.length > 6_000_000) return json({ error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);

  const kase = getCases(rec.content).find((c) => c.id === String(body.caseId));
  if (!kase) return json({ error: "bad_case" }, 400);

  const ledgerNow = await loadLedger();
  const members = getMembers(rec.content).filter((m) => !statusOf(ledgerNow.data[m.id]).dismissed);
  const byId = new Map(members.map((m) => [m.id, m]));
  const official = byId.get(String(body.officialId));
  if (!official) return json({ error: "bad_official" }, 400);

  const ids = [...new Set((Array.isArray(body.participantIds) ? body.participantIds : []).map(String))].slice(0, 40);
  const participants = ids.map((i) => byId.get(i)).filter(Boolean);
  if (!participants.length) return json({ error: "no_participants" }, 400);

  if (!(await rateLimit(req, "report", 8, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);

  const existing = await reports().list({ prefix: "r-" }).catch(() => ({ blobs: [] }));
  if (existing.blobs.length >= MAX_REPORTS_TOTAL) return json({ error: "full" }, 429);

  const id = `r-${String(Date.now()).padStart(13, "0")}-${crypto.randomBytes(4).toString("hex")}`;
  const report = {
    id,
    createdAt: new Date().toISOString(),
    status: "pending",
    caseId: kase.id,
    caseName: kase.name,
    points: kase.points,
    pointsText: kase.text,
    official: strip(official),
    participants: participants.map(strip),
    note: norm(body.note).slice(0, 500),
  };
  if (body.image) {
    const img = await saveProofImage(body.image);
    if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400);
    report.proof = img.id;
  }
  await reports().setJSON(id, report);
  return json({ ok: true, id });
}

async function handleListReports(req) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  return json({ reports: await listReports() });
}

async function handleAccept(req, id) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  const store = reports();
  const rep = await store.get(id, { type: "json" }).catch(() => null);
  if (!rep) return json({ error: "not_found" }, 404);
  if (rep.status !== "pending") return json({ error: "already_decided", status: rep.status }, 409);

  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const st = settingsOf(rec.content);
  const entries = rosterEntries(rec.content);
  const ledger = await loadLedger();

  const names = new Map([[rep.official.id, rep.official], ...rep.participants.map((p) => [p.id, p])]);
  const want = rep.participants.map((p) => p.id);
  if (st.official) want.push(rep.official.id);
  const wanted = [...new Set(want)];
  const okId = (i) => entries.has(i) && !statusOf(ledger.data[i]).dismissed;
  const live = wanted.filter(okId);
  const skipped = wanted.filter((i) => !okId(i)).map((i) => (names.get(i) || {}).name || i);

  const awards = [];
  const decider = (await actorOf(req)).name;
  if (rep.points > 0 && live.length) {
    const delta = st.mode === "split" ? r2(rep.points / live.length) : rep.points;
    const at = new Date().toISOString();
    for (const i of live) {
      const L = ledOf(ledger, i);
      L.pts = r2((Number(L.pts) || 0) + delta);
      L.log.push({ t: at, kind: "report", delta, ref: rep.id });
      trimLog(L);
      awards.push({ id: i, name: (names.get(i) || {}).name || i, delta, total: r2((Number(entries.get(i).v) || 0) + L.pts) });
    }
    await saveLedger(ledger);
    await addHist(live.map((i) => ({ memberId: i, t: at, delta, kind: "report", what: "تقرير نقاط: " + rep.caseName, by: decider, ref: rep.id })));
  }

  rep.status = "accepted";
  rep.decidedBy = decider;
  rep.decidedAt = new Date().toISOString();
  rep.awards = awards;
  rep.skipped = skipped;
  rep.mode = st.mode;
  await store.setJSON(id, rep);
  return json({ report: rep, ledgerVersion: ledger.version, ledger: ledger.data });
}

async function handleReject(req, id) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  const store = reports();
  const rep = await store.get(id, { type: "json" }).catch(() => null);
  if (!rep) return json({ error: "not_found" }, 404);
  if (rep.status !== "pending") return json({ error: "already_decided", status: rep.status }, 409);
  rep.status = "rejected";
  rep.decidedBy = (await actorOf(req)).name;
  rep.decidedAt = new Date().toISOString();
  await store.setJSON(id, rep);
  return json({ report: rep });
}

async function handleDeleteReport(req, id) {
  if (!(await can(req, "cancel"))) return json({ error: "unauthorized" }, 401);
  const store = reports();
  const rep = await store.get(id, { type: "json" }).catch(() => null);
  if (!rep) return json({ error: "not_found" }, 404);
  if (rep.status === "pending") return json({ error: "pending" }, 409);
  await store.delete(id);
  return json({ ok: true });
}

function routeReports(req, path) {
  const m = req.method;
  const parts = path.split("/");
  if (parts.length === 1) {
    if (m === "POST") return handleSubmitReport(req);
    if (m === "GET") return handleListReports(req);
    return null;
  }
  const id = parts[1];
  if (!REPORT_ID.test(id)) return json({ error: "not_found" }, 404);
  if (parts.length === 3 && m === "POST" && parts[2] === "accept") return handleAccept(req, id);
  if (parts.length === 3 && m === "POST" && parts[2] === "reject") return handleReject(req, id);
  if (parts.length === 2 && m === "DELETE") return handleDeleteReport(req, id);
  return null;
}

// ===================== HR + الوحدات الخاصة + وزارة العدل + إحصائيات الشؤون =====================
const hrStore = () => getStore({ name: "lspd-hr", consistency: "strong" });
const justiceStore = () => getStore({ name: "lspd-justice", consistency: "strong" });
const HR_ID = /^h-\d{13}-[a-f0-9]{8}$/;
const JR_ID = /^j-\d{13}-[a-f0-9]{8}$/;
const newId = (p) => `${p}-${String(Date.now()).padStart(13, "0")}-${crypto.randomBytes(4).toString("hex")}`;
const anyPerm = async (req, ...ks) => { const p = await permsOf(req); return !!p && ks.some((k) => p.has(k)); };

// ===================== اللوج: أرشيف طلبات HR وقبول الحسابات المنتهية =====================
// بدل ما تبقى الطلبات المقبولة/المرفوضة في نفس مخزن الطلبات القائمة (فيكبر مع الوقت ويُبطئ تحميل "طلبات HR" و"قبول
// الحسابات" لأن كل تحميل يجلب كل الطلبات القديمة أيضاً)، ننقلها فور البتّ فيها إلى مخزن منفصل خاص باللوج، ونحذفها من
// مخزنها الأصلي — فيبقى مخزن الطلبات القائمة يحتوي فقط على الطلبات المعلّقة (قليلة العدد دائماً)، ويبقى التحميل سريعاً
// بغض النظر عن كم طلب تراكم عبر الزمن. صفحة "اللوج" في لوحة الأدمن تعرض من هذا المخزن المنفصل بدل ذلك.
const logStore = () => getStore({ name: "lspd-log", consistency: "strong" });
async function pushLog(entry) {
  const id = newId("lg");
  try { await logStore().setJSON(id, { id, at: new Date().toISOString(), ...entry }); } catch {}
}
// ---------- عدّاد خفيف للطلبات المنتهية (لا يثقل صفحة «الشؤون») ----------
// طلبات HR بعد قبولها أو رفضها تُحذف من مخزنها الحي وتنتقل إلى اللوج (راجع pushLog أعلاه)، فلا توجد طريقة
// لمعرفة "كم طلب HR انتهى" إلا بقراءة اللوج كاملاً كل مرة — وهذا بالضبط الثقل اللي ما نبغاه على صفحة الشؤون.
// البديل: عدّاد رقمي بسيط يزيد واحد كل ما تم البتّ بطلب، ونقرأه وقت عرض الإحصائيات بدل تحميل أي قائمة إطلاقاً.
const statsStore = () => getStore({ name: "lspd-stats", consistency: "strong" });
async function bumpDoneCounter(key) {
  try {
    const s = statsStore();
    const cur = (await s.get("counters", { type: "json" }).catch(() => null)) || {};
    cur[key] = (cur[key] || 0) + 1;
    await s.setJSON("counters", cur);
  } catch {}
}
async function getDoneCounters() {
  try { return (await statsStore().get("counters", { type: "json" }).catch(() => null)) || {}; } catch { return {}; }
}
// ننقل أي طلب منتهي (غير pending) ما زال متبقياً بالخطأ في مخزن قديم إلى اللوج ثم نحذفه — تنظيف تلقائي ذاتي
// للطلبات المتراكمة قبل إضافة هذا النظام، بدون الحاجة لسكربت هجرة منفصل.
async function migrateDecidedToLog(items, store, kind) {
  const pending = [];
  for (const it of items) {
    if (!it || it.status === "pending" || it.status === "active") { if (it) pending.push(it); continue; }
    // لا نحفظ أبداً أي حقول حساسة (ملح/هاش كلمة السر) داخل اللوج — حتى لو بقيت في سجل طلب قديم لم تُحذف
    const { salt, hash, ...safe } = it;
    await pushLog({ kind, ...safe });
    try { await store.delete(it.id); } catch {}
  }
  return pending;
}
async function handleAffairsLog(req) {
  if (!(await anyPerm(req, "rosterAdd", "site"))) return json({ error: "unauthorized" }, 401);
  const entries = (await listBy(logStore(), "lg-")).slice(0, 300);
  return json({ entries });
}

async function saveProofImage(dataUrl) {
  const m = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) return { error: "bad_image" };
  const buf = Buffer.from(m[1], "base64");
  if (buf.byteLength > MAX_IMAGE_BYTES) return { error: "too_large" };
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const type = sniffImage(ab);
  if (!type) return { error: "bad_image" };
  const id = crypto.randomBytes(16).toString("hex");
  await images().set(id, ab, { metadata: { type } });
  return { id };
}

// صور الإثبات والتقارير: لا تُعرض إلا لحساب مسجّل (رابطها عشوائي ولا يظهر إلا لأصحابها)
async function handleSecureImg(req, id) {
  if (!(await anyPerm(req, "rosterAdd", "units", "justice", "site"))) return json({ error: "unauthorized" }, 401);
  if (!/^[a-f0-9]{32}$/.test(id)) return new Response("Not found", { status: 404 });
  const e = await images().getWithMetadata(id, { type: "arrayBuffer" }).catch(() => null);
  if (!e || !e.data) return new Response("Not found", { status: 404 });
  return new Response(e.data, { headers: { "content-type": (e.metadata && e.metadata.type) || "application/octet-stream", "cache-control": "private, max-age=600", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
}

// ملاحظة أداء مهمة: كانت هذي الدالة تجلب كل عنصر من R2 بالدور (await داخل for)، فكل سجل يضيف رحلة شبكة كاملة
// تتراكم فوق بعضها — مع تراكم مئات السجلات بمرور الوقت (HR، اللوج، القضايا، الإجازات...) يصير وقت التحميل
// ثواني طويلة فعلاً (هذا بالضبط سبب تعليق «اللوج» و«الشؤون» اللي صار مع العميل). الحل: جلب كل العناصر
// بالتوازي دفعة وحدة (Promise.all) بدل التتابع — نفس عدد عمليات R2 بالضبط، بس بوقت إجمالي أقل بكثير.
async function listBy(store, prefix) {
  const { blobs } = await store.list({ prefix });
  const out = (await Promise.all((blobs || []).map((b) => store.get(b.key, { type: "json" }).catch(() => null)))).filter(Boolean);
  out.sort((x, y) => (x.at < y.at ? 1 : -1));
  return out;
}

// ---------- HR ----------
async function handleHrRanks(req) {
  const rec = await loadContentRecord(req);
  return json({ ranks: rec ? rankList(rec.content) : [] });
}
async function handleHrSubmit(req) {
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const name = norm(body.name).slice(0, 40);
  const discord = norm(body.discord).slice(0, 40);
  if (name.length < 3) return json({ error: "bad_name" }, 400);
  if (discord.length < 2) return json({ error: "bad_discord" }, 400);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const rank = rankList(rec.content).find((r) => r === norm(body.rank));
  if (!rank) return json({ error: "bad_rank" }, 400);
  if (getMembers(rec.content).some((m) => lc(m.name) === lc(name))) return json({ error: "already_member" }, 409);
  const all = await listBy(hrStore(), "h-");
  if (all.some((a) => a.status === "pending" && lc(a.name) === lc(name))) return json({ error: "already_pending" }, 409);
  if (all.length >= 400) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "hr", 5, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  const img = await saveProofImage(body.image);
  if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400);
  const id = newId("h");
  await hrStore().setJSON(id, { id, at: new Date().toISOString(), status: "pending", name, discord, rank, proof: img.id });
  return json({ ok: true });
}
async function handleHrList(req) {
  if (!(await can(req, "rosterAdd"))) return json({ error: "unauthorized" }, 401);
  const all = await listBy(hrStore(), "h-");
  const pending = await migrateDecidedToLog(all, hrStore(), "hr");
  return json({ requests: pending });
}
async function handleHrAccept(req, id) {
  if (!(await can(req, "rosterAdd"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = hrStore();
  const app = await st.get(id, { type: "json" }).catch(() => null);
  if (!app) return json({ error: "not_found" }, 404);
  if (app.status !== "pending") return json({ error: "already_decided", status: app.status }, 409);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const rank = app.rank;
  if (getMembers(content).some((m) => lc(m.name) === lc(app.name))) return json({ error: "already_member" }, 409);
  const table = tableForRank(content, rank);
  if (!table) return json({ error: "no_table" }, 409);
  const ni = colIdx(table, "الاسم", 1), bi = colIdx(table, "الشارة", 0);
  // يلتزم بالجدول: أول خانة فاضية في الرتبة (أو الخانة اللي كتب رقمها المسؤول)
  const slot = pickSlot(content, table, rank, body.badge);
  if (slot.error) return json({ error: slot.error }, 409);
  const idx = slot.idx, badge = slot.badge;
  const memberId = String(table.prog[idx].id);
  table.rows[idx][ni] = app.name;
  if (badge) table.rows[idx][bi] = badge;
  const dci = colIdx(table, "آخر ترقية", -1);
  if (dci >= 0) table.rows[idx][dci] = todayStr();
  // كان ديسكورد الطلب لا يُحفظ هنا إطلاقاً، فتطلع خانة الديسكورد فاضية "—" في جدول الأفراد بعد القبول
  // رغم أن الشخص كتبه في طلبه — نحفظه الآن على نفس الخانة (prog) التي تعرضها الخلية في الجدول
  if (table.prog[idx]) table.prog[idx].discord = app.discord;
  const version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
  // لو الشخص كان سوّى حساب (يوزر/باسورد) من قبل بشكل منفصل عن طلب الـHR هذا، باسم قريب لكن مو مطابق حرفياً
  // (أحياناً يكتبه بصيغة مختلفة شوي بين الطلبين)، نربط حسابه تلقائياً بهذا العضو الجديد بدل ما يبقى حسابه
  // بلا عضوية وتضيع صلته بسجله في الجدول. نربط فقط حساب غير مربوط أصلاً (ما عنده memberId).
  const accs = await loadAccounts();
  const linkCand = accs.list.find((a) => !a.memberId && namesSimilar(a.display, app.name));
  if (linkCand) {
    linkCand.memberId = memberId;
    await site().setJSON("affairs-accounts", accs);
  }
  app.status = "accepted"; app.memberId = memberId; app.badge = badge;
  app.decidedAt = new Date().toISOString(); app.decidedBy = (await actorOf(req)).name;
  // ننقل الطلب فور البتّ فيه إلى اللوج ونحذفه من مخزن الطلبات القائمة، حتى تبقى "طلبات HR" خفيفة دائماً (راجع تعليق اللوج أعلاه)
  await pushLog({ kind: "hr", ...app });
  await bumpDoneCounter("hrDone");
  await st.delete(id);
  return json({ request: app });
}
async function handleHrReject(req, id) {
  if (!(await can(req, "rosterAdd"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const reason = norm(body.reason).slice(0, 400);
  if (!reason) return json({ error: "no_reason" }, 400);
  const st = hrStore();
  const app = await st.get(id, { type: "json" }).catch(() => null);
  if (!app) return json({ error: "not_found" }, 404);
  if (app.status !== "pending") return json({ error: "already_decided", status: app.status }, 409);
  app.status = "rejected"; app.reason = reason;
  app.decidedAt = new Date().toISOString(); app.decidedBy = (await actorOf(req)).name;
  await pushLog({ kind: "hr", ...app });
  await bumpDoneCounter("hrDone");
  await st.delete(id);
  return json({ request: app });
}

// ---------- إحصائيات الشؤون ----------
async function handleAffairsStats(req) {
  if (!(await anyPerm(req, "reports", "rosterAdd", "site"))) return json({ error: "unauthorized" }, 401);
  // الخمس قوائم مستقلة عن بعضها تماماً (مصادر بيانات مختلفة)، فجلبها بالتوازي بدل التتابع يقلل وقت هذا الطلب
  // لحوالي خُمسه تقريباً — مهم خصوصاً لأن هذا الطلب نفسه يتكرر كل ما فُتح قسم «الشؤون».
  const [reps, mdt, cases, leaves] = await Promise.all([
    listReports(), listBy(mdtStore(), "d-"), listBy(casesStore(), "k-"), listBy(leaveStore(), "v-"),
  ]);
  const cnt = (l, open = "pending") => ({ done: l.filter((r) => r.status !== open).length, pending: l.filter((r) => r.status === open).length });
  return json({ reports: cnt(reps), mdt: cnt(mdt), cases: cnt(cases, "active"), leaves: cnt(leaves) });
}

// ---------- أمر استدعاء (الشؤون) — بديل ميزة HR الملغاة ----------
const summonsStore = () => getStore({ name: "lspd-summons", consistency: "strong" });
const SUMMONS_NOTE = "يرجى التوجّه خلال 24 ساعة من استلام هذا الاستدعاء. في حال تعذّر الالتزام بهذا الوقت، يرجى التواصل مع الشخص المختص بالـCollab الخاص بكم.";
// قائمة مختصرة بالحسابات ليختار منها مُصدر الطلب "الشخص اللي بينفذ المحكمة" (قد يكون هو نفسه أو غيره)
async function handleSummonsAccounts(req) {
  if (!(await anyPerm(req, "reports", "rosterAdd", "site"))) return json({ error: "unauthorized" }, 401);
  const accs = await loadAccounts();
  return json({ accounts: accs.list.filter((a) => !a.disabled).map((a) => ({ id: a.id, display: a.display, rank: a.rank || "" })) });
}
async function handleSummonsList(req) {
  if (!(await anyPerm(req, "reports", "rosterAdd", "site"))) return json({ error: "unauthorized" }, 401);
  return json({ list: (await listBy(summonsStore(), "sm-")).slice(0, 200), note: SUMMONS_NOTE });
}
async function handleSummonsIssue(req) {
  if (!(await anyPerm(req, "reports", "rosterAdd", "site"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const accs = await loadAccounts();
  const conductor = accs.list.find((a) => a.id === String(body.conductorId || ""));
  if (!conductor) return json({ error: "bad_conductor" }, 400);
  const defIds = Array.isArray(body.defendantIds) ? [...new Set(body.defendantIds.map((x) => String(x || "")))].slice(0, 6) : [];
  const defendants = defIds.map((id) => accs.list.find((a) => a.id === id)).filter(Boolean).map((a) => ({ id: a.id, name: a.display }));
  if (!defendants.length) return json({ error: "bad_defendants" }, 400);
  const list = await listBy(summonsStore(), "sm-");
  if (list.length >= 500) return json({ error: "full" }, 503);
  // "صادر من" = الحساب المسجّل دخوله فعلياً وهو اللي سوى الطلب (actorOf) — ما يُختار، يُقرأ من الجلسة نفسها دوماً.
  const actor = await actorOf(req);
  const item = {
    id: newId("sm"), at: new Date().toISOString(),
    conductorId: conductor.id, conductorName: conductor.display,
    defendants, issuedBy: actor.name,
  };
  await summonsStore().setJSON(item.id, item);
  return json({ summons: item, note: SUMMONS_NOTE });
}
async function handleSummonsDelete(req, id) {
  if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
  await summonsStore().delete(id).catch(() => {});
  return json({ ok: true });
}
function routeSummons(req, path) {
  const m = req.method;
  if (path === "summons/accounts" && m === "GET") return handleSummonsAccounts(req);
  if (path === "summons" && m === "GET") return handleSummonsList(req);
  if (path === "summons" && m === "POST") return handleSummonsIssue(req);
  const d = /^summons\/(sm-\d{13}-[a-f0-9]{8})$/.exec(path);
  if (d && m === "DELETE") return handleSummonsDelete(req, d[1]);
  return null;
}

// ---------- الونقات (SWAT / Gang Unit / ...) — خاصة: لا تُرسل إلا لأعضاء الونق ----------
// كل حساب فيه wings = { wingId: "member" | "lead" }. العضو يشوف جدول الونق وأموره، والقائد يعدّلها.
// الأدمن (إدارة كاملة) يشوف ويعدّل كل الونقات ويضيف ونقات جديدة.
// توافق قديم: حساب بصلاحية units بدون wings ← عضو في الفرق المحددة له (أو كلها).
// ملاحظة: داخل الكود «wings» في الحساب = رتب الفِرق (SWAT / Gang Unit / Detective / …).
// أما ونقات LSPD (Interceptor, Air Ship, …) فهي مؤهلات منفصلة تحت «ونقات LSPD» بالأسفل.
const DEFAULT_WINGS = [["swat", "SWAT"], ["gang", "Gang Unit"], ["detective", "Detective"]];
// فِرق أساسية تبقى موجودة دائماً (لها أقسام خاصة في الموقع)
const SYSTEM_WINGS = DEFAULT_WINGS;
const OLD_WING_TEAM_IDS = ["air", "interceptor", "bikes", "negotiation", "dispatch"];
function wingRoles(acc, perms) {
  if (perms && perms.has("site")) return null; // null = كل الونقات (أدمن)
  const out = {};
  if (acc && acc.wings && typeof acc.wings === "object") {
    for (const [k, v] of Object.entries(acc.wings)) if (wingRole(v)) out[k] = wingRole(v);
  } else if (perms && perms.has("units")) {
    if (acc && Array.isArray(acc.teams)) for (const t of acc.teams) out[t] = "member";
    else out["*"] = "member";
  }
  return out;
}
const roleIn = (roles, id) => (roles === null ? "chief" : roles[id] || roles["*"] || "");
const rankIn = (roles, id) => WING_RANK[roleIn(roles, id)] || 0;
const cleanUnit = (u) => ({
  note: norm(u && u.note).slice(0, 3000),
  members: (Array.isArray(u && u.members) ? u.members : []).slice(0, 120).map((m) => ({ badge: norm(m && m.badge).slice(0, 12), name: norm(m && m.name).slice(0, 40), rank: norm(m && m.rank).slice(0, 40) })).filter((m) => m.name || m.rank),
});
function cleanTeamIds(x) { return [...new Set(x.map(String).filter((t) => /^[a-z0-9_-]{1,24}$/.test(t)))].slice(0, 24); }
function teamsOf(rec) {
  const seen = new Set();
  const mk = (t, i) => {
    let id = /^[a-z0-9_-]{1,24}$/.test(String(t && t.id)) ? String(t.id) : "t" + crypto.randomBytes(3).toString("hex");
    while (seen.has(id)) id = id + i;
    seen.add(id);
    return { id, name: norm(t && t.name).slice(0, 40) || "فريق", ...cleanUnit(t) };
  };
  const list = (rec && Array.isArray(rec.teams) ? rec.teams.slice(0, 24).map(mk) : [{ id: "swat", name: "SWAT", ...cleanUnit(rec && rec.swat) }, { id: "gang", name: "Gang Unit", ...cleanUnit(rec && rec.gang) }].map(mk))
    .filter((t) => !OLD_WING_TEAM_IDS.includes(t.id));
  // إضافة الونقات الأساسية مرة واحدة (بعد أول حفظ من الأدمن تبقى قائمته هو)
  for (const [id, name] of rec && rec.wingsV2 ? SYSTEM_WINGS : DEFAULT_WINGS) {
    if (list.length >= 24) break;
    if (!list.some((t) => t.id === id || (!SYSTEM_WINGS.some((s) => s[0] === t.id) && lc(t.name) === lc(name)))) list.push(mk({ id, name, note: "", members: [] }, list.length));
  }
  return list;
}
async function loadWings() {
  return teamsOf((await site().get("units", { type: "json" }).catch(() => null)) || {});
}
async function wingCtx(req) {
  const p = await permsOf(req);
  if (!p) return null;
  return { perms: p, roles: wingRoles(await accountOf(req), p) };
}
async function handleUnits(req) {
  if (req.method === "GET") {
    const c = await wingCtx(req);
    if (!c || !(c.roles === null || Object.keys(c.roles).length)) return json({ error: "unauthorized" }, 401);
    const teams = (await loadWings()).filter((t) => roleIn(c.roles, t.id)).map((t) => ({ ...t, role: roleIn(c.roles, t.id), canEdit: rankIn(c.roles, t.id) >= WING_RANK.supervisor }));
    return json({ teams, canEdit: c.roles === null, canManage: c.roles === null });
  }
  if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  if (!Array.isArray(body.teams)) return json({ error: "bad_teams" }, 400);
  await site().setJSON("units", { teams: teamsOf({ teams: body.teams, wingsV2: true }), wingsV2: true, at: new Date().toISOString() });
  return json({ ok: true });
}
// قائد الونق (أو الأدمن) يعدّل جدول ونقه وأموره الخاصة فقط
async function handleWingEdit(req, id) {
  const c = await wingCtx(req);
  if (!c || rankIn(c.roles, id) < WING_RANK.supervisor) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const raw = (await site().get("units", { type: "json" }).catch(() => null)) || {};
  const teams = teamsOf(raw);
  const t = teams.find((x) => x.id === id);
  if (!t) return json({ error: "not_found" }, 404);
  Object.assign(t, cleanUnit({ note: body.note, members: body.members }));
  await site().setJSON("units", { teams, wingsV2: !!raw.wingsV2, at: new Date().toISOString() });
  return json({ ok: true, team: t });
}

// إضافة / حذف فرقة (الأدمن فقط). الفرق الأساسية (SWAT / Gang Unit / Detective) ما تنحذف.
async function handleTeams(req, id) {
  if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
  const raw = (await site().get("units", { type: "json" }).catch(() => null)) || {};
  const teams = teamsOf(raw);
  if (req.method === "POST" && !id) {
    let body = {};
    try { body = await req.json(); } catch {}
    const name = norm(body.name).slice(0, 40);
    if (name.length < 2) return json({ error: "bad_name" }, 400);
    if (teams.length >= 24) return json({ error: "too_many" }, 409);
    if (teams.some((t) => lc(t.name) === lc(name))) return json({ error: "exists" }, 409);
    const team = { id: "t" + crypto.randomBytes(3).toString("hex"), name, note: "", members: [] };
    teams.push(team);
    await site().setJSON("units", { teams, wingsV2: true, at: new Date().toISOString() });
    return json({ ok: true, team });
  }
  if (req.method === "DELETE" && id) {
    if (SYSTEM_WINGS.some((s) => s[0] === id)) return json({ error: "system" }, 409);
    if (!teams.some((t) => t.id === id)) return json({ error: "not_found" }, 404);
    await site().setJSON("units", { teams: teams.filter((t) => t.id !== id), wingsV2: true, at: new Date().toISOString() });
    // نشيل الفرقة من حسابات أعضائها
    const accs = await loadAccounts();
    let touched = false;
    for (const a of accs.list) {
      if (a.wings && a.wings[id]) {
        delete a.wings[id];
        touched = true;
        if (a.discordId) await discordSyncWing(a.discordId, id, false); // الفرقة انحذفت كلها: نشيل الرول من جميع أعضائها
      }
    }
    if (touched) await site().setJSON("affairs-accounts", accs);
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}

// صلاحيات الونق: الـ Chief / Deputy / Supervisor يعطون الونق (ورتبة فيه) لغيرهم.
// كل واحد يقدر يعطي رتبة أقل من رتبته فقط، ويعدّل أو يشيل من هم أقل منه. الأدمن يقدر كل شيء.
async function handleWingAccess(req, id, targetId) {
  const c = await wingCtx(req);
  const myRank = c ? rankIn(c.roles, id) : 0;
  if (myRank < WING_RANK.supervisor) return json({ error: "unauthorized" }, 401);
  const wing = (await loadWings()).find((t) => t.id === id);
  if (!wing) return json({ error: "not_found" }, 404);
  const accs = await loadAccounts();
  const me = accountIdOf(req);
  const view = () => json({
    wing: { id: wing.id, name: wing.name }, myRole: roleIn(c.roles, id), admin: c.roles === null,
    members: accs.list.map((a) => ({ id: a.id, display: a.display, rank: a.rank || "", role: roleIn(wingRoles(a, accPerms(a)), id), admin: accPerms(a).has("site") }))
      .filter((a) => a.role && !a.admin).map(({ admin, ...a }) => a),
    candidates: accs.list.filter((a) => !accPerms(a).has("site")).map((a) => ({ id: a.id, display: a.display, rank: a.rank || "" })),
  });
  if (req.method === "GET" && !targetId) return view();
  if (req.method !== "PUT" || !targetId) return json({ error: "not_found" }, 404);
  let body = {};
  try { body = await req.json(); } catch {}
  const role = body.role ? wingRole(body.role) : "";
  if (body.role && !role) return json({ error: "bad_role" }, 400);
  const a = accs.list.find((x) => x.id === targetId);
  if (!a) return json({ error: "not_found" }, 404);
  if (accPerms(a).has("site")) return json({ error: "is_admin" }, 409);
  if (c.roles !== null) {
    if (a.id === me) return json({ error: "self" }, 409);
    const cur = rankIn(wingRoles(a, accPerms(a)), id);
    if (cur >= myRank || (role && WING_RANK[role] >= myRank)) return json({ error: "too_high" }, 403);
  }
  // نثبّت الونقات الحالية (للحسابات القديمة بدون wings) ثم نعدّل هذا الونق فقط
  const cur = wingRoles(a, accPerms(a)) || {};
  if (cur["*"]) { for (const t of await loadWings()) if (!cur[t.id]) cur[t.id] = cur["*"]; delete cur["*"]; }
  if (role) cur[id] = role; else delete cur[id];
  a.wings = cur;
  await site().setJSON("affairs-accounts", accs);
  // بوت الديسكورد: نضيف/نشيل رول الونق بالديسكورد فقط (بدون تغيير النيكنيم) — صامت الفشل
  if (a.discordId) await discordSyncWing(a.discordId, id, !!role);
  // مزامنة جوجل شيتس: نحدّث خانة "Section" بالجدول الخارجي
  if (a.memberId) {
    const recW = await loadContentRecord(req);
    const snapW = recW ? rosterSnapshot(recW.content, a.memberId) : null;
    if (snapW) await sheetSyncPush({ badge: snapW.badge, name: snapW.name, section: await primaryUnitNameOf(a) });
  }
  return view();
}

// ---------- تقارير وزارة العدل (تُحفظ عند المرسل والمستلم) ----------
async function handleJusticeRecipients(req) {
  if (!(await anyPerm(req, "units", "justice", "site"))) return json({ error: "unauthorized" }, 401);
  const a = await loadAccounts();
  return json({ recipients: a.list.filter((x) => x.role === "justice").map((x) => ({ id: x.id, rank: norm(x.rank) || "—", name: x.display })) });
}
async function handleJusticeSend(req) {
  if (!(await can(req, "units"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const accs = await loadAccounts();
  const to = accs.list.find((x) => x.id === norm(body.toId) && x.role === "justice");
  if (!to) return json({ error: "bad_recipient" }, 400);
  const title = norm(body.title).slice(0, 120);
  const text = String(body.text ?? "").trim().slice(0, 3000);
  if (title.length < 3) return json({ error: "bad_title" }, 400);
  if (text.length < 5) return json({ error: "bad_text" }, 400);
  if (!(await rateLimit(req, "justice", 20, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  let proof = "";
  if (body.image) { const img = await saveProofImage(body.image); if (img.error) return json({ error: img.error }, 400); proof = img.id; }
  const actor = await actorOf(req);
  const id = newId("j");
  const rec = { id, at: new Date().toISOString(), from: { id: actor.id, name: actor.name }, to: { id: to.id, rank: norm(to.rank) || "—", name: to.display }, title, text, proof, readAt: "" };
  await justiceStore().setJSON(id, rec);
  return json({ ok: true, report: rec });
}
async function handleJusticeList(req) {
  const p = await permsOf(req);
  if (!p || !(p.has("units") || p.has("justice") || p.has("site"))) return json({ error: "unauthorized" }, 401);
  const me = accountIdOf(req);
  const all = await listBy(justiceStore(), "j-");
  const mine = p.has("site") ? all : all.filter((r) => me && (r.from.id === me || r.to.id === me));
  return json({ reports: mine.slice(0, 200).map((r) => ({ ...r, dir: me && r.to.id === me ? "in" : me && r.from.id === me ? "out" : "all" })) });
}
async function handleJusticeRead(req, id) {
  const me = accountIdOf(req);
  const st = justiceStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r || !me || r.to.id !== me) return json({ error: "not_found" }, 404);
  if (!r.readAt) { r.readAt = new Date().toISOString(); await st.setJSON(id, r); }
  return json({ ok: true });
}

// تطبيع اسم عربي/إنجليزي للمقارنة التقريبية: يشيل التشكيل ويوحّد صيغ الألف/الياء/التاء المربوطة
// ويحوّل أي رمز غير حرف/رقم لمسافة — يستخدم فقط للمقارنة، ما يُخزَّن أو يُعرض.
function arNorm(s) {
  return String(s ?? "")
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => { const row = new Array(n + 1).fill(0); row[0] = i; return row; });
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
}
// تشابه اسمين (وليس تطابق حرفي تام): يتسامح مع اختلاف بسيط بالهجاء أو ترتيب الكلمات — يغطي حالة أن الشخص
// كتب اسمه بصيغة مختلفة شوي بين طلب الحساب وطلب الـHR.
function namesSimilar(a, b) {
  const x = arNorm(a), y = arNorm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xt = new Set(x.split(" ").filter(Boolean));
  const yt = new Set(y.split(" ").filter(Boolean));
  if (xt.size && yt.size) {
    const inter = [...xt].filter((t) => yt.has(t)).length;
    const union = new Set([...xt, ...yt]).size;
    if (union > 0 && inter / union >= 0.6) return true;
  }
  const dist = levenshtein(x, y);
  const maxLen = Math.max(x.length, y.length);
  return maxLen > 0 && dist / maxLen <= 0.25;
}

// ===================== ربط الحساب بالعسكري + سجل النقاط + MDT =====================
// الحساب مربوط بصف العسكري في جدول الأفراد (memberId)، أو تلقائياً بالاسم إذا تطابق.
function memberOfAccount(content, acc) {
  if (!acc || !content) return null;
  const ms = getMembers(content);
  if (acc.memberId) { const m = ms.find((x) => x.id === acc.memberId); if (m) return m; }
  const d = unameOf(acc.display);
  if (!d) return null;
  const hits = ms.filter((m) => unameOf(m.name) === d || unameOf(`${m.rank} ${m.name}`) === d);
  if (hits.length === 1) return hits[0];
  if (hits.length === 0) {
    // ما فيه تطابق حرفي — نجرب تشابه الاسم (يغطي حالة أن الحساب انسوّى بصيغة اسم مختلفة شوي عن الجدول)
    const fuzzy = ms.filter((m) => namesSimilar(m.name, acc.display));
    if (fuzzy.length === 1) return fuzzy[0];
  }
  return null;
}

// سجل النقاط المفصّل لكل عسكري (خاص: يشوفه صاحبه والشؤون فقط)
const histStore = () => getStore({ name: "lspd-points-log", consistency: "strong" });
async function addHist(items) {
  const by = new Map();
  for (const it of items) { if (!it || !it.memberId) continue; if (!by.has(it.memberId)) by.set(it.memberId, []); by.get(it.memberId).push(it); }
  for (const [mid, list] of by) {
    const key = "p-" + mid;
    const rec = (await histStore().get(key, { type: "json" }).catch(() => null)) || { list: [] };
    for (const it of list) rec.list.push({ t: it.t || new Date().toISOString(), delta: r2(Number(it.delta) || 0), kind: it.kind || "", what: norm(it.what).slice(0, 140), by: norm(it.by).slice(0, 60), ref: it.ref || "" });
    if (rec.list.length > 300) rec.list = rec.list.slice(-300);
    await histStore().setJSON(key, rec);
  }
}
// السجل الكامل: الجديد (فيه اسم من قبل) + القديم من الدفتر (نكمّل اسم من قبل من التقرير/الستريك)
async function historyOf(memberId, ledger) {
  const rec = (await histStore().get("p-" + memberId, { type: "json" }).catch(() => null)) || { list: [] };
  const out = [...rec.list];
  const have = new Set(out.map((x) => x.kind + "|" + x.ref));
  const L = ledger.data[memberId];
  for (const e of (L && L.log) || []) {
    if (have.has(e.kind + "|" + e.ref)) continue;
    let what = "", by = "";
    if (e.kind === "report" && REPORT_ID.test(String(e.ref))) {
      const rep = await reports().get(e.ref, { type: "json" }).catch(() => null);
      if (rep) { what = "تقرير نقاط: " + (rep.caseName || ""); by = rep.decidedBy || ""; }
    } else if (e.kind === "strike" || e.kind === "strike-cancel") {
      const s = ((L && L.strikes) || []).find((x) => x.id === e.ref);
      if (s) { what = (e.kind === "strike" ? "ستريك " : "إلغاء ستريك ") + (s.code || ""); by = e.kind === "strike" ? s.issuedBy || "" : ""; }
    }
    out.push({ t: e.t, delta: e.delta, kind: e.kind, what, by, ref: e.ref });
  }
  out.sort((a, b) => (a.t < b.t ? 1 : -1));
  return out.slice(0, 200);
}

const mdtStore = () => getStore({ name: "lspd-mdt", consistency: "strong" });
const MDT_ID = /^d-\d{13}-[a-f0-9]{8}$/;
const mdtPointsOf = (content) => { const n = Number(settingsOf(content).mdtPoints); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 1; };

// لوحة العسكري: معلوماته ونقاطه وسجل نقاطه وتقاريره
async function handleMdtMe(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  const m = rec ? memberOfAccount(rec.content, acc) : null;
  const all = await listBy(mdtStore(), "d-");
  const mine = all.filter((r) => r.accountId === acc.id || (m && r.member && r.member.id === m.id)).slice(0, 60);
  const myCases = (await listBy(casesStore(), "k-")).filter((k) => k.accountId === acc.id || (m && k.officer && k.officer.id === m.id)).slice(0, 60);
  const casePoints = rec ? casePointsOf(rec.content) : 1;
  if (!m) return json({ linked: false, name: acc.display, reports: mine, cases: myCases, mdtPoints: rec ? mdtPointsOf(rec.content) : 1, casePoints });
  const ledger = await loadLedger();
  const entry = rosterEntries(rec.content).get(m.id) || {};
  const L = ledger.data[m.id];
  const st = statusOf(L);
  return json({
    linked: true, member: strip(m), mdtPoints: mdtPointsOf(rec.content),
    points: r2((Number(entry.v) || 0) + (Number(L && L.pts) || 0)), goal: Number(entry.m) || 0,
    activeStrikes: ((L && L.strikes) || []).filter((s) => s.status === "active").length,
    dismissed: st.dismissed, suspendedUntil: st.suspendedUntil,
    history: await historyOf(m.id, ledger), reports: mine, cases: myCases, casePoints,
  });
}

async function handleMdtSubmit(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const title = norm(body.title).slice(0, 120);
  const text = String(body.text ?? "").trim().slice(0, 3000);
  if (title.length < 3) return json({ error: "bad_title" }, 400);
  if (text.length < 5) return json({ error: "bad_text" }, 400);
  const rec = await loadContentRecord(req);
  const m = rec ? memberOfAccount(rec.content, acc) : null;
  if (!m) return json({ error: "not_linked" }, 409);
  const ledger = await loadLedger();
  if (statusOf(ledger.data[m.id]).dismissed) return json({ error: "dismissed" }, 409);
  const all = await mdtStore().list({ prefix: "d-" }).catch(() => ({ blobs: [] }));
  if ((all.blobs || []).length >= 1500) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "mdt", 20, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  // صورة الإثبات صارت إجبارية مع تقرير MDT — ما نقبل تقرير بدون صورة.
  if (!body.image) return json({ error: "no_image" }, 400);
  let proof = "";
  { const img = await saveProofImage(body.image); if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400); proof = img.id; }
  const id = newId("d");
  const r = { id, at: new Date().toISOString(), status: "pending", accountId: acc.id, member: strip(m), title, text, proof };
  await mdtStore().setJSON(id, r);
  return json({ ok: true, report: r });
}

async function handleMdtList(req) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  return json({ reports: (await listBy(mdtStore(), "d-")).slice(0, 300) });
}

async function handleMdtAccept(req, id) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  const st = mdtStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status !== "pending") return json({ error: "already_decided", status: r.status }, 409);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const pts = mdtPointsOf(rec.content);
  const by = (await actorOf(req)).name;
  const at = new Date().toISOString();
  const ledger = await loadLedger();
  const mid = r.member && r.member.id;
  const ok = mid && rosterEntries(rec.content).has(mid) && !statusOf(ledger.data[mid]).dismissed;
  r.points = 0;
  if (ok && pts > 0) {
    const L = ledOf(ledger, mid);
    L.pts = r2((Number(L.pts) || 0) + pts);
    L.log.push({ t: at, kind: "mdt", delta: pts, ref: r.id });
    trimLog(L);
    await saveLedger(ledger);
    await addHist([{ memberId: mid, t: at, delta: pts, kind: "mdt", what: "تقرير MDT: " + r.title, by, ref: r.id }]);
    r.points = pts;
  } else if (!ok) r.skipped = true;
  r.status = "accepted"; r.decidedBy = by; r.decidedAt = at;
  await st.setJSON(id, r);
  return json({ report: r, ledgerVersion: ledger.version, ledger: ledger.data });
}

async function handleMdtReject(req, id) {
  if (!(await can(req, "reports"))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = mdtStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status !== "pending") return json({ error: "already_decided", status: r.status }, 409);
  r.status = "rejected"; r.reason = norm(body.reason).slice(0, 400);
  r.decidedBy = (await actorOf(req)).name; r.decidedAt = new Date().toISOString();
  await st.setJSON(id, r);
  return json({ report: r });
}

async function handleMdtDelete(req, id) {
  if (!(await can(req, "cancel"))) return json({ error: "unauthorized" }, 401);
  const st = mdtStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.status === "pending") return json({ error: "pending" }, 409);
  await st.delete(id);
  return json({ ok: true });
}

// ===================== قضايا MDT (متهم + بصمة + صورة + تهم من «دفتر المخالفات») =====================
// العسكري يرفع القضية فتنحسب له النقطة مباشرة، والشؤون يراجعونها: «تمت المراجعة» أو «رفض» (تنسحب النقطة).
const casesStore = () => getStore({ name: "lspd-cases", consistency: "strong" });
const numOf = (v) => { const t = norm(v).replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d)).replace(/[^\d.]/g, ""); const n = Number(t); return Number.isFinite(n) ? n : 0; };
// التهم: كل جدول فيه «نوع المخالفة» + «السجن» + «الغرامة»
function penalCode(content) {
  const out = [];
  for (const b of blocksOf(content)) {
    if (!(b && b.type === "table" && hasCols(b, "نوع المخالفة", "السجن", "الغرامة"))) continue;
    const ni = colIdx(b, "نوع المخالفة", 0), ji = colIdx(b, "السجن", 1), fi = colIdx(b, "الغرامة", 2), ci = colIdx(b, "المصادرة", -1), ai = colIdx(b, "الإجراءات", -1);
    const cat = norm(b.title) || "أخرى";
    for (const r of b.rows || []) {
      const name = norm(r && r[ni]);
      if (!name) continue;
      const clean = (i) => { const v = i >= 0 ? norm(r[i]) : ""; return v === "0" || v === "-" || v === "—" ? "" : v; };
      out.push({ cat, name, jail: numOf(r[ji]), fine: numOf(r[fi]), confiscate: clean(ci), action: clean(ai) });
    }
  }
  return out;
}
const casePointsOf = (content) => { const n = Number(settingsOf(content).casePoints); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 1; };

async function handleCaseSubmit(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  const raw = await req.text();
  if (raw.length > 6_000_000) return json({ error: "too_large" }, 413);
  let body = {};
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400); }
  const suspect = norm(body.suspect).slice(0, 60);
  const fingerprint = norm(body.fingerprint).slice(0, 40);
  const note = String(body.note ?? "").trim().slice(0, 2000);
  if (suspect.length < 2) return json({ error: "bad_suspect" }, 400);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const m = memberOfAccount(rec.content, acc);
  if (!m) return json({ error: "not_linked" }, 409);
  const ledger = await loadLedger();
  if (statusOf(ledger.data[m.id]).dismissed) return json({ error: "dismissed" }, 409);
  const code = penalCode(rec.content);
  const picked = Array.isArray(body.charges) ? body.charges.slice(0, 40) : [];
  const charges = [];
  for (const c of picked) {
    const hit = code.find((x) => x.name === norm(c && c.name) && (!c.cat || x.cat === norm(c.cat)));
    if (!hit) return json({ error: "bad_charge", name: norm(c && c.name) }, 400);
    const qty = Math.min(10, Math.max(1, Math.floor(Number(c.qty) || 1)));
    const prev = charges.find((x) => x.cat === hit.cat && x.name === hit.name);
    if (prev) prev.qty = Math.min(10, prev.qty + qty); else charges.push({ ...hit, qty });
  }
  if (!charges.length) return json({ error: "no_charges" }, 400);
  const all = await casesStore().list({ prefix: "k-" }).catch(() => ({ blobs: [] }));
  if ((all.blobs || []).length >= 3000) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "case", 30, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  let photo = "";
  if (body.image) { const img = await saveProofImage(body.image); if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400); photo = img.id; }
  const at = new Date().toISOString();
  const id = newId("k");
  const pts = casePointsOf(rec.content);
  const k = {
    id, at, status: "active", accountId: acc.id, officer: strip(m), suspect, fingerprint, photo, note, charges,
    totalJail: r2(charges.reduce((s, c) => s + c.jail * c.qty, 0)), totalFine: r2(charges.reduce((s, c) => s + c.fine * c.qty, 0)), points: 0,
  };
  // النقطة تنحسب مباشرة
  if (pts > 0 && rosterEntries(rec.content).has(m.id)) {
    const L = ledOf(ledger, m.id);
    L.pts = r2((Number(L.pts) || 0) + pts);
    L.log.push({ t: at, kind: "case", delta: pts, ref: id });
    trimLog(L);
    await saveLedger(ledger);
    await addHist([{ memberId: m.id, t: at, delta: pts, kind: "case", what: "قضية: " + suspect, by: "تلقائي (قضية MDT)", ref: id }]);
    k.points = pts;
  }
  await casesStore().setJSON(id, k);
  return json({ ok: true, case: k, ledgerVersion: ledger.version, ledger: ledger.data });
}

// قسم التحقيقات: الأدمن، أو صلاحية «التحقيقات»، أو عنده ونق Detective (أي رتبة)
async function detOk(req) {
  const p = await permsOf(req);
  if (!p) return false;
  if (p.has("site") || p.has("detective")) return true;
  return !!roleIn(wingRoles(await accountOf(req), p), "detective");
}
async function handleCaseList(req) {
  if (!((await anyPerm(req, "reports", "site")) || (await detOk(req)))) return json({ error: "unauthorized" }, 401);
  return json({ cases: (await listBy(casesStore(), "k-")).slice(0, 600) });
}

async function handleCaseDecide(req, id, action) {
  if (!(await can(req, action === "delete" ? "cancel" : "reports"))) return json({ error: "unauthorized" }, 401);
  const st = casesStore();
  const k = await st.get(id, { type: "json" }).catch(() => null);
  if (!k) return json({ error: "not_found" }, 404);
  if (action === "delete") {
    if (k.status === "active") return json({ error: "pending" }, 409);
    await st.delete(id);
    return json({ ok: true });
  }
  let body = {};
  try { body = await req.json(); } catch {}
  const by = (await actorOf(req)).name;
  const at = new Date().toISOString();
  if (action === "review") {
    if (k.status !== "active") return json({ error: "already_decided", status: k.status }, 409);
    k.status = "confirmed"; k.decidedBy = by; k.decidedAt = at;
    await st.setJSON(id, k);
    return json({ case: k });
  }
  // رفض: تنسحب النقطة اللي انحسبت
  if (k.status === "rejected") return json({ error: "already_decided", status: k.status }, 409);
  const ledger = await loadLedger();
  if (k.points > 0 && k.officer && k.officer.id) {
    const L = ledOf(ledger, k.officer.id);
    L.pts = r2((Number(L.pts) || 0) - k.points);
    L.log.push({ t: at, kind: "case-reject", delta: -k.points, ref: id });
    trimLog(L);
    await saveLedger(ledger);
    await addHist([{ memberId: k.officer.id, t: at, delta: -k.points, kind: "case-reject", what: "رفض قضية: " + k.suspect, by, ref: id }]);
  }
  k.status = "rejected"; k.reason = norm(body.reason).slice(0, 400); k.decidedBy = by; k.decidedAt = at;
  await st.setJSON(id, k);
  return json({ case: k, ledgerVersion: ledger.version, ledger: ledger.data });
}

// ===================== قسم التحقيقات (Detective): تحقيقات وقضايا + الشبكة الإجرامية =====================
const detStore = () => getStore({ name: "lspd-detective", consistency: "strong" });
const DET_KINDS = {
  inv: { prefix: "i", fields: { title: 120, status: 20, lead: 60, suspects: 600, summary: 3000, evidence: 3000 }, need: "title", statuses: ["open", "hold", "closed"] },
  net: { prefix: "n", fields: { name: 60, alias: 60, org: 60, role: 60, status: 20, fingerprint: 40, notes: 3000 }, need: "name", statuses: ["wanted", "watch", "arrested", "dead", "unknown"] },
};
async function handleDetective(req, kind, id) {
  if (!(await detOk(req))) return json({ error: "unauthorized" }, 401);
  const p = await permsOf(req);
  const m = req.method;
  if (!kind && m === "GET") {
    const all = await listBy(detStore(), "");
    return json({ inv: all.filter((x) => x.kind === "inv"), net: all.filter((x) => x.kind === "net") });
  }
  const K = DET_KINDS[kind];
  if (!K) return json({ error: "not_found" }, 404);
  const st = detStore();
  const actor = await actorOf(req);
  let rec = null;
  if (id) {
    rec = await st.get(id, { type: "json" }).catch(() => null);
    if (!rec || rec.kind !== kind) return json({ error: "not_found" }, 404);
  }
  if (m === "DELETE" && rec) {
    if (!(p.has("site") || (actor.id && rec.createdById === actor.id))) return json({ error: "not_owner" }, 403);
    await st.delete(id);
    return json({ ok: true });
  }
  if (!((m === "POST" && !id) || (m === "PUT" && rec))) return json({ error: "not_found" }, 404);
  const raw = await req.text();
  if (raw.length > 6_000_000) return json({ error: "too_large" }, 413);
  let body = {};
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400); }
  const out = rec || { id: newId(K.prefix), kind, at: new Date().toISOString(), createdBy: actor.name, createdById: actor.id };
  for (const [f, max] of Object.entries(K.fields)) if (body[f] !== undefined) out[f] = String(body[f] ?? "").trim().slice(0, max);
  if (!K.statuses.includes(out.status)) out.status = K.statuses[0];
  if (norm(out[K.need]).length < 2) return json({ error: "bad_" + K.need }, 400);
  if (body.image) { const img = await saveProofImage(body.image); if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400); out.photo = img.id; }
  if (body.removePhoto) out.photo = "";
  if (!rec) {
    const all = await st.list({ prefix: K.prefix + "-" }).catch(() => ({ blobs: [] }));
    if ((all.blobs || []).length >= 1500) return json({ error: "full" }, 503);
  }
  out.updatedAt = rec ? new Date().toISOString() : out.at; out.updatedBy = actor.name;
  await st.setJSON(out.id, out);
  return json({ ok: true, item: out });
}

// ===================== الإجازات =====================
// العسكري يطلب إجازة (من – إلى + العذر) ← تروح للشؤون ← إذا انقبلت تطلع علامة صفراء عنده في جدول الأفراد
// لين تخلص المدة أو الشؤون يشيلونها. لوحة الإجازات مفتوحة لكل من سجّل دخول (مو للزوار).
const leaveStore = () => getStore({ name: "lspd-leaves", consistency: "strong" });
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = (s) => Math.floor(Date.parse(s + "T00:00:00Z") / 864e5);
const leaveAdmin = (req) => anyPerm(req, "reports", "rosterAdd", "site");
async function rebuildLeaveMarks() {
  const today = todayStr();
  const marks = {};
  for (const v of await listBy(leaveStore(), "v-")) {
    if (v.status !== "approved" || !v.member || v.to < today) continue;
    const cur = marks[v.member.id];
    if (!cur || v.to > cur.to) marks[v.member.id] = { from: v.from, to: v.to };
  }
  await site().setJSON("leave-marks", { marks, at: new Date().toISOString() });
  return marks;
}
async function leaveMarks() {
  const rec = await site().get("leave-marks", { type: "json" }).catch(() => null);
  const today = todayStr();
  const out = {};
  for (const [k, v] of Object.entries((rec && rec.marks) || {})) if (v && v.to >= today) out[k] = v;
  return out;
}
async function handleLeaveSubmit(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const from = norm(body.from), to = norm(body.to), reason = String(body.reason ?? "").trim().slice(0, 600);
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || isNaN(dayNum(from)) || isNaN(dayNum(to))) return json({ error: "bad_dates" }, 400);
  const days = dayNum(to) - dayNum(from) + 1;
  if (days < 1) return json({ error: "bad_dates" }, 400);
  if (days > 90) return json({ error: "too_long" }, 400);
  if (dayNum(from) < dayNum(todayStr()) - 3) return json({ error: "past" }, 400);
  if (reason.length < 3) return json({ error: "bad_reason" }, 400);
  const rec = await loadContentRecord(req);
  const m = rec ? memberOfAccount(rec.content, acc) : null;
  if (!m) return json({ error: "not_linked" }, 409);
  const all = await listBy(leaveStore(), "v-");
  if (all.some((v) => v.status === "pending" && v.member && v.member.id === m.id)) return json({ error: "already_pending" }, 409);
  if (all.length >= 2000) return json({ error: "full" }, 503);
  if (!(await rateLimit(req, "leave", 10, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  const id = newId("v");
  const v = { id, at: new Date().toISOString(), status: "pending", accountId: acc.id, member: strip(m), from, to, days, reason };
  await leaveStore().setJSON(id, v);
  return json({ ok: true, leave: v });
}
async function handleLeaveMine(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  const m = rec ? memberOfAccount(rec.content, acc) : null;
  const list = (await listBy(leaveStore(), "v-")).filter((v) => v.accountId === acc.id || (m && v.member && v.member.id === m.id)).slice(0, 50);
  return json({ today: todayStr(), linked: !!m, member: m ? strip(m) : null, leaves: list });
}
async function handleLeaveBoard(req) {
  if (!(await permsOf(req))) return json({ error: "unauthorized" }, 401);
  const today = todayStr();
  const leaves = (await listBy(leaveStore(), "v-")).filter((v) => v.status === "approved" && v.to >= today)
    .map((v) => ({ id: v.id, member: v.member, from: v.from, to: v.to, days: v.days, active: v.from <= today }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return json({ today, leaves });
}
async function handleLeaveList(req) {
  if (!(await leaveAdmin(req))) return json({ error: "unauthorized" }, 401);
  return json({ today: todayStr(), leaves: (await listBy(leaveStore(), "v-")).slice(0, 400) });
}
async function handleLeaveDecide(req, id, action) {
  if (!(await leaveAdmin(req))) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch {}
  const st = leaveStore();
  const v = await st.get(id, { type: "json" }).catch(() => null);
  if (!v) return json({ error: "not_found" }, 404);
  const by = (await actorOf(req)).name, at = new Date().toISOString();
  if (action === "end") {
    if (v.status !== "approved") return json({ error: "not_active" }, 409);
    v.status = "ended"; v.endedBy = by; v.endedAt = at;
  } else {
    if (v.status !== "pending") return json({ error: "already_decided", status: v.status }, 409);
    v.status = action === "approve" ? "approved" : "rejected";
    if (action === "reject") v.rejectReason = norm(body.reason).slice(0, 400);
    v.decidedBy = by; v.decidedAt = at;
  }
  await st.setJSON(id, v);
  const marks = await rebuildLeaveMarks();
  return json({ leave: v, leaves: marks });
}

// ===================== ونقات LSPD (مؤهلات) =====================
// Interceptor / Air Ship / Motorcycle / Dispatch / Negotiation — الونق ما يعطي صلاحيات في الموقع،
// بس يطلع عند العسكري في جدول الأفراد. «مسؤول الونقات» (wingsHead) يعيّن رؤساء لكل ونق،
// ورئيس الونق يعطي ونقه للأفراد (يختار الرتبة ثم الاسم). الفِرق (SWAT / Gang / Detective) ما تدخل هنا.
const LSPD_WINGS = [["interceptor", "Interceptor"], ["air", "Air Ship"], ["bikes", "Motorcycle"], ["dispatch", "Dispatch"], ["negotiation", "Negotiation"]];
const LSPD_WING_IDS = LSPD_WINGS.map((x) => x[0]);
async function loadLspdWings() {
  const r = await site().get("lspd-wings", { type: "json" }).catch(() => null);
  return { heads: (r && r.heads) || {}, members: (r && r.members) || {} };
}
const saveLspdWings = (w) => site().setJSON("lspd-wings", { heads: w.heads, members: w.members, at: new Date().toISOString() });
async function memberWingsPublic() {
  const w = await loadLspdWings();
  const out = {};
  for (const [mid, map] of Object.entries(w.members)) { const ids = LSPD_WING_IDS.filter((id) => map && map[id]); if (ids.length) out[mid] = ids; }
  return out;
}
async function wingHeadOf(acc) {
  if (!acc) return [];
  const w = await loadLspdWings();
  return LSPD_WING_IDS.filter((id) => (w.heads[id] || []).includes(acc.id));
}
async function handleLspdWings(req, sub) {
  const p = await permsOf(req);
  if (!p) return json({ error: "unauthorized" }, 401);
  const acc = await accountOf(req);
  const w = await loadLspdWings();
  const commander = p.has("site") || p.has("wingsHead");
  const headOf = commander ? LSPD_WING_IDS.slice() : LSPD_WING_IDS.filter((id) => acc && (w.heads[id] || []).includes(acc.id));
  if (!commander && !headOf.length) return json({ error: "unauthorized" }, 401);
  const accs = await loadAccounts();
  const view = async () => {
    const rec = await loadContentRecord(req);
    const members = rec ? getMembers(rec.content) : [];
    const pub = (a) => ({ id: a.id, display: a.display, rank: a.rank || "" });
    return json({
      wings: LSPD_WINGS.map(([id, name]) => ({ id, name })),
      me: { commander, headOf },
      heads: Object.fromEntries(LSPD_WING_IDS.map((id) => [id, (w.heads[id] || []).map((aid) => accs.list.find((a) => a.id === aid)).filter(Boolean).map(pub)])),
      holders: Object.fromEntries(LSPD_WING_IDS.map((id) => [id, Object.entries(w.members).filter(([, m]) => m && m[id]).map(([mid, m]) => {
        const mm = members.find((x) => x.id === mid);
        return mm ? { memberId: mid, name: mm.name, rank: mm.rank, badge: mm.badge, by: m[id].by || "", at: m[id].at || "" } : null;
      }).filter(Boolean)])),
      accounts: commander ? accs.list.filter((a) => !accPerms(a).has("site")).map(pub) : [],
    });
  };
  if (req.method === "GET" && !sub) return view();
  if (req.method !== "PUT") return json({ error: "not_found" }, 404);
  let body = {};
  try { body = await req.json(); } catch {}
  const wing = norm(body.wing);
  if (!LSPD_WING_IDS.includes(wing)) return json({ error: "bad_wing" }, 400);
  const on = !!body.on;
  if (sub === "heads") {
    if (!commander) return json({ error: "unauthorized" }, 401);
    const a = accs.list.find((x) => x.id === norm(body.accountId));
    if (!a) return json({ error: "not_found" }, 404);
    const list = new Set(w.heads[wing] || []);
    if (on) list.add(a.id); else list.delete(a.id);
    w.heads[wing] = [...list];
    await saveLspdWings(w);
    return view();
  }
  if (sub === "give") {
    if (!headOf.includes(wing)) return json({ error: "not_head" }, 403);
    const rec = await loadContentRecord(req);
    const m = rec ? getMembers(rec.content).find((x) => x.id === norm(body.memberId)) : null;
    if (!m) return json({ error: "bad_member" }, 400);
    const map = (w.members[m.id] ||= {});
    if (on) map[wing] = { by: (await actorOf(req)).name, at: new Date().toISOString() };
    else delete map[wing];
    if (!Object.keys(map).length) delete w.members[m.id];
    await saveLspdWings(w);
    return view();
  }
  return json({ error: "not_found" }, 404);
}

// ===================== الإعلانات (للعساكر فقط، ينشر فيها من عنده صلاحية «announce») =====================
const annStore = () => getStore({ name: "lspd-announce", consistency: "strong" });
async function handleAnnouncements(req, id) {
  const p = await permsOf(req);
  if (!p) return json({ error: "unauthorized" }, 401);
  const st = annStore();
  const canPost = p.has("site") || p.has("announce");
  if (req.method === "GET" && !id) return json({ canPost, items: (await listBy(st, "an-")).slice(0, 100) });
  const actor = await actorOf(req);
  if (req.method === "DELETE" && id) {
    const it = await st.get(id, { type: "json" }).catch(() => null);
    if (!it) return json({ error: "not_found" }, 404);
    if (!(p.has("site") || (actor.id && it.byId === actor.id))) return json({ error: "not_owner" }, 403);
    await st.delete(id);
    return json({ ok: true });
  }
  if (req.method !== "POST" || id) return json({ error: "not_found" }, 404);
  if (!canPost) return json({ error: "unauthorized" }, 401);
  const raw = await req.text();
  if (raw.length > 6_000_000) return json({ error: "too_large" }, 413);
  let body = {};
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400); }
  const title = norm(body.title).slice(0, 120);
  const text = String(body.text ?? "").trim().slice(0, 3000);
  if (title.length < 3) return json({ error: "bad_title" }, 400);
  if (text.length < 3) return json({ error: "bad_text" }, 400);
  if (!(await rateLimit(req, "announce", 30, 60 * 60 * 1000))) return json({ error: "rate_limited" }, 429);
  let image = "";
  if (body.image) { const img = await saveProofImage(body.image); if (img.error) return json({ error: img.error }, img.error === "too_large" ? 413 : 400); image = img.id; }
  const it = { id: newId("an"), at: new Date().toISOString(), by: actor.name, byId: actor.id, title, text, image };
  await st.setJSON(it.id, it);
  return json({ ok: true, item: it });
}

// ===================== الفصل (من الشؤون، مع سبب) =====================
// ينشال العسكري من جدول الأفراد (تبقى الخانة فاضية بشارتها ورتبتها)، وتنشال منه ونقات LSPD،
// وحسابه (إن وجد) يفقد كل صلاحياته وفِرقه ورئاسة الونقات.
const dismissStore = () => getStore({ name: "lspd-dismissals", consistency: "strong" });
async function handleDismiss(req) {
  if (!(await anyPerm(req, "rosterDel", "site"))) return json({ error: "unauthorized" }, 401);
  if (req.method === "GET") return json({ list: (await listBy(dismissStore(), "x-")).filter((x) => !x.undone).slice(0, 300) });
  if (req.method !== "POST") return json({ error: "not_found" }, 404);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const reason = String(body.reason ?? "").trim().slice(0, 600);
  if (reason.length < 3) return json({ error: "no_reason" }, 400);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const m = getMembers(content).find((x) => x.id === norm(body.memberId));
  if (!m) return json({ error: "bad_member" }, 400);
  const accs = await loadAccounts();
  const linked = accs.list.filter((a) => (memberOfAccount(content, a) || {}).id === m.id);
  const isSite = await can(req, "site");
  if (!isSite && linked.some((a) => accPerms(a).has("site"))) return json({ error: "protected" }, 409);
  const me = accountIdOf(req);
  if (me && linked.some((a) => a.id === me)) return json({ error: "self" }, 409);
  const by = (await actorOf(req)).name, at = new Date().toISOString();
  // لقطة من صلاحيات/فرق كل حساب مرتبط قبل سحبها، عشان نقدر نرجّعها بالكامل لو انلغى الفصل لاحقاً
  const accountsSnapshot = linked.map((a) => ({ id: a.id, perms: [...(a.perms || [])], role: a.role, wings: a.wings ? { ...a.wings } : undefined, teams: Array.isArray(a.teams) ? [...a.teams] : undefined }));
  // 1) إفراغ خانته في الجدول + معرّف جديد للخانة (عشان نقاطه وسجله ما تنتقل لغيره)
  let max = 0;
  for (const b of blocksOf(content)) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) max = Math.max(max, Number(n[1])); }
  for (const t of rosterTables(content)) {
    const i = (t.prog || []).findIndex((p) => p && String(p.id) === m.id);
    if (i < 0) continue;
    const ki = colIdx(t, "الرتبة", 2), bi = colIdx(t, "الشارة", 0);
    t.rows[i] = (t.rows[i] || []).map((v, k) => (k === ki || k === bi ? v : ""));
    t.prog[i] = { id: "m" + ++max, v: 0, m: Number(t.prog[i].m) || 0 };
  }
  const version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("content", { version, updatedAt: at, content });
  // 2) ونقات LSPD + رئاسة الونقات
  const w = await loadLspdWings();
  delete w.members[m.id];
  for (const id of LSPD_WING_IDS) w.heads[id] = (w.heads[id] || []).filter((aid) => !linked.some((a) => a.id === aid));
  await saveLspdWings(w);
  // 3) الحساب: يفقد كل الصلاحيات والفِرق
  for (const a of linked) { a.perms = []; a.role = "custom"; delete a.wings; delete a.teams; delete a.memberId; a.dismissed = { at, by, reason }; }
  if (linked.length) await site().setJSON("affairs-accounts", accs);
  // بوت الديسكورد: ما يسوي كيك (بطلب صريح) — بس يشيل رول رتبته ويعطيه رول "Fired" بدلها، صامت الفشل
  for (const a of linked) if (a.discordId) await discordMarkFired(a.discordId, m.rank);
  // بوت الديسكورد: إعلان الفصل بروم مخصّص (إن ضُبط) — صامت الفشل بالكامل
  await discordAnnounceFire({
    actorAcc: await accountOf(req), actorName: by, memberName: m.name,
    memberDiscordId: (linked.find((a) => a.discordId) || {}).discordId || "", reason,
  });
  // 4) إجازاته المقبولة تنتهي
  for (const v of await listBy(leaveStore(), "v-")) {
    if (v.status === "approved" && v.member && v.member.id === m.id) { v.status = "ended"; v.endedBy = by; v.endedAt = at; await leaveStore().setJSON(v.id, v); }
  }
  await rebuildLeaveMarks();
  const r = { id: newId("x"), at, by, member: strip(m), reason, accounts: linked.map((a) => a.display), accountsSnapshot };
  await dismissStore().setJSON(r.id, r);
  return json({ ok: true, record: r, version });
}

// إلغاء الفصل: يرجّع العسكري بنفس اسمه وشارته ورتبته (ونفس معرّفه، فيرجع له سجل نقاطه وستريكاته القديم كامل)،
// ويرجّع لحساباته المرتبطة صلاحياتها وفِرقها وونقاتها كما كانت قبل الفصل. يختفي من «سجل الفصل» بعدها (بدون أثر).
async function handleDismissUndo(req, id) {
  if (!(await anyPerm(req, "rosterDel", "site"))) return json({ error: "unauthorized" }, 401);
  const st = dismissStore();
  const r = await st.get(id, { type: "json" }).catch(() => null);
  if (!r) return json({ error: "not_found" }, 404);
  if (r.undone) return json({ error: "already_undone" }, 409);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const table = tableForRank(content, r.member.rank);
  if (!table) return json({ error: "no_table" }, 409);
  const ni = colIdx(table, "الاسم", 1), ki = colIdx(table, "الرتبة", 2), bi = colIdx(table, "الشارة", 0);
  table.prog = Array.isArray(table.prog) ? table.prog : [];
  let idx = table.rows.findIndex((row, i) => row && !norm(row[ni]) && norm(row[ki]) === r.member.rank && norm(row[bi]) === norm(r.member.badge) && table.prog[i] && table.prog[i].id);
  if (idx < 0) idx = table.rows.findIndex((row, i) => row && !norm(row[ni]) && norm(row[ki]) === r.member.rank && table.prog[i] && table.prog[i].id);
  if (idx >= 0) {
    table.rows[idx][ni] = r.member.name;
    if (!norm(table.rows[idx][bi])) table.rows[idx][bi] = r.member.badge || nextBadge(content, table, r.member.rank) || "—";
    table.prog[idx] = { id: r.member.id, v: 0, m: Number(table.prog[idx].m) || 100 };
  } else {
    const row = table.columns.map(() => "");
    row[ni] = r.member.name; row[ki] = r.member.rank; row[bi] = r.member.badge || nextBadge(content, table, r.member.rank) || "—";
    table.rows.push(row);
    table.prog.push({ id: r.member.id, v: 0, m: 100 });
  }
  const version = Math.max((rec.version || 0) + 1, Date.now());
  await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
  if (Array.isArray(r.accountsSnapshot) && r.accountsSnapshot.length) {
    const accs = await loadAccounts();
    for (const snap of r.accountsSnapshot) {
      const a = accs.list.find((x) => x.id === snap.id);
      if (!a) continue;
      a.perms = Array.isArray(snap.perms) ? snap.perms : [];
      a.role = snap.role || "custom";
      if (snap.wings) a.wings = snap.wings; else delete a.wings;
      if (Array.isArray(snap.teams)) a.teams = snap.teams; else delete a.teams;
      a.memberId = r.member.id;
      delete a.dismissed;
    }
    await site().setJSON("affairs-accounts", accs);
    // بوت الديسكورد: يشيل رول "Fired" ويرجّع رول رتبته — صامت الفشل
    for (const snap of r.accountsSnapshot) {
      const a = accs.list.find((x) => x.id === snap.id);
      if (a && a.discordId) await discordUnmarkFired(a.discordId, r.member.rank);
    }
  }
  r.undone = { at: new Date().toISOString(), by: (await actorOf(req)).name };
  await st.setJSON(id, r);
  return json({ ok: true, version });
}

// ملف العسكري: اسمه داخل الرول، نقاطه، ستريكاته الفعّالة، وما صار له — بدون ديسكورد ولا اسم دخول حسابه.
// الستريكات والسجلات الملغاة تُستبعد بالكامل (ما تبين كأنها صارت).
async function handleMemberProfile(req, memberId) {
  if (!(await anyPerm(req, "rosterAdd", "reports", "strikes", "site"))) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const m = getMembers(rec.content).find((x) => x.id === norm(memberId));
  if (!m) return json({ error: "bad_member" }, 400);
  const ledger = await loadLedger();
  const L = ledger.data[m.id] || { pts: 0, strikes: [] };
  const cancelledIds = new Set((L.strikes || []).filter((s) => s.status === "cancelled").map((s) => s.id));
  const strikes = (L.strikes || []).filter((s) => s.status !== "cancelled").map((s) => ({ id: s.id, code: s.code, text: s.text, reason: s.reason, at: s.at, levelLabel: s.levelLabel, no: s.no, penaltyText: s.penaltyText, by: s.by }));
  const hist = (await historyOf(m.id, ledger)).filter((e) => e.kind !== "strike-cancel" && !(e.kind === "strike" && cancelledIds.has(e.ref)));
  const accs = await loadAccounts();
  const acc = accs.list.find((a) => a.memberId === m.id);
  const ROLE_LABELS = { chief: "رئيس الشرطة", affairs: "الشؤون", academy: "الأكاديمية", units: "الفرق الخاصة", justice: "وزارة العدل", detective: "Detective", custom: "صلاحيات مخصّصة" };
  const isSite = await can(req, "site");
  const account = acc
    ? { roleLabel: ROLE_LABELS[acc.role] || "صلاحيات مخصّصة", perms: [...accPerms(acc)], rank: acc.rank || "", customPerms: Array.isArray(acc.customPerms) ? acc.customPerms : [], reqTeams: Array.isArray(acc.reqTeams) ? acc.reqTeams : [], reqAccounts: !!acc.reqAccounts, position: POSITION_KEYS.includes(normPosition(acc.position)) ? normPosition(acc.position) : "", responsibility: POSITION_LABEL[normPosition(acc.position)] || "", ...(isSite ? { id: acc.id, wings: wingRoles(acc, accPerms(acc)) || {}, discordId: acc.discordId || "", discordUsername: acc.discordUsername || "" } : {}) }
    : null;
  return json({ member: m, points: r2(L.pts || 0), strikes, history: hist, account, canManage: isSite });
}

// الشؤون: سجل نقاط أي عسكري
async function handlePointsLog(req, memberId) {
  if (!(await anyPerm(req, "reports", "strikes", "site"))) return json({ error: "unauthorized" }, 401);
  return json({ history: await historyOf(memberId, await loadLedger()) });
}

// ===================== تكامل بوت الديسكورد =====================
// الفكرة: كل عسكري يربط حسابه بالديسكورد مرة وحدة (زر "ربط حساب الديسكورد" وهو مسجّل دخول بالموقع) عبر
// OAuth2 الرسمي من ديسكورد نفسه — فنحصل آيديه الرقمي الحقيقي المؤكّد (وليس اسم مكتوب يدوياً ممكن يكون غلط
// أو مزيّف). من تلك اللحظة، أي إجراء يصير على حسابه بالموقع (ترقية/تنزيل، فصل) يستخدم هذا الآيدي المحفوظ
// لتنفيذ نفس الشي بالديسكورد عبر البوت. التوكنات (البوت + العميل) بمتغيرات البيئة فقط (ما تُحفظ أي سر بالكود
// ولا بقاعدة البيانات)؛ أما الإعدادات غير الحساسة (معرّف السيرفر + جدول الرتبة↔الرول) فتُحفظ بمخزن الموقع
// نفسه عبر «discord-config» ويضبطها الأدمن فقط — وتبدأ "enabled:false" افتراضياً فلا يسوّي البوت أي إجراء
// حقيقي إلى أن يُفعَّل صراحة على سيرفر محدَّد بالآيدي.
function discordBotToken() { return getEnv("DISCORD_BOT_TOKEN"); }
function discordClientId() { return getEnv("DISCORD_CLIENT_ID"); }
function discordClientSecret() { return getEnv("DISCORD_CLIENT_SECRET"); }
function discordRedirectUri() { return getEnv("DISCORD_REDIRECT_URI"); }

// نداء عام لـ Discord REST API بتوكن البوت — يُستخدم لكل العمليات الإدارية (كيك/رول/نيكنيم/رسالة خاصة).
// لا يرمي استثناء أبداً (يرجّع null عند أي فشل) حتى ما ينكسر أي إجراء أساسي بالموقع (ترقية/فصل) بسبب مشكلة
// بالديسكورد (توكن منتهي، صلاحية ناقصة للبوت، السيرفر غير موجود، إلخ) — نسجّل الخطأ بالكونسول فقط.
async function discordApi(path, method, body) {
  const token = discordBotToken();
  if (!token) return null;
  try {
    const r = await fetch(`https://discord.com/api/v10/${path}`, {
      method: method || "GET",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (r.status === 204) return { ok: true };
    const data = await r.json().catch(() => null);
    if (!r.ok) { console.error("discordApi", method, path, r.status, data); return null; }
    return data;
  } catch (e) { console.error("discordApi failed", method, path, e); return null; }
}

async function loadDiscordConfig() {
  const rec = await site().get("discord-config", { type: "json" }).catch(() => null);
  const base = { enabled: false, guildId: "", roleMap: {}, firedRoleId: "", promoteChannelId: "", strikeChannelId: "", fireChannelId: "", wingRoleMap: {}, positionRoleMap: {} };
  return rec && typeof rec === "object" ? { ...base, ...rec } : base;
}
async function saveDiscordConfig(cfg) { await site().setJSON("discord-config", cfg); }

// إعدادات الربط (أدمن فقط): تفعيل/تعطيل، معرّف السيرفر، جدول الرتبة (بالاسم كما بجدول الأفراد) إلى آيدي
// الرول، وآيدي رول "Fired" (يُعطى للحساب بدل أي كيك عند الفصل بالموقع — بطلب صريح من العميل).
async function handleDiscordConfig(req) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  if (req.method === "GET") return json({ config: await loadDiscordConfig(), clientConfigured: !!(discordBotToken() && discordClientId()) });
  if (req.method !== "PUT") return json({ error: "not_found" }, 404);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const cfg = {
    enabled: !!body.enabled,
    guildId: /^\d{5,25}$/.test(String(body.guildId || "")) ? String(body.guildId) : "",
    roleMap: body.roleMap && typeof body.roleMap === "object" && !Array.isArray(body.roleMap)
      ? Object.fromEntries(Object.entries(body.roleMap).filter(([k, v]) => k && /^\d{5,25}$/.test(String(v))).map(([k, v]) => [norm(k), String(v)]))
      : {},
    firedRoleId: /^\d{5,25}$/.test(String(body.firedRoleId || "")) ? String(body.firedRoleId) : "",
    promoteChannelId: /^\d{5,25}$/.test(String(body.promoteChannelId || "")) ? String(body.promoteChannelId) : "",
    strikeChannelId: /^\d{5,25}$/.test(String(body.strikeChannelId || "")) ? String(body.strikeChannelId) : "",
    fireChannelId: /^\d{5,25}$/.test(String(body.fireChannelId || "")) ? String(body.fireChannelId) : "",
    wingRoleMap: body.wingRoleMap && typeof body.wingRoleMap === "object" && !Array.isArray(body.wingRoleMap)
      ? Object.fromEntries(Object.entries(body.wingRoleMap).filter(([k, v]) => /^[a-z0-9_-]{1,24}$/.test(String(k)) && /^\d{5,25}$/.test(String(v))).map(([k, v]) => [String(k), String(v)]))
      : {},
    positionRoleMap: body.positionRoleMap && typeof body.positionRoleMap === "object" && !Array.isArray(body.positionRoleMap)
      ? Object.fromEntries(Object.entries(body.positionRoleMap).filter(([k, v]) => POSITION_KEYS.includes(String(k)) && /^\d{5,25}$/.test(String(v))).map(([k, v]) => [String(k), String(v)]))
      : {},
  };
  await saveDiscordConfig(cfg);
  return json({ config: cfg });
}

// تحديث يدوي (بزر "تحديث من الديسكورد الآن"): يقرأ أعضاء السيرفر وروله الحالية من ديسكورد نفسه، ولكل حساب
// بالموقع مربوط فعلياً بديسكورد (discordId — لا يربط إلا بعد تسجيل دخول حقيقي بالموقع) يحدّد "position" المطابق
// حسب positionRoleMap، ويضبطه أو يشيله تلقائياً (بالضبط مثل روله الحالي بالديسكورد — لا أكثر ولا أقل).
// ملاحظة: يتطلب تفعيل "Server Members Intent" لبوت الديسكورد من بوابة المطورين (Bot ← Privileged Gateway Intents).
async function handleDiscordSyncPositions(req) {
  if (!(await can(req, "site"))) return json({ error: "unauthorized" }, 401);
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.guildId) return json({ error: "not_configured" }, 400);
  const map = cfg.positionRoleMap || {};
  const posForRole = {};
  for (const [pos, roleId] of Object.entries(map)) if (roleId) posForRole[roleId] = pos;
  if (!Object.keys(posForRole).length) return json({ error: "no_position_roles" }, 400);
  let members = [];
  let after = "0";
  for (let i = 0; i < 10; i++) {
    const batch = await discordApi(`guilds/${cfg.guildId}/members?limit=1000&after=${after}`);
    if (!Array.isArray(batch) || !batch.length) break;
    members = members.concat(batch);
    if (batch.length < 1000) break;
    after = batch[batch.length - 1].user.id;
  }
  if (!members.length) return json({ error: "discord_failed" }, 502);
  const roleOfDiscordId = new Map();
  for (const m of members) {
    if (!m || !m.user || !m.user.id) continue;
    const found = POSITION_KEYS.find((pos) => (m.roles || []).includes(map[pos]));
    if (found) roleOfDiscordId.set(m.user.id, found);
  }
  const accs = await loadAccounts();
  let updated = 0;
  const details = [];
  let wHeads = null;
  let wingsChanged = false;
  for (const a of accs.list) {
    if (!a.discordId) continue;
    const next = roleOfDiscordId.get(a.discordId) || "";
    const prev = POSITION_KEYS.includes(normPosition(a.position)) ? normPosition(a.position) : "";
    if (next === prev) continue;
    if (next) a.position = next; else delete a.position;
    updated++;
    if (POSITION_LSPD_WING[prev] || POSITION_LSPD_WING[next]) {
      if (!wHeads) wHeads = await loadLspdWings();
      syncPositionWingHead(wHeads, a.id, prev, next);
      wingsChanged = true;
    }
    details.push(`${a.display}: ${POSITION_LABEL[prev] || "—"} ← ${POSITION_LABEL[next] || "بدون مسؤولية"}`);
  }
  if (updated) await site().setJSON("affairs-accounts", accs);
  if (wingsChanged) await saveLspdWings(wHeads);
  return json({ ok: true, updated, details, accounts: accs.list.map(pubAcc) });
}

// رابط Discord OAuth2 (identify فقط — بدون إيميل ولا أي معلومة حساسة) يفتحه العسكري وهو مسجّل دخول بالموقع.
async function handleDiscordOAuthUrl(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  const cid = discordClientId(), redirect = discordRedirectUri();
  if (!cid || !redirect) return json({ error: "not_configured" }, 503);
  const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(cid)}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&scope=identify`;
  return json({ url });
}

// نفس رابط OAuth2 أعلاه، لكن بدون شرط تسجيل الدخول — يُستخدم من نموذج «طلب إنشاء حساب» نفسه (الشخص أصلاً
// ما عنده حساب بالموقع بعد، فما نقدر نطلب منه تسجيل دخول أول). يفتح نافذة موافقة ديسكورد الحقيقية فقط (identify).
async function handleDiscordOAuthUrlSignup(req) {
  const cid = discordClientId(), redirect = discordRedirectUri();
  if (!cid || !redirect) return json({ error: "not_configured" }, 503);
  const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(cid)}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&scope=identify`;
  return json({ url });
}

// يبادل code (بعد موافقة الشخص على discord.com) بآيدي/يوزرنيم ديسكورده الحقيقيين — بدون أي حساب بالموقع ولا
// أي تخزين دائم. يُصدر توكن مؤقت (verifyToken) يُستخدم مرة واحدة فقط بطلب إنشاء الحساب (handleSignupSubmit)
// — هذا يمنع أي شخص من "تزوير" آيدي ديسكورد ثاني بمجرد كتابة نص؛ لازم موافقة OAuth2 فعلية حقيقية من نفسه.
async function handleDiscordIdentify(req) {
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const code = String(body.code || "");
  if (!code) return json({ error: "bad_code" }, 400);
  const cid = discordClientId(), secret = discordClientSecret(), redirect = discordRedirectUri();
  if (!cid || !secret || !redirect) return json({ error: "not_configured" }, 503);
  let tok = null;
  try {
    const r = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cid, client_secret: secret, grant_type: "authorization_code", code, redirect_uri: redirect }),
    });
    tok = await r.json().catch(() => null);
    if (!r.ok || !tok || !tok.access_token) { console.error("discord/identify token_exchange_failed", r.status, JSON.stringify(tok), "redirect_uri_used=", redirect); return json({ error: "oauth_failed" }, 400); }
  } catch (e) { console.error("discord/identify token_exchange_exception", String(e)); return json({ error: "oauth_failed" }, 400); }
  let me = null;
  try {
    const r = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${tok.access_token}` } });
    me = await r.json().catch(() => null);
    if (!r.ok || !me || !me.id) { console.error("discord/identify userinfo_failed", r.status, JSON.stringify(me)); return json({ error: "oauth_failed" }, 400); }
  } catch (e) { console.error("discord/identify userinfo_exception", String(e)); return json({ error: "oauth_failed" }, 400); }
  const discordUsername = me.username + (me.discriminator && me.discriminator !== "0" ? "#" + me.discriminator : "");
  const verifyToken = newId("dv");
  await discordVerifyStore().setJSON(verifyToken, { at: new Date().toISOString(), discordId: me.id, discordUsername });
  return json({ ok: true, verifyToken, discordUsername });
}

// الخطوة الثانية: الموقع يستلم code من ديسكورد (بعد موافقة العسكري) ويبادله بآيدي/يوزرنيم الديسكورد الحقيقيين،
// ويربطهم بحسابه بالموقع. أول ربط لأي حساب يُرسل له رسالة خاصة ترحيبية فيها يوزره بالموقع (كلمة السر ما نقدر
// نرسلها لأننا لا نحتفظ بها كنص صريح أبداً — فقط هاش — فيُطلب منه يسجّل دخول بنفس الكلمة اللي اختارها هو).
async function handleDiscordLink(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const code = String(body.code || "");
  if (!code) return json({ error: "bad_code" }, 400);
  const cid = discordClientId(), secret = discordClientSecret(), redirect = discordRedirectUri();
  if (!cid || !secret || !redirect) return json({ error: "not_configured" }, 503);
  let tok = null;
  try {
    const r = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cid, client_secret: secret, grant_type: "authorization_code", code, redirect_uri: redirect }),
    });
    tok = await r.json().catch(() => null);
    if (!r.ok || !tok || !tok.access_token) { console.error("discord/link token_exchange_failed", r.status, JSON.stringify(tok), "redirect_uri_used=", redirect); return json({ error: "oauth_failed" }, 400); }
  } catch (e) { console.error("discord/link token_exchange_exception", String(e)); return json({ error: "oauth_failed" }, 400); }
  let me = null;
  try {
    const r = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${tok.access_token}` } });
    me = await r.json().catch(() => null);
    if (!r.ok || !me || !me.id) { console.error("discord/link userinfo_failed", r.status, JSON.stringify(me)); return json({ error: "oauth_failed" }, 400); }
  } catch (e) { console.error("discord/link userinfo_exception", String(e)); return json({ error: "oauth_failed" }, 400); }
  const accs = await loadAccounts();
  if (accs.list.some((a) => a.id !== acc.id && a.discordId === me.id)) return json({ error: "discord_taken" }, 409);
  const live = accs.list.find((a) => a.id === acc.id);
  if (!live) return json({ error: "unauthorized" }, 401);
  const firstLink = !live.discordId;
  live.discordId = me.id;
  live.discordUsername = me.username + (me.discriminator && me.discriminator !== "0" ? "#" + me.discriminator : "");
  live.discordAvatar = me.avatar || "";
  await site().setJSON("affairs-accounts", accs);
  // مزامنة جوجل شيتس: الحساب ربط ديسكورده الحين — نحدّث اسم المستخدم وآيدي الديسكورد بالجدول الخارجي
  if (live.memberId) {
    const recD = await loadContentRecord(req);
    const snapD = recD ? rosterSnapshot(recD.content, live.memberId) : null;
    if (snapD) await sheetSyncPush({ badge: snapD.badge, name: snapD.name, discord: live.discordUsername || "", discordId: live.discordId || "" });
  }
  if (firstLink) {
    await discordApi(`users/@me/channels`, "POST", { recipient_id: me.id }).then((dm) => dm && dm.id && discordApi(`channels/${dm.id}/messages`, "POST", {
      content: `مرحباً ${live.display} 👋\nتم ربط حسابك بالديسكورد بنجاح ✓\nاسم المستخدم حقك بموقع LSPD: **${live.username}**\nسجّل دخولك بنفس كلمة المرور اللي اخترتها عند التسجيل.`,
    }));
  }
  return json({ ok: true, discordUsername: live.discordUsername });
}

async function handleDiscordUnlink(req) {
  const acc = await accountOf(req);
  if (!acc) return json({ error: "unauthorized" }, 401);
  const accs = await loadAccounts();
  const live = accs.list.find((a) => a.id === acc.id);
  if (!live) return json({ error: "unauthorized" }, 401);
  delete live.discordId; delete live.discordUsername; delete live.discordAvatar;
  await site().setJSON("affairs-accounts", accs);
  return json({ ok: true });
}

// --- إجراءات البوت الفعلية (تُستدعى من نقاط أخرى بالكود: الفصل والترقية) ---
// كل دالة هنا "صامتة الفشل" عمداً: لو الإعداد مو مفعّل، أو الحساب غير مربوط، أو فشل نداء الديسكورد لأي سبب،
// الإجراء الأساسي بالموقع (الفصل/الترقية) يكمل طبيعياً بدون أي تأثير — الديسكورد طبقة إضافية فقط لا شرط أساسي.
// الفصل بالموقع ما يسوي كيك — يشيل رول رتبته الحالية (إن وجدت بالجدول) ويعطيه رول "Fired" بدلها.
async function discordMarkFired(discordId, rank) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.guildId || !discordId) return;
  const rankRole = cfg.roleMap[norm(rank)];
  if (rankRole) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${rankRole}`, "DELETE");
  if (cfg.firedRoleId) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${cfg.firedRoleId}`, "PUT");
}
// إلغاء الفصل: يشيل رول "Fired" ويرجّع رول رتبته (نفس الرتبة اللي كان فيها وقت الفصل).
async function discordUnmarkFired(discordId, rank) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.guildId || !discordId) return;
  if (cfg.firedRoleId) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${cfg.firedRoleId}`, "DELETE");
  const rankRole = cfg.roleMap[norm(rank)];
  if (rankRole) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${rankRole}`, "PUT");
}
// نيكنيم بصيغة "اليونت | الاسم" (اليونت أقصى اليسار، فاصل |) — يقص من الاسم إذا زاد عن حد 32 حرف لديسكورد
// (يحافظ على اسم اليونت كاملاً قدر الإمكان). ما فيه يونت ← الاسم فقط بدون فاصل.
function discordNickFor(unitName, name) {
  const u = String(unitName || "").trim();
  const n = String(name || "").trim();
  if (!u) return n.slice(0, 32);
  const sep = " | ";
  const full = u + sep + n;
  if (full.length <= 32) return full;
  const avail = 32 - u.length - sep.length;
  return avail > 1 ? u + sep + n.slice(0, avail) : full.slice(0, 32);
}
// اسم أول ونق (فرقة خاصة: SWAT / Gang Unit / Detective / …) العضو منتسب له فعلياً، أو "" إن ماكان منتسب لأي
// ونق (أو كان أدمن كامل الصلاحيات، اللي ماله ونق واحد محدد). يُستخدم فقط لتكوين نيكنيم الديسكورد.
async function primaryUnitNameOf(acc) {
  if (!acc) return "";
  const roles = wingRoles(acc, accPerms(acc));
  if (!roles) return "";
  const ids = Object.keys(roles).filter((k) => k !== "*");
  if (!ids.length) return "";
  const wings = await loadWings();
  const w = wings.find((x) => x.id === ids[0]);
  return w ? w.name : "";
}
// مزامنة رول "اليونت" (الونق/الفرقة الخاصة: SWAT / Gang Unit / Detective / …) بالديسكورد فقط — بدون أي لمس
// للنيكنيم أبداً (النيكنيم يتغيّر فقط عند الترقية الفعلية، بطلب العميل صراحة). لما يُعطى عضو ونق بالموقع
// نضيف له رول الونق المطابق بالديسكورد (إن ضُبط بالجدول discord-config.wingRoleMap)، ولما يُسحب منه الونق
// نشيل الرول. صامتة الفشل بالكامل.
async function discordSyncWing(discordId, wingId, granted) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.guildId || !discordId) return;
  const roleId = (cfg.wingRoleMap || {})[wingId];
  if (!roleId) return;
  await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${roleId}`, granted ? "PUT" : "DELETE");
}
// خانة "اليونت/Squad" بجدول جوجل شيتس ← رول ديسكورد مطابق (عبر discord-config.wingRoleMap، نفس جدول
// "الونقات↔رول الديسكورد" بصفحة إعدادات الديسكورد بالأدمن). يدعم أسماء الأقسام الشائعة بالجدول المرجعي
// (S.W.A.T / Gang Unit / Above Squad / I.A / F.T.O) — لإضافة قسم جديد لاحقاً يكفي تعديل SHEET_SQUAD_IDS
// وربط اسمه هنا، ثم ضبط آيدي الرول المطابق له بصفحة إعدادات الديسكورد. القيمة "N/A" أو الفارغة = يشيل
// العضو من كل الأقسام. صامتة الفشل بالكامل — ما توقف أي تحديث ثاني بالويبهوك لو صارت مشكلة بالديسكورد.
const SHEET_SQUAD_IDS = ["swat", "gang", "detective", "ia", "fto", "abovesquad"];
function sheetSquadToWingId(label) {
  const v = lc(norm(label)).replace(/[.\s_-]+/g, "");
  if (!v || v === "na" || v === "n a") return "";
  const map = {
    swat: "swat", "s w a t": "swat",
    gangunit: "gang", gang: "gang",
    detective: "detective", investigations: "detective",
    ia: "ia", internalaffairs: "ia",
    fto: "fto", fieldtrainingofficer: "fto",
    abovesquad: "abovesquad", above: "abovesquad",
  };
  return map[v] || "";
}
async function syncSheetSquadToDiscord(squadLabel, discordId) {
  if (!discordId || !/^\d{5,25}$/.test(discordId)) return;
  const targetId = sheetSquadToWingId(squadLabel);
  for (const id of SHEET_SQUAD_IDS) await discordSyncWing(discordId, id, id === targetId);
}
// يتذكّر آخر آيدي ديسكورد شفناه بعمود الجدول لكل شارة — فقط عشان نعرف متى "أول مرة" ينربط آيدي جديد
// (أو يتغيّر لآيدي مختلف) حتى نرسل رسالة تأكيد الربط مرة وحدة، مو مع كل تعديل بسيط بنفس الصف.
const sheetDiscordLinkStore = () => getStore({ name: "lspd-sheet-discord-link", consistency: "strong" });
async function notifySheetDiscordLink(badge, name, discordId) {
  if (!discordId || !/^\d{5,25}$/.test(discordId)) return;
  const key = badge || lc(name);
  if (!key) return;
  const store = sheetDiscordLinkStore();
  const prev = await store.get(key, { type: "text" }).catch(() => null);
  if (prev === discordId) return; // نفس الآيدي اللي سبق وبلّغنا عنه — ما نكرر الرسالة
  await store.set(key, discordId);
  const who = name ? `\nالاسم: **${name}**` : "";
  await discordDM(discordId, `✅ تم ربط آيدي الديسكورد مع ملفك بموقع LSPD بنجاح.${who}\nراح تستلم إشعارات الموقع (ترقية/ستريك/يونت...) على هذا الحساب من الحين.`);
}
async function discordSyncRoleAndNick(discordId, fromRank, toRank, name, unitName) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.guildId || !discordId) return;
  const fromRole = cfg.roleMap[norm(fromRank)], toRole = cfg.roleMap[norm(toRank)];
  if (fromRole && fromRole !== toRole) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${fromRole}`, "DELETE");
  if (toRole) await discordApi(`guilds/${cfg.guildId}/members/${discordId}/roles/${toRole}`, "PUT");
  if (name) await discordApi(`guilds/${cfg.guildId}/members/${discordId}`, "PATCH", { nick: discordNickFor(unitName, name) });
}

// نفس تسميات أقسام الحسابات (مكرّرة محلياً هنا لأنها معرّفة أصلاً بنطاق دالة أخرى) — تُستخدم فقط كـ"منصب"
// يظهر بجانب منشن اللي سوى الترقية بإعلان الديسكورد، إذا ما كانت عنده رتبة مسجّلة بحسابه.
const DISCORD_ROLE_LABELS = { chief: "رئيس الشرطة", affairs: "الشؤون", academy: "الأكاديمية", units: "الفرق الخاصة", justice: "وزارة العدل", detective: "Detective", custom: "صلاحيات مخصّصة" };

// إعلان الترقية داخل روم مخصّص بالديسكورد يحدّده الأدمن (discord-config.promoteChannelId) — يمنشن اللي رقّى
// (مع منصبه/رتبته إن وجدت) واللي تّرقى (منشن إذا حسابه مربوط، وإلا اسمه نص فقط). صامت الفشل بالكامل.
async function discordAnnouncePromotion({ actorAcc, actorName, fromRank, toRank, promotedName, promotedDiscordId }) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.promoteChannelId) return;
  const byPart = actorAcc && actorAcc.discordId ? `<@${actorAcc.discordId}>` : `**${actorName}**`;
  const title = actorAcc ? norm(actorAcc.rank) || DISCORD_ROLE_LABELS[actorAcc.role] || "" : "";
  const byTitle = title ? ` (${title})` : "";
  const toPart = promotedDiscordId ? `<@${promotedDiscordId}>` : `**${promotedName}**`;
  const content = `📋 **ترقية جديدة**\n${byPart}${byTitle} رقّى ${toPart} من **${fromRank}** إلى **${toRank}** 🎖️`;
  await discordApi(`channels/${cfg.promoteChannelId}/messages`, "POST", { content });
}

// إعلان ستريك جديد داخل روم مخصّص بالديسكورد (discord-config.strikeChannelId) — يمنشن اللي أصدره واللي انستريك
// (منشن إذا حسابه مربوط، وإلا اسمه نص فقط)، مع بند الستريك وسببه. صامت الفشل بالكامل.
async function discordAnnounceStrike({ actorAcc, actorName, soldierName, soldierDiscordId, codes, reason }) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.strikeChannelId) return;
  const byPart = actorAcc && actorAcc.discordId ? `<@${actorAcc.discordId}>` : `**${actorName}**`;
  const title = actorAcc ? norm(actorAcc.rank) || DISCORD_ROLE_LABELS[actorAcc.role] || "" : "";
  const byTitle = title ? ` (${title})` : "";
  const toPart = soldierDiscordId ? `<@${soldierDiscordId}>` : `**${soldierName}**`;
  const codesTxt = (codes || []).join("، ");
  const content = `⚠️ **ستريك جديد**\n${byPart}${byTitle} سجّل ستريك على ${toPart}\nالبند: **${codesTxt}**\nالسبب: ${reason}`;
  await discordApi(`channels/${cfg.strikeChannelId}/messages`, "POST", { content });
}

// إعلان فصل داخل روم مخصّص بالديسكورد (discord-config.fireChannelId) — يمنشن اللي سوى الفصل واللي انفصل
// (منشن إذا حسابه مربوط، وإلا اسمه نص فقط)، مع السبب. صامت الفشل بالكامل.
async function discordAnnounceFire({ actorAcc, actorName, memberName, memberDiscordId, reason }) {
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled || !cfg.fireChannelId) return;
  const byPart = actorAcc && actorAcc.discordId ? `<@${actorAcc.discordId}>` : `**${actorName}**`;
  const title = actorAcc ? norm(actorAcc.rank) || DISCORD_ROLE_LABELS[actorAcc.role] || "" : "";
  const byTitle = title ? ` (${title})` : "";
  const toPart = memberDiscordId ? `<@${memberDiscordId}>` : `**${memberName}**`;
  const content = `🚫 **قرار فصل**\n${byPart}${byTitle} فصل ${toPart}\nالسبب: ${reason}`;
  await discordApi(`channels/${cfg.fireChannelId}/messages`, "POST", { content });
}

// رسالة خاصة (DM) للشخص نفسه بحسابه بالديسكورد — تُستخدم لإشعاره شخصياً بأي أمر يخصّه (ترقية/ستريك/إلخ)
// بالإضافة إلى إعلان الروم العام. صامتة الفشل بالكامل (لا تتطلب روم مُعيّن، فقط تفعيل الربط + ربط الحساب).
async function discordDM(discordId, content) {
  if (!discordId || !content) return;
  const cfg = await loadDiscordConfig();
  if (!cfg.enabled) return;
  const dm = await discordApi(`users/@me/channels`, "POST", { recipient_id: discordId });
  if (dm && dm.id) await discordApi(`channels/${dm.id}/messages`, "POST", { content });
}

// ===================== تكامل Google Sheets (مزامنة ثنائية مع جدول خارجي بـ Google Sheets) =====================
// الفكرة: يوجد جدول خارجي بجوجل (يديره الأدمن بخبرة قليلة بالتقنية) يحتوي أسماء الأفراد. نربطه بجدول الأفراد
// الداخلي بالموقع باتجاهين:
//  1) الموقع → الجدول: قبول حساب جديد / ترقية / تغيير يونت بالموقع يحدّث أو يضيف السطر المطابق بجدول جوجل
//     (نطابق بالشارة أولاً، وإلا بالاسم، وإلا نضيف سطر جديد).
//  2) الجدول → الموقع: سكربت صغير (Google Apps Script) مثبّت داخل الجدول نفسه يرسل أي تعديل (onEdit) إلى
//     رابط webhook هنا بالموقع، فيحدّث اسم العضو المطابق بالشارة أو يضيف عضواً جديداً بجدول رتبته بالموقع.
// ملاحظة مهمة: لا نغيّر "الرتبة" من هذا المسار على عضو موجود مسبقاً (تغيير الرتبة له منطق ترقية كامل
// بالموقع — شارة جديدة + سجل ترقيات + مزامنة ديسكورد) — فقط الاسم يتزامن على عضو موجود، تجنباً لأي تعارض.
// الإعدادات (GOOGLE_SA_EMAIL / GOOGLE_SA_KEY / GOOGLE_SHEET_ID / GOOGLE_SHEET_TAB / SHEET_SYNC_SECRET) تُحفظ
// بـ wrangler.jsonc (vars) بنفس أسلوب باقي إعدادات المشروع (مثل ADMIN_PASSWORD) حتى لا تُمسح عند كل نشر.
// كل الدوال هنا لا ترمي استثناء أبداً — فشل جوجل (توكن منتهي/صلاحية ناقصة/انقطاع شبكة) ما يكسر أي إجراء
// أساسي بالموقع (قبول حساب/ترقية) — فقط تسجيل بالكونسول.
function sheetCfg() {
  return {
    email: getEnv("GOOGLE_SA_EMAIL"), key: getEnv("GOOGLE_SA_KEY"),
    sheetId: getEnv("GOOGLE_SHEET_ID"), tab: getEnv("GOOGLE_SHEET_TAB") || "Sheet1",
    secret: getEnv("SHEET_SYNC_SECRET"),
  };
}
let _gTokenCache = null; // { token, exp } بالذاكرة فقط (يلغى مع كل Isolate جديد — غير حساس، بس توفير نداءات)
async function googleAccessToken() {
  const cfg = sheetCfg();
  if (!cfg.email || !cfg.key) return null;
  const now = Math.floor(Date.now() / 1000);
  if (_gTokenCache && _gTokenCache.exp > now + 30) return _gTokenCache.token;
  try {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const header = { alg: "RS256", typ: "JWT" };
    const claim = { iss: cfg.email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 };
    const unsigned = `${enc(header)}.${enc(claim)}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsigned);
    const pem = cfg.key.includes("\\n") ? cfg.key.replace(/\\n/g, "\n") : cfg.key;
    const sig = signer.sign(pem).toString("base64url");
    const jwt = `${unsigned}.${sig}`;
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(jwt)}`,
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data || !data.access_token) { console.error("googleAccessToken failed", r.status, data); return null; }
    _gTokenCache = { token: data.access_token, exp: now + (Number(data.expires_in) || 3600) };
    return data.access_token;
  } catch (e) { console.error("googleAccessToken error", e); return null; }
}
async function sheetsApi(pathAndQuery, method, body) {
  const token = await googleAccessToken();
  if (!token) return null;
  try {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${pathAndQuery}`, {
      method: method || "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) { console.error("sheetsApi", method, pathAndQuery, r.status, data); return null; }
    return data;
  } catch (e) { console.error("sheetsApi failed", method, pathAndQuery, e); return null; }
}
async function sheetReadAll() {
  const cfg = sheetCfg();
  if (!cfg.sheetId) return null;
  const data = await sheetsApi(`${cfg.sheetId}/values/${encodeURIComponent(cfg.tab)}!A1:M2000`, "GET");
  return data && Array.isArray(data.values) ? data.values : null;
}
// تخطيط أعمدة الجدول الحالي (نفس تصميم العميل، لا نغيّره): A فارغ | B=Badge | C=Name | D=Rank |
// E=Insignia(صورة) | F=Section | G=Responsibility | H=Points | I=Vacations | J=Squad's | K=Citizen ID |
// L=Discord Name | M=Copy User ID (منشن ديسكورد بصيغة <@ID> أو رقم خام).
// يحدّث/يضيف سطر بالجدول الخارجي. row: { badge, name, rank, section, discord, discordId } — أي حقل غير معرَّف (undefined) لا يُلمس.
async function sheetSyncPush(row) {
  try {
    const cfg = sheetCfg();
    if (!cfg.email || !cfg.key || !cfg.sheetId) return;
    if (!row || (!row.badge && !row.name)) return;
    const values = await sheetReadAll();
    if (!values) return;
    let rowIdx = -1;
    if (row.badge) rowIdx = values.findIndex((r) => norm(r && r[1]) === norm(row.badge));
    if (rowIdx < 0 && row.name) rowIdx = values.findIndex((r) => norm(r && r[2]) === norm(row.name));
    if (rowIdx >= 0) {
      const existing = values[rowIdx] || [];
      const next = existing.slice();
      while (next.length < 13) next.push("");
      if (row.badge !== undefined) next[1] = row.badge;
      if (row.name !== undefined) next[2] = row.name;
      if (row.rank !== undefined) next[3] = row.rank;
      if (row.section !== undefined) next[5] = row.section;
      if (row.discord !== undefined) next[11] = row.discord;
      if (row.discordId !== undefined) next[12] = row.discordId ? `<@${row.discordId}>` : "";
      const changed = next.some((v, i) => norm(v) !== norm(existing[i] || ""));
      if (!changed) return; // يمنع حلقة لا منتهية مع سكربت الجدول (onEdit يرد علينا بنفس القيم)
      const n = rowIdx + 1;
      await sheetsApi(`${cfg.sheetId}/values/${encodeURIComponent(cfg.tab)}!A${n}:M${n}?valueInputOption=RAW`, "PUT", { values: [next] });
    } else {
      const next = new Array(13).fill("");
      next[1] = row.badge || ""; next[2] = row.name || ""; next[3] = row.rank || ""; next[5] = row.section || ""; next[11] = row.discord || ""; next[12] = row.discordId ? `<@${row.discordId}>` : "";
      await sheetsApi(`${cfg.sheetId}/values/${encodeURIComponent(cfg.tab)}!A1:M1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, "POST", { values: [next] });
    }
  } catch (e) { console.error("sheetSyncPush error", e); }
}
// لقطة سريعة (شارة/اسم/رتبة) لعضو بجدول الأفراد الداخلي حسب memberId — تُستخدم لتعبئة sheetSyncPush.
function rosterSnapshot(content, memberId) {
  for (const t of rosterTables(content)) {
    const i = (t.prog || []).findIndex((p) => p && String(p.id) === String(memberId));
    if (i >= 0) {
      const ni = colIdx(t, "الاسم", 1), bi = colIdx(t, "الشارة", 0), ki = colIdx(t, "الرتبة", 2);
      return { badge: norm(t.rows[i][bi]), name: norm(t.rows[i][ni]), rank: norm(t.rows[i][ki]) };
    }
  }
  return null;
}
// ===== الاتجاه المعاكس: webhook من سكربت الجدول (Apps Script onEdit) إلى الموقع =====
// الحماية سر مشترك بالهيدر X-Sheet-Secret (مو جلسة أدمن — السكربت داخل جوجل ما يقدر يسجّل دخول بالموقع).
async function handleSheetWebhook(req) {
  const cfg = sheetCfg();
  if (!cfg.secret) return json({ error: "not_configured" }, 503);
  const given = req.headers.get("x-sheet-secret") || "";
  if (!given || given !== cfg.secret) return json({ error: "unauthorized" }, 401);
  let body = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const badge = norm(body.badge).slice(0, 20), name = norm(body.name).slice(0, 80);
  const rank = norm(body.rank).slice(0, 40);
  if (!name && !badge) return json({ ok: true, skipped: "empty_row" });
  // مزامنة "اليونت/Squad" من عمود الجدول مباشرة إلى رول الديسكورد (عبر البوت) — مستقلة تماماً عن تحديث
  // جدول الأفراد بالأسفل، وصامتة الفشل بالكامل (ما توقف حفظ الاسم/الرتبة لو صارت مشكلة بالديسكورد).
  const sheetDiscordId = norm(body.discordId);
  syncSheetSquadToDiscord(norm(body.unit || body.squad), sheetDiscordId).catch(() => {});
  // أول مرة تتعبّى خانة "آيدي الديسكورد" بالجدول لهذا الشخص (أو تتغيّر لآيدي مختلف) — يرسله البوت رسالة
  // خاصة تأكيد بإنه الربط صار، حتى الشخص (والأدمن) يتأكدون إن الموقع "شاف" الربط فعلاً. صامتة الفشل بالكامل.
  notifySheetDiscordLink(badge, name, sheetDiscordId).catch(() => {});
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 503);
  const content = rec.content;
  const tables = rosterTables(content);
  let found = null;
  if (badge) {
    for (const t of tables) {
      const bi = colIdx(t, "الشارة", 0);
      const i = (t.rows || []).findIndex((r) => norm(r && r[bi]) === badge);
      if (i >= 0) { found = { t, i }; break; }
    }
  }
  let changed = false;
  if (found) {
    const ni = colIdx(found.t, "الاسم", 1);
    if (name && norm(found.t.rows[found.i][ni]) !== name) { found.t.rows[found.i][ni] = name; changed = true; }
  } else if (name) {
    const alreadyByName = getMembers(content).some((m) => lc(m.name) === lc(name));
    if (!alreadyByName) {
      const table = rank ? tableForRank(content, rank) : null;
      if (table) {
        const ni = colIdx(table, "الاسم", 1), bi = colIdx(table, "الشارة", 0), ki = colIdx(table, "الرتبة", 2);
        const slot = pickSlot(content, table, rank, badge);
        if (!slot.error) {
          table.rows[slot.idx][ni] = name;
          if (slot.badge) table.rows[slot.idx][bi] = slot.badge;
          changed = true;
        } else {
          const row = (table.columns || []).map(() => "");
          row[ni] = name; row[ki] = rank; if (badge) row[bi] = badge;
          table.rows.push(row);
          table.prog = Array.isArray(table.prog) ? table.prog : [];
          let max = 0;
          for (const b of tables) for (const p of b.prog || []) { const n = /^m(\d+)$/.exec(String(p && p.id)); if (n) max = Math.max(max, Number(n[1])); }
          table.prog.push({ id: "m" + (max + 1), v: 0, m: 0 });
          changed = true;
        }
      }
      // إذا نص الرتبة بالجدول الخارجي ما كان مطابقاً لأي رتبة بجدول رتب الموقع، نتجاهل الإضافة التلقائية
      // (أفضل من إضافته بمكان خطأ) — يضيفه الأدمن يدوياً من لوحة التحكم، أو يصحح اسم الرتبة بالجدول الخارجي.
    }
  }
  if (changed) {
    const version = Math.max((rec.version || 0) + 1, Date.now());
    await site().setJSON("content", { version, updatedAt: new Date().toISOString(), content });
  }
  return json({ ok: true, changed });
}

function routeDiscord(req, path) {
  const m = req.method;
  if (path === "discord/config" && (m === "GET" || m === "PUT")) return handleDiscordConfig(req);
  if (path === "discord/sync-positions" && m === "POST") return handleDiscordSyncPositions(req);
  if (path === "discord/oauth-url" && m === "GET") return handleDiscordOAuthUrl(req);
  if (path === "discord/oauth-url-signup" && m === "GET") return handleDiscordOAuthUrlSignup(req);
  if (path === "discord/identify" && m === "POST") return handleDiscordIdentify(req);
  if (path === "discord/link" && m === "POST") return handleDiscordLink(req);
  if (path === "discord/unlink" && m === "POST") return handleDiscordUnlink(req);
  return null;
}

function routeExtra(req, path) {
  const m = req.method;
  if (path === "teams" && m === "POST") return handleTeams(req, "");
  let q = /^teams\/([a-z0-9_-]{1,24})$/.exec(path);
  if (q && m === "DELETE") return handleTeams(req, q[1]);
  if (path === "lspd-wings") return handleLspdWings(req, "");
  q = /^lspd-wings\/(heads|give)$/.exec(path);
  if (q) return handleLspdWings(req, q[1]);
  if (path === "announcements") return handleAnnouncements(req, "");
  q = /^announcements\/(an-\d{13}-[a-f0-9]{8})$/.exec(path);
  if (q) return handleAnnouncements(req, q[1]);
  if (path === "dismiss") return handleDismiss(req);
  { const x = /^dismiss\/(x-\d{13}-[a-f0-9]{8})\/undo$/.exec(path); if (x && req.method === "POST") return handleDismissUndo(req, x[1]); }
  { const x = /^member-profile\/([a-zA-Z0-9_-]{1,40})$/.exec(path); if (x && req.method === "GET") return handleMemberProfile(req, x[1]); }
  if (path === "leaves" && m === "POST") return handleLeaveSubmit(req);
  if (path === "leaves/mine" && m === "GET") return handleLeaveMine(req);
  if (path === "leaves/board" && m === "GET") return handleLeaveBoard(req);
  if (path === "leaves/list" && m === "GET") return handleLeaveList(req);
  let w = /^leaves\/(v-\d{13}-[a-f0-9]{8})\/(approve|reject|end)$/.exec(path);
  if (w && m === "POST") return handleLeaveDecide(req, w[1], w[2]);
  w = /^wings\/([a-z0-9_-]{1,24})\/access(?:\/([a-f0-9]{8}))?$/.exec(path);
  if (w) return handleWingAccess(req, w[1], w[2] || "");
  if (path === "cases" && m === "POST") return handleCaseSubmit(req);
  if (path === "cases/list" && m === "GET") return handleCaseList(req);
  let z = /^cases\/(k-\d{13}-[a-f0-9]{8})(?:\/(review|reject))?$/.exec(path);
  if (z && z[2] && m === "POST") return handleCaseDecide(req, z[1], z[2]);
  if (z && !z[2] && m === "DELETE") return handleCaseDecide(req, z[1], "delete");
  if (path === "detective" && m === "GET") return handleDetective(req, "", "");
  z = /^detective\/(inv|net)(?:\/([in]-\d{13}-[a-f0-9]{8}))?$/.exec(path);
  if (z) return handleDetective(req, z[1], z[2] || "");
  if (path === "mdt/me" && m === "GET") return handleMdtMe(req);
  if (path === "mdt" && m === "POST") return handleMdtSubmit(req);
  if (path === "mdt/list" && m === "GET") return handleMdtList(req);
  let y = /^mdt\/(d-\d{13}-[a-f0-9]{8})(?:\/(accept|reject))?$/.exec(path);
  if (y && y[2] === "accept" && m === "POST") return handleMdtAccept(req, y[1]);
  if (y && y[2] === "reject" && m === "POST") return handleMdtReject(req, y[1]);
  if (y && !y[2] && m === "DELETE") return handleMdtDelete(req, y[1]);
  y = /^points-log\/([A-Za-z0-9_-]{1,24})$/.exec(path);
  if (y && m === "GET") return handlePointsLog(req, y[1]);
  y = /^units\/([a-z0-9_-]{1,24})$/.exec(path);
  if (y && m === "PUT") return handleWingEdit(req, y[1]);
  if (path === "affairs-log" && m === "GET") return handleAffairsLog(req);
  // ميزة HR (توثيق الرتبة بصورة) أُلغيت بالكامل بطلب العميل — استُبدلت بـ"إصدار أمر استدعاء" (routeSummons بالأسفل).
  // الدوال القديمة (handleHrRanks/handleHrSubmit/...) تبقى بالكود بدون استدعاء، تجنباً لأي خطر غير ضروري بحذفها.
  if (path === "summons" || path.startsWith("summons/")) { const r = routeSummons(req, path); if (r) return r; }
  if (path === "affairs-stats" && m === "GET") return handleAffairsStats(req);
  if (path === "units" && (m === "GET" || m === "PUT")) return handleUnits(req);
  if (path === "justice/recipients" && m === "GET") return handleJusticeRecipients(req);
  if (path === "justice" && m === "POST") return handleJusticeSend(req);
  if (path === "justice" && m === "GET") return handleJusticeList(req);
  let jx = /^justice\/(j-\d{13}-[a-f0-9]{8})\/read$/.exec(path);
  if (jx && m === "POST") return handleJusticeRead(req, jx[1]);
  jx = /^secure-img\/([a-f0-9]{32})$/.exec(path);
  if (jx && m === "GET") return handleSecureImg(req, jx[1]);
  if (path === "accounts-relink" && m === "POST") return handleAccountsRelink(req);
  if (path === "sheet-webhook" && m === "POST") return handleSheetWebhook(req);
  return null;
}

// أداة صيانة لمرة واحدة (أدمن فقط): تمر على كل الحسابات اللي بدون ربط بالعسكري (memberId) وتحاول تربطها
// تلقائياً فقط إذا اسمها يطابق صف واحد بالضبط بجدول الأفراد (حرفياً أو بالتشابه القريب عبر memberOfAccount) —
// ما تخاطر بربط أي حساب اسمه متكرر على أكثر من صف. ترجع تقرير بعدد اللي انربطوا واللي لسا محتاجين ربط يدوي.
async function handleAccountsRelink(req) {
  if (!(await adminOk(req))) return json({ error: "unauthorized" }, 401);
  const rec = await loadContentRecord(req);
  if (!rec) return json({ error: "no_content" }, 409);
  const accs = await loadAccounts();
  const linkedNow = [], stillUnlinked = [];
  for (const a of accs.list) {
    if (a.memberId) continue;
    if (accPerms(a).has("site")) continue; // أدمن كامل الصلاحيات أصلاً ماله داعي يربط بعسكري
    let m = memberOfAccount(rec.content, a);
    if (!m) {
      const literalHits = getMembers(rec.content).filter((x) => lc(x.name) === lc(a.display));
      if (literalHits.length === 1) m = literalHits[0];
    }
    if (m) { a.memberId = m.id; linkedNow.push({ id: a.id, display: a.display, memberId: m.id }); }
    else stillUnlinked.push({ id: a.id, display: a.display });
  }
  if (linkedNow.length) await site().setJSON("affairs-accounts", accs);
  return json({ ok: true, linked: linkedNow, stillUnlinked });
}

export async function handle(req) {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "");
    const m = req.method;

    if (path === "content" && m === "GET") return await handleGetContent(url);
    if (path === "content" && m === "PUT") return await handlePutContent(req);
    if (path === "login" && m === "POST") return await handleLogin(req);
    if (path === "login-log" && m === "GET") return await handleLoginLog(req);
    if (path === "promotions" || path.startsWith("promotions")) return await routePromotions(req, path);
    { const r = routeTraining(req, path); if (r) return await r; }
    { const r = routeRequests(req, path); if (r) return await r; }
    if (path === "discord" || path.startsWith("discord/")) { const r = routeDiscord(req, path); if (r) return await r; }
    if (path === "me" && m === "GET") {
      const perms = await permsOf(req);
      if (!perms) return json({ ok: false }, 401);
      const acc = await accountOf(req);
      // إجبار ربط الديسكورد يطبّق على الحسابات العادية (العساكر) فقط — مو على الأدمن الكامل (site)، حتى ما
      // ينقفل عليه الموقع هو نفسه لو صار أي خلل بربط حسابه بالديسكورد (وهو أصلاً يقدر يدير كل شيء بدونه).
      const discordRequired = acc && !perms.has("site") ? (await loadDiscordConfig()).enabled : false;
      return json({ ok: true, role: perms.has("site") ? "admin" : "staff", perms: [...perms], who: acc ? acc.display : "", title: acc && acc.role === "chief" ? "chief" : "", acct: !!acc, wings: wingRoles(acc, perms), wingHead: await wingHeadOf(acc), trainer: !!(acc && acc.trainer), discordUsername: acc ? acc.discordUsername || "" : "", discordLinked: acc ? !!acc.discordId : false, discordRequired });
    }
    if (path === "apply" || path.startsWith("apply/")) {
      const r = routeApply(req, path);
      if (r) return await r;
    }
    if (path === "signup" || path.startsWith("signup/")) {
      const r = routeSignup(req, path);
      if (r) return await r;
    }
    if (path === "affairs-accounts" || path.startsWith("affairs-accounts/")) return await handleAccounts(req, path.replace("affairs-accounts", "a"));
    if (path === "affairs-password" && (m === "GET" || m === "PUT")) return await handleAffairsPassword(req);
    if (path === "strikes" || path.startsWith("strikes/")) {
      const r = routeStrikes(req, path);
      if (r) return await r;
    }
    { const r = routeExtra(req, path); if (r) return await r; }
    if (path === "upload" && m === "POST") return await handleUpload(req);
    if (path.startsWith("img/") && m === "GET") return await handleImage(path.slice(4));
    if (path === "reports" || path.startsWith("reports/")) {
      const r = routeReports(req, path);
      if (r) return await r;
    }

    return json({ error: "not_found" }, 404);
  } catch (err) {
    console.error(err);
    return json({ error: "server_error" }, 500);
  }
}
