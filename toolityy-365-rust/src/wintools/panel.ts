/** Small window of one tool: panel.html?tool=<id>. */
import '../styles/app.css';
import { errText, loadTool, wt } from './api';
import { toolCtx } from '../apps/winTools';
import { toolText } from './catalog';
import { invoke } from '@tauri-apps/api/core';

const host = document.getElementById('panel')!;
const id = new URLSearchParams(location.search).get('tool') || '';

let timer = 0;
function toast(msg: string) {
  const t = document.getElementById('panelToast')!;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => { t.hidden = true; }, 3500);
}

(async () => {
  try {
    document.title = `${toolText(id)?.name || 'Outil'} — Toolityy Suite`;
    const s = await invoke<{ dark?: boolean; theme?: string }>('store_get', { key: 'settings', fallback: {} }).catch(() => null);
    const dark = s?.theme ? s.theme === 'dark' : !!s?.dark, girly = s?.theme === 'girly';
    for (const c of ['t365-dark', 'theme-dark']) document.body.classList.toggle(c, dark);
    for (const c of ['t365-girly', 'theme-girly']) document.body.classList.toggle(c, girly);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    const t = (await wt.state()).tools.find((x) => x.id === id);
    const m = await loadTool(id);
    if (!t || !m.panel) throw new Error('Cet outil n’a pas de fenêtre.');
    await m.panel(host, toolCtx(t, toast, () => {}));
  } catch (e) {
    host.textContent = errText(e);
  }
})();
