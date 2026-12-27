// Never let Chrome choose a window implicitly. A missing window means the
// observation is deferred, not a failed attempt or a reason to create a window.
export function normalWindow(win) {
  return win?.type === "normal" && win.incognito === false && Number.isInteger(win.id) && win.id >= 0;
}

export async function collectionWindow(bounded) {
  try {
    const windows = await bounded(chrome.windows.getAll({windowTypes:["normal"]}));
    const eligible = windows.filter(normalWindow);
    return (eligible.find(win => win.focused) ?? eligible[0])?.id ?? null;
  } catch {
    return null;
  }
}
