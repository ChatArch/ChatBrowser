// A paired Chrome profile can keep running with all windows closed on macOS.
// Remember only the extension's placeholder IDs across service worker eviction.
const sessionKey = "collectorWindow";

async function release({windowId, tabId}, bounded) {
  try {
    const current = await bounded(chrome.windows.get(windowId, {populate:true}));
    const tabs = current.tabs || [];
    if (!current.focused && current.state === "minimized" && tabs.length === 1 &&
        tabs[0].url === chrome.runtime.getURL("waiting.html") &&
        !tabs[0].pendingUrl && tabs[0].id === tabId) {
      await bounded(chrome.tabs.remove(tabId));
    }
  } catch { /* The window has already been closed. */ }
}

export async function recoverWindow(bounded) {
  const session = chrome.storage?.session;
  if (!session) return;
  const previous = (await bounded(session.get(sessionKey)))[sessionKey];
  if (!previous) return;
  await release(previous, bounded);
  await bounded(session.remove(sessionKey));
}

export async function collectionWindow(bounded) {
  if (!chrome.windows) return {};
  const windows = await bounded(chrome.windows.getAll({windowTypes: ["normal"]}));
  const eligible = windows.filter(win => !win.incognito && Number.isInteger(win.id));
  const existing = eligible.find(win => win.focused) || eligible[0];
  if (existing) return {windowId: existing.id};
  const url = chrome.runtime.getURL("waiting.html");
  const opening = chrome.windows.create({url, state:"minimized", focused:false, type:"normal"});
  const owned = win => ({windowId:win.id, tabId:win.tabs?.[0]?.id});
  const temporary = await bounded(opening).catch(error => {
    opening.then(win => release(owned(win), bounded), () => {});
    throw error;
  });
  const ids = owned(temporary);
  const session = chrome.storage?.session;
  if (session) await bounded(session.set({[sessionKey]:ids})).catch(() => {});
  return {windowId:temporary.id, release:async () => {
    await release(ids, bounded);
    if (session) {
      // A late completion must not erase ownership of another window.
      const saved = (await bounded(session.get(sessionKey)))[sessionKey];
      if (saved?.tabId === ids.tabId) await bounded(session.remove(sessionKey));
    }
  }};
}
