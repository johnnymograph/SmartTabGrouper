// Vista del traspaso entre perfiles: revisar y copiar, pegar, y cerrar las originales
import { send } from './messages.js';
import { getBusyReasons, isCopyable, parseTabs, serializeTabs } from './transfer.js';

const $ = id => document.getElementById(id);
const PENDING_KEY = 'pendingTransfer'; // storage.session: los ids de pestaña no sobreviven al reinicio
const CLOSE_WAIT_MS = 1500;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

async function getTabs(ids) {
  const tabs = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)));
  return tabs.filter(Boolean);
}

async function getPending() {
  return (await chrome.storage.session.get(PENDING_KEY))[PENDING_KEY] ?? null;
}
const setPending = pending => chrome.storage.session.set({ [PENDING_KEY]: pending });
const clearPending = () => chrome.storage.session.remove(PENDING_KEY);

export function setupTransfer({ windowId, goToTab, showToast, onError, onCopied }) {
  // ---------- Lista de revisión ----------

  // { tabIds, urls, excluded, title, submit, uncheckBusy, run }
  let review = null;

  async function renderReview() {
    if (!review) return;
    const current = review;
    const tabs = await getTabs(current.tabIds);
    if (review !== current) return;

    const rows = tabs.map(tab => {
      const reasons = getBusyReasons(tab, current.urls?.get(tab.id));
      const allowed = isCopyable(tab) || Boolean(current.urls);
      // Al cerrar, una pestaña ocupada empieza desmarcada; después manda lo que elija el usuario
      if (current.uncheckBusy && reasons.length > 0 && !current.seen.has(tab.id)) current.excluded.add(tab.id);
      current.seen.add(tab.id);
      return { tab, reasons: allowed ? reasons : ['Browser page: it can’t be copied'], allowed };
    });
    rows.sort((a, b) => Number(b.reasons.length > 0) - Number(a.reasons.length > 0));

    current.chosen = rows.filter(({ tab, allowed }) => allowed && !current.excluded.has(tab.id)).map(({ tab }) => tab);
    const busyCount = rows.filter(({ reasons, allowed }) => allowed && reasons.length > 0).length;
    $('reviewTitle').textContent = current.title;
    $('reviewSummary').textContent = busyCount > 0
      ? `${plural(busyCount, 'tab')} may be busy. Check before you continue.`
      : 'No activity detected in these tabs.';
    $('reviewSubmit').textContent = `${current.submit} ${plural(current.chosen.length, 'tab')}`;
    $('reviewSubmit').disabled = current.chosen.length === 0;
    $('reviewList').replaceChildren(...rows.map(row => createReviewRow(current, row)));
  }

  function createReviewRow(current, { tab, reasons, allowed }) {
    const row = document.createElement('li');
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.disabled = !allowed;
    checkbox.checked = allowed && !current.excluded.has(tab.id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) current.excluded.delete(tab.id);
      else current.excluded.add(tab.id);
      current.chosen = checkbox.checked
        ? [...current.chosen, tab]
        : current.chosen.filter(item => item.id !== tab.id);
      $('reviewSubmit').textContent = `${current.submit} ${plural(current.chosen.length, 'tab')}`;
      $('reviewSubmit').disabled = current.chosen.length === 0;
    });
    const text = document.createElement('span');
    text.className = 'review-text';
    const title = document.createElement('span');
    title.textContent = tab.title || tab.url;
    title.title = tab.url;
    text.append(title);
    if (reasons.length > 0) {
      const reason = document.createElement('span');
      reason.className = 'reason';
      reason.textContent = `⚠ ${reasons.join(' · ')}`;
      text.append(reason);
    }
    label.append(checkbox, text);
    row.append(label);
    if (allowed) {
      const visit = document.createElement('button');
      visit.type = 'button';
      visit.textContent = 'Go to tab';
      // El diálogo sigue abierto en el tablero para continuar al volver
      visit.addEventListener('click', () => goToTab(tab.id).catch(onError));
      row.append(visit);
    }
    return row;
  }

  async function openReview(options) {
    review = { excluded: new Set(), seen: new Set(), chosen: [], ...options };
    await renderReview();
    $('reviewDialog').showModal();
  }

  $('reviewDialog').addEventListener('close', () => { review = null; });
  $('reviewCancel').addEventListener('click', () => $('reviewDialog').close());
  $('reviewSubmit').addEventListener('click', async () => {
    const { run, chosen, tabIds } = review;
    try {
      // En el orden original, no en el de la lista
      await run([...chosen].sort((a, b) => tabIds.indexOf(a.id) - tabIds.indexOf(b.id)));
      $('reviewDialog').close();
    } catch (error) {
      $('reviewDialog').close();
      onError(error);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renderReview().catch(onError);
  });

  // ---------- Copiar ----------

  async function startCopy(tabIds) {
    await openReview({
      tabIds,
      title: 'Copy tabs to another profile',
      submit: 'Copy',
      run: async tabs => {
        const text = serializeTabs(tabs, await chrome.tabGroups.query({}));
        await navigator.clipboard.writeText(text);
        await setPending({ tabs: tabs.map(({ id, url }) => ({ id, url })), text, closing: false });
        await sync();
        onCopied();
      }
    });
  }

  // ---------- Aviso de la copia pendiente ----------

  async function sync() {
    const pending = await getPending();
    const banner = $('transferBanner');
    if (!pending) {
      banner.hidden = true;
      return;
    }
    const open = await getTabs(pending.tabs.map(tab => tab.id));
    if (open.length === 0) {
      await clearPending();
      banner.hidden = true;
      if (pending.closing) showToast('The original tabs are closed.');
      return;
    }
    $('transferText').textContent = pending.closing
      ? `${plural(open.length, 'original tab')} still open. The page may be asking you to confirm.`
      : `${plural(open.length, 'tab')} copied. In the other profile, open this board and choose “Paste tabs”. Did they open there?`;
    $('transferClose').textContent = pending.closing ? 'Go to tab' : 'Yes, close the originals';
    $('transferKeep').textContent = pending.closing ? 'Leave open' : 'Keep the originals';
    $('transferCopy').hidden = pending.closing;
    banner.hidden = false;
  }

  async function closeOriginals(tabs) {
    const pending = await getPending();
    await setPending({ ...pending, tabs: tabs.map(({ id, url }) => ({ id, url })), closing: true });
    $('transferBanner').hidden = true;
    // Sin esperar la respuesta: si una página pide confirmar, el navegador la deja abierta y pregunta
    for (const tab of tabs) chrome.tabs.remove(tab.id).catch(console.error);
    setTimeout(() => sync().catch(onError), CLOSE_WAIT_MS);
  }

  $('transferClose').addEventListener('click', async () => {
    try {
      const pending = await getPending();
      if (!pending) return await sync();
      const tabs = await getTabs(pending.tabs.map(tab => tab.id));
      if (pending.closing) {
        if (tabs.length > 0) await goToTab(tabs[0].id);
        return;
      }
      const urls = new Map(pending.tabs.map(tab => [tab.id, tab.url]));
      if (tabs.every(tab => getBusyReasons(tab, urls.get(tab.id)).length === 0)) {
        await closeOriginals(tabs);
        return;
      }
      await openReview({
        tabIds: tabs.map(tab => tab.id),
        urls,
        uncheckBusy: true,
        title: 'Some original tabs may be busy',
        submit: 'Close',
        run: closeOriginals
      });
    } catch (error) {
      onError(error);
    }
  });
  $('transferKeep').addEventListener('click', () => clearPending().then(sync).catch(onError));
  $('transferCopy').addEventListener('click', async () => {
    try {
      const pending = await getPending();
      if (!pending) return await sync();
      await navigator.clipboard.writeText(pending.text);
      showToast('Copied again.');
    } catch (error) {
      onError(error);
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[PENDING_KEY] && !changes[PENDING_KEY].newValue?.closing) sync().catch(onError);
  });

  // ---------- Pegar ----------

  let pasted = null;

  function showPaste(text = null) {
    pasted = text === null ? null : parseTabs(text);
    const count = pasted?.reduce((sum, set) => sum + set.tabs.length, 0) ?? 0;
    $('pasteTitle').textContent = pasted ? `Open ${plural(count, 'tab')} in this profile?` : 'Paste tabs';
    $('pasteText').textContent = pasted
      ? 'You may need to sign in again on some sites.'
      : text === null
        ? 'Press Ctrl+V to paste the tabs you copied in the other profile.'
        : 'The clipboard doesn’t contain copied tabs. Copy them again in the other profile, then press Ctrl+V here.';
    $('pasteList').replaceChildren(...(pasted ?? []).map(({ group, tabs }) => {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = group ? group.title || 'Unnamed group' : 'Ungrouped';
      const titles = document.createElement('span');
      titles.textContent = tabs.map(tab => tab.title).join(' · ');
      item.append(name, ` (${tabs.length}) `, titles);
      return item;
    }));
    $('pasteSubmit').hidden = !pasted;
    $('pasteSubmit').textContent = `Open ${plural(count, 'tab')}`;
    if (!$('pasteDialog').open) $('pasteDialog').showModal();
    if (pasted) $('pasteSubmit').focus();
  }

  $('pasteBtn').addEventListener('click', async () => {
    // El navegador puede pedir permiso o negarlo; Ctrl+V funciona siempre
    const text = await navigator.clipboard.readText().catch(() => null);
    showPaste(text);
  });
  document.addEventListener('paste', event => {
    const text = event.clipboardData.getData('text/plain');
    // Fuera del diálogo, pegar texto normal en el buscador sigue funcionando
    if (!$('pasteDialog').open && !parseTabs(text)) return;
    if ($('reviewDialog').open) return;
    event.preventDefault();
    showPaste(text);
  });
  $('pasteCancel').addEventListener('click', () => $('pasteDialog').close());
  $('pasteSubmit').addEventListener('click', async () => {
    const sets = pasted;
    $('pasteSubmit').disabled = true;
    $('pasteSubmit').textContent = 'Opening…';
    try {
      const { opened, failed } = await send('openTabs', { windowId, sets });
      showToast(failed === 0
        ? `${plural(opened, 'tab')} opened. You can now close the originals in the other profile.`
        : `${plural(opened, 'tab')} opened and ${failed} failed. Check them before you close the originals.`);
    } catch (error) {
      onError(error);
    }
    $('pasteSubmit').disabled = false;
    $('pasteDialog').close();
  });

  return { startCopy, sync, showPaste };
}
