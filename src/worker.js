const SESSION_TTL = 12 * 60 * 60;
const encoder = new TextEncoder();

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      ...extra
    }
  });
}
function cleanCode(value = '') {
  const s = String(value).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 64);
  return s;
}
function randomHex(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function pinHash(pin, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
  // Prefer the stronger work factor; fall back only when the Worker runtime rejects it.
  let bits;
  try {
    bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 210000, hash: 'SHA-256' }, key, 256);
  } catch (strongError) {
    bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  }
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function seedData(storeName) {
  return {
    _rev: 1,
    settings: { shopName: storeName, phone: '', address: '', taxNumber: '', currency: 'ج.م', fabricSafetyMargin: 0.2, defaultFullness: 2.5, terms: '' },
    items: [], orders: [], posSales: [], customers: [], suppliers: [], workers: [], purchases: [], expenses: [],
    workshops: [], outworkOrders: [], treasury: { cashBalance: 0, vodafoneCash: 0, instapay: 0, bankBalance: 0 },
    users: [], openingBalances: [], journal: [], purchaseRequests: []
  };
}
async function bodyJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 10 * 1024 * 1024) throw new Error('حجم البيانات أكبر من الحد المسموح.');
  return await request.json();
}
async function currentTenant(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || token.length < 32) return null;
  const hash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(`SELECT t.id, t.store_code, t.store_name, t.owner_name, t.status,
      b.id AS branch_id, b.branch_code, b.branch_name
    FROM sessions s JOIN tenants t ON t.id=s.tenant_id
    JOIN branches b ON b.id=s.branch_id AND b.tenant_id=t.id
    WHERE s.token_hash=? AND s.expires_at>? AND t.status='ACTIVE' AND b.status='ACTIVE'`).bind(hash, now).first();
  if (!row) return null;
  const requestUrl = new URL(request.url);
  const requestedCode = cleanCode(requestUrl.searchParams.get('factory') || requestUrl.searchParams.get('shop') || '');
  const requestedBranch = cleanCode(requestUrl.searchParams.get('branch') || '');
  if (requestedCode && requestedCode !== row.store_code) return null;
  if (requestedBranch && requestedBranch !== row.branch_code) return null;
  return row;
}
function licenseFor(tenant) {
  const started = Date.parse(tenant.trial_started_at || tenant.created_at || new Date().toISOString());
  const days = Number(tenant.trial_days || 3);
  const elapsed = Math.floor((Date.now() - started) / 86400000);
  const type = String(tenant.license_type || (tenant.activated_at ? 'LIFETIME' : 'TRIAL')).toUpperCase();
  const subscriptionExpiry = tenant.subscription_expires_at ? Date.parse(tenant.subscription_expires_at) : 0;
  const lifetime = type === 'LIFETIME' || Boolean(tenant.activated_at);
  const subscriptionActive = type === 'SUBSCRIPTION' && subscriptionExpiry > Date.now();
  const remaining = lifetime ? -1 : (type === 'SUBSCRIPTION' ? (subscriptionActive ? Math.ceil((subscriptionExpiry - Date.now()) / 86400000) : 0) : Math.max(0, days - elapsed));
  const activated = lifetime || subscriptionActive;
  return {
    machineCode: 'CLOUD-' + String(tenant.store_code || '').toUpperCase(),
    status: lifetime ? 'LIFETIME' : (subscriptionActive ? 'SUBSCRIPTION' : (remaining > 0 ? 'TRIAL' : 'EXPIRED')),
    licenseType: lifetime ? 'LIFETIME' : type,
    planCode: tenant.plan_code || 'starter',
    maxBranches: Number(tenant.max_branches || 1),
    subscriptionExpiresAt: tenant.subscription_expires_at || null,
    isActivated: activated,
    isLocked: !activated && remaining <= 0,
    remainingDays: remaining,
    totalDays: days,
    firstRunDate: tenant.trial_started_at,
    expiryDate: lifetime ? null : (subscriptionActive ? tenant.subscription_expires_at : new Date(started + days * 86400000).toISOString())
  };
}
async function verifyCloudActivation(code, entered, secret) {
  if (!secret || !entered) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode('CURTAINS-CLOUD:' + code));
  const hex = [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase().slice(0, 16);
  const expected = 'ACTV-' + hex.match(/.{1,4}/g).join('-');
  return String(entered).trim().toUpperCase() === expected;
}

async function issueSession(env, tenantId, branchId = null) {
  if (!branchId) {
    const main = await env.DB.prepare('SELECT id FROM branches WHERE tenant_id=? AND is_main=1 AND status=\'ACTIVE\'').bind(tenantId).first();
    if (!main) throw new Error('Main branch not found');
    branchId = main.id;
  }
  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  const ttl = Number(env.SESSION_TTL_SECONDS || SESSION_TTL);
  await env.DB.prepare('INSERT INTO sessions(token_hash,tenant_id,branch_id,expires_at,created_at) VALUES(?,?,?,?,?)')
    .bind(tokenHash, tenantId, branchId, now + ttl, new Date().toISOString()).run();
  return { token, expiresIn: ttl * 1000 };
}
async function api(request, env, url) {
  const path = url.pathname;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Allow': 'GET, POST, OPTIONS' } });

  if (path === '/api/health' && request.method === 'GET') return json({ status: 'ok', app: 'curtains-pro', storage: 'cloudflare-d1' });

  if (path === '/api/license' && request.method === 'GET') {
    const code = cleanCode(url.searchParams.get('factory') || url.searchParams.get('shop') || '');
    const tenant = code ? await env.DB.prepare('SELECT store_code,trial_started_at,trial_days,activated_at,created_at,license_type,plan_code,subscription_expires_at,max_branches FROM tenants WHERE store_code=? AND status=\'ACTIVE\'').bind(code).first() : null;
    if (!tenant) return json({ success: false, error: 'حساب المعرض غير موجود.' }, 404);
    return json({ success: true, license: licenseFor(tenant) });
  }

  if (path === '/api/activate' && request.method === 'POST') {
    const b = await bodyJson(request).catch(() => ({}));
    const code = cleanCode(b.factoryId || url.searchParams.get('factory') || '');
    const tenant = code ? await env.DB.prepare('SELECT id,store_code,trial_started_at,trial_days,activated_at,created_at,license_type,plan_code,subscription_expires_at,max_branches FROM tenants WHERE store_code=? AND status=\'ACTIVE\'').bind(code).first() : null;
    if (!tenant) return json({ success: false, error: 'حساب المعرض غير موجود.' }, 404);
    if (tenant.activated_at) return json({ success: true, message: 'الحساب مفعل بالفعل.', license: licenseFor(tenant) });
    if (!await verifyCloudActivation(code, b.activationKey, env.ACTIVATION_SECRET)) return json({ success: false, error: 'مفتاح التفعيل غير صحيح.' }, 400);
    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE tenants SET activated_at=?,license_type='LIFETIME' WHERE id=?").bind(now,tenant.id).run();
    tenant.activated_at = now;
    return json({ success: true, message: 'تم تفعيل الحساب سحابياً بنجاح.', license: licenseFor(tenant) });
  }

  if (path === '/api/tenants/info' && request.method === 'GET') {
    const code = cleanCode(url.searchParams.get('factory') || url.searchParams.get('shop') || '');
    if (!code) return json({ ok: false, error: 'كود المعرض مطلوب.' }, 400);
    const t = await env.DB.prepare('SELECT store_code,store_name,status FROM tenants WHERE store_code=?').bind(code).first();
    return json({ ok: true, exists: !!t, factoryId: code, storeName: t?.store_name || null, status: t?.status || 'NOT_FOUND' });
  }

  if (path === '/api/tenants/register' && request.method === 'POST') {
    let b;
    try { b = await bodyJson(request); }
    catch (e) { return json({ ok: false, error: e.message }, 400); }

    const storeName = String(b.storeName || '').trim();
    const ownerName = String(b.ownerName || '').trim();
    const phone = String(b.phone || '').trim();
    const code = cleanCode(b.storeCode || b.factoryCode || b.code);
    const pin = String(b.pin || '').trim();

    if (!storeName || !ownerName || !code || pin.length < 4) {
      return json({ ok: false, error: 'أدخل اسم المعرض واسم المالك والكود ورقم PIN لا يقل عن 4 خانات.' }, 400);
    }
    if (code.length < 3 || code === 'main') {
      return json({ ok: false, error: 'كود المعرض يجب أن يكون 3 أحرف أو أرقام على الأقل، ولا يمكن أن يكون main.' }, 400);
    }

    let stage = 'check_code';
    try {
      const exists = await env.DB.prepare('SELECT id FROM tenants WHERE store_code=?').bind(code).first();
      if (exists) return json({ ok: false, error: 'كود المعرض مستخدم بالفعل. اختر كوداً آخر.', code: 'STORE_CODE_TAKEN' }, 409);

      stage = 'secure_pin';
      const id = crypto.randomUUID();
      const branchId = crypto.randomUUID();
      const salt = randomHex(16);
      const hash = await pinHash(pin, salt);
      const now = new Date().toISOString();
      const data = seedData(storeName);

      stage = 'save_records';
      await env.DB.batch([
        env.DB.prepare('INSERT INTO tenants(id,store_code,store_name,owner_name,phone,pin_salt,pin_hash,status,trial_started_at,trial_days,created_at) VALUES(?,?,?,?,?,?,?,\'ACTIVE\',?,3,?)').bind(id,code,storeName,ownerName,phone,salt,hash,now,now),
        env.DB.prepare('INSERT INTO tenant_data(tenant_id,data_json,revision,updated_at) VALUES(?,?,1,?)').bind(id,JSON.stringify(data),now),
        env.DB.prepare("INSERT INTO branches(id,tenant_id,branch_code,branch_name,status,is_main,created_at) VALUES(?,?, 'main', ?, 'ACTIVE', 1, ?)").bind(branchId,id,storeName,now),
        env.DB.prepare('INSERT INTO branch_data(tenant_id,branch_id,data_json,revision,updated_at) VALUES(?,?,?,1,?)').bind(id,branchId,JSON.stringify(data),now)
      ]);

      stage = 'create_session';
      const session = await issueSession(env, id, branchId);
      return json({
        ok: true,
        sessionToken: session.token,
        expiresIn: session.expiresIn,
        storeCode: code,
        factoryCode: code,
        storeName,
        ownerName,
        status: 'ACTIVE',
        tenant: { storeCode: code, factoryCode: code, storeName, ownerName },
        message: 'تم إنشاء حساب المعرض بنجاح.'
      });
    } catch (error) {
      console.error('[tenant-register] failed at stage:', stage, 'error:', error?.message || error);
      const messages = {
        check_code: 'تعذر التحقق من كود المعرض في قاعدة البيانات.',
        secure_pin: 'تعذر تجهيز رقم PIN الآمن. حاول مرة أخرى.',
        save_records: 'تعذر حفظ بيانات المعرض والفـرع الرئيسي. لم يتم تأكيد إنشاء الحساب.',
        create_session: 'تم حفظ المعرض لكن تعذر إنشاء جلسة الدخول. حاول تسجيل الدخول بكود المعرض ورقم PIN.'
      };
      return json({
        ok: false,
        error: messages[stage] || 'تعذر إنشاء المعرض. حاول مرة أخرى.',
        code: 'REGISTER_' + stage.toUpperCase(),
        stage
      }, 500);
    }
  }

  if (path === '/api/tenants/login' && request.method === 'POST') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    let b; try { b = await bodyJson(request); } catch (e) { return json({ ok: false, error: e.message }, 400); }
    const code = cleanCode(b.storeCode || b.factoryCode || b.code);
    const rateKey = (ip + ':' + code).slice(0, 120);
    const nowSec = Math.floor(Date.now() / 1000);
    const attemptRow = await env.DB.prepare('SELECT window_start,attempt_count FROM login_attempts WHERE ip=?').bind(rateKey).first();
    const activeAttempts = attemptRow && nowSec - Number(attemptRow.window_start) < 900 ? Number(attemptRow.attempt_count) : 0;
    if (activeAttempts >= 10) return json({ ok: false, error: 'محاولات دخول كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.' }, 429);
    const pin = String(b.pin || '').trim();
    const t = await env.DB.prepare('SELECT * FROM tenants WHERE store_code=?').bind(code).first();
    if (!t) {
      await env.DB.prepare(`INSERT INTO login_attempts(ip,window_start,attempt_count) VALUES(?,?,1) ON CONFLICT(ip) DO UPDATE SET attempt_count=CASE WHEN ?-window_start>=900 THEN 1 ELSE attempt_count+1 END, window_start=CASE WHEN ?-window_start>=900 THEN ? ELSE window_start END`).bind(rateKey,nowSec,nowSec,nowSec,nowSec).run();
      return json({ ok: false, error: 'كود المعرض غير مسجل.' }, 404);
    }
    if (t.status !== 'ACTIVE') return json({ ok: false, error: 'هذا الحساب غير نشط.' }, 403);
    const candidate = await pinHash(pin, t.pin_salt);
    if (candidate !== t.pin_hash) {
      await env.DB.prepare(`INSERT INTO login_attempts(ip,window_start,attempt_count) VALUES(?,?,1) ON CONFLICT(ip) DO UPDATE SET attempt_count=CASE WHEN ?-window_start>=900 THEN 1 ELSE attempt_count+1 END, window_start=CASE WHEN ?-window_start>=900 THEN ? ELSE window_start END`).bind(rateKey,nowSec,nowSec,nowSec,nowSec).run();
      return json({ ok: false, error: 'رقم PIN غير صحيح.' }, 401);
    }
    await env.DB.prepare('DELETE FROM login_attempts WHERE ip=?').bind(rateKey).run();
    const session = await issueSession(env, t.id);
    return json({ ok: true, sessionToken: session.token, expiresIn: session.expiresIn, storeCode: t.store_code, factoryCode: t.store_code, storeName: t.store_name, ownerName: t.owner_name, status: t.status });
  }

  if (path === '/api/tenants/list' && request.method === 'GET') return json({ ok: false, error: 'قائمة المعارض غير متاحة للعامة.' }, 403);

  if (path === '/api/branches' && request.method === 'GET') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ ok: false, error: 'جلسة الدخول غير صالحة.' }, 401);
    const rows = await env.DB.prepare('SELECT branch_code,branch_name,address,phone,status,is_main,created_at FROM branches WHERE tenant_id=? ORDER BY is_main DESC,branch_name').bind(tenant.id).all();
    return json({ ok: true, currentBranch: tenant.branch_code, branches: rows.results || [] });
  }

  if (path === '/api/branches' && request.method === 'POST') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ ok: false, error: 'جلسة الدخول غير صالحة.' }, 401);
    let b; try { b = await bodyJson(request); } catch (e) { return json({ ok: false, error: e.message }, 400); }
    const branchName = String(b.branchName || '').trim();
    const branchCode = cleanCode(b.branchCode || '');
    if (!branchName || branchCode.length < 2 || branchCode === 'main') return json({ ok: false, error: 'أدخل اسم الفرع وكوداً من حرفين على الأقل.' }, 400);
    const lic = await env.DB.prepare('SELECT max_branches,license_type,subscription_expires_at,activated_at,trial_started_at,trial_days,created_at,store_code,plan_code FROM tenants WHERE id=?').bind(tenant.id).first();
    if (licenseFor(lic).isLocked) return json({ ok: false, error: 'الترخيص منتهي. جدد الاشتراك أو فعّل ترخيص مدى الحياة لإضافة فروع.' }, 403);
    const count = await env.DB.prepare('SELECT COUNT(*) AS total FROM branches WHERE tenant_id=?').bind(tenant.id).first();
    if (Number(count?.total || 0) >= Number(lic?.max_branches || 1)) return json({ ok: false, error: 'وصلت إلى الحد الأقصى لعدد الفروع في ترخيصك.' }, 403);
    const exists = await env.DB.prepare('SELECT id FROM branches WHERE tenant_id=? AND branch_code=?').bind(tenant.id,branchCode).first();
    if (exists) return json({ ok: false, error: 'كود الفرع مستخدم بالفعل.' }, 409);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const data = seedData(branchName);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO branches(id,tenant_id,branch_code,branch_name,address,phone,status,is_main,created_at) VALUES(?,?,?,?,?,?,'ACTIVE',0,?)").bind(id,tenant.id,branchCode,branchName,String(b.address || '').trim(),String(b.phone || '').trim(),now),
      env.DB.prepare('INSERT INTO branch_data(tenant_id,branch_id,data_json,revision,updated_at) VALUES(?,?,?,1,?)').bind(tenant.id,id,JSON.stringify(data),now)
    ]);
    return json({ ok: true, branch: { code: branchCode, name: branchName }, message: 'تم إنشاء الفرع بنجاح.' }, 201);
  }

  if (path === '/api/branches/switch' && request.method === 'POST') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ ok: false, error: 'جلسة الدخول غير صالحة.' }, 401);
    let b; try { b = await bodyJson(request); } catch (e) { return json({ ok: false, error: e.message }, 400); }
    const code = cleanCode(b.branchCode || '');
    const branch = await env.DB.prepare("SELECT id,branch_code,branch_name FROM branches WHERE tenant_id=? AND branch_code=? AND status='ACTIVE'").bind(tenant.id,code).first();
    if (!branch) return json({ ok: false, error: 'الفرع غير موجود أو غير نشط.' }, 404);
    const session = await issueSession(env,tenant.id,branch.id);
    return json({ ok: true, sessionToken: session.token, expiresIn: session.expiresIn, branch: { code: branch.branch_code, name: branch.branch_name } });
  }

  if (path === '/api/admin/tenants' && request.method === 'GET') {
    if (!env.ADMIN_SECRET) return json({ ok: false, error: 'إعداد مفتاح إدارة النظام مطلوب على الخادم.' }, 503);
    const supplied = request.headers.get('X-Admin-Key') || '';
    if (supplied.length !== env.ADMIN_SECRET.length || supplied !== env.ADMIN_SECRET) return json({ ok: false, error: 'غير مصرح.' }, 401);
    const rows = await env.DB.prepare(`SELECT t.store_code,t.store_name,t.owner_name,t.phone,t.status,t.license_type,t.plan_code,t.subscription_expires_at,t.max_branches,t.created_at,
      (SELECT COUNT(*) FROM branches b WHERE b.tenant_id=t.id AND b.status='ACTIVE') AS branch_count
      FROM tenants t ORDER BY t.created_at DESC LIMIT 500`).all();
    return json({ ok: true, tenants: rows.results || [] });
  }

  if (path === '/api/admin/license' && request.method === 'POST') {
    if (!env.ADMIN_SECRET) return json({ ok: false, error: 'إعداد مفتاح إدارة النظام مطلوب على الخادم.' }, 503);
    const supplied = request.headers.get('X-Admin-Key') || '';
    if (supplied.length !== env.ADMIN_SECRET.length || supplied !== env.ADMIN_SECRET) return json({ ok: false, error: 'غير مصرح.' }, 401);
    let b; try { b = await bodyJson(request); } catch (e) { return json({ ok: false, error: e.message }, 400); }
    const code = cleanCode(b.storeCode || '');
    const type = String(b.licenseType || '').toUpperCase();
    const maxBranches = Math.max(1,Math.min(500,Number(b.maxBranches || 1)));
    if (!code || !['LIFETIME','SUBSCRIPTION','TRIAL'].includes(type)) return json({ ok: false, error: 'بيانات الترخيص غير صحيحة.' }, 400);
    if (type === 'SUBSCRIPTION' && (!b.expiresAt || !Number.isFinite(Date.parse(b.expiresAt)))) return json({ ok: false, error: 'تاريخ انتهاء الاشتراك مطلوب.' }, 400);
    const result = await env.DB.prepare('UPDATE tenants SET license_type=?,plan_code=?,subscription_started_at=?,subscription_expires_at=?,max_branches=?,activated_at=? WHERE store_code=?')
      .bind(type,String(b.planCode || 'custom').slice(0,40),type === 'SUBSCRIPTION' ? new Date().toISOString() : null,type === 'SUBSCRIPTION' ? new Date(b.expiresAt).toISOString() : null,maxBranches,type === 'LIFETIME' ? new Date().toISOString() : null,code).run();
    if (!result.meta.changes) return json({ ok: false, error: 'العميل غير موجود.' }, 404);
    return json({ ok: true, message: 'تم تحديث الترخيص.', licenseType: type, maxBranches });
  }

  if (path === '/api/data' && request.method === 'GET') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ success: false, error: 'جلسة الدخول غير صالحة أو انتهت. سجل الدخول مرة أخرى.' }, 401);
    const row = await env.DB.prepare('SELECT data_json,revision,updated_at FROM branch_data WHERE tenant_id=? AND branch_id=?').bind(tenant.id,tenant.branch_id).first();
    if (!row) return json({ success: false, error: 'لم يتم العثور على بيانات المعرض.' }, 404);
    const etag = `"${await sha256(row.revision + ':' + row.data_json)}"`;
    if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
    let data; try { data = JSON.parse(row.data_json); } catch (_) { return json({ success: false, error: 'بيانات المعرض تالفة.' }, 500); }
    data._rev = row.revision;
    const licenseRow = await env.DB.prepare('SELECT store_code,trial_started_at,trial_days,activated_at,created_at,license_type,plan_code,subscription_expires_at,max_branches FROM tenants WHERE id=?').bind(tenant.id).first();
    const license = licenseFor(licenseRow);
    return json({ success: true, factoryId: tenant.store_code, branch: { code: tenant.branch_code, name: tenant.branch_name }, license, data }, 200, { ETag: etag });
  }

  if (path === '/api/save' && request.method === 'POST') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ success: false, error: 'جلسة الدخول غير صالحة أو انتهت.' }, 401);
    let data; try { data = await bodyJson(request); } catch (e) { return json({ success: false, error: e.message }, 400); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return json({ success: false, error: 'صيغة البيانات غير صالحة.' }, 400);
    const licenseRow = await env.DB.prepare('SELECT store_code,trial_started_at,trial_days,activated_at,created_at,license_type,plan_code,subscription_expires_at,max_branches FROM tenants WHERE id=?').bind(tenant.id).first();
    const license = licenseFor(licenseRow);
    if (license.isLocked) return json({ success: false, isLocked: true, license, error: 'انتهت الفترة التجريبية. أدخل مفتاح التفعيل للمتابعة.' }, 403);
    const current = await env.DB.prepare('SELECT revision,data_json FROM branch_data WHERE tenant_id=? AND branch_id=?').bind(tenant.id,tenant.branch_id).first();
    if (!current) return json({ success: false, error: 'بيانات المعرض غير موجودة.' }, 404);
    const rawBaseRev = request.headers.get('X-Base-Rev');
    const baseRev = Number(rawBaseRev == null || rawBaseRev === '' ? data._rev : rawBaseRev);
    // A full-database snapshot must always carry the exact revision it was
    // based on. Missing/zero/invalid revisions must never bypass concurrency
    // protection and overwrite a newer branch snapshot.
    if (!Number.isSafeInteger(baseRev) || baseRev < 1 || baseRev !== Number(current.revision)) {
      return json({
        success: false,
        conflict: true,
        rev: Number(current.revision),
        error: 'نسخة البيانات المحلية قديمة أو رقم المراجعة غير صالح. احتفظنا بالتعديلات المحلية؛ حدّث البيانات قبل إعادة المحاولة.'
      }, 409);
    }
    const nextRev = current.revision + 1;
    data._rev = nextRev;
    const now = new Date().toISOString();
    const result = await env.DB.prepare('UPDATE branch_data SET data_json=?,revision=?,updated_at=? WHERE tenant_id=? AND branch_id=? AND revision=?')
      .bind(JSON.stringify(data), nextRev, now, tenant.id, tenant.branch_id, current.revision).run();
    if (!result.success || result.meta.changes !== 1) return json({ success: false, conflict: true, error: 'تم تعديل البيانات من جهاز آخر؛ أعد المزامنة.' }, 409);
    const backupName = 'backup_' + now.slice(0, 10) + '.json';
    await env.DB.prepare('INSERT OR REPLACE INTO backups(tenant_id,branch_id,revision,backup_name,data_json,created_at) VALUES(?,?,?,?,?,?)').bind(tenant.id,tenant.branch_id,nextRev,backupName,JSON.stringify(data),now).run();
    return json({ success: true, factoryId: tenant.store_code, rev: nextRev, timestamp: now, message: 'تم حفظ البيانات ومزامنتها.' });
  }

  if (path === '/api/backups' && request.method === 'GET') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ success: false, error: 'جلسة الدخول غير صالحة.' }, 401);
    const downloadName = url.searchParams.get('download');
    if (downloadName) {
      if (!/^backup_[0-9]{4}-[0-9]{2}-[0-9]{2}\.json$/.test(downloadName)) return json({ success: false, error: 'اسم النسخة غير صالح.' }, 400);
      const row = await env.DB.prepare('SELECT data_json FROM backups WHERE backup_name=? AND tenant_id=? AND branch_id=? ORDER BY created_at DESC LIMIT 1').bind(downloadName,tenant.id,tenant.branch_id).first();
      if (!row) return json({ success: false, error: 'النسخة الاحتياطية غير موجودة.' }, 404);
      return new Response(row.data_json, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename=\"${downloadName}\"`, 'Cache-Control': 'no-store' } });
    }
    const rows = await env.DB.prepare('SELECT backup_name,MAX(LENGTH(data_json)) AS size_bytes,MAX(created_at) AS modified_at FROM backups WHERE tenant_id=? AND branch_id=? GROUP BY backup_name ORDER BY modified_at DESC LIMIT 30').bind(tenant.id,tenant.branch_id).all();
    return json({ success: true, backups: (rows.results || []).map(r => ({ name: r.backup_name, sizeKB: Math.max(1, Math.round((r.size_bytes || 0) / 1024)), modifiedAt: r.modified_at })) });
  }

  if (path === '/api/reset' && request.method === 'POST') {
    const tenant = await currentTenant(request, env);
    if (!tenant) return json({ ok: false, error: 'جلسة الدخول غير صالحة.' }, 401);
    let b; try { b = await bodyJson(request); } catch (e) { return json({ ok: false, error: e.message }, 400); }
    const licenseRow = await env.DB.prepare('SELECT store_code,trial_started_at,trial_days,activated_at,created_at,license_type,plan_code,subscription_expires_at,max_branches FROM tenants WHERE id=?').bind(tenant.id).first();
    const license = licenseFor(licenseRow);
    if (license.isLocked) return json({ ok: false, isLocked: true, license, error: 'انتهت الفترة التجريبية. أدخل مفتاح التفعيل للمتابعة.' }, 403);
    const row = await env.DB.prepare('SELECT data_json,revision FROM branch_data WHERE tenant_id=? AND branch_id=?').bind(tenant.id,tenant.branch_id).first();
    if (!row) return json({ ok: false, error: 'بيانات المعرض غير موجودة.' }, 404);
    let data = JSON.parse(row.data_json);
    if (b.fullFactory) {
      data = seedData(tenant.store_name);
    } else {
      data.orders = []; data.posSales = []; data.expenses = []; data.journal = []; data.purchaseRequests = [];
      for (const c of (data.customers || [])) { c.totalSpent = 0; c.balance = 0; c.totalOrders = 0; c.currentDebt = 0; }
      for (const w of (data.workers || [])) w.balance = 0;
      data.treasury = { cashBalance: 0, vodafoneCash: 0, instapay: 0, bankBalance: 0 };
    }
    const rev = Number(row.revision) + 1; data._rev = rev;
    await env.DB.prepare('UPDATE branch_data SET data_json=?,revision=?,updated_at=? WHERE tenant_id=? AND branch_id=?').bind(JSON.stringify(data),rev,new Date().toISOString(),tenant.id,tenant.branch_id).run();
    return json({ ok: true, db: data, success: true, rev });
  }

  if (path === '/api/events') return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(request, env, url); }
      catch (error) { return json({ success: false, ok: false, error: 'حدث خطأ داخلي. حاول مرة أخرى.' }, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
