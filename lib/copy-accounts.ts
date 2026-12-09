/** How many funded accounts took this one journal trade. 1 means it was not copied. */
export function fundedAccountCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : 1;
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(99, Math.round(parsed));
}

/** Dollar P/L across the funded copies. The stored trade P/L stays the single account. */
export function scaledPnl(profitLoss: number | null | undefined, accounts: unknown): number {
  return (profitLoss ?? 0) * fundedAccountCount(accounts);
}

/** A note such as "2 funded accounts" or "copy traded across 2". Null when the note does not say. */
export function accountCountFromNote(text: string | null | undefined): number | null {
  if (!text) return null;
  const patterns = [
    /\b(?:across|on|over)\s+(\d{1,2})\s+(?:funded\s+)?accounts?\b/i,
    /\b(\d{1,2})\s+(?:funded\s+)?accounts?\b/i,
    /\b(?:funded\s+)?accounts?\s*[:=]\s*(\d{1,2})\b/i,
    /\bcopy(?:\s*traded)?(?:\s+across)?\s*[x×]?\s*(\d{1,2})\b/i,
    /\b[x×]\s*(\d{1,2})\s+(?:funded\s+)?accounts?\b/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const count = Number(match[1]);
    if (count >= 1 && count <= 99) return count;
  }
  return null;
}

export function pastedAccountCount(note: string | null | undefined, source: string, explicit?: unknown): number {
  const fromNote = accountCountFromNote(note);
  if (fromNote) return fromNote;
  if (explicit != null && explicit !== '' && fundedAccountCount(explicit) > 1) return fundedAccountCount(explicit);
  const header = source.split(/\r?\n/).slice(0, 15).join('\n');
  const fromHeader = accountCountFromNote(header);
  if (fromHeader && fromHeader > 1) return fromHeader;
  return explicit == null || explicit === '' ? 1 : fundedAccountCount(explicit);
}
