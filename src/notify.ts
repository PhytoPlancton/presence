// Messages sur le téléphone (iMessage / SMS) via l'API EDJ-Labs : appel, question, le prof fait l'appel, synthèse.
// 1 crédit par message : les alertes « appel en cours » sont espacées (voir main).

export interface NotifyTarget {
  token: string;
  /** numéro (+33…) ou email iCloud */
  to: string;
}

export async function sendMessage(t: NotifyTarget, text: string): Promise<void> {
  const res = await fetch('https://api.edj-labs.com/messages/send', {
    method: 'POST',
    headers: { 'X-Api-Token': t.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ address: t.to, text, subject: '' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}
