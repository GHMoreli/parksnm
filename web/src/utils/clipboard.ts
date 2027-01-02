/**
 * Universal HTTP-safe clipboard writer for ParksNM.
 * Works on desktop pywebview, HTTPS/localhost (navigator.clipboard),
 * and plain HTTP LAN origins (e.g. http://10.x.x.x:18210) via textarea + execCommand fallback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const payload = String(text ?? '');
  if (!payload) return false;

  try {
    const pyApi = (
      window as unknown as {
        pywebview?: { api?: { write_clipboard?: (t: string) => Promise<boolean> | boolean } };
      }
    ).pywebview?.api;
    if (pyApi?.write_clipboard) {
      const ok = await pyApi.write_clipboard(payload);
      if (ok) return true;
    }
  } catch {}

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      return true;
    }
  } catch {}

  if (typeof document === 'undefined') return false;

  try {
    const ta = document.createElement('textarea');
    ta.value = payload;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);

    const prevSelection = document.getSelection();
    const prevRanges: Range[] = [];
    if (prevSelection) {
      for (let i = 0; i < prevSelection.rangeCount; i += 1) {
        prevRanges.push(prevSelection.getRangeAt(i).cloneRange());
      }
    }

    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, payload.length);
    const ok = Boolean(document.execCommand && document.execCommand('copy'));
    document.body.removeChild(ta);

    if (prevSelection) {
      try {
        prevSelection.removeAllRanges();
        for (const r of prevRanges) prevSelection.addRange(r);
      } catch {}
    }
    return ok;
  } catch {
    return false;
  }
}
