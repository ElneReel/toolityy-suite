import { errText, ToolCtx } from '../api';
import { fields } from '../fields';

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '';
  fields(host, ctx, [{ key: 'onTop', label: 'Garder la vignette devant les autres fenêtres', type: 'check', def: true }]);
  const d = document.createElement('div');
  d.innerHTML = `<p class="t-muted" style="margin:10px 0;">Cliquez dans une fenêtre, faites le raccourci, puis tracez la partie à garder. La vignette suit la fenêtre en direct ; l’image fixe ne change plus. Échap ou clic droit ferme la vignette. La fenêtre d’origine doit rester ouverte, sans être réduite.</p>
    <button type="button" class="t-btn t-btn-sm">Fermer toutes les vignettes</button>`;
  d.querySelector('button')!.addEventListener('click', () => ctx.call('closeAll').catch((e) => ctx.toast(errText(e))));
  host.append(d);
}
