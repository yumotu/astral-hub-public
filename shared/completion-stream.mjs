// Read only assistant text. Never surface private reasoning, tool calls, raw
// provider errors, or an incomplete stream as a completed turn.
export async function readCompletionStream(body, { onDelta, onUsage, signal }) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '',
    output = '',
    bytes = 0,
    stopped = false,
    data = [];
  function event() {
    if (!data.length) return false;
    const payload = data.join('\n');
    data = [];
    if (payload.trim() === '[DONE]') return true;
    const part = JSON.parse(payload);
    if (part.error || !Array.isArray(part.choices)) throw Error();
    if (part.usage) onUsage?.(part.usage);
    const chunk = part.choices[0];
    if (!chunk) return false;
    if (
      stopped ||
      (chunk.index ?? 0) !== 0 ||
      chunk.delta?.tool_calls ||
      chunk.delta?.function_call
    )
      throw Error();
    const text = chunk.delta?.content ?? '';
    if (typeof text !== 'string' || output.length + text.length > 32000) throw Error();
    if (text) {
      output += text;
      onDelta(text);
    }
    if (chunk.finish_reason != null) {
      if (chunk.finish_reason !== 'stop') throw Error();
      stopped = true;
    }
    return false;
  }
  function line(value) {
    const field = value.replace(/\r$/, '');
    if (!field) return event();
    if (field.startsWith('data:')) data.push(field.slice(5).replace(/^ /, ''));
    return false;
  }
  try {
    stream: for await (const chunk of body) {
      signal?.throwIfAborted();
      bytes += chunk.byteLength;
      if (bytes > 2 * 1024 * 1024) throw Error();
      pending += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = pending.indexOf('\n')) !== -1) {
        const next = pending.slice(0, i);
        pending = pending.slice(i + 1);
        if (line(next)) {
          pending = '';
          break stream;
        }
      }
    }
    signal?.throwIfAborted();
    if (pending) line(pending + decoder.decode());
    event();
    if (!stopped || !output.trim()) throw Error();
    return output;
  } catch {
    throw Object.assign(new Error('回复未完整返回，请核对消息状态。'), { status: 502 });
  }
}
