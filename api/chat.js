// Nano AI: proxy Groq sebagai Vercel Serverless Function (/api/chat).
// Key Groq disimpan di Environment Variable Vercel, tidak pernah ada di file web.
//
// Environment Variables (Vercel > Project > Settings > Environment Variables):
//   GROQ_API_KEY     : key Groq lu (wajib)
//   ALLOWED_ORIGINS  : opsional, pisahkan koma. Default: https://nanoai-xapi.vercel.app
//                      (tambah domain custom / http://localhost:3000 kalau perlu)

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const ALLOWED_MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
const MAX_TOKENS_CAP = 8192;
const MAX_MESSAGES = 200;

module.exports = async (req, res) => {
  const fail = (status, message) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ error: { message } }));
  };

  const allowed = String(process.env.ALLOWED_ORIGINS || 'https://nanoai-xapi.vercel.app')
    .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  const origin = String(req.headers.origin || '').replace(/\/$/, '');

  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return fail(405, 'Gunakan POST.'); }
  if (!allowed.includes(origin)) return fail(403, 'Origin tidak diizinkan. Daftarkan alamat web lu di ALLOWED_ORIGINS.');
  if (!process.env.GROQ_API_KEY) return fail(500, 'Environment variable GROQ_API_KEY belum diatur di Vercel.');

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > MAX_MESSAGES) {
    return fail(400, 'Field messages tidak valid.');
  }
  if (!ALLOWED_MODELS.has(body.model)) return fail(400, 'Model tidak diizinkan.');

  // Hanya field yang diperlukan yang diteruskan ke Groq.
  const temp = Number(body.temperature);
  const maxTok = Number(body.max_completion_tokens);
  const payload = {
    model: body.model,
    messages: body.messages,
    stream: body.stream === true,
    temperature: Number.isFinite(temp) ? Math.min(2, Math.max(0, temp)) : 0.7,
    max_completion_tokens: Number.isFinite(maxTok) && maxTok > 0 ? Math.min(MAX_TOKENS_CAP, Math.floor(maxTok)) : MAX_TOKENS_CAP
  };

  let upstream;
  try {
    upstream = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (_) { return fail(502, 'Server gagal menghubungi Groq.'); }

  res.statusCode = upstream.status;
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  if (!upstream.body) return res.end();

  // Teruskan stream token apa adanya ke browser.
  const reader = upstream.body.getReader();
  req.on('close', () => { reader.cancel().catch(() => {}); });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || res.writableEnded || res.destroyed) break;
      res.write(Buffer.from(value));
    }
  } catch (_) { /* koneksi putus: abaikan */ }
  res.end();
};
