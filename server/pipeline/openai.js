// One call to OpenAI. The key is read from the environment on the server.
// It is never sent to the browser.

export async function extractClaims(apiKey, article) {
  const model = process.env.OPENAI_EXTRACT_MODEL || 'gpt-5-mini';
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content: [
            'You extract checkable news claims. Reply with JSON only: {"claims":[{"statement":"","evidence_quote":"","claim_type":"other_fact"}]}.',
            'evidence_quote must be copied exactly from the article, at least 20 characters, with no ellipsis.',
            'Every number in the statement must appear in that quote, written the same way.',
            'No investment advice. At most 3 claims. If nothing is checkable, return {"claims":[]}.',
          ].join(' '),
        },
        {
          role: 'user',
          content: `Publication: ${article.publication}\n\n${article.text_content}`,
        },
      ],
      response_format: { type: 'json_object' },
      max_completion_tokens: 1500,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error && data.error.message ? data.error.message : `OpenAI returned ${response.status}`;
    throw new Error(message);
  }
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  let parsed;
  try { parsed = JSON.parse(text || '{}'); } catch { parsed = { claims: [] }; }
  return Array.isArray(parsed.claims) ? parsed.claims.slice(0, 3) : [];
}
