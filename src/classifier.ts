// Vérifie avec un LLM qu'on APPELLE la personne (et pas qu'on parle d'elle).

export interface Verdict {
  call: boolean;
  reason: string;
  ms: number;
}

export async function isCall(opts: {
  apiKey: string;
  model: string;
  name: string;
  sentence: string;
  context: string[];
}): Promise<Verdict> {
  const t0 = Date.now();
  const system = `Tu surveilles une réunion en visio pour ${opts.name}.
On te donne la dernière phrase transcrite (il peut y avoir des fautes) et un peu de contexte.
Réponds "call": true UNIQUEMENT si quelqu'un s'adresse directement à ${opts.name} pour vérifier sa présence
et attend une réponse courte du type « oui » / « présent » / « je suis là ». Exemples : appel nominatif
(« ${opts.name} ? »), « ${opts.name}, tu es là ? », « ${opts.name}, tu nous entends ? », « ${opts.name} est là ? ».
Réponds "call": false si :
- on parle de ${opts.name} à la troisième personne (« comme disait ${opts.name} », « ${opts.name} a envoyé le doc ») ;
- on pose à ${opts.name} une vraie question de fond (avis, explication, chiffre) : un simple « oui » serait faux ;
- c'est une autre personne qui porte un nom proche, ou c'est ambigu.
En cas de doute, false. Réponds en JSON : {"call": boolean, "reason": "<5 mots max>"}`;
  const user = (opts.context.length ? `Contexte :\n${opts.context.map((c) => `- ${c}`).join('\n')}\n\n` : '')
    + `Dernière phrase : « ${opts.sentence} »`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      temperature: 0,
      max_completion_tokens: 40,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j: any = await res.json();
  const parsed = JSON.parse(j.choices?.[0]?.message?.content ?? '{}');
  return { call: parsed.call === true, reason: String(parsed.reason ?? ''), ms: Date.now() - t0 };
}
