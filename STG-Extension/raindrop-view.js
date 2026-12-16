// Vista de Raindrop: la conexión en Settings y el diálogo para enviar pestañas
import {
  connect, createCollection, findSaved, forgetToken, getLinks, loadCollections, loadToken, saveLinks, UNSORTED
} from './raindrop.js';
import { isCopyable } from './transfer.js';

const $ = id => document.getElementById(id);
const NEW = 'new';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const ERRORS = {
  key: 'Raindrop didn’t accept the key. Copy it again and reconnect in Settings.',
  limit: 'Raindrop is receiving too many requests. Wait a minute and try again.',
  network: 'Raindrop didn’t respond. Check your connection and try again.',
  server: 'Raindrop couldn’t complete the request. Please try again.'
};
const describeError = error => ERRORS[error.reason] ?? ERRORS.server;

// ---------- Settings ----------

function showConnection(text, isError = false) {
  $('raindropStatus').textContent = text;
  $('raindropStatus').classList.toggle('error', isError);
}

async function renderConnection() {
  const connected = Boolean(await loadToken());
  $('raindropSetup').hidden = connected;
  $('raindropDisconnect').hidden = !connected;
  showConnection(connected ? 'Connected in this profile.' : '');
}

async function submitToken() {
  const token = $('raindropToken').value.trim();
  if (!token) {
    showConnection('Paste your test token first.', true);
    return;
  }
  $('raindropConnect').disabled = true;
  showConnection('Connecting…');
  try {
    await connect(token);
    $('raindropToken').value = '';
    await renderConnection();
  } catch (error) {
    console.warn(error);
    showConnection(error.reason === 'key' ? 'Raindrop didn’t accept this token. Copy it again.' : describeError(error), true);
  }
  $('raindropConnect').disabled = false;
}

export async function setupRaindropSettings() {
  $('raindropConnect').addEventListener('click', submitToken);
  $('raindropToken').addEventListener('keydown', event => {
    if (event.key === 'Enter') submitToken();
  });
  $('raindropDisconnect').addEventListener('click', () => forgetToken().catch(console.error));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.raindropToken) renderConnection().catch(console.error);
  });
  await renderConnection();
}

// ---------- Enviar pestañas ----------

// onSaved({ tabs, count, name, close }): tabs están todas en Raindrop, y count son las guardadas ahora
export function setupRaindrop({ showToast, onSaved }) {
  const dialog = $('raindropDialog');
  let job = null; // { tabIds, saved, sent, collections, ready, busy }

  async function getTabs() {
    const tabs = await Promise.all(job.tabIds.map(id => chrome.tabs.get(id).catch(() => null)));
    return tabs.filter(tab => tab && isCopyable(tab));
  }

  function showStatus(text, isError = false) {
    $('raindropSendStatus').textContent = text;
    $('raindropSendStatus').classList.toggle('error', isError);
  }

  function renderForm() {
    const isNew = $('raindropCollection').value === NEW;
    $('raindropNameField').hidden = !isNew;
    for (const id of ['raindropCollection', 'raindropName', 'raindropSkip', 'raindropClose', 'raindropCancel']) {
      $(id).disabled = job.busy || (id === 'raindropCollection' && !job.ready);
    }
    $('raindropSubmit').disabled = job.busy || !job.ready || (isNew && !$('raindropName').value.trim());
    $('raindropSubmit').textContent = job.busy ? 'Saving…' : 'Save';
  }

  function fillCollections(selectedId) {
    $('raindropCollection').replaceChildren(
      new Option('New collection', NEW),
      new Option('Unsorted', UNSORTED),
      ...job.collections.map(({ id, title, depth }) => new Option(' '.repeat(depth * 4) + title, id))
    );
    $('raindropCollection').value = selectedId;
  }

  async function start(tabIds, name = '') {
    if (!await loadToken()) {
      showToast('Connect your Raindrop account first.', {
        label: 'Open Settings', run: () => { location.hash = '#settings?raindrop=1'; }
      });
      return;
    }
    const current = job = { tabIds, saved: new Set(), sent: new Set(), collections: [], ready: false, busy: false };
    const tabs = await getTabs();
    if (job !== current) return;
    if (tabs.length === 0) {
      showToast('These are browser pages, and Raindrop can only save websites.');
      return;
    }
    const skipped = tabIds.length - tabs.length;
    $('raindropTitle').textContent = `Send ${plural(tabs.length, 'tab')} to Raindrop`;
    $('raindropSkipped').textContent = `${plural(skipped, 'browser page')} can’t be saved and will stay open.`;
    $('raindropSkipped').hidden = skipped === 0;
    $('raindropName').value = name;
    $('raindropClose').checked = true;
    $('raindropSkip').checked = true;
    $('raindropSkipField').hidden = true;
    fillCollections(NEW);
    showStatus('Loading your collections…');
    renderForm();
    dialog.showModal();

    try {
      let checkFailed = false;
      const [collections, saved] = await Promise.all([
        loadCollections(),
        // Sin esta comprobación se puede guardar igualmente
        findSaved([...new Set(tabs.map(tab => tab.url))]).catch(error => {
          console.warn(error);
          checkFailed = true;
          return new Set();
        })
      ]);
      if (job !== current) return;
      Object.assign(job, { collections, saved, ready: true });
      // Si el grupo ya se guardó otra vez, va a la misma colección
      const same = collections.filter(({ title }) => name && title.toLowerCase() === name.toLowerCase());
      fillCollections(same.length === 1 ? same[0].id : NEW);
      const repeated = tabs.filter(tab => saved.has(tab.url)).length;
      $('raindropSkipText').textContent = repeated === 1
        ? 'Don’t save again the tab that is already in Raindrop'
        : `Don’t save again the ${repeated} tabs that are already in Raindrop`;
      $('raindropSkipField').hidden = repeated === 0;
      showStatus(checkFailed ? 'Couldn’t check whether these tabs are already in Raindrop.' : '');
    } catch (error) {
      console.warn(error);
      if (job !== current) return;
      showStatus(describeError(error), true);
    }
    renderForm();
    if (job.ready) $('raindropCollection').focus();
  }

  async function save() {
    let confirmed = 0;
    let links = [];
    let collection;
    let result;
    job.busy = true;
    showStatus('');
    renderForm();
    try {
      // Se leen de nuevo: alguna pestaña puede haber cambiado con el diálogo abierto
      const tabs = await getTabs();
      const skipped = $('raindropSkip').checked ? job.saved : new Set();
      links = getLinks(tabs, new Set([...skipped, ...job.sent]));
      const { value } = $('raindropCollection');
      if (value === NEW && links.length > 0) {
        collection = await createCollection($('raindropName').value.trim());
        // Si el envío falla, al reintentar no se crea otra
        job.collections.unshift(collection);
        fillCollections(collection.id);
      } else {
        collection = job.collections.find(({ id }) => String(id) === value) ?? { id: UNSORTED, title: 'Unsorted' };
      }
      await saveLinks(links, collection.id, count => {
        confirmed = count;
        showStatus(`${count} of ${links.length} saved…`);
      });
      result = {
        tabs,
        count: tabs.filter(tab => !skipped.has(tab.url)).length,
        name: collection.title,
        close: $('raindropClose').checked
      };
    } catch (error) {
      console.warn(error);
      // Lo confirmado no se vuelve a enviar al reintentar
      for (const { link } of links.slice(0, confirmed)) job.sent.add(link);
      const partial = confirmed > 0 ? `${confirmed} of ${links.length} were saved. ` : '';
      // Sin respuesta no se sabe si Raindrop llegó a guardarlos
      const unsure = collection && error.reason === 'network' ? 'Before you retry, check in Raindrop whether they were saved. ' : '';
      showStatus(`${describeError(error)} ${partial}${unsure}No tabs were closed.`, true);
    }
    job.busy = false;
    renderForm();
    if (!result) return;
    dialog.close();
    await onSaved(result);
  }

  $('raindropCollection').addEventListener('change', renderForm);
  $('raindropName').addEventListener('input', renderForm);
  $('raindropForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!$('raindropSubmit').disabled) save();
  });
  $('raindropCancel').addEventListener('click', () => dialog.close());
  // Escape no interrumpe un envío a medias
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && job?.busy) event.preventDefault();
  });
  dialog.addEventListener('cancel', event => { if (job?.busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { job = null; });

  return { start };
}
