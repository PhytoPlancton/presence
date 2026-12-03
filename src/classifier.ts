// Classe ce qu'on dit à la personne : appel de présence, vraie question, ou rien qui la concerne.

export type Intent = 'call' | 'question' | 'none';

export interface Verdict {
  intent: Intent;
  reason: string;
  ms: number;
}

export async function classify(opts: {
  apiKey: string;
  model: string;
  name: string;
  sentence: string;
  context: string[];
}): Promise<Verdict> {
  const t0 = Date.now();
  const n = opts.name;
  const system = `Tu surveilles une réunion en visio pour ${n}.
On te donne la dernière phrase transcrite (il peut y avoir des fautes) et un peu de contexte.
Classe la phrase dans UNE catégorie :
- "call" : quelqu'un s'adresse directement à ${n} pour vérifier sa présence et attend une réponse courte
  du type « oui » / « présent » / « je suis là ». Ex. : « ${n} ? », « ${n}, tu es là ? », « ${n}, tu nous entends ? »,
  « ${n} est là ? », un appel nominatif.
- "question" : quelqu'un s'adresse directement à ${n} et attend une vraie réponse de fond (avis, explication,
  chiffre, choix, demande d'intervenir). Ex. : « ${n}, t'en penses quoi ? », « ${n}, tu peux nous expliquer… ? »,
  « ${n}, à toi », « ${n}, tu nous fais le point ? ».
- "none" : on parle de ${n} à la troisième personne (« comme disait ${n} », « ${n} a envoyé le doc »),
  c'est une autre personne au nom proche, ou ce n'est pas adressé à ${n}.
En cas de doute entre "call" et "question", choisis "question". En cas de doute sur le fait qu'on s'adresse à ${n}, choisis "none".
Réponds en JSON : {"intent": "call" | "question" | "none", "reason": "<5 mots max>"}`;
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
  const intent: Intent = parsed.intent === 'call' || parsed.intent === 'question' ? parsed.intent : 'none';
  return { intent, reason: String(parsed.reason ?? ''), ms: Date.now() - t0 };
}
