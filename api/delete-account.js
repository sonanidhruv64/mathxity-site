// Delete Mathxity account: verifies the caller's Supabase JWT, then deletes
// the auth user with the service-role key (Vercel env only, never in page).
// Data rows are deleted client-side first (RLS own-rows); this removes login.
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  const origin = req.headers && req.headers.origin;
  if (origin && !['https://mathxity.com','https://www.mathxity.com'].includes(origin)) {
    res.statusCode = 403; return res.end('{"error":"Bad origin"}');
  }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end('{"error":"POST only"}'); }
  const url = process.env.SUPABASE_URL || 'https://ntlklbmxtokkuagsznlp.supabase.co';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { res.statusCode = 401; return res.end('{"error":"Sign in first"}'); }
  if (!serviceKey) {
    // Data already deleted client-side; auth-user removal needs env setup.
    res.statusCode = 501;
    return res.end('{"error":"Data deleted. Login removal pending server setup.","dataDeleted":true}');
  }
  try {
    const me = await fetch(url + '/auth/v1/user', {
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + token } });
    if (!me.ok) { res.statusCode = 401; return res.end('{"error":"Invalid session"}'); }
    const user = await me.json();
    const del = await fetch(url + '/auth/v1/admin/users/' + user.id, {
      method: 'DELETE',
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey } });
    res.statusCode = del.ok ? 200 : 502;
    res.end(JSON.stringify({ deleted: del.ok }));
  } catch (e) {
    res.statusCode = 502; res.end('{"error":"Delete failed — try again"}');
  }
};
