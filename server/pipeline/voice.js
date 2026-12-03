// ElevenLabs reads the finished script. Pip's premade voice is used for this test.
// If the newest voice model is not on the account, an older one is tried.

const VOICE_ID = 'bIHbv24MWmeRgasZH58o';
const MODELS = ['eleven_v4_turbo', 'eleven_multilingual_v2', 'eleven_turbo_v2_5'];

// A 3 minute script is longer than one ElevenLabs request. Split on a sentence
// near 2,400 characters, speak each piece, and join the audio.
export function chunkScript(text, size = 2400) {
  const parts = [];
  let rest = String(text || '').trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf('. ', size);
    if (cut < size * 0.4) cut = size;
    else cut += 1;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function stripId3(buffer) {
  if (buffer.length > 10 && buffer.slice(0, 3).toString() === 'ID3') {
    const size = ((buffer[6] & 0x7f) << 21) | ((buffer[7] & 0x7f) << 14) | ((buffer[8] & 0x7f) << 7) | (buffer[9] & 0x7f);
    return buffer.slice(10 + size);
  }
  return buffer;
}

async function speakOnce(apiKey, text, modelId) {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({ text, model_id: modelId }),
  });
  if (!response.ok) return { error: (await response.text()).slice(0, 280) };
  return { audio: Buffer.from(await response.arrayBuffer()) };
}

export async function speak(apiKey, text) {
  const pieces = chunkScript(text);
  let modelId = null;
  let lastError = 'ElevenLabs did not return audio.';
  let first = null;
  for (const candidate of MODELS) {
    const result = await speakOnce(apiKey, pieces[0], candidate);
    if (result.audio) { first = result.audio; modelId = candidate; break; }
    lastError = result.error;
  }
  if (!first) throw new Error(lastError);
  if (pieces.length === 1) return first;
  // The later pieces use the model that already worked, all at once.
  const rest = await Promise.all(pieces.slice(1).map(async piece => {
    const result = await speakOnce(apiKey, piece, modelId);
    if (!result.audio) throw new Error(result.error || lastError);
    return stripId3(result.audio);
  }));
  return Buffer.concat([first, ...rest]);
}
