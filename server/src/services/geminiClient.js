import { AppError } from '../utils/AppError.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_GEMINI_TIMEOUT_MS = 5000;

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function logAiEvent(level, event, details = {}) {
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...details,
  };
  const output = JSON.stringify(payload);
  if (level === 'error') {
    console.error(output);
  } else {
    console.log(output);
  }
}

export function getGeminiConfig(options = {}, defaultTimeoutMs = DEFAULT_GEMINI_TIMEOUT_MS) {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY)?.trim() || '';
  const model =
    (options.model ?? process.env.GEMINI_MODEL)?.trim() || DEFAULT_GEMINI_MODEL;

  const rawTimeout = options.timeoutMs ?? options.envTimeoutMs;
  let timeoutMs = defaultTimeoutMs;
  if (rawTimeout !== undefined && rawTimeout !== '') {
    const parsed = Number(rawTimeout);
    if (Number.isInteger(parsed) && parsed >= 50 && parsed <= 30_000) {
      timeoutMs = parsed;
    }
  }

  return { apiKey, model, timeoutMs };
}

export async function callGeminiRaw({
  systemInstruction,
  userContent,
  temperature = 0,
  maxOutputTokens = 200,
  responseMimeType = 'application/json',
  serviceLabel = 'AI service',
  eventPrefix = 'ai',
  options = {},
}) {
  const { apiKey, model, timeoutMs } = getGeminiConfig(options);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (!apiKey) {
    logAiEvent('error', `${eventPrefix}_not_configured`, {
      message: 'GEMINI_API_KEY environment variable is not set',
    });
    throw new AppError(503, `${serviceLabel} is currently unavailable`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchImpl(
      `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userContent }],
            },
          ],
          generationConfig: {
            temperature,
            maxOutputTokens,
            responseMimeType,
          },
        }),
        signal: controller.signal,
      }
    );
  } catch (error) {
    if (error?.name === 'AbortError') {
      logAiEvent('error', `${eventPrefix}_timeout`, { timeoutMs });
      throw new AppError(503, `${serviceLabel} timed out`);
    }
    logAiEvent('error', `${eventPrefix}_request_failed`, {
      name: error?.name,
    });
    throw new AppError(503, `${serviceLabel} is currently unavailable`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response?.ok) {
    logAiEvent('error', `${eventPrefix}_provider_error`, {
      status: response?.status,
    });
    throw new AppError(503, `${serviceLabel} is currently unavailable`);
  }

  try {
    return await response.json();
  } catch {
    logAiEvent('error', `${eventPrefix}_invalid_response`, {
      reason: 'non_json_provider_body',
    });
    throw new AppError(503, `${serviceLabel} returned an invalid response`);
  }
}

export function extractGeminiJson(responseBody) {
  const text = responseBody?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string' || !text.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
