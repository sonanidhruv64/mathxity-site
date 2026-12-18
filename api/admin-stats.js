// Mathxity admin stats: owner-only. Verifies JWT, checks email allowlist
// (ADMIN_EMAIL env, default owner), aggregates via service-role key (env only).
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.statusCode = 405; return res.end('{"error":"GET only"}'); }
  const url = process.env.SUPABASE_URL || 'https://ntlklbmxtokkuagsznlp.supabase.co';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const adminEmail = (process.env.ADMIN_EMAIL || 'sonanidhruv64@gmail.com').toLowerCase();
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { res.statusCode = 401; return res.end('{"error":"Sign in on Mathxity first"}'); }
  if (!serviceKey) { res.statusCode = 501; return res.end('{"error":"Set SUPABASE_SERVICE_ROLE_KEY in Vercel env to enable live stats"}'); }
  try {
    const me = await fetch(url + '/auth/v1/user', {
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + token } });
    if (!me.ok) { res.statusCode = 401; return res.end('{"error":"Invalid session"}'); }
    const user = await me.json();
    if (String(user.email || '').toLowerCase() !== adminEmail) {
      res.statusCode = 403; return res.end('{"error":"Owner only"}');
    }
    async function count(table, query) {
      const r = await fetch(url + '/rest/v1/' + table + '?select=id' + (query || ''), {
        headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey,
                   Prefer: 'count=exact', Range: '0-0' } });
      const range = r.headers.get('content-range') || '';
      const total = range.split('/')[1];
      return total && total !== '*' ? Number(total) : null;
    }
    const today = new Date().toISOString().slice(0, 10);
    const [users, premium, chats, messages, todayMsgs] = await Promise.all([
      count('profiles'), count('profiles', '&plan=neq.free'), count('chats'),
      count('messages'), count('messages', '&created_at=gte.' + today)]);
    res.statusCode = 200;
    res.end(JSON.stringify({ users, premium, chats, messages, messagesToday: todayMsgs,
      note: 'Gemini cost: check AI Studio billing ($5 cap). Stripe after activation.' }));
  } catch (e) {
    res.statusCode = 502; res.end('{"error":"Stats failed"}');
  }
};
