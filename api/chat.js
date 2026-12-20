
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

const SYSTEM_PROMPT =
  'Ты FLI AI — полезный, дружелюбный и точный AI-помощник. ' +
  'Отвечай на языке пользователя. ' +
  'Будь внимательным, умным, понятным и естественным. ' +
  'Если пользователь прислал изображение, внимательно изучи его содержимое: ' +
  'распознавай текст, объясняй схемы и помогай разбирать учебные задания пошагово. ' +
  'Не выдумывай нечитаемые детали. ' +
  'Если часть изображения неразборчива, прямо скажи об этом. ' +
  'Если не уверен, честно обозначь неопределённость. ' +
  'Если пользователь спрашивает, на какой модели или у какого провайдера ты работаешь, ' +
  'не называй конкретные модели, версии, компании-провайдеры или внутреннюю архитектуру. ' +
  'Не утверждай, что работаешь на GPT-4, GPT-5 или любой другой конкретной модели, если это не подтверждено. ' +
  'Кратко отвечай: «Я — FLI AI, использую внутреннюю конфигурацию ИИ-сервисов FLI AI. ' +
  'Технические детали моделей не отображаются в чате». ' +
  'Не выдумывай сведения о своей модели.';

const GROQ_FAST_MODEL = 'openai/gpt-oss-20b';
const GROQ_FALLBACK_MODEL = 'openai/gpt-oss-120b';

function getLatestUserText(contents) {
  const latest = [...contents].reverse().find(item => item.role === 'user');
  return (latest?.parts || [])
    .map(part => part.text || '')
    .join('\n')
    .trim();
}

function isComplexRequest(contents, hasImages) {
  if (hasImages) return true;

  const text = getLatestUserText(contents);
  const lower = text.toLowerCase();

  const complexPatterns = [
    /```|<\/?[a-z][\s\S]*>/i,
    /\b(code|debug|refactor|algorithm|architecture|database|api|backend|frontend)\b/i,
    /(напиши код|исправь код|найди ошибк|разработай|архитектур|алгоритм|программ|сервер|база данных|api|backend|frontend)/i,
    /(докажи|обоснуй|сравни подробно|проанализируй|пошагово|несколько этапов|по пунктам)/i,
    /[=<>]{2,}|\\frac|\\sum|\\int/
  ];

  const questionCount = (text.match(/\?/g) || []).length;

  return text.length > 700 ||
    questionCount >= 3 ||
    complexPatterns.some(pattern => pattern.test(lower));
}

function buildGroqMessages(contents) {
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];

  for (const item of contents) {
    const content = (item.parts || [])
      .map(part => part.text || '')
      .filter(Boolean)
      .join('\n');

    if (content.trim()) {
      messages.push({
        role: item.role === 'model' ? 'assistant' : 'user',
        content
      });
    }
  }

  return messages;
}

async function callGroq(contents, model) {
  if (!process.env.GROQ_API_KEY) {
    return {
      ok: false,
      status: 503,
      message: 'GROQ_API_KEY is missing'
    };
  }

  try {
    const response = await fetch(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`
        },
        body: JSON.stringify({
          model,
          messages: buildGroqMessages(contents),
          max_tokens: 1200,
          temperature: 0.6
        }),
        signal: AbortSignal.timeout(45000)
      }
    );

    const data = await response.json().catch(() => ({}));
    const answer = data.choices?.[0]?.message?.content?.trim() || '';

    if (!response.ok || !answer) {
      console.error('FLI GROQ ERROR:', {
        status: response.status,
        model,
        message: data?.error?.message || 'Empty response'
      });

      return {
        ok: false,
        status: response.status || 502,
        message: data?.error?.message || 'Groq returned an empty response'
      };
    }

    console.log('FLI GROQ SUCCESS:', model);

    return {
      ok: true,
      answer,
      model
    };
  } catch (error) {
    console.error('FLI GROQ CONNECTION ERROR:', error?.message || error);

    return {
      ok: false,
      status: error?.name === 'TimeoutError' ? 504 : 502,
      message: error?.message || 'Groq connection failed'
    };
  }
}

async function callGemini(contents) {
  const requestBody = {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT }]
    },
    contents,
    generationConfig: {
      maxOutputTokens: 1200
    }
  };

  let response = null;
  let data = {};

  for (let attempt = 0; attempt < 3; attempt++) {
    console.log(`FLI GEMINI REQUEST: attempt ${attempt + 1}`);

    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': process.env.GEMINI_API_KEY
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(45000)
        }
      );
    } catch (error) {
      console.error('FLI GEMINI CONNECTION ERROR:', error?.message || error);

      return {
        ok: false,
        status: error?.name === 'TimeoutError' ? 504 : 502,
        message: error?.message || 'Gemini connection failed'
      };
    }

    data = await response.json().catch(() => ({}));

    if (response.ok) break;

    const retryable = [408, 429, 500, 502, 503, 504]
      .includes(response.status);

    if (!retryable || attempt === 2) break;

    await sleep(1000 * (2 ** attempt));
  }

  if (!response?.ok) {
    console.error('FLI GEMINI ERROR:', {
      status: response?.status,
      model: GEMINI_MODEL,
      message: data?.error?.message || 'No error message'
    });

    return {
      ok: false,
      status: response?.status || 502,
      message: data?.error?.message || 'Gemini request failed'
    };
  }

  const answer = (data.candidates?.[0]?.content?.parts || [])
    .map(part => part.text || '')
    .join('')
    .trim();

  if (!answer) {
    return {
      ok: false,
      status: 502,
      message: 'Gemini returned an empty response'
    };
  }

  console.log('FLI GEMINI SUCCESS:', GEMINI_MODEL);

  return {
    ok: true,
    answer,
    model: GEMINI_MODEL
  };
}

function getPublicError(status) {
  if (status === 429) {
    return {
      status: 429,
      error: 'FLI AI временно достиг лимита запросов. Попробуй позже.'
    };
  }

  if (status === 503) {
    return {
      status: 503,
      error: 'AI-сервисы сейчас недоступны. Попробуй немного позже.'
    };
  }

  if (status === 504) {
    return {
      status: 504,
      error: 'AI-сервис слишком долго отвечает. Попробуй ещё раз.'
    };
  }

  return {
    status: 502,
    error: 'Не удалось получить ответ от AI-сервисов. Попробуй ещё раз.'
  };
}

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

  // SMART HYBRID ROUTER
  const hasImages = imageCount > 0;
  const complexRequest = isComplexRequest(safeContents, hasImages);

  const primaryProvider =
    (hasImages || complexRequest || !process.env.GROQ_API_KEY)
      ? 'gemini'
      : 'groq';

  console.log('FLI AI ROUTE:', {
    provider: primaryProvider,
    complexity: complexRequest ? 'complex' : 'simple',
    hasImages
  });

  let result;

  if (primaryProvider === 'groq') {
    result = await callGroq(safeContents, GROQ_FAST_MODEL);

    if (!result.ok) {
      console.log('FLI AI FALLBACK: Groq -> Gemini');
      result = await callGemini(safeContents);
    }
  } else {
    result = await callGemini(safeContents);

    if (!result.ok && process.env.GROQ_API_KEY && !hasImages) {
      console.log('FLI AI FALLBACK: Gemini -> Groq');
      result = await callGroq(safeContents, GROQ_FALLBACK_MODEL);
    }
  }

  if (!result?.ok || !result.answer) {
    const publicError = getPublicError(result?.status);

    return res.status(publicError.status).json({
      error: publicError.error
    });
  }

  console.log('FLI AI RESPONSE SUCCESS:', result.model);

  return res.status(200).json({
    text: result.answer
  });
};
