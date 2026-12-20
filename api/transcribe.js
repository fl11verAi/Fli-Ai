const SUPABASE_URL = 'https://fhslmbqjyqvqsppdbkee.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZVnozOU73ZcnSHgkIcLEJg_atzK8jfb';

const config = {
  api: {
    bodyParser: {
      sizeLimit: '6mb'
    }
  }
};

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: 'Method not allowed'
    });
  }

  // Проверка авторизации пользователя
  const token = (req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '')
    .trim();

  if (!token) {
    return res.status(401).json({
      error: 'Сначала войди в аккаунт FLI AI.'
    });
  }

  try {
    const auth = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`
      },
      signal: AbortSignal.timeout(10000)
    });

    if (!auth.ok) {
      return res.status(401).json({
        error: 'Сессия истекла. Войди в аккаунт снова.'
      });
    }
  } catch (error) {
    return res.status(503).json({
      error: 'Не удалось проверить аккаунт. Попробуй позже.'
    });
  }

  // Проверка ключа Groq на сервере
  if (!process.env.GROQ_API_KEY) {
    return res.status(503).json({
      error: 'Голосовое распознавание пока не настроено на сервере.'
    });
  }

  const audio = req.body?.audio;
  const mimeType = String(
    req.body?.mimeType || 'audio/webm'
  ).split(';')[0].toLowerCase();

  const allowed = new Set([
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/wav',
    'audio/x-wav'
  ]);

  if (
    typeof audio !== 'string' ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(audio) ||
    audio.length < 1000 ||
    audio.length > 5 * 1024 * 1024 ||
    !allowed.has(mimeType)
  ) {
    return res.status(400).json({
      error: 'Аудиозапись пустая, слишком большая или имеет неподдерживаемый формат.'
    });
  }

  try {
    const bytes = Buffer.from(audio, 'base64');

    if (!bytes.length || bytes.length > 4 * 1024 * 1024) {
      return res.status(413).json({
        error: 'Аудиозапись слишком большая. Запиши короткое сообщение.'
      });
    }

    const extension =
      mimeType === 'audio/ogg' ? 'ogg' :
      mimeType === 'audio/mp4' ? 'mp4' :
      mimeType === 'audio/mpeg' ? 'mp3' :
      mimeType.includes('wav') ? 'wav' :
      'webm';

    const form = new FormData();

    form.append(
      'file',
      new Blob([bytes], { type: mimeType }),
      `voice.${extension}`
    );

    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'ru');
    form.append('response_format', 'json');
    form.append('temperature', '0');

    const response = await fetch(
      'https://api.groq.com/openai/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`
        },
        body: form,
        signal: AbortSignal.timeout(45000)
      }
    );

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error(
        'FLI TRANSCRIPTION ERROR:',
        response.status,
        result?.error?.message || 'Unknown error'
      );

      return res.status(
        response.status === 429 ? 429 : 502
      ).json({
        error: response.status === 429
          ? 'Сервис распознавания временно перегружен. Попробуй чуть позже.'
          : 'Не удалось распознать аудио. Попробуй записать ещё раз.'
      });
    }

    const text = String(result.text || '').trim();

    if (!text) {
      return res.status(200).json({
        text: ''
      });
    }

    return res.status(200).json({
      text: text.slice(0, 4000)
    });

  } catch (error) {
    console.error(
      'FLI TRANSCRIPTION CONNECTION ERROR:',
      error?.message || error
    );

    return res.status(
      error?.name === 'TimeoutError' ? 504 : 502
    ).json({
      error: 'Не удалось обработать запись. Попробуй ещё раз.'
    });
  }
}

module.exports = handler;
module.exports.config = config;
