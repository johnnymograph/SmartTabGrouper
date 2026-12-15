// Pide una acción al service worker y devuelve su resultado
export async function send(action, data = {}) {
  const response = await chrome.runtime.sendMessage({ action, ...data });
  if (!response?.ok) throw new Error(response?.error || 'No response');
  return response.result;
}

// El tablero se abre una sola vez: si ya existe, se muestra
// hash: '#tabs', '#tabs?paste=1', '#settings' o '#settings?site=ejemplo.com'
export async function openBoard(hash = '#tabs') {
  const url = chrome.runtime.getURL('board.html');
  const existing = (await chrome.tabs.query({})).find(tab => tab.url?.split(/[?#]/)[0] === url);
  if (!existing) {
    await chrome.tabs.create({ url: url + hash });
    return;
  }
  await chrome.tabs.update(existing.id, { active: true, url: url + hash });
  await chrome.windows.update(existing.windowId, { focused: true });
}

const countTabs = number => `${number} ${number === 1 ? 'tab' : 'tabs'}`;

export function describeClose({ closed, open }) {
  const parts = [];
  if (closed > 0 || open === 0) parts.push(`${countTabs(closed)} closed.`);
  if (open > 0) parts.push(`${countTabs(open)} still open: the page may be asking you to confirm.`);
  return parts.join(' ');
}

export function describeUndo({ undone, reopened = 0, failed = 0 }) {
  if (failed > 0) return `${countTabs(reopened)} reopened. ${failed} could not be reopened.`;
  if (!undone) return 'Nothing to undo.';
  return reopened > 0 ? `${countTabs(reopened)} reopened.` : 'Last change undone.';
}

export function describeOrganize({ grouped, ungrouped, modelFailed }) {
  if (modelFailed) return `AI model unavailable: grouped ${grouped} by words only.`;
  const parts = [];
  if (grouped > 0) parts.push(`${countTabs(grouped)} grouped.`);
  if (ungrouped > 0) parts.push(`${countTabs(ungrouped)} removed from groups by your rules.`);
  return parts.join(' ') || 'No new tabs to group.';
}
