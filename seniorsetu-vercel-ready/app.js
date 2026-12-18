const app = document.getElementById("app");
const C = window.CONFIG;
const db = C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase
  ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY) : null;
let me = null; // { id, role, full_name }
let meReady = Promise.resolve(), renderSeq = 0;

// All user text goes through textContent, never innerHTML (XSS protection).
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const card = (...k) => h("div", { class: "card" }, ...k);
const jcard = (job, ...k) => { const c = card(...k); c.dataset.job = job; return c; };
const title = (t) => h("h2", {}, t);
const note = (t) => h("p", { class: "muted" }, t);
const link = (href, t, cls) => h("a", { href, class: cls }, t);
const chip = (s) => h("span", { class: "chip", "data-s": s }, STATUS[s] || s);
const STATUS = {
  draft: "Draft", pending: "Pending Review", approved: "Approved", rejected: "Rejected",
  changes_requested: "Changes Requested", suspended: "Suspended", verifying: "Verification pending",
  payment_rejected: "Payment not received", awaiting_senior: "Awaiting senior's reply",
  accepted: "Accepted", refund_due: "Refund due", refunded: "Refunded", paid: "Paid",
};
const rs = (paise) => "₹" + paise / 100;

function toast(text) {
  document.getElementById("msg")?.remove();
  const el = h("div", { id: "msg", role: "status" }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 5000);
}
async function q(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}
const rpc = (name, args) => q(db.rpc(name, args));
function button(text, fn, cls) {
  const b = h("button", { type: "button", class: cls }, text);
  b.addEventListener("click", async () => {
    b.disabled = true;
    try { await fn(); } catch (e) { toast(e.message); }
    b.disabled = false;
  });
  return b;
}
function field(label, name, opts = {}) {
  const { type = "text", value = "", options, required = true, ...rest } = opts;
  if (type === "checkbox")
    return h("label", {}, h("input", { type, name, checked: !!value, required: opts.required === true, ...rest }), label);
  let input;
  if (options) {
    input = h("select", { name }, options.map(([v, t]) => h("option", { value: v }, t)));
    if (value) input.value = value;
  } else if (type === "textarea") input = h("textarea", { name, required, maxlength: 3000 }, value || "");
  else input = h("input", { type, name, required, value: value ?? "", ...rest });
  return h("label", {}, label, input);
}
function form(fields, submitText, fn) {
  const submit = h("button", { type: "submit" }, submitText);
  const f = h("form", { class: "card" }, fields, submit);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    const data = Object.fromEntries(new FormData(f));
    f.querySelectorAll("input[type=checkbox]").forEach((c) => (data[c.name] = c.checked));
    try { await fn(data, e.submitter); } catch (err) { toast(err.message); }
    submit.disabled = false;
  });
  return f;
}
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
const home = () => ({ senior: "#/senior", junior: "#/junior", admin: "#/admin" }[me?.role] || "#/");

// ---------- speed: tiny in-memory cache, de-duplicated in-flight requests ----------
const cache = new Map();
function cached(key, fn, ttl = 60000) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ttl) return c.p;
  const p = Promise.resolve().then(fn);
  cache.set(key, { t: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}
const getDirectory = () => cached("directory", () => rpc("directory"));
const getExtras = () => cached("extras", () => rpc("profile_extras"));
const getSettings = () => cached("settings", () => q(db.from("settings").select("*").single()), 30000);
const urlKey = (bucket, path) => `url:${bucket}:${path}`;
function signedUrl(bucket, path) {
  return cached(urlKey(bucket, path), async () => {
    const { data } = await db.storage.from(bucket).createSignedUrl(path, 300);
    return data?.signedUrl;
  }, 240000);
}
// One request for many photos instead of one request per photo.
async function prefetchUrls(bucket, paths) {
  const need = [...new Set(paths.filter(Boolean))].filter((p) => !cache.has(urlKey(bucket, p)));
  if (!need.length) return;
  const batch = db.storage.from(bucket).createSignedUrls(need, 300).then(({ data }) => data || []).catch(() => []);
  need.forEach((p) => cache.set(urlKey(bucket, p), { t: Date.now(), p: batch.then((d) => d.find((x) => x.path === p)?.signedUrl) }));
  const done = await batch;
  need.forEach((p) => { if (!done.find((x) => x.path === p)?.signedUrl) cache.delete(urlKey(bucket, p)); });
}
async function photo(path, alt = "Profile photo") {
  const url = path && (await signedUrl("photos", path));
  return url ? h("img", { src: url, alt, class: "photo", loading: "lazy", decoding: "async" }) : null;
}
function uploader(label, bucket, accept, maxMb, after) {
  const input = h("input", { type: "file", accept });
  return card(h("label", {}, label, input), button("Upload", async () => {
    const file = input.files[0];
    if (!file) throw new Error("Please choose a file first");
    if (!accept.split(",").includes(file.type) || file.size > maxMb * 1024 * 1024)
      throw new Error(`Wrong file type, or larger than ${maxMb} MB`);
    const path = `${me.id}/${crypto.randomUUID()}.${file.type.split("/")[1]}`;
    await q(db.storage.from(bucket).upload(path, file, { contentType: file.type }));
    await after(path);
    toast("Uploaded");
    render();
  }));
}
function accountBox() {
  const junior = me.role === "junior";
  return [title("Account settings"), form([
    field("Full name", "name", { value: me.full_name }),
    junior && field("College", "college", { value: me.college, required: false }),
    junior && field("Branch", "branch", { value: me.branch, required: false }),
    junior && field("Study year", "year", { value: me.study_year, required: false }),
  ], "Save", async (d) => {
    await rpc("save_account", { p_name: d.name, p_college: d.college || null, p_branch: d.branch || null, p_year: d.year || null });
    await loadMe(); toast("Saved"); render();
  }), button("Request account deletion", async () => {
    if (!confirm("Request account deletion? Your senior profile will be hidden immediately.")) return;
    await rpc("request_deletion"); toast("Request received. An admin will delete your account."); render();
  }, "alt")];
}

// ---------- Pages ----------
const faqs = [
  ["Does it cost money to read profiles?", "No. Reading approved profiles is free."],
  ["Do I get the number as soon as I pay ₹50?", "No. An admin verifies your payment first, then the senior has 48 hours to say yes or no."],
  ["What if the senior says no?", "An admin refunds your ₹50 manually. The status shows in your dashboard."],
  ["Is a job guaranteed?", "No. This is only a platform for sharing experience."],
];
function homePage() {
  const recentBox = h("div", { class: "grid" }, [0, 1, 2].map(() => h("div", { class: "card skeleton" })));
  const fill = (items) => recentBox.replaceChildren(...(items.length ? items : [note("No approved profiles yet.")]));
  const chipsBox = h("div", { class: "tags" });
  if (db) getDirectory().then((d) => {
    fill(d.slice(0, 3).map((x) => jcard(x.job_type, h("b", {}, x.role_title + " @ " + x.company_name), note(x.college), link("#/profile/" + x.id, "View profile"))));
    chipsBox.replaceChildren(...[...new Set(d.map((x) => x.company_name))].slice(0, 8).map((c) => link("#/explore/" + encodeURIComponent(c), c, "tag")));
  }).catch(() => fill([]));
  else fill([]);
  const stat = (big, small) => h("div", { class: "stat" }, h("b", {}, big), h("span", {}, small));
  const step = (n, t, d) => h("div", { class: "card step" }, h("span", { class: "num" }, n), h("h3", {}, t), note(d));
  return [
    h("section", { class: "hero" },
      h("h1", {}, "Seniors ne crack kiya.", h("br"), "Ab tumhari baari."),
      h("p", { class: "lead" }, "Real internship aur job stories, seedha un seniors se jo exactly wahin pahunche jahan tum jaana chahte ho."),
      h("div", { class: "cta" }, link("#/explore", "Explore seniors", "btn"), link("#/signup", "Join free", "btn ghost")),
      chipsBox,
      h("div", { class: "stats" }, stat("Free", "to read every profile"), stat("₹50", "to request contact"), stat("48 hrs", "for a senior to reply"))),
    title("Fresh from the seniors"),
    recentBox,
    title("How it works"),
    h("div", { class: "grid" },
      step("01", "Seniors share their story", "A senior submits a profile and an admin approves it."),
      step("02", "Juniors read for free", "Browse approved profiles and read real internship and job experiences."),
      step("03", "Request contact for ₹50", "The number is shown only after the payment is verified and the senior says yes.")),
    title("Questions & answers"), faqs.map(([a, b]) => card(h("details", {}, h("summary", {}, a), h("p", {}, b)))),
    h("p", { class: "muted disclaimer" }, "SeniorSetu does not guarantee jobs or placements. Never pay any employer for a job."),
  ];
}

const bands = [["", "All experience"], ["0-1", "0–1 month"], ["1-3", "1–3 months"], ["3-6", "3–6 months"],
  ["6-12", "6–12 months"], ["12-24", "1–2 years"], ["24-36", "2–3 years"], ["36-48", "3–4 years"], ["48-9999", "4+ years"]];
const months = (d) => Math.max(0, (Date.now() - new Date(d)) / (1000 * 60 * 60 * 24 * 30.44));
const jobTypes = [["internship", "Internship"], ["full_time", "Full-time"], ["part_time", "Part-time"]];
const jobLabel = (v) => jobTypes.find(([k]) => k === v)?.[1] || "";
const bandOf = (d) => bands.slice(1).find(([v]) => { const [a, b] = v.split("-").map(Number); return months(d) >= a && months(d) < b; })?.[1] || "";
const duration = (d) => { const m = Math.floor(months(d)), y = Math.floor(m / 12), r = m % 12; return m < 12 ? `${m} month${m === 1 ? "" : "s"}` : `${y} year${y > 1 ? "s" : ""}${r ? ` ${r} mo` : ""}`; };

async function explorePage(arg) {
  const [dir, ext] = await Promise.all([getDirectory(), getExtras()]);
  const extraOf = new Map(ext.map((e) => [e.id, e]));
  const all = dir.map((x) => ({ ...x, ...extraOf.get(x.id) }));
  const list = h("div", { class: "grid" });
  const pager = h("div", {});
  let page = 0;
  const text = (placeholder, key) => { const el = h("input", { placeholder, "aria-label": placeholder }); el.dataset.key = key; return el; };
  const select = (label, opts) => h("select", { "aria-label": label }, opts.map(([v, t]) => h("option", { value: v }, t)));
  const search = h("input", { placeholder: "Search company, role, college…", "aria-label": "Search" });
  if (arg) search.value = decodeURIComponent(arg);
  const filters = [text("Company", "company_name"), text("Job role", "role_title"), text("College", "college"),
    text("Branch", "branch"), text("Skill", "skills"), text("Location", "location"),
    text("Graduation year", "graduation_year"), text("Salary / stipend", "salary")];
  const type = select("Job type", [["", "All job types"], ...jobTypes]);
  const band = select("Experience", bands);
  const sort = select("Sort", [["joined", "Recently joined"], ["approved", "Recently approved"], ["experience", "Most experience"]]);
  const has = (a, b) => String(a ?? "").toLowerCase().includes(b.trim().toLowerCase());
  let seq = 0;
  const draw = async () => {
    const my = ++seq;
    const [lo, hi] = band.value.split("-").map(Number);
    const found = all.filter((x) =>
      has([x.name, x.company_name, x.role_title, x.college, x.branch, x.skills, x.location].join(" "), search.value) &&
      filters.every((f) => has(x[f.dataset.key], f.value)) &&
      (!type.value || x.job_type === type.value) &&
      (!band.value || (months(x.joined_on) >= lo && months(x.joined_on) < hi)));
    const key = { joined: (a, b) => b.joined_on.localeCompare(a.joined_on),
      approved: (a, b) => String(b.approved_at).localeCompare(String(a.approved_at)),
      experience: (a, b) => a.joined_on.localeCompare(b.joined_on) }[sort.value];
    found.sort(key);
    const pages = Math.max(1, Math.ceil(found.length / 9));
    page = Math.min(page, pages - 1);
    const shown = found.slice(page * 9, page * 9 + 9);
    await prefetchUrls("photos", shown.flatMap((x) => [x.photo_path, x.logo_path]));
    const cards = await Promise.all(shown.map(async (x) => jcard(x.job_type,
      await photo(x.photo_path), await photo(x.logo_path, "Company logo"),
      h("h3", {}, x.role_title + " @ " + x.company_name), h("div", {}, x.name),
      note(`${x.college} · ${x.location}`), note(`${jobLabel(x.job_type)} · Joined ${x.joined_on} · ${bandOf(x.joined_on)}`),
      note(x.skills), h("p", {}, String(x.summary).slice(0, 120)), link("#/profile/" + x.id, "Read full experience"))));
    if (my !== seq) return;
    list.replaceChildren(...(cards.length ? cards : [note("No profiles found.")]));
    const move = (n) => () => { page += n; draw(); };
    pager.replaceChildren(...[page > 0 && button("Previous", move(-1), "alt"), note(`Page ${page + 1} / ${pages}`),
      page < pages - 1 && button("Next", move(1), "alt")].filter(Boolean));
  };
  let typing;
  [search, type, band, sort, ...filters].forEach((x) => x.addEventListener("input", () => { page = 0; clearTimeout(typing); typing = setTimeout(draw, 150); }));
  await draw();
  return [title("Explore seniors"),
    h("div", { class: "card filterbar" }, search, type, band, sort,
      h("details", {}, h("summary", {}, "More filters"), h("div", { class: "filtergrid" }, filters))),
    list, pager];
}

async function profilePage(id) {
  const [dir, ext] = await Promise.all([getDirectory(), getExtras()]);
  const s = dir.find((x) => x.id === id);
  if (!s) return [title("Profile not found")];
  const extra = ext.find((x) => x.id === id) || {};
  await prefetchUrls("photos", [extra.photo_path, extra.logo_path]);
  const out = [title(s.role_title + " @ " + s.company_name),
    card(await photo(extra.photo_path), await photo(extra.logo_path, "Company logo"), note(`${jobLabel(s.job_type)} · Experience: ${duration(s.joined_on)}`), extra.verified_note && h("p", {}, chip("Verified: " + extra.verified_note)), h("b", {}, s.name), note(`${s.college}, ${s.branch}, ${s.graduation_year} · ${s.location} · Joined ${s.joined_on}`),
      note("Salary/stipend: " + (s.salary || "Prefer not to say")), note("Skills: " + s.skills),
      h("h3", {}, "Experience"), h("pre", {}, s.summary),
      h("h3", {}, "Selection process & interview tips"), h("pre", {}, s.interview_tips))];
  if (!me) return [...out, link("#/login", "Log in to request contact", "btn")];
  if (me.role === "junior") {
    out.push(button("Save / Unsave", async () => {
      toast((await rpc("toggle_bookmark", { p_senior: id })) ? "Profile saved" : "Removed from saved");
    }, "alt"));
    const [blocked, box] = await Promise.all([rpc("am_i_blocked", { p_senior: id }), payBox(s)]);
    out.push(blocked ? card("You can't send a request to this senior.") : box);
  }
  out.push(h("h3", {}, "Report this profile"),
    form([field("Reason", "reason", { type: "textarea" })], "Submit report", async (d) => {
      await rpc("report_profile", { p_senior: id, p_reason: d.reason });
      toast("Report received");
    }));
  return out;
}

async function payBox(s) {
  const set = await getSettings();
  if (!set.payments_enabled) return card(h("b", {}, "Payments are not enabled yet"));
  if (!s.sharing_enabled) return card("This senior isn't accepting contact requests right now.");
  const upiId = set.upi_id || C.UPI_ID, payee = set.payee_name || C.PAYEE_NAME;
  const upi = "upi://pay?" + new URLSearchParams({ pa: upiId, pn: payee, am: "50.00", cu: "INR", tn: "SeniorSetu contact" })
    .toString().replace(/\+/g, "%20");
  let f;
  const paid = button("I have paid, enter UTR", () => { f.hidden = false; paid.hidden = true; f.scrollIntoView({ behavior: "smooth", block: "center" }); });
  f = form([h("h3", {}, "Step 2: enter your UTR"), note("The 12-digit UTR is in your UPI app, under this payment. Each UTR works only once; a reused UTR is cancelled automatically."),
    field("12-digit UTR", "utr", { inputmode: "numeric", pattern: "[0-9]{12}", maxlength: 12, autocomplete: "off" }),
    field("I am 18 or older", "adult", { type: "checkbox", required: true })], "Submit UTR", async (d) => {
    const utr = d.utr.replace(/\s/g, "");
    if (badUtr(utr)) throw new Error("Enter the real 12-digit UTR from your payment.");
    if ((await rpc("create_request", { p_senior: s.id, p_utr: utr })) === "duplicate_utr")
      throw new Error("This UTR is already used, so the request is cancelled. Pay again and enter your own UTR.");
    toast("UTR received. Admin will verify your payment.");
    go("#/junior");
  });
  f.hidden = true;
  return h("div", {}, card(h("h3", {}, "Step 1: pay ₹50"),
    note(`Check the payee name when paying: ${payee} (${upiId})`),
    link(upi, "Pay ₹50 via UPI app", "btn"),
    h("img", { src: "upi-qr.jpg", alt: "UPI QR code", class: "qr", loading: "lazy", decoding: "async" }),
    note("On your phone tap the button, or scan the QR from another device, or send ₹50 to the UPI ID above. Number is shown only after you enter the UTR, an admin verifies the payment and the senior accepts (48 hours). If the senior declines or does not reply, you get a refund. Do not pay if you are under 18.")),
    paid, f);
}
const badUtr = (u) => !/^[0-9]{12}$/.test(u) || /^(\d)\1{11}$/.test(u) || u === "123456789012";

function signupPage() {
  return [title("Create your account"), form([
    field("I am a", "role", { options: [["junior", "Junior"], ["senior", "Senior"]] }),
    field("Full name", "full_name"), field("Email", "email", { type: "email" }),
    field("Password (min. 8 characters)", "password", { type: "password", minlength: 8 }),
    field("Phone (10 digits, required for seniors)", "phone", { required: false, pattern: "[0-9]{10}", inputmode: "numeric" }),
    field("College", "college"), field("Branch", "branch"), field("Graduation / study year", "year"),
    note("Add your profile photo from your dashboard after confirming your email and logging in."),
    field("I have read the Terms and Privacy policy", "ok", { type: "checkbox", required: true }),
  ], "Sign up", async (d) => {
    if (d.role === "senior" && !d.phone) throw new Error("Phone is required for seniors");
    await q(db.auth.signUp({ email: d.email, password: d.password,
      options: { data: { role: d.role, full_name: d.full_name, phone: d.phone, college: d.college, branch: d.branch, year: d.year }, emailRedirectTo: location.origin } }));
    toast("Check your email to confirm your account, then log in");
    go("#/login");
  })];
}

function loginForm(heading) {
  let email;
  const f = form([field("Email", "email", { type: "email" }), field("Password", "password", { type: "password" })],
    "Login", async (d) => {
      await q(db.auth.signInWithPassword({ email: d.email, password: d.password }));
      await loadMe();
      go(heading === "Admin login" && me?.role === "admin" ? "#/admin" : home());
    });
  email = f.querySelector("input[name=email]");
  return [title(heading), f, button("Forgot password?", async () => {
    if (!email.value) throw new Error("Enter your email first");
    await q(db.auth.resetPasswordForEmail(email.value, { redirectTo: location.origin }));
    toast("Reset link sent to your email");
  }, "alt")];
}

function resetPage() {
  return [title("New password"), form([field("New password", "password", { type: "password", minlength: 8 })], "Save",
    async (d) => { await q(db.auth.updateUser({ password: d.password })); toast("Password updated"); go(home()); })];
}

async function juniorPage() {
  const [rows, saved, all] = await Promise.all([rpc("my_requests"), q(db.from("bookmarks").select("*")), getDirectory()]);
  const out = [title("My contact requests")];
  for (const r of rows) {
    const box = card(h("b", {}, r.role_title + " @ " + r.company_name), " ", chip(r.status));
    if (r.status === "accepted")
      box.append(button("Reveal number", async () => {
        const phone = await rpc("get_contact", { p_id: r.id });
        box.append(h("p", {}, phone || "The senior has turned off number sharing. Please contact support."));
      }));
    if (!["verifying", "payment_rejected"].includes(r.status))
      box.append(h("details", {}, h("summary", {}, "Payment record"),
        note(`₹50 · UTR ${r.utr} · Request ${new Date(r.created_at).toLocaleString("en-IN")} · Manually verified by admin. This is not a tax invoice.${r.refund_ref ? " Refund UTR: " + r.refund_ref : ""}`)));
    out.push(box);
  }
  out.push(title("Profile photo"), await photo(me.photo_path),
    uploader("Photo (optional; JPG, PNG or WebP, up to 2 MB)", "photos", "image/jpeg,image/png,image/webp", 2,
      async (path) => { await rpc("set_my_photo", { p_path: path }); await loadMe(); }));
  if (!rows.length) out.push(note("No requests yet."), link("#/explore", "Browse seniors", "btn"));
  const mine = all.filter((s) => saved.some((b) => b.senior_id === s.id));
  out.push(title("Saved profiles"), ...(mine.length
    ? mine.map((s) => card(link("#/profile/" + s.id, s.role_title + " @ " + s.company_name)))
    : [note("No saved profiles.")]), ...accountBox());
  return out;
}

async function seniorPage() {
  const [profileRows, [w], incoming, history, docs] = await Promise.all([
    q(db.from("senior_profiles").select("*").eq("user_id", me.id)), rpc("my_wallet"), rpc("incoming_requests"),
    q(db.from("withdrawals").select("*").eq("user_id", me.id).order("created_at", { ascending: false })),
    q(db.from("documents").select("*").eq("user_id", me.id))]);
  const p = profileRows[0] || {};

  const out = [title("Senior dashboard"),
    h("div", { class: "grid" }, card("Total earned", h("h2", {}, rs(w.earned_paise))), card("Balance", h("h2", {}, rs(w.balance_paise))),
      card("Pending", h("h2", {}, rs(w.locked_paise))), card("Paid", h("h2", {}, rs(w.paid_paise)))),
    note("You earn ₹30 for every accepted contact. Withdraw once your balance reaches ₹100."),
    w.balance_paise >= 10000
      ? form([field("Your UPI ID", "upi")], "Withdraw ₹100", async (d) => {
          await rpc("request_withdrawal", { p_upi: d.upi.trim() }); render(); })
      : h("button", { disabled: true }, "Withdraw ₹100"),
    history.map((x) => card(rs(x.amount_paise) + " ", chip(x.status), x.paid_ref ? " UTR: " + x.paid_ref : "", x.note ? " Reason: " + x.note : "")),
    title("Contact requests"),
    incoming.length ? incoming.map((r) => card(h("b", {}, r.junior_name), " ", chip(r.status),
      r.status === "awaiting_senior" && h("div", {}, note("Reply by: " + new Date(r.respond_by).toLocaleString("en-IN")),
        button("Accept (your number will be shared)", async () => { await rpc("respond_request", { p_id: r.id, accept: true }); render(); }),
        button("Decline", async () => { await rpc("respond_request", { p_id: r.id, accept: false }); render(); }, "alt")),
      button("Block", async () => {
        if (!confirm("Block this junior?")) return;
        await rpc("block_junior", { p_request: r.id }); toast("Blocked"); render();
      }, "alt")))
      : note("No requests yet.")];

  out.push(title("My profile"), h("p", {}, chip(p.status || "draft")));
  if (p.admin_note) out.push(card("Admin: " + p.admin_note));
  if (p.id) out.push(button(p.sharing_enabled ? "Pause new requests" : "Accept requests",
    async () => { await rpc("set_sharing", { enabled: !p.sharing_enabled }); render(); }, "alt"),
    note("If you turn sharing off, the site will not show your number again, even to juniors you already accepted."));
  const prefill = { college: me.college, branch: me.branch, contact_phone: me.phone, graduation_year: me.study_year };
  const v = (label, name, extra = {}) => field(label, name, { value: p[name] ?? prefill[name], ...extra });
  if (p.joined_on) out.push(note("Experience: " + duration(p.joined_on)));
  const f = form([
    v("College", "college"), v("Branch", "branch"), v("Graduation year", "graduation_year", { type: "number", min: 1990, max: 2040 }),
    v("Company", "company_name"), v("Job type", "job_type", { options: jobTypes }), v("Role", "role_title"),
    v("Location (city, state or Remote)", "location"), v("Joining date", "joined_on", { type: "date" }),
    v("Salary / stipend (optional)", "salary", { required: false }),
    v("Skills & tools", "skills"), v("Experience summary", "summary", { type: "textarea" }),
    v("Selection process & interview tips", "interview_tips", { type: "textarea" }),
    v("Phone (10 digits, private)", "contact_phone", { pattern: "[0-9]{10}", inputmode: "numeric" }),
    v("Show my name publicly", "show_name", { type: "checkbox" }),
    v("I want to receive contact requests", "sharing_enabled", { type: "checkbox" }),
    field("The information is accurate, I am allowed to share it, it contains no confidential company data, and I am 18 or older", "ok", { type: "checkbox", required: true }),
    h("button", { type: "submit", value: "draft", class: "alt" }, "Save draft"),
  ], "Submit for approval", async (d, by) => {
    const submit = by?.value !== "draft";
    if (submit && !f.reportValidity()) return;
    delete d.ok;
    await rpc("save_senior", { p: d, submit });
    toast(submit ? "Submitted for approval" : "Draft saved");
    render();
  });
  f.querySelector("button[value=draft]").setAttribute("formnovalidate", "");
  if (p.status !== "suspended") out.push(note("If you edit an approved profile, it stays hidden until it is approved again."), f);
  if (p.id && p.status !== "suspended") {
    await prefetchUrls("photos", [p.photo_path, p.logo_path]);
    out.push(title("Photo & proof"), await photo(p.photo_path),
      note("Your photo becomes public only when your profile is approved and you chose to show your name. Changing the photo sends the profile for review again."),
      uploader("Profile photo (JPG, PNG or WebP, up to 2 MB)", "photos", "image/jpeg,image/png,image/webp", 2,
        (path) => rpc("set_photo", { p_path: path })),
      await photo(p.logo_path, "Company logo"),
      uploader("Company logo, optional (JPG, PNG or WebP, up to 2 MB)", "photos", "image/jpeg,image/png,image/webp", 2,
        (path) => rpc("set_logo", { p_path: path })),
      p.logo_path && button("Remove logo", async () => { await rpc("set_logo", { p_path: null }); render(); }, "alt"),
      p.photo_path && button("Remove photo", async () => { await rpc("set_photo", { p_path: null }); render(); }, "alt"),
      note(`Proof documents are visible only to admins. Do not upload IDs like Aadhaar or confidential company documents. Uploaded: ${docs.length}`),
      uploader("Proof, e.g. offer letter (PDF, JPG or PNG, up to 5 MB)", "docs", "application/pdf,image/jpeg,image/png", 5,
        (path) => rpc("add_document", { p_path: path })));
  }
  return [...out, ...accountBox()];
}

async function adminPage(reviewId) {
  await rpc("admin_expire");
  const [users, seniors, requests, withdrawals, reports, set, logs, docs, deletions, attempts] = await Promise.all([
    q(db.from("user_profiles").select("*")),
    q(db.from("senior_profiles").select("*").order("updated_at", { ascending: false })),
    q(db.from("contact_requests").select("*").order("created_at", { ascending: false })),
    q(db.from("withdrawals").select("*").order("created_at", { ascending: false })),
    q(db.from("reports").select("*").order("created_at", { ascending: false })),
    q(db.from("settings").select("*").single()),
    q(db.from("audit_logs").select("*").order("id", { ascending: false }).limit(30)),
    q(db.from("documents").select("*")), q(db.from("deletion_requests").select("*")),
    q(db.from("utr_attempts").select("*").order("id", { ascending: false }).limit(20)).catch(() => []),
  ]);
  const openFile = (bucket, path, text) => button(text, async () => {
    const url = await signedUrl(bucket, path);
    if (!url) throw new Error("Could not open file");
    location.assign(url);
  }, "alt");
  const name = (id) => users.find((u) => u.id === id)?.full_name || id;
  const seniorOf = (id) => seniors.find((s) => s.id === id);
  const act = (text, fn, cls) => button(text, async () => { await fn(); render(); }, cls);
  const ask = (m) => { const a = prompt(m); if (!a?.trim()) throw new Error("This field is required"); return a.trim(); };
  const sure = (m) => { if (!confirm(m)) throw new Error("Cancelled"); };
  const accepted = requests.filter((r) => r.status === "accepted");
  const ok = accepted.length;
  const seniorCut = (r) => (r.amount_paise === 1000 ? 200 : 3000); // ₹2 on old ₹10 requests, ₹30 on ₹50 requests
  const seniorsTotal = accepted.reduce((a, r) => a + seniorCut(r), 0);
  const platformTotal = accepted.reduce((a, r) => a + r.amount_paise, 0) - seniorsTotal;
  const section = (t, items) => [title(t), items.length ? items : note("Nothing here.")];

  const review = (s) => {
    const send = (status, text) => rpc("admin_review", { p_id: s.id, new_status: status, p_note: text, seen_at: s.updated_at });
    return card(h("b", {}, name(s.user_id)), " ", chip(s.status),
      h("details", {}, h("summary", {}, `${s.role_title} @ ${s.company_name}`),
        Object.entries(s).filter(([k]) => !["id", "user_id"].includes(k)).map(([k, v]) => h("pre", {}, `${k}: ${v ?? "-"}`))),
      s.photo_path && openFile("photos", s.photo_path, "View photo"),
      s.logo_path && openFile("photos", s.logo_path, "View logo"),
      !reviewId && link("#/admin/" + s.id, "Review page", "btn"),
      docs.filter((d) => d.user_id === s.user_id).map((d, i) => openFile("docs", d.path, "Proof " + (i + 1))),
      s.verified_note && note("Verified badge: " + s.verified_note),
      s.status === "approved" && act("Verified badge", () => rpc("admin_set_verified",
        { p_id: s.id, p_note: ask("What did you check? (e.g. Saw offer letter)") })),
      s.status === "pending" && [
        act("Approve", async () => { sure("This will be public:\n" + ["college", "branch", "graduation_year", "company_name", "job_type", "role_title", "location", "joined_on", "salary", "skills", "summary", "interview_tips"].map((k) => `${k}: ${s[k] || "-"}`).join("\n") + `\nName: ${s.show_name ? name(s.user_id) : "hidden"}\nPhoto: ${s.show_name && s.photo_path ? "shown" : "hidden"}\nLogo: ${s.logo_path ? "shown" : "hidden"}\nPhone will not be public. Approve?`); await send("approved", null); }),
        act("Request changes", () => send("changes_requested", ask("What needs to change?")), "alt"),
        act("Reject", () => send("rejected", ask("Reason for rejection?")), "alt")],
      s.status === "approved" && act("Suspend", () => send("suspended", ask("Reason?")), "alt"));
  };

  if (reviewId) {
    const s = seniorOf(reviewId);
    return [title("Profile review"), link("#/admin", "← Dashboard"), s ? review(s) : note("Profile not found."),
      logs.filter((l) => l.target === reviewId).map((l) => note(`${l.action} · ${name(l.admin_id)} · ${l.note || ""}`))];
  }
  const find = h("input", { placeholder: "Search seniors, companies or colleges", "aria-label": "Search" });
  const status = h("select", { "aria-label": "Status" }, [["", "All statuses"], ...["draft", "pending", "approved", "rejected", "changes_requested", "suspended"].map((x) => [x, STATUS[x]])].map(([v, t]) => h("option", { value: v }, t)));
  const since = h("input", { type: "date", "aria-label": "Updated after this date" });
  const results = h("div", {});
  const drawProfiles = () => {
    const found = seniors.filter((s) => (!status.value || s.status === status.value) &&
      (!since.value || String(s.updated_at).slice(0, 10) >= since.value) &&
      [name(s.user_id), s.company_name, s.college].join(" ").toLowerCase().includes(find.value.toLowerCase()));
    results.replaceChildren(...(found.length ? found.map(review) : [note("No profiles.")]));
  };
  [find, status, since].forEach((x) => x.addEventListener("input", drawProfiles));
  drawProfiles();
  return [title("Admin dashboard"),
    h("div", { class: "grid" }, card("Accepted contacts", h("h2", {}, String(ok))), card("Seniors' share", h("h2", {}, rs(seniorsTotal))),
      card("Your share", h("h2", {}, rs(platformTotal)))),
    section("Verify payments", requests.filter((r) => r.status === "verifying").map((r) => card(
      h("b", {}, "UTR " + r.utr), note(`${name(r.junior_id)} · ₹50 · ${new Date(r.created_at).toLocaleString("en-IN")}`),
      act("Verify", async () => { sure("Have you seen this UTR and ₹50 in your own bank/UPI history? Do not trust screenshots."); await rpc("admin_verify_payment", { p_id: r.id, is_received: true }); }),
      act("Reject", async () => { sure("Payment not received?"); await rpc("admin_verify_payment", { p_id: r.id, is_received: false }); }, "alt")))),
    section("Duplicate UTR attempts (auto-cancelled)", attempts.map((a) => note(`${new Date(a.created_at).toLocaleString("en-IN")} · ${name(a.junior_id)} · UTR ${a.utr}`))),
    section("Refund due", requests.filter((r) => r.status === "refund_due").map((r) => card(
      `${name(r.junior_id)} · ₹50 · payment UTR ${r.utr}`,
      act("Mark refund sent", () => rpc("admin_mark_refunded", { p_id: r.id, ref: ask("Refund UTR") }))))),
    section("Withdrawals", withdrawals.filter((w) => ["pending", "approved"].includes(w.status)).map((w) => card(
      `${name(w.user_id)} · ${rs(w.amount_paise)} · ${w.upi_id} `, chip(w.status), h("br"),
      w.status === "pending"
        ? act("Approve", () => rpc("admin_withdrawal", { p_id: w.id, new_status: "approved", detail: null }))
        : act("Mark as paid", () => rpc("admin_withdrawal", { p_id: w.id, new_status: "paid", detail: ask("Enter the UTR after sending ₹100") })),
      act("Reject", () => rpc("admin_withdrawal", { p_id: w.id, new_status: "rejected", detail: ask("Reason?") }), "alt")))),
    section("Pending profiles", seniors.filter((s) => s.status === "pending").map(review)),
    title("All profiles"), find, status, since, results,
    section("Account deletion requests", deletions.map((d) => card(`${name(d.user_id)} · ID ${d.user_id}`))),
    section("Reports", reports.filter((r) => !r.resolved).map((r) => card(`${seniorOf(r.senior_id)?.company_name || ""} · ${name(r.reporter_id)}`, h("pre", {}, r.reason),
      link("#/admin/" + r.senior_id, "View profile", "btn"), act("Resolved", () => rpc("admin_resolve_report", { p_id: r.id }))))),
    title("Payment settings"),
    form([field("UPI ID", "upi", { value: set.upi_id, required: false }), field("Account holder name", "payee", { value: set.payee_name, required: false }),
      field("Enable payments (only after account, rules and guardian/legal checks)", "on", { type: "checkbox", value: set.payments_enabled })],
      "Save", async (d) => { await rpc("admin_settings", { p_enabled: d.on, p_upi: d.upi.trim(), p_name: d.payee.trim() }); toast("Saved"); }),
    section("Audit log", logs.map((l) => note(`${new Date(l.created_at).toLocaleString("en-IN")} · ${name(l.admin_id)} · ${l.action} ${l.note || ""}`))),
  ];
}

const legal = {
  terms: ["Terms (draft)", "1. SeniorSetu is a platform for sharing experience. It is not an employer and does not guarantee a job or salary.\n2. Payments and number sharing are for users aged 18+ only.\n3. Seniors must give only accurate information that they are allowed to share. Confidential company material is prohibited.\n4. The contact fee is ₹50. The number is shown only after the payment is verified and the senior accepts. A senior may later turn off sharing or block a junior.\n5. Passing on a number you received, or harassing anyone, is prohibited.\n6. Admins may reject or suspend a profile, or close an account."],
  privacy: ["Privacy (draft)", "We store name, email, phone, college, profile, photo, proof documents and payment UTR.\nA senior's phone is visible to admins, and to a junior only after the payment is verified and the senior accepts. Proof documents are visible to the senior and admins. A senior can see the name of the junior who sends a request.\nData is stored on Supabase. The hosting provider and library CDN may also receive technical information (such as your IP address).\nYou can request account deletion from your dashboard; an admin removes the data manually."],
  refund: ["Refund (draft)", "1. If a senior declines, blocks, or does not reply within 48 hours, the ₹50 is marked for refund.\n2. An admin sends the refund manually and its UTR is shown in your dashboard.\n3. If the admin does not receive the payment, the request is rejected. If money was deducted, contact support with your UTR."],
  safety: ["Safety", "Never share your UPI PIN or OTP with anyone.\nNever pay an employer or recruiter for a job.\nVerify any job offer yourself.\nReport a profile or block a junior if you are being harassed."],
};

function drawNav() {
  document.getElementById("nav").replaceChildren(
    link("#/explore", "Explore"),
    ...(me ? [link(home(), "Dashboard"), h("a", { href: "#/", onclick: async () => { await db.auth.signOut(); me = null; cache.clear(); go("#/"); } }, "Logout")]
      : [link("#/login", "Login"), link("#/signup", "Join free", "nav-cta")]));
}
const skeleton = () => [h("div", { class: "skeleton line" }), h("div", { class: "grid" }, [0, 1, 2].map(() => h("div", { class: "card skeleton" })))];

async function render() {
  const [, page = "", arg] = location.hash.split("/");
  const rid = ++renderSeq;
  if (page === "admin" || page === "senior") cache.clear(); // dashboards always read fresh data
  drawNav();
  // If the page takes more than a moment, show a skeleton instead of a frozen screen.
  const wait = setTimeout(() => { if (rid === renderSeq) app.replaceChildren(...skeleton()); }, 150);
  const publicPage = !page || legal[page] || page === "contact" || page === "explore";
  if (!publicPage) await meReady; // home, explore and legal pages do not wait for the login check
  let out;
  try {
    if (legal[page]) out = [title(legal[page][0]), card(h("pre", {}, legal[page][1]))];
    else if (page === "contact") out = [title("Contact"), card(C.SUPPORT_EMAIL || "Support email is not set yet.")];
    else if (!page) out = await homePage();
    else if (!db) out = [title("Setup pending"), card("Add your Supabase URL and anon key in config.js. See the README.")];
    else if (page === "explore") out = await explorePage(arg);
    else if (page === "profile") out = await profilePage(arg);
    else if (page === "signup") out = signupPage();
    else if (page === "login") out = loginForm("Login");
    else if (page === "reset") out = resetPage();
    else if (page === "admin") out = !me ? loginForm("Admin login") : me.role === "admin" ? await adminPage(arg) : [title("Permission denied")];
    else if (page === "junior" || page === "senior")
      out = !me ? loginForm("Login") : me.role !== page ? [title("Permission denied")] : await (page === "junior" ? juniorPage() : seniorPage());
    else out = [title("404 — Page not found"), link("#/", "Home")];
  } catch (e) { out = [title("Something went wrong"), card(e.message)]; }
  clearTimeout(wait);
  if (rid !== renderSeq || (location.hash.split("/")[1] || "") !== page) return;
  app.replaceChildren(...out.flat(3).filter(Boolean));
}

async function loadMe() {
  const { data } = await db.auth.getSession();
  me = data.session ? await q(db.from("user_profiles").select("*").eq("id", data.session.user.id).single()) : null;
}
window.addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
(() => {
  if (db) {
    db.auth.onAuthStateChange((event) => { if (event === "PASSWORD_RECOVERY") setTimeout(() => go("#/reset"), 0); });
    meReady = loadMe().catch((e) => toast(e.message)).then(drawNav);
  }
  render(); // paint immediately; the login state fills in as soon as it is known
})();
