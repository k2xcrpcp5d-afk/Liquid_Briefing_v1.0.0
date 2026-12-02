// ElevenLabs reads the finished script. Pip's premade voice is used for this test.
// If the newest voice model is not on the account, an older one is tried.

const VOICE_ID = 'bIHbv24MWmeRgasZH58o';
const MODELS = ['eleven_v4_turbo', 'eleven_multilingual_v2', 'eleven_turbo_v2_5'];

export async function speak(apiKey, text) {
  let lastError = 'ElevenLabs did not return audio.';
  for (const modelId of MODELS) {
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}`, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({ text: text.slice(0, 2500), model_id: modelId }),
    });
    if (response.ok) return Buffer.from(await response.arrayBuffer());
    lastError = (await response.text()).slice(0, 280);
  }
  throw new Error(lastError);
}
