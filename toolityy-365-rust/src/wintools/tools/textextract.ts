import { esc, ToolCtx } from '../api';
import { fields, keyHelp } from '../fields';

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const l = await ctx.call<{ all: { tag: string; name: string }[]; auto: string | null }>('languages');
  const auto = l.all.find((x) => x.tag === l.auto)?.name;
  host.innerHTML = l.all.length ? '' : '<p style="margin:0 0 10px;">Aucune langue de lecture n’est installée. Dans Windows : Paramètres, Heure et langue, Langue, puis ajoutez votre langue avec « Reconnaissance optique de caractères ».</p>';
  fields(host, ctx, [
    { key: 'lang', label: 'Langue du texte', type: 'select', def: '', choices: [['', auto ? `Automatique (${auto})` : 'Automatique'], ...l.all.map((x): [string, string] => [x.tag, x.name])] },
    { key: 'mode', label: 'Au départ', type: 'select', def: 'region', choices: [['region', 'Texte, avec ses lignes'], ['line', 'Tout sur une ligne'], ['table', 'Tableau (à coller dans un tableur)']] }
  ]);
  const p = document.createElement('p');
  p.className = 't-muted';
  p.style.margin = '10px 0 0';
  p.innerHTML = esc('Tracez un cadre autour du texte : il est copié. Tout se fait sur votre ordinateur.');
  host.append(p);
  keyHelp(host, 'Touches', [['Clic', 'Copier un seul mot'], ['S', 'Tout sur une ligne'], ['T', 'Tableau'], ['L', 'Langue suivante'], ['Maj', 'Déplacer le cadre pendant le tracé'], ['Échap ou clic droit', 'Annuler']]);
}
