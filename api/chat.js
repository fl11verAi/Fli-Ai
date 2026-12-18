const SUPABASE_URL = 'https://fhslmbqjyqvqsppdbkee.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZVnozOU73ZcnSHgkIcLEJg_atzK8jfb';

const GEMINI_MODEL = 'gemini-3.5-flash';

const MAX_IMAGES = 4;
const MAX_IMAGE_CHARS = 3200000;

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp'
]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: 'Method not allowed'
    });
  }

  const token = (req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '')
    .trim();

  if (!token) {
    return res.status(401).json({
      error: 'Сначала войди в аккаунт FLI AI.'
    });
  }

  // SUPABASE AUTH
  try {
    const authCheck = await fetch(
      `${SUPABASE_URL}/auth/v1/user`,
      {
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`
        }
      }
    );

    if (!authCheck.ok) {
      console.error('FLI AUTH ERROR:', authCheck.status);

      return res.status(401).json({
        error: 'Сессия истекла. Войди в аккаунт снова.'
      });
    }
  } catch (error) {
    console.error('FLI AUTH CONNECTION ERROR:', error.message);

    return res.status(503).json({
      error: 'Не удалось проверить аккаунт. Попробуй позже.'
    });
  }

  // GEMINI API KEY
  if (!process.env.GEMINI_API_KEY) {
    console.error('FLI ERROR: GEMINI_API_KEY is missing');

    return res.status(500).json({
      error: 'На сервере не настроен GEMINI_API_KEY.'
    });
  }

  // VALIDATE HISTORY
  const contents = req.body && req.body.contents;

  if (
    !Array.isArray(contents) ||
    contents.length === 0 ||
    contents.length > 12
  ) {
    return res.status(400).json({
      error: 'Некорректная история сообщений.'
    });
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
      return res.status(400).json({
        error: 'Некорректный формат сообщения.'
      });
    }

    const safeParts = [];

    for (const part of item.parts) {
      if (typeof part?.text === 'string') {
        const text = part.text.slice(0, 4000);

        totalChars += text.length;

        if (text.trim()) {
          safeParts.push({ text });
        }

        continue;
      }

      const image = part?.inlineData;

      if (image) {
        if (item.role !== 'user') {
          return res.status(400).json({
            error: 'Изображения разрешены только в сообщениях пользователя.'
          });
        }

        const mimeType = image.mimeType;
        const data = image.data;

        if (
          !ALLOWED_IMAGE_TYPES.has(mimeType) ||
          typeof data !== 'string' ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
          data.length < 16
        ) {
          return res.status(400).json({
            error: 'Формат изображения не поддерживается.'
          });
        }

        imageCount++;
        totalImageChars += data.length;

        if (imageCount > MAX_IMAGES) {
          return res.status(400).json({
            error: 'Можно отправить не более 4 фотографий за раз.'
          });
        }

        if (totalImageChars > MAX_IMAGE_CHARS) {
          return res.status(413).json({
            error: 'Фотографии слишком большие. Уменьши их размер.'
          });
        }

        safeParts.push({
          inlineData: {
            mimeType,
            data
          }
        });
      }
    }

    if (safeParts.length) {
      safeContents.push({
        role: item.role,
        parts: safeParts
      });
    }
  }

  if (
    totalChars > 16000 ||
    safeContents.length === 0 ||
    safeContents[safeContents.length - 1].role !== 'user'
  ) {
    return res.status(400).json({
      error: 'Сообщение слишком большое или история некорректна.'
    });
  }

  // GEMINI REQUEST
  try {
    const requestBody = {
      systemInstruction: {
        parts: [{
          text:
            'Ты FLI AI — полезный, дружелюбный и точный AI-помощник. ' +
            'Отвечай на языке пользователя. ' +
            'Будь внимательным, умным, понятным и естественным. ' +
            'Если пользователь прислал изображение, внимательно изучи его содержимое: ' +
            'распознавай текст, объясняй схемы и помогай разбирать учебные задания пошагово. ' +
            'Не выдумывай нечитаемые детали. ' +
            'Если часть изображения неразборчива, прямо скажи об этом. ' +
            'Если не уверен, честно обозначь неопределённость.'
        }]
      },
      contents: safeContents,
      generationConfig: {
        maxOutputTokens: 1200
      }
    };

    let gemini = null;

    // RETRY: MAXIMUM 3 ATTEMPTS
    for (let attempt = 0; attempt < 3; attempt++) {
      console.log(`FLI GEMINI REQUEST: attempt ${attempt + 1}`);

      gemini = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': process.env.GEMINI_API_KEY
          },
          body: JSON.stringify(requestBody)
        }
      );

      if (gemini.ok) {
        console.log('FLI GEMINI SUCCESS:', gemini.status);
        break;
      }

      const retryable = [
        408, 429, 500, 502, 503, 504
      ].includes(gemini.status);

      if (!retryable || attempt === 2) {
        break;
      }

      console.log(
        `FLI GEMINI RETRY: status ${gemini.status}, attempt ${attempt + 1}`
      );

      await sleep(1000 * (2 ** attempt));
    }

    const data = await gemini.json().catch(() => ({}));

    // DETAILED GOOGLE ERROR LOG
    if (!gemini.ok) {
      console.error('FLI AI GEMINI ERROR:', {
        status: gemini.status,
        statusText: gemini.statusText,
        model: GEMINI_MODEL,
        googleError: data?.error?.message || 'No error message',
        googleErrorStatus: data?.error?.status || 'Unknown'
      });

      if (gemini.status === 429) {
        return res.status(429).json({
          error: 'FLI AI временно достиг лимита запросов Gemini. Попробуй позже.'
        });
      }

      if (gemini.status === 503) {
        return res.status(503).json({
          error: 'Gemini сейчас перегружен. Попробуй немного позже.'
        });
      }

      if (gemini.status === 504) {
        return res.status(504).json({
          error: 'Gemini слишком долго отвечает. Попробуй ещё раз.'
        });
      }

      if (gemini.status === 404) {
        return res.status(502).json({
          error: 'Модель Gemini не найдена или недоступна для API-ключа.'
        });
      }

      return res.status(502).json({
        error: 'Ошибка Gemini API. Попробуй ещё раз.'
      });
    }

    // EXTRACT ANSWER
    const answer = (
      data.candidates?.[0]?.content?.parts || []
    )
      .map(part => part.text || '')
      .join('')
      .trim();

    if (!answer) {
      console.error('FLI GEMINI EMPTY RESPONSE:', {
        finishReason: data.candidates?.[0]?.finishReason,
        promptFeedback: data.promptFeedback
      });

      return res.status(502).json({
        error: 'Gemini не вернул текстовый ответ. Попробуй ещё раз.'
      });
    }

    console.log('FLI AI RESPONSE SUCCESS');

    return res.status(200).json({
      text: answer
    });

  } catch (error) {
    console.error('FLI AI SERVER EXCEPTION:', {
      message: error?.message || 'Unknown error',
      name: error?.name || 'Error'
    });

    return res.status(502).json({
      error: 'Не удалось связаться с Gemini. Попробуй позже.'
    });
  }
};
