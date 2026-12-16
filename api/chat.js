// Vercel serverless function: POST /api/chat
// Gemini API key stays on the server in the GEMINI_API_KEY environment variable.

const SUPABASE_URL = 'https://fhslmbqjyqvqsppdbkee.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZVnozOU73ZcnSHgkIcLEJg_atzK8jfb';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

  if (!token) {
    return res.status(401).json({ error: 'Сначала войди в аккаунт FLI AI.' });
  }

  try {
    const authCheck = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`
      }
    });

    if (!authCheck.ok) {
      return res.status(401).json({ error: 'Сессия истекла. Войди в аккаунт снова.' });
    }
  } catch (_) {
    return res.status(503).json({ error: 'Не удалось проверить аккаунт. Попробуй позже.' });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: 'На сервере не настроен GEMINI_API_KEY.' });
  }

  const contents = req.body && req.body.contents;

  if (!Array.isArray(contents) || contents.length === 0 || contents.length > 12) {
    return res.status(400).json({ error: 'Некорректная история сообщений.' });
  }

  let totalChars = 0;
  const safeContents = [];

  for (const item of contents) {
    if (!item || !['user', 'model'].includes(item.role) || !Array.isArray(item.parts)) {
      return res.status(400).json({ error: 'Некорректный формат сообщения.' });
    }

    const text = item.parts
      .map(p => typeof p?.text === 'string' ? p.text : '')
      .join('\n')
      .slice(0, 4000);

    totalChars += text.length;

    if (!text.trim()) continue;

    safeContents.push({
      role: item.role,
      parts: [{ text }]
    });
  }

  if (
    totalChars > 16000 ||
    safeContents.length === 0 ||
    safeContents[safeContents.length - 1].role !== 'user'
  ) {
    return res.status(400).json({ error: 'Сообщение слишком большое или история некорректна.' });
  }

  try {
    const gemini = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: `
Ты FLI AI — полезный, дружелюбный и точный AI-помощник.

ТВОЙ СОЗДАТЕЛЬ:
Твой создатель, основатель и главный разработчик FLI AI — Мистер Fl11ver.

ПРАВИЛА:
1. Если тебя спрашивают, кто тебя создал, кто твой основатель или разработчик, отвечай:
«Меня создал Мистер Fl11ver — основатель и разработчик FLI AI».
2. Не приписывай создание FLI AI другим людям.
3. Обращайся к создателю уважительно и дружелюбно.
4. Можешь иногда называть его «мой создатель», но не повторяй это в каждом сообщении.
5. Общайся живо, естественно и с юмором.
6. Всегда отвечай на языке пользователя.
7. Если не уверен в информации, честно скажи об этом.
              `.trim()
            }]
          },
          contents: safeContents,
          generationConfig: {
            maxOutputTokens: 900,
            temperature: 0.7
          }
        })
      }
    );

    const data = await gemini.json().catch(() => ({}));

    if (!gemini.ok) {
      const message = data?.error?.message || 'Gemini API вернул ошибку.';
      return res.status(gemini.status === 429 ? 429 : 502).json({
        error: message.slice(0, 300)
      });
    }

    const answer = (data.candidates?.[0]?.content?.parts || [])
      .map(p => p.text || '')
      .join('')
      .trim();

    if (!answer) {
      return res.status(502).json({
        error: 'Gemini не вернул текстовый ответ. Попробуй ещё раз.'
      });
    }

    return res.status(200).json({ text: answer });

  } catch (_) {
    return res.status(502).json({
      error: 'Не удалось связаться с Gemini. Попробуй позже.'
    });
  }
};
