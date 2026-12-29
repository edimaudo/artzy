import { getSettings } from './storage.js';

const DEFAULTS = {
  mozilla_otari:{baseUrl:'https://api.otari.ai/api/v1',model:'alibaba/qwen3.8-flash',needsKey:true},
  openrouter:{baseUrl:'https://openrouter.ai/api/v1',model:'openai/gpt-4o-mini',needsKey:true},
  openai:{baseUrl:'https://api.openai.com/v1',model:'gpt-4.1-mini',needsKey:true},
  ollama:{baseUrl:'http://localhost:11434/v1',model:'qwen2.5:7b',needsKey:false},
  custom:{baseUrl:'',model:'',needsKey:true}
};

const MAX_RESPONSE_BYTES = 1_048_576;

export function getProviderDefaults(provider) { return DEFAULTS[provider] || DEFAULTS.custom; }

export function getActiveProvider(settings = getSettings()) {
  const defaults = getProviderDefaults(settings.provider);
  return { ...settings, baseUrl:(settings.baseUrl || defaults.baseUrl).replace(/\/$/, ''), model:settings.model || defaults.model, needsKey:defaults.needsKey };
}

export function isProviderReady(settings = getSettings()) {
  const active = getActiveProvider(settings);
  return Boolean(active.baseUrl && active.model && (!active.needsKey || active.apiKey));
}

function mergeToolCall(slots, delta) {
  const index = Number.isInteger(delta.index) ? delta.index : slots.length;
  if (!slots[index]) slots[index] = { id:'', type:'function', function:{ name:'', arguments:'' } };
  const target = slots[index];
  if (delta.id) target.id += delta.id;
  if (delta.type) target.type = delta.type;
  if (delta.function?.name) target.function.name += delta.function.name;
  if (delta.function?.arguments) target.function.arguments += delta.function.arguments;
}

export async function readChatCompletionStream(response, onContentDelta = () => {}, signal) {
  const contentType = response.headers.get('content-type') || '';
  if (!/text\/event-stream/i.test(contentType)) {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error('The model response exceeded the allowed size.');
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error('The model provider did not return a valid response.'); }
    const message = payload.choices?.[0]?.message;
    if (!message) throw new Error('The model response did not include a chat message.');
    if (message.content) onContentDelta(String(message.content));
    return { message, model:payload.model || '' };
  }
  if (!response.body?.getReader) throw new Error('This browser cannot read the model response stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const toolCalls = [];
  let buffer = '';
  let total = 0;
  let content = '';
  let model = '';
  let finishReason = null;

  function processEvent(block) {
    const data = block.split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') return;
    let payload;
    try { payload = JSON.parse(data); } catch { throw new Error('The model provider sent malformed stream data.'); }
    if (payload.model) model = payload.model;
    const choice = payload.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      onContentDelta(delta.content);
    }
    for (const call of delta.tool_calls || []) mergeToolCall(toolCalls, call);
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }

  try {
    while (true) {
      if (signal?.aborted) throw signal.reason || new DOMException('Request cancelled.', 'AbortError');
      const { value, done } = await reader.read();
      if (value) {
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) throw new Error('The model response exceeded the allowed size.');
        buffer = (buffer + decoder.decode(value, { stream:!done })).replace(/\r\n/g,'\n').replace(/\r/g,'\n');
      }
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary).replace(/\r/g, '');
        buffer = buffer.slice(boundary + 2);
        processEvent(block);
      }
      if (done) break;
    }
    if (buffer.trim()) processEvent(buffer.replace(/\r/g, ''));
  } finally {
    try { await reader.cancel(); } catch { /* stream already closed */ }
  }

  return {
    message:{ role:'assistant', content, ...(toolCalls.length ? {tool_calls:toolCalls.filter((call) => call.function.name)} : {}), ...(finishReason ? {finish_reason:finishReason} : {}) },
    model
  };
}

export async function chatCompletion(messages, tools, settings = getSettings(), {
  signal, onContentDelta = () => {}, timeoutMs = 30000
} = {}) {
  const active = getActiveProvider(settings);
  if (!isProviderReady(settings)) throw new Error('Open AI settings in the Ask artzy panel and add a provider connection before starting a conversation.');
  let url;
  try { url = new URL(`${active.baseUrl}/chat/completions`); } catch { throw new Error('The configured model API URL is invalid.'); }
  if (url.username || url.password || url.hash) throw new Error('The model API URL cannot contain credentials or a fragment.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('The model API must use HTTPS, except for a local development server.');

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal?.reason || new DOMException('Request cancelled.','AbortError'));
  signal?.addEventListener('abort', abortFromCaller, { once:true });
  if (signal?.aborted) abortFromCaller();
  const timeout = Math.max(1000, Math.min(Number(timeoutMs) || 30000, 60000));
  const timer = setTimeout(() => controller.abort(new DOMException('The model request timed out.','TimeoutError')), timeout);
  const headers = { 'Content-Type':'application/json', 'Accept':'text/event-stream, application/json' };
  if (active.apiKey) headers.Authorization = `Bearer ${active.apiKey}`;

  try {
    const response = await fetch(url, {
      method:'POST', headers, credentials:'omit', redirect:'error', cache:'no-store', signal:controller.signal,
      body:JSON.stringify({model:active.model,messages,tools,tool_choice:'auto',temperature:0.2,stream:true})
    });
    if (!response.ok) {
      const description = await response.text().catch(() => '');
      throw new Error(`Model request failed (${response.status}). ${description.slice(0,220)}`);
    }
    const result = await readChatCompletionStream(response, onContentDelta, controller.signal);
    return { ...result, model:result.model || active.model };
  } catch (error) {
    if (error?.name === 'TimeoutError' || controller.signal.reason?.name === 'TimeoutError') throw new Error('The model request timed out. No automatic retry was made.');
    if (error?.name === 'AbortError') throw new Error('The model request was cancelled.');
    if (error instanceof TypeError) throw new Error(`Could not connect to ${url.origin}. Check the provider URL, availability and browser CORS permission.`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}
