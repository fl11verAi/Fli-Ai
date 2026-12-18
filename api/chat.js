// Vercel serverless function: POST /api/chat
// Gemini API key stays on the server in GEMINI_API_KEY.
const SUPABASE_URL = 'https://fhslmbqjyqvqsppdbkee.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZVnozOU73ZcnSHgkIcLEJg_atzK8jfb';

const GEMINI_MODEL = 'gemini-3.5-flash';
const MAX_IMAGES = 4;
const MAX_IMAGE_CHARS = 3200000;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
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
  let totalImageChars = 0;
  let imageCount = 0;
  const safeContents = [];

  for (const item of contents) {
    if (
      !item ||
      !['user', 'model'].includes(item.role) ||
      !Array.isArray(item.parts) ||
      item.parts.length === 0 ||
      item.parts.length > 5
    ) {
      return res.status(400).json({ error: 'Некорректный формат сообщения.' });
    }

    const safeParts = [];

    for (const part of item.parts) {
      if (typeof part?.text === 'string') {
        const text = part.text.slice(0, 4000);
        totalChars += text.length;
        if (text.trim()) safeParts.push({ text });
        continue;
      }

      const image = part?.inlineData;
      if (image) {
        if (item.role !== 'user') {
          return res.status(400).json({ error: 'Изображения разрешены только в сообщениях пользователя.' });
        }

        const mimeType = image.mimeType;
        const data = image.data;

        if (
          !ALLOWED_IMAGE_TYPES.has(mimeType) ||
          typeof data !== 'string' ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
          data.length < 16
        ) {
          return res.status(400).json({ error: 'Формат изображения не поддерживается.' });
        }

        imageCount += 1;
        totalImageChars += data.length;

        if (imageCount > MAX_IMAGES) {
          return res.status(400).json({ error: 'Можно отправить не более 4 фотографий за раз.' });
        }

        if (totalImageChars > MAX_IMAGE_CHARS) {
          return res.status(413).json({ error: 'Фотографии слишком большие. Уменьши их размер и попробуй снова.' });
        }

        safeParts.push({
          inlineData: { mimeType, data }
        });
      }
    }

    if (safeParts.length) {
      safeContents.push({ role: item.role, parts: safeParts });
    }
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
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text:
                'Ты FLI AI — полезный, дружелюбный и точный AI-помощник. ' +
                'Отвечай на языке пользователя. Если пользователь прислал изображение, ' +
                'внимательно изучи его содержимое: распознавай текст, объясняй схемы и ' +
                'помогай разбирать учебные задания пошагово. Не выдумывай нечитаемые детали; ' +
                'если часть изображения неразборчива, прямо скажи об этом. ' +
                'Если не уверен, честно обозначь неопределённость.'
            }]
          },
          contents: safeContents,
          generationConfig: { maxOutputTokens: 1200 }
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
      .map(part => part.text || '')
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
