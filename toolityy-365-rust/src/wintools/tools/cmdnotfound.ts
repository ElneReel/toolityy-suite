import { errText, esc, ToolCtx } from '../api';

interface Status {
  pwsh: boolean; winget: boolean; recent: boolean; active: boolean; powerToys: boolean; ours: boolean; error: string | null;
  shell: { version: string; module: string; profile: string } | null;
}

/** What is missing, in the order in which it must be done. */
export function nextStep(s: Status): { text: string; button?: [string, string] } {
  if (!s.pwsh) return s.winget ? { text: 'PowerShell 7 n’est pas installé.', button: ['installPwsh', 'Installer PowerShell 7…'] } : { text: 'PowerShell 7 n’est pas installé, et le programme d’installation de Windows (winget) est absent. Installez d’abord « Programme d’installation d’application » depuis le Microsoft Store.', button: ['store', 'Ouvrir le Microsoft Store'] };
  if (!s.shell) return { text: s.error || 'PowerShell 7 n’a pas répondu.' };
  if (!s.recent) return { text: `PowerShell ${s.shell.version} est trop ancien : il faut la version 7.4 ou plus récente.`, ...(s.winget ? { button: ['installPwsh', 'Mettre à jour PowerShell…'] as [string, string] } : {}) };
  if (s.powerToys) return { text: 'PowerToys fait déjà ce travail dans PowerShell. Rien n’est ajouté.' };
  if (!s.shell.module) return { text: 'Le module de Microsoft n’est pas installé.', button: ['install', 'Installer le module…'] };
  if (s.active) return { text: 'Tout est prêt. Ouvrez une nouvelle fenêtre PowerShell 7 pour en profiter.' };
  return { text: 'Le module est installé. Activez cet outil pour l’utiliser.', button: ['activate', 'Vérifier à nouveau'] };
}

const ASK: Record<string, string> = {
  installPwsh: 'Télécharger et installer PowerShell 7 avec winget ? Une fenêtre s’ouvre et vous guide.',
  install: 'Télécharger le module « Microsoft.WinGet.CommandNotFound » depuis PowerShell Gallery et l’installer pour votre compte ? Une fenêtre s’ouvre pendant l’installation.',
  uninstall: 'Retirer le module installé ici ?'
};

export async function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '<p class="t-muted" style="margin:0 0 10px;">Quand vous tapez une commande qui n’existe pas dans PowerShell 7, il vous dit quel programme installer.</p><div data-box role="status">Vérification de PowerShell…</div>';
  const box = host.querySelector('[data-box]') as HTMLElement;
  async function run(method: string) {
    if (ASK[method] && !(await window.confirm(ASK[method]))) return;
    box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const s = await ctx.call<Status | null>(method);
      if (s) return paint(s);
    } catch (e) { ctx.toast(errText(e)); }
    await check();
  }
  function paint(s: Status) {
    const n = nextStep(s);
    box.innerHTML = `<p style="margin:0 0 8px;">${esc(n.text)}</p><div class="t-row">${n.button ? `<button type="button" class="t-btn t-btn-primary" data-m="${n.button[0]}">${esc(n.button[1])}</button>` : ''}${s.ours && s.shell?.module ? '<button type="button" class="t-btn t-btn-danger" data-m="uninstall">Retirer le module</button>' : ''}</div>
      ${s.shell ? `<p class="t-muted" style="margin:8px 0 0;word-break:break-all;">PowerShell ${esc(s.shell.version)}${s.shell.module ? ` · module ${esc(s.shell.module)}` : ''} · profil : ${esc(s.shell.profile)}</p>` : ''}`;
    box.querySelectorAll<HTMLElement>('[data-m]').forEach((b) => b.addEventListener('click', () => void run(b.dataset.m!)));
  }
  async function check() {
    try { paint(await ctx.call<Status>('status')); } catch (e) { box.textContent = errText(e); }
  }
  await check();
}
