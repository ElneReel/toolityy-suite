import { rustApi, SheetOp } from '../api/tauriBridge';
import { populateFontSelect } from '../api/fonts';
import { chartSvg } from './sheetsChart';
import {
  absRef, Box, boxText, chartFrom, compareCells, condStyles, emptyExtras, Extras, filteredRows, headers, idxToCol, inBox, meets,
  PIVOT_HOW, pivotCells, regionAround, Sheet, splitRef, splitSheetRef, toBox, toBoxes, Values
} from './sheetsModel';

export interface SheetsController {
  openXlsxPath: (filePath: string) => Promise<void>;
  openCsvText: (title: string, csvText: string | Uint8Array) => Promise<void>;
  hasUnsavedChanges: () => boolean;
  flush: () => void;
}

const COLS = 16;
const ROWS = 40;
const MAX_ROWS = 1048576;
const MAX_SHOWN_COLS = 200;
const DRAFT_KEY = 'toolityy_rust_sheets_v1';
const DRAFT_STORE_KEY = 'sheets_draft';

function usedRange(cells: Record<string, string>): { rows: number; cols: number } {
  let rows = 0, cols = 0;
  for (const k of Object.keys(cells)) {
    const p = splitRef(k);
    if (!p) continue;
    if (p.row > rows) rows = p.row;
    if (p.col + 1 > cols) cols = p.col + 1;
  }
  return { rows, cols };
}

/** Cells of a sheet, plus those of the others when its formulas refer to them. */
function cellsForCalc(sheets: Sheet[], idx: number, names: Record<string, string>): Record<string, string> {
  const own = sheets[idx].cells;
  const all = { ...own };
  // What the calculation needs besides the contents: see calc_engine.rs.
  const known = (s: Sheet, pre: string) => {
    for (const [k, [raw, v]] of Object.entries(s.cached ?? {})) if (s.cells[k] === raw) all[`${pre}~${k}`] = v;
    const x = s.extras;
    if (!x?.hidden.length) return;
    const b = x.filter && toBox(x.filter.range);
    all[`${pre}^masque`] = x.hidden.join(',');
    if (b) all[`${pre}^filtre`] = x.hidden.filter((r) => r > b.r1 && r <= b.r2).join(',');
  };
  known(sheets[idx], '');
  for (const [k, v] of Object.entries(names)) all[`@${k}`] = v;
  if (!Object.values(own).some((v) => v.startsWith('=') && (v.includes('!') || Object.keys(names).length))) return all;
  for (const s of sheets) {
    for (const [k, v] of Object.entries(s.cells)) all[`${s.name}!${k}`] = v;
    known(s, `${s.name}!`);
  }
  return all;
}

const FORMATS: [string, string][] = [['', 'Standard'], ['#,##0', '1 234'], ['#,##0.00', '1 234,00'], ['0%', '12 %'], ['0.00%', '12,00 %'], ['#,##0.00\\ "€"', '1 234,00 €'], ['dd/mm/yyyy', 'Date']];
const serialDate = (n: number) => {
  const d = new Date(Math.round((Math.floor(n) - 25569) * 86400000));
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
};

/** Shows a number with the format of the opened file (decimals, thousands,
 *  percent, currency). Null when the format is not one of those. */
export function formatNumber(n: number, code: string): string | null {
  const first = code.split(';')[0];
  const bare = first.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  if (/h/i.test(bare) && !/[yd]/i.test(bare)) {
    const min = Math.round((n - Math.floor(n)) * 1440) % 1440;
    return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  }
  if (!/[0#]/.test(bare) || /[eymds/]/i.test(bare)) return null;
  const dec = bare.match(/\.([0#]+)/)?.[1] ?? '';
  const pct = bare.includes('%');
  const txt = (pct ? n * 100 : n).toLocaleString('fr-FR', {
    minimumFractionDigits: Math.min(20, dec.replace(/#/g, '').length),
    maximumFractionDigits: Math.min(20, dec.length),
    useGrouping: /[#0],[#0]/.test(bare)
  });
  const cur = first.match(/[€$£](?!-)|\[\$([€$£])/);
  return txt + (pct ? ' %' : '') + (cur ? ` ${cur[1] || cur[0]}` : '');
}

/** Moves the relative references of a copied formula. */
export function shiftFormula(raw: string, dRow: number, dCol: number): string {
  if (!raw.startsWith('=')) return raw;
  return raw.split(/("[^"]*"|'[^']*')/).map((part, i) => i % 2 ? part
    : part.replace(/(^|[^A-Za-zÀ-ÿ0-9_.$])(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-zÀ-ÿ0-9_.(!])/g, (all, pre, absC, col, absR, row) => {
      const p = splitRef(col.toUpperCase() + row);
      if (!p) return all;
      const c = absC ? p.col : p.col + dCol;
      const r = absR ? p.row : p.row + dRow;
      return pre + (c < 0 || r < 1 ? '#REF!' : `${absC}${idxToCol(c)}${absR}${r}`);
    })).join('');
}

/** Windows programs still write CSV files in the old Windows encoding. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** CSV reader with quotes, doubled quotes and line breaks inside quotes. */
export function parseCsv(text: string, separator?: string): string[][] {
  let src = text.replace(/^\uFEFF/, '');
  let sep = separator;
  const hint = src.match(/^sep=(.)\r?\n/i);
  if (!sep && hint) { sep = hint[1]; src = src.slice(hint[0].length); }
  if (!sep) {
    const head = src.slice(0, 20000).replace(/"(?:[^"]|"")*"/g, '').split(/\r?\n/).slice(0, 10).join('\n');
    const count = (s: string) => head.split(s).length;
    sep = [';', '\t', ','].reduce((best, s) => (count(s) > count(best) ? s : best));
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cur += ch;
      else if (src[i + 1] === '"') { cur += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/** A text such as =HYPERLINK(...) would be run by Excel when the CSV is opened. */
export function csvField(value: string, isNumber: boolean): string {
  const risky = !isNumber && (/^[=@\t\r]/.test(value) || /^[+-].*[(|!]/.test(value));
  return `"${(risky ? `'${value}` : value).replace(/"/g, '""')}"`;
}

const safeFileName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim() || 'classeur';

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m] || m));
}

export function mountRustSheets(
  root: HTMLElement,
  opts: { showToast: (msg: string) => void }
): SheetsController {
  const { showToast } = opts;

  let bookTitle = 'budget-mensuel';
  let activeSheetIdx = 0;
  let selectedCell = 'A1';
  let activeFont = 'Segoe UI';

  const SHEET_TEMPLATES: Record<string, { title: string; sheetName: string; cells: Record<string, string> }> = {
    budget: {
      title: 'budget-mensuel',
      sheetName: 'Budget',
      cells: {
        A1: 'Catégorie', B1: 'Janvier', C1: 'Février', D1: 'Mars', E1: 'Avril', F1: 'Total', G1: 'Suivi',
        A2: 'Courses & Alimentation', B2: '420', C2: '390', D2: '410', E2: '405', F2: '=SOMME(B2:E2)', G2: '=SI(F2>1700;"Attention";"Normal")',
        A3: 'Logement & Énergie', B3: '780', C3: '790', D3: '760', E3: '750', F3: '=SOMME(B3:E3)', G3: '=SI(F3>3200;"Attention";"Normal")',
        A4: 'Téléphone & Internet', B4: '55', C4: '55', D4: '55', E4: '55', F4: '=SOMME(B4:E4)', G4: '=SI(F4>250;"Attention";"Normal")',
        A5: 'Loisirs & Sorties', B5: '120', C5: '95', D5: '140', E5: '110', F5: '=SOMME(B5:E5)', G5: '=SI(F5>500;"Attention";"Normal")',
        A7: 'TOTAL', B7: '=SOMME(B2:B5)', C7: '=SOMME(C2:C5)', D7: '=SOMME(D2:D5)', E7: '=SOMME(E2:E5)', F7: '=SOMME(F2:F5)', G7: '=MOYENNE(F2:F5)'
      }
    },
    facture: {
      title: 'facture-client',
      sheetName: 'Facture',
      cells: {
        A1: 'Article / Prestation', B1: 'Quantité', C1: 'Prix Unit. HT', D1: 'Total HT', E1: 'TVA 20%', F1: 'Total TTC',
        A2: 'Création graphique & maquette', B2: '1', C2: '650', D2: '=B2*C2', E2: '=D2*0.2', F2: '=D2+E2',
        A3: 'Développement & intégration', B3: '8', C3: '90', D3: '=B3*C3', E3: '=D3*0.2', F3: '=D3+E3',
        A4: 'Formation utilisateur', B4: '2', C4: '110', D4: '=B4*C4', E4: '=D4*0.2', F4: '=D4+E4',
        A6: 'TOTAUX', D6: '=SOMME(D2:D4)', E6: '=SOMME(E2:E4)', F6: '=SOMME(F2:F4)'
      }
    },
    notes: {
      title: 'suivi-notes-scolaires',
      sheetName: 'Notes',
      cells: {
        A1: 'Matière', B1: 'Note 1 /20', C1: 'Note 2 /20', D1: 'Note 3 /20', E1: 'Moyenne', F1: 'Appréciation',
        A2: 'Français', B2: '14', C2: '15.5', D2: '16', E2: '=MOYENNE(B2:D2)', F2: '=SI(E2>=14;"Très bien";"À consolider")',
        A3: 'Mathématiques', B3: '13', C3: '14.5', D3: '15', E3: '=MOYENNE(B3:D3)', F3: '=SI(E3>=14;"Très bien";"À consolider")',
        A4: 'Histoire-Géo', B4: '16', C4: '15', D4: '17', E4: '=MOYENNE(B4:D4)', F4: '=SI(E4>=14;"Très bien";"À consolider")',
        A5: 'Anglais', B5: '17', C5: '16.5', D5: '18', E5: '=MOYENNE(B5:D5)', F5: '=SI(E5>=14;"Très bien";"À consolider")',
        A7: 'MOYENNE GÉNÉRALE', E7: '=MOYENNE(E2:E5)', F7: '=SI(E7>=16;"Félicitations";"Tableau d’honneur")'
      }
    },
    planning: {
      title: 'planning-semaine',
      sheetName: 'Planning',
      cells: {
        A1: 'Créneau', B1: 'Lundi', C1: 'Mardi', D1: 'Mercredi', E1: 'Jeudi', F1: 'Vendredi',
        A2: '09h00 - 10h30', B2: 'Dossiers prioritaires', C2: 'Réunion équipe', D2: 'Production', E2: 'Rendez-vous client', F2: 'Bilan semaine',
        A3: '10h45 - 12h15', B3: 'Messagerie & devis', C3: 'Avancement projet', D3: 'Révisions / cours', E3: 'Comptabilité', F3: 'Archivage & backup',
        A4: '14h00 - 16h00', B4: 'Appels clients', C4: 'Design & création', D4: 'Libre / Sport', E4: 'Tests & qualité', F4: 'Planification S+1',
        A5: '16h15 - 17h30', B5: 'Synthèse jour', C5: 'Synthèse jour', D5: 'Synthèse jour', E5: 'Synthèse jour', F5: 'Clôture hebdo'
      }
    },
    epargne: {
      title: 'objectif-epargne',
      sheetName: 'Épargne',
      cells: {
        A1: 'Mois', B1: 'Revenus', C1: 'Dépenses', D1: 'Épargne mois', E1: 'Objectif', F1: 'Statut',
        A2: 'Janvier', B2: '2200', C2: '1650', D2: '=B2-C2', E2: '400', F2: '=SI(D2>=E2;"Atteint";"Sous objectif")',
        A3: 'Février', B3: '2200', C3: '1720', D3: '=B3-C3', E3: '400', F3: '=SI(D3>=E3;"Atteint";"Sous objectif")',
        A4: 'Mars', B4: '2350', C4: '1690', D4: '=B4-C4', E4: '400', F4: '=SI(D4>=E4;"Atteint";"Sous objectif")',
        A6: 'TOTAL ÉPARGNÉ', B6: '=SOMME(B2:B4)', C6: '=SOMME(C2:C4)', D6: '=SOMME(D2:D4)'
      }
    }
  };

  let sheets: Sheet[] = [
    {
      name: SHEET_TEMPLATES.budget.sheetName,
      cells: { ...SHEET_TEMPLATES.budget.cells }
    }
  ];

  let computedValues: Record<string, string> = {};
  let computedNumeric: Record<string, number> = {};
  let computedDates: Record<string, number> = {};
  const shown = (): Values => ({ text: computedValues, num: computedNumeric, dates: computedDates });

  root.innerHTML = `
    <div class="rs-sheets-shell">
      <div class="rs-sheets-bar">
        <input class="t-input" id="rsTitle" value="${esc(bookTitle)}" style="max-width:190px;font-weight:700;" aria-label="Nom du classeur" />
        <select class="t-select" id="rsTplSel" style="max-width:210px;padding:5px 8px;font-size:0.78rem;" title="Charger un modèle de tableau prêt à l'emploi">
          <option value="">📋 Modèles prêts…</option>
          <option value="budget">💰 Budget mensuel</option>
          <option value="facture">🧾 Facture + TVA 20 % auto</option>
          <option value="notes">🎓 Suivi de notes &amp; moyennes</option>
          <option value="planning">📅 Planning de semaine</option>
          <option value="epargne">🏦 Objectif d’épargne</option>
        </select>
        <button type="button" class="t-btn t-btn-sm" id="rsOpenBtn">📂 Ouvrir (Excel, CSV)</button>
        <button type="button" class="t-btn t-btn-primary t-btn-sm" id="rsSaveBtn">💾 Enregistrer (.xlsx)</button>
        <button type="button" class="t-btn t-btn-sm" id="rsExportCsv">⬇ Exporter CSV</button>
        <button type="button" class="t-btn t-btn-sm" id="rsUndoBtn" title="Annuler (Ctrl+Z)">↶</button>
        <button type="button" class="t-btn t-btn-sm" id="rsRedoBtn" title="Rétablir (Ctrl+Y)">↷</button>
        <button type="button" class="t-btn t-btn-sm" id="rsChartBtn" data-panel="chart">📊 Graphique</button>
        <select class="t-select" id="rsFontSel" style="max-width:170px;padding:5px 8px;font-size:0.78rem;" title="Police du tableau"></select>
        <select class="t-select" id="rsStructSel" style="max-width:170px;padding:5px 8px;font-size:0.78rem;" title="Lignes, colonnes et feuilles">
          <option value="">Lignes et feuilles…</option>
          <option value="insr">Insérer des lignes au-dessus</option>
          <option value="delr">Supprimer les lignes sélectionnées</option>
          <option value="insc">Insérer des colonnes à gauche</option>
          <option value="delc">Supprimer les colonnes sélectionnées</option>
          <option value="ren">Renommer la feuille</option>
          <option value="del">Supprimer la feuille</option>
        </select>
        <select class="t-select" id="rsFmtSel" style="max-width:130px;padding:5px 8px;font-size:0.78rem;" title="Format des nombres de la sélection">
          <option value="-">Format…</option>${FORMATS.map(([v, n], i) => `<option value="${i}" title="${esc(v)}">${esc(n)}</option>`).join('')}
        </select>
        <button type="button" class="t-btn t-btn-sm" data-panel="sort">Trier</button>
        <button type="button" class="t-btn t-btn-sm" data-panel="filter">Filtrer</button>
        <button type="button" class="t-btn t-btn-sm" id="rsFreezeBtn" title="Garder visibles les lignes au-dessus et les colonnes à gauche de la cellule sélectionnée">Figer</button>
        <button type="button" class="t-btn t-btn-sm" data-panel="cond">Couleurs automatiques</button>
        <button type="button" class="t-btn t-btn-sm" data-panel="list">Liste déroulante</button>
        <button type="button" class="t-btn t-btn-sm" data-panel="pivot">Tableau croisé</button>
        <span id="rsPerfBadge" style="margin-left:auto;font-size:0.76rem;font-weight:600;color:var(--t-ok);">✓ Calculs à jour</span>
      </div>

      <div class="rs-formula-bar">
        <div id="rsCellBadge" style="min-width:60px;text-align:center;font-weight:800;font-family:var(--font-mono);background:var(--t-surface-2);border:1px solid var(--t-border);border-radius:7px;padding:6px 8px;">A1</div>
        <span style="font-weight:800;color:var(--t-accent);font-style:italic;padding:0 4px;">fx</span>
        <input class="t-input" id="rsFormulaInput" placeholder="Saisissez un texte, un nombre ou une formule (=SOMME(B2:E2), =MOYENNE(…), =SI(…))" style="flex:1;" />
        <select class="t-select" id="rsListSel" style="display:none;max-width:170px;" title="Choix autorisés pour cette cellule"></select>
        <button type="button" class="t-btn t-btn-sm" data-fn="=SOMME()">Σ Somme</button>
        <button type="button" class="t-btn t-btn-sm" data-fn="=MOYENNE()">Moyenne</button>
        <button type="button" class="t-btn t-btn-sm" data-fn='=SI(A1>0;"Oui";"Non")'>Condition SI</button>
      </div>

      <div id="rsPanel" class="t-card" style="display:none;margin:8px 12px;"></div>
      <div id="rsChartBox" style="display:none;margin:8px 12px;gap:12px;overflow-x:auto;flex-shrink:0;"></div>

      <div class="rs-grid-wrap" id="rsGridWrap"></div>

      <div class="rs-tabs-bar">
        <div id="rsTabsList" class="t-row"></div>
        <button type="button" class="t-btn t-btn-sm" id="rsAddSheetBtn">+ Nouvelle feuille</button>
        <span id="rsPager" class="t-row" style="display:none;align-items:center;gap:6px;font-size:0.79rem;">
          <button type="button" class="t-btn t-btn-sm" id="rsPagePrev" title="Lignes précédentes">◀</button>
          <span id="rsPagerText"></span>
          <button type="button" class="t-btn t-btn-sm" id="rsPageNext" title="Lignes suivantes">▶</button>
        </span>
        <span id="rsStatsBar" class="t-muted" style="margin-left:auto;font-size:0.79rem;"></span>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const grid = $('#rsGridWrap');
  const formulaInput = $<HTMLInputElement>('#rsFormulaInput');
  const badge = (msg: string, ok = true) => {
    const el = $('#rsPerfBadge');
    el.textContent = msg;
    el.style.color = ok ? 'var(--t-ok)' : '#dc2626';
  };

  // --- Unsaved work: draft kept on this computer, undo history ---------------
  let dirty = false;
  // What the opened file contained and a save would lose.
  let losses: string[] = [];
  let openedTitle = '';
  let lossesAccepted = false;
  let pageStart = 1;

  type Change = [key: string, before: string, after: string];
  interface Book { title: string; sheets: Sheet[]; losses: string[]; openedTitle: string; file?: FileInfo }
  /** The opened file, from which the workbook is saved. */
  interface FileInfo { source: string | null; ops: SheetOp[]; names: Record<string, string>; macros: boolean }
  const noFile = (): FileInfo => ({ source: null, ops: [], names: {}, macros: false });
  let file = noFile();
  type Step = { sheet: number; changes: Change[] } | { before: Book; after: Book };
  let undoStack: Step[] = [];
  let redoStack: Step[] = [];

  const currentBook = (): Book => ({ title: bookTitle, sheets, losses, openedTitle, file });
  const pushStep = (s: Step) => {
    undoStack.push(s);
    if (undoStack.length > 200) undoStack.shift();
    redoStack = [];
  };

  let draftTimer: number | undefined;
  let draftWarned = false;
  function saveDraft() {
    window.clearTimeout(draftTimer);
    draftTimer = undefined;
    const draft = { ...currentBook(), active: activeSheetIdx, dirty };
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // Too big for the page storage: keep it in the application folder.
      rustApi.storeSet(DRAFT_STORE_KEY, draft)
        .then(() => localStorage.setItem(DRAFT_KEY, '{"inStore":true}'))
        .catch(() => {
          badge('⚠ Brouillon non sauvegardé', false);
          if (!draftWarned) showToast('Ce classeur est trop volumineux pour la sauvegarde automatique : enregistrez-le en .xlsx.');
          draftWarned = true;
        });
    }
  }
  const scheduleDraft = () => {
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(saveDraft, 400);
  };
  const flushDraft = () => { if (draftTimer !== undefined) saveDraft(); };
  window.addEventListener('pagehide', flushDraft);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushDraft(); });

  function touch() {
    dirty = true;
    scheduleDraft();
  }

  async function restoreDraft() {
    try {
      let d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (d?.inStore) d = await rustApi.storeGet<any>(DRAFT_STORE_KEY, null);
      if (!Array.isArray(d?.sheets) || !d.sheets.length || !d.sheets.every((s: any) => s && typeof s.name === 'string' && s.cells)) return;
      bookTitle = String(d.title || 'classeur');
      sheets = d.sheets;
      losses = Array.isArray(d.losses) ? d.losses : [];
      openedTitle = String(d.openedTitle || '');
      file = { ...noFile(), ...d.file };
      void rustApi.forgetXlsxRust?.(file.source ?? '');
      dirty = Boolean(d.dirty);
      activeSheetIdx = Math.min(Number(d.active) || 0, sheets.length - 1);
      $<HTMLInputElement>('#rsTitle').value = bookTitle;
    } catch { /* unreadable draft: start from the default sheet */ }
  }

  // window.confirm is asynchronous in the packaged application.
  const canReplace = async () =>
    !dirty || await window.confirm(`Le classeur « ${bookTitle} » contient des modifications non enregistrées dans un fichier.\n\nLe remplacer quand même ?`);

  async function replaceBook(next: Book, isDirty: boolean) {
    const before = currentBook();
    setBook(next);
    pushStep({ before, after: next });
    dirty = isDirty;
    scheduleDraft();
    await recalcAndRender();
  }

  function setBook(b: Book, keepPlace = false) {
    bookTitle = b.title;
    sheets = b.sheets;
    losses = b.losses;
    openedTitle = b.openedTitle;
    file = b.file ?? noFile();
    lossesAccepted = false;
    activeSheetIdx = Math.min(keepPlace ? activeSheetIdx : 0, sheets.length - 1);
    if (!keepPlace) selectedCell = anchor = 'A1';
    pageStart = 1;
    closePanel();
    $<HTMLInputElement>('#rsTitle').value = bookTitle;
  }

  function applyChanges(idx: number, changes: Change[], undoing: boolean) {
    const cells = sheets[idx].cells;
    for (const [key, before, after] of changes) {
      const v = undoing ? before : after;
      if (v === '') delete cells[key];
      else cells[key] = v;
    }
  }

  async function undoRedo(undoing: boolean) {
    const step = (undoing ? undoStack : redoStack).pop();
    if (!step) return showToast(undoing ? 'Rien à annuler.' : 'Rien à rétablir.');
    (undoing ? redoStack : undoStack).push(step);
    if ('changes' in step) {
      activeSheetIdx = step.sheet;
      applyChanges(step.sheet, step.changes, undoing);
      if (step.changes.length) selectedCell = anchor = step.changes[0][0];
    } else {
      setBook(undoing ? step.before : step.after, true);
    }
    touch();
    showSelected();
    await recalcAndRender();
  }

  const extrasOf = (i = activeSheetIdx): Extras => sheets[i].extras ?? emptyExtras();

  /** Replaces the active sheet as one undoable step. */
  async function changeSheet(next: Partial<Sheet>) {
    const before = currentBook();
    sheets = sheets.map((s, i) => (i === activeSheetIdx ? { ...s, ...next } : s));
    pushStep({ before, after: currentBook() });
    touch();
    await recalcAndRender();
  }
  const changeExtras = (next: Partial<Extras>) => changeSheet({ extras: { ...extrasOf(), ...next } });

  /** Rows, columns and sheets: the references follow, or nothing is changed. */
  async function restructure(change: Record<string, unknown>) {
    const before = currentBook();
    try {
      const res = await rustApi.editXlsxRust({ sheets, source: file.source, ops: file.ops, names: file.names }, change);
      if (sheets !== before.sheets) return showToast('Le classeur a changé entre-temps : recommencez.');
      const { source, ops, names } = res;
      setBook({ ...before, sheets: res.sheets, file: { ...file, source: source ?? null, ops, names } }, true);
      pushStep({ before, after: currentBook() });
      touch();
      await recalcAndRender();
    } catch (err) {
      showToast(String(err));
    }
  }

  /** Choices of the drop-down list of a cell, or null. */
  function choices(key: string): string[] | null {
    const p = splitRef(key);
    const rule = p && extrasOf().lists.find((l) => l.source && toBoxes(l.range).some((b) => inBox(b, p.row, p.col)));
    if (!rule) return null;
    if (!rule.source.startsWith('=')) return rule.source.split(',').map((s) => s.trim());
    const own = sheets[activeSheetIdx];
    const ref = splitSheetRef(rule.source) ?? (toBox(rule.source.slice(1)) ? { sheet: own.name, box: toBox(rule.source.slice(1))! } : null);
    const from = ref && sheets.find((s) => s.name.toLowerCase() === ref.sheet.toLowerCase());
    if (!ref || !from) return null;
    const out: string[] = [];
    for (let r = ref.box.r1; r <= Math.min(ref.box.r2, ref.box.r1 + 2000); r++) for (let c = ref.box.c1; c <= ref.box.c2; c++) {
      const k = `${idxToCol(c)}${r}`, raw = from.cells[k] ?? '';
      const v = from === own ? computedValues[k] ?? raw : raw.replace(/^'/, '');
      // The results of another sheet are not known here.
      if (from !== own && raw.startsWith('=')) return null;
      if (v) out.push(v);
    }
    return out;
  }

  /** Writes cells of the active sheet as one undoable step. */
  function setCells(values: [string, string][]): boolean {
    const cells = sheets[activeSheetIdx].cells;
    const blocks = (sheets[activeSheetIdx].locked ?? []).map(toBox);
    if (blocks.length && values.some(([k, v]) => { const p = splitRef(k); return p && (cells[k] || '') !== v && blocks.some((b) => b && inBox(b, p.row, p.col)); })) {
      showToast('Ces cellules sont calculées ensemble par une formule matricielle d’Excel : elles ne peuvent pas être modifiées ici.');
      return false;
    }
    const changes: Change[] = values
      .map(([k, v]): Change => [k, cells[k] || '', v])
      .filter(([, before, after]) => before !== after);
    if (!changes.length) return false;
    applyChanges(activeSheetIdx, changes, false);
    pushStep({ sheet: activeSheetIdx, changes });
    touch();
    return true;
  }

  populateFontSelect($<HTMLSelectElement>('#rsFontSel'), (fontName) => {
    activeFont = fontName;
    grid.style.fontFamily = `'${activeFont}', sans-serif`;
  });

  // --- Selection --------------------------------------------------------------
  const rowsPerPage = () => Math.max(50, Math.min(200, Math.floor(20000 / shownCols())));
  const shownCols = () => Math.min(MAX_SHOWN_COLS, Math.max(COLS, usedRange(sheets[activeSheetIdx].cells).cols + 1));

  /** Other corner of the selected area. */
  let anchor = 'A1';
  const selection = (): Box => toBox(`${anchor}:${selectedCell}`) ?? { r1: 1, c1: 0, r2: 1, c2: 0 };
  /** Selection without the empty rows below the table. */
  const usedSelection = (): Box => {
    const b = selection(), u = usedRange(sheets[activeSheetIdx].cells);
    return { ...b, r2: Math.max(b.r1, Math.min(b.r2, u.rows)), c2: Math.max(b.c1, Math.min(b.c2, u.cols - 1)) };
  };
  /** The selection, or the table around the selected cell. */
  const target = (): Box => {
    const b = usedSelection();
    return b.r1 === b.r2 && b.c1 === b.c2 ? regionAround(sheets[activeSheetIdx].cells, selectedCell) ?? b : b;
  };
  function paintSelection() {
    const b = selection();
    grid.querySelectorAll('.rs-sel').forEach((x) => x.classList.remove('rs-sel'));
    for (let r = Math.max(b.r1, 1), n = 0; r <= b.r2 && n < 400; r++, n++) for (let c = b.c1; c <= Math.min(b.c2, MAX_SHOWN_COLS); c++) grid.querySelector(`[data-cell="${idxToCol(c)}${r}"]`)?.classList.add('rs-sel');
  }

  /** Turns to the page of the selected cell. Returns true when it changed. */
  function showSelected(): boolean {
    const row = splitRef(selectedCell)?.row ?? 1;
    const size = rowsPerPage();
    const start = Math.floor((row - 1) / size) * size + 1;
    const changed = start !== pageStart;
    pageStart = start;
    return changed;
  }

  function selectCell(key: string, extend = false) {
    selectedCell = key;
    if (!extend) anchor = key;
    if (showSelected()) renderGrid();
    paintSelection();
    const td = grid.querySelector<HTMLElement>(`[data-cell="${key}"]`);
    td?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    syncFormulaBar();
  }

  function moveSelection(dRow: number, dCol: number, extend = false) {
    const p = splitRef(selectedCell);
    if (!p) return;
    const row = Math.max(1, Math.min(MAX_ROWS, p.row + dRow));
    const col = Math.max(0, Math.min(shownCols() - 1, p.col + dCol));
    selectCell(`${idxToCol(col)}${row}`, extend);
  }

  // Dragging over the cells selects an area.
  let dragging = false;
  grid.addEventListener('mousedown', (e) => {
    const td = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (!td || e.button !== 0) return;
    dragging = true;
    e.preventDefault();
    // Leaves the formula bar, which records what was typed there.
    grid.focus({ preventScroll: true });
    selectCell(td.dataset.cell || 'A1', e.shiftKey);
  });
  grid.addEventListener('mouseover', (e) => {
    if (!dragging) return;
    if (!(e.buttons & 1)) { dragging = false; return; }
    const td = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (td) selectCell(td.dataset.cell || 'A1', true);
  });

  grid.tabIndex = 0;
  grid.style.outline = 'none';
  grid.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    const td = el.closest<HTMLTableCellElement>('[data-cell]');
    const head = el.closest<HTMLElement>('[data-col],[data-row]');
    const used = usedRange(sheets[activeSheetIdx].cells);
    if (head?.dataset.col) { selectCell(`${head.dataset.col}1`); anchor = `${head.dataset.col}${Math.max(1, used.rows)}`; paintSelection(); }
    else if (head?.dataset.row) { selectCell(`A${head.dataset.row}`); anchor = `${idxToCol(Math.max(0, used.cols - 1))}${head.dataset.row}`; paintSelection(); }
    else if (td && !dragging) selectCell(td.dataset.cell || 'A1', e.shiftKey);
    dragging = false;
    if (td || head) grid.focus({ preventScroll: true });
  });
  grid.addEventListener('dblclick', (e) => {
    const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('[data-cell]');
    if (!td) return;
    selectCell(td.dataset.cell || 'A1');
    formulaInput.focus();
    formulaInput.select();
  });
  grid.addEventListener('keydown', (e) => {
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Tab: [0, e.shiftKey ? -1 : 1] };
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); void undoRedo(k === 'z' && !e.shiftKey); }
      return;
    }
    if (moves[e.key]) { e.preventDefault(); moveSelection(...moves[e.key], e.shiftKey && e.key !== 'Tab'); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const b = usedSelection();
      const gone = Object.keys(sheets[activeSheetIdx].cells).filter((k) => { const p = splitRef(k); return p && inBox(b, p.row, p.col); });
      if (setCells(gone.map((k): [string, string] => [k, '']))) void recalcAndRender();
    } else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); formulaInput.focus(); }
    else if (e.key.length === 1 && !e.altKey) { e.preventDefault(); formulaInput.value = e.key; formulaInput.focus(); }
  });

  let clip: { text: string; cells: [number, number, string][]; from: Box } | null = null;
  grid.addEventListener('copy', (e) => {
    const b = usedSelection();
    const { cells } = sheets[activeSheetIdx];
    const kept: [number, number, string][] = [];
    const lines: string[] = [];
    for (let r = b.r1; r <= b.r2; r++) {
      const line: string[] = [];
      for (let c = b.c1; c <= b.c2; c++) {
        const k = `${idxToCol(c)}${r}`;
        const v = computedValues[k] ?? cells[k] ?? '';
        kept.push([r, c, cells[k] || '']);
        line.push(/[\t\n"]/.test(v) && (b.r1 !== b.r2 || b.c1 !== b.c2) ? `"${v.replace(/"/g, '""')}"` : v);
      }
      lines.push(line.join('\t'));
    }
    const text = lines.join('\r\n');
    clip = { text, cells: kept, from: b };
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
  });
  grid.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const area = usedSelection();
    const at = { row: area.r1, col: area.c1 };
    if (!text) return;
    e.preventDefault();
    let values: [string, string][];
    if (clip && clip.text.replace(/\r/g, '') === text.replace(/\r/g, '')) {
      const { from, cells } = clip;
      // One copied cell fills the whole selection.
      const one = from.r1 === from.r2 && from.c1 === from.c2;
      const to = one ? selection() : { ...area, r2: area.r1, c2: area.c1 };
      values = [];
      for (let r = to.r1; r <= to.r2 && values.length < 200000; r++) for (let c = to.c1; c <= to.c2; c++) for (const [r0, c0, raw] of cells) {
        const [dr, dc] = [r - from.r1, c - from.c1];
        values.push([`${idxToCol(c0 + dc)}${r0 + dr}`, shiftFormula(raw, dr, dc)]);
      }
    } else {
      values = parseCsv(text.replace(/\r?\n$/, ''), '\t').flatMap((line, r) =>
        line.map((v, c): [string, string] => [`${idxToCol(at.col + c)}${at.row + r}`, v]));
    }
    if (setCells(values)) void recalcAndRender();
  });

  // --- Calculation and display ------------------------------------------------
  let calcSeq = 0;
  async function recalcAndRender() {
    const seq = ++calcSeq;
    const cells = cellsForCalc(sheets, activeSheetIdx, file.names);
    let ok = true;
    let values: Record<string, string> = {};
    let numeric: Record<string, number> = {};
    let dates: Record<string, number> = {};
    try {
      const res = await rustApi.calcSheetRust(cells);
      values = res.values;
      numeric = res.numeric;
      dates = res.dates ?? {};
      ok = res.evaluated_count > 0 || !Object.keys(sheets[activeSheetIdx].cells).length;
    } catch { ok = false; }
    // A more recent change is already being calculated.
    if (seq !== calcSeq) return;
    computedValues = values;
    computedNumeric = numeric;
    computedDates = dates;
    badge(ok ? '✓ Calculs à jour' : '⚠ Calcul impossible', ok);

    renderGrid();
    renderTabs();
    void renderCharts();
    // Never replace what the user is typing.
    if (document.activeElement !== formulaInput) syncFormulaBar();
    updateQuickStats();
  }

  function renderGrid() {
    const sh = sheets[activeSheetIdx];
    const used = usedRange(sh.cells);
    const cols = shownCols();
    const size = rowsPerPage();
    const lastUseful = Math.max(ROWS, used.rows + 5, splitRef(selectedCell)?.row ?? 1);
    if (pageStart > lastUseful) pageStart = 1;
    const maxRow = Math.min(MAX_ROWS, lastUseful, pageStart + size - 1);

    let html = `<table class="rs-table" style="font-family:'${esc(activeFont)}', sans-serif;"><thead><tr><th class="rs-corner"></th>`;
    for (let c = 0; c < cols; c++) html += `<th data-col="${idxToCol(c)}" title="Sélectionner la colonne">${idxToCol(c)}</th>`;
    html += '</tr></thead><tbody>';

    const x = extrasOf();
    const color = condStyles(x.rules, shown());
    const hidden = new Set(x.hidden);
    const area = selection();
    const frozen = Math.min(x.freeze[0], 30);
    const list: number[] = [];
    for (let r = 1; r <= frozen; r++) list.push(r);
    for (let r = Math.max(pageStart, frozen + 1); r <= maxRow; r++) list.push(r);
    for (const r of list) {
      if (hidden.has(r)) continue;
      html += `<tr data-r="${r}"><td class="rs-rowhdr" data-row="${r}" title="Sélectionner la ligne">${r}</td>`;
      for (let c = 0; c < cols; c++) {
        const key = `${idxToCol(c)}${r}`;
        const raw = sh.cells[key] || '';
        const num = computedNumeric[key];
        const isNum = num !== undefined;
        const fmt = sh.formats?.[key];
        const disp = (isNum && fmt && (formatNumber(num, fmt) || (/[yd]/i.test(fmt) && num >= 1 ? serialDate(num) : ''))) || (computedValues[key] ?? raw);
        const isErr = raw !== '' && disp.startsWith('#');
        const sel = inBox(area, r, c) ? ' rs-sel' : '';
        const style = x.rules.length ? color(key, r, c) : '';
        const hdr = r === 1 ? ' rs-hdr-row' : '';
        html += `<td class="rs-cell${sel}${hdr}${isNum ? ' rs-num' : ''}${isErr ? ' rs-err' : ''}" data-cell="${key}"${style ? ` style="${style}"` : ''} title="${esc(raw)}">${esc(disp)}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table>';
    grid.innerHTML = html;
    freezePanes(frozen, Math.min(x.freeze[1], 10));

    const pager = $('#rsPager');
    const paged = lastUseful > size;
    pager.style.display = paged || used.cols > cols ? 'flex' : 'none';
    $('#rsPagerText').textContent = `Lignes ${pageStart} à ${maxRow} sur ${lastUseful}${used.cols > cols ? ` • ${cols} colonnes affichées sur ${used.cols}` : ''}`;
    $<HTMLButtonElement>('#rsPagePrev').disabled = pageStart === 1;
    $<HTMLButtonElement>('#rsPageNext').disabled = maxRow >= lastUseful;

    // Cell selection is handled by delegation on #rsGridWrap (bound once at
    // mount): this function rebuilds the whole table on every recalculation,
    // so per-cell listeners would be re-attached thousands of times.
  }

  /** Keeps the first rows and columns in place while the others scroll. */
  function freezePanes(rows: number, cols: number) {
    $('#rsFreezeBtn').textContent = rows || cols ? 'Libérer' : 'Figer';
    if (!rows && !cols) return;
    let top = grid.querySelector<HTMLElement>('thead')?.offsetHeight ?? 0;
    const lefts: number[] = [];
    let left = grid.querySelector<HTMLElement>('.rs-corner')?.offsetWidth ?? 0;
    grid.querySelectorAll<HTMLElement>('thead [data-col]').forEach((th, c) => { if (c < cols) { lefts.push(left); left += th.offsetWidth; } });
    grid.querySelectorAll<HTMLElement>('tbody tr').forEach((tr) => {
      const fixed = Number(tr.dataset.r) <= rows;
      const cells = Array.from(tr.children) as HTMLElement[];
      cells.forEach((td, i) => {
        const side = i > 0 && i <= cols;
        if (!fixed && !side) return;
        td.style.position = 'sticky';
        // The colour of the cell is laid over an opaque background.
        if (i > 0) td.style.backgroundColor = td.style.backgroundColor || 'var(--t-surface)';
        if (fixed) td.style.top = `${top}px`;
        if (side) td.style.left = `${lefts[i - 1]}px`;
        td.style.zIndex = fixed && (side || i === 0) ? '2' : '1';
      });
      if (fixed) top += tr.offsetHeight;
    });
    grid.querySelectorAll<HTMLElement>('thead th').forEach((th, i) => { th.style.zIndex = '4'; if (i > 0 && i <= cols) { th.style.left = `${lefts[i - 1]}px`; th.style.zIndex = '5'; } });
  }

  const turnPage = (dir: number) => {
    pageStart = Math.max(1, pageStart + dir * rowsPerPage());
    selectedCell = anchor = `A${pageStart}`;
    renderGrid();
    syncFormulaBar();
    grid.scrollTop = 0;
  };
  $('#rsPagePrev').addEventListener('click', () => turnPage(-1));
  $('#rsPageNext').addEventListener('click', () => turnPage(1));

  function renderTabs() {
    $('#rsTabsList').innerHTML = sheets
      .map((s, idx) => `<button type="button" class="t-btn t-btn-sm ${idx === activeSheetIdx ? 't-btn-primary' : ''}" data-sh-idx="${idx}"${s.concealed ? ' title="Feuille masquée dans Excel" style="opacity:0.65;"' : ''}>${esc(s.name)}</button>`)
      .join('');
    $('#rsTabsList').querySelectorAll<HTMLButtonElement>('[data-sh-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        activeSheetIdx = Number(b.dataset.shIdx);
        selectedCell = anchor = 'A1';
        closePanel();
        pageStart = 1;
        scheduleDraft();
        void recalcAndRender();
      });
    });
  }

  function syncFormulaBar() {
    const sh = sheets[activeSheetIdx];
    $('#rsCellBadge').textContent = selectedCell;
    formulaInput.value = sh.cells[selectedCell] || '';
    const list = choices(selectedCell);
    const sel = $<HTMLSelectElement>('#rsListSel');
    sel.style.display = list ? '' : 'none';
    if (list) {
      const now = computedValues[selectedCell] ?? '';
      sel.innerHTML = '<option value="">Choisir…</option>' + list.map((v) => `<option${v === now ? ' selected' : ''}>${esc(v)}</option>`).join('');
    }
  }
  $<HTMLSelectElement>('#rsListSel').addEventListener('change', (e) => {
    if (setCells([[selectedCell, (e.target as HTMLSelectElement).value]])) void recalcAndRender();
  });

  function updateQuickStats() {
    const nums = Object.values(computedNumeric);
    if (!nums.length) { $('#rsStatsBar').textContent = ''; return; }
    const sum = nums.reduce((a, b) => a + b, 0);
    $('#rsStatsBar').textContent = `Nombres : ${nums.length}  •  Somme : ${sum.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}  •  Moyenne : ${(sum / nums.length).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`;
  }

  async function commitFormulaInput() {
    const v = formulaInput.value;
    const list = v && !v.startsWith('=') && v !== (sheets[activeSheetIdx].cells[selectedCell] || '') ? choices(selectedCell) : null;
    if (list && !list.some((x) => x.toLowerCase() === v.trim().toLowerCase())) {
      showToast(`Cette cellule n’accepte que les choix de sa liste : ${list.slice(0, 8).join(', ')}${list.length > 8 ? '…' : ''}`);
      return syncFormulaBar();
    }
    if (setCells([[selectedCell, v]])) await recalcAndRender();
  }

  formulaInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const done = commitFormulaInput();
      moveSelection(1, 0);
      void done;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      syncFormulaBar();
      grid.focus({ preventScroll: true });
    }
  });
  formulaInput.addEventListener('blur', () => { void commitFormulaInput(); });

  root.querySelectorAll<HTMLButtonElement>('[data-fn]').forEach((b) => {
    b.addEventListener('click', () => {
      formulaInput.value = b.dataset.fn || '';
      formulaInput.focus();
      if (formulaInput.value.endsWith('()')) formulaInput.setSelectionRange(formulaInput.value.length - 1, formulaInput.value.length - 1);
    });
  });

  $('#rsUndoBtn').addEventListener('click', () => { void undoRedo(true); });
  $('#rsRedoBtn').addEventListener('click', () => { void undoRedo(false); });
  $<HTMLInputElement>('#rsTitle').addEventListener('input', (e) => {
    bookTitle = (e.target as HTMLInputElement).value.trim() || 'classeur';
    scheduleDraft();
  });

  $('#rsAddSheetBtn').addEventListener('click', () => {
    let n = sheets.length + 1;
    while (sheets.some((s) => s.name.toLowerCase() === `feuille ${n}`)) n++;
    const before = currentBook();
    const next = { ...before, sheets: [...sheets, { name: `Feuille ${n}`, cells: {} }] };
    sheets = next.sheets;
    pushStep({ before, after: next });
    activeSheetIdx = sheets.length - 1;
    selectedCell = anchor = 'A1';
    pageStart = 1;
    touch();
    void recalcAndRender();
  });

  $<HTMLSelectElement>('#rsTplSel').addEventListener('change', async (e) => {
    const sel = e.target as HTMLSelectElement;
    const tpl = SHEET_TEMPLATES[sel.value];
    sel.value = '';
    if (!tpl || !await canReplace()) return;
    await replaceBook({ title: tpl.title, sheets: [{ name: tpl.sheetName, cells: { ...tpl.cells } }], losses: [], openedTitle: '' }, false);
    showToast(`Modèle « ${tpl.sheetName} » chargé !`);
  });

  $('#rsOpenBtn').addEventListener('click', async () => {
    const files = await rustApi.pickFile([{ name: 'Classeur Excel ou CSV', extensions: ['xlsx', 'xlsm', 'csv', 'tsv'] }]);
    if (!files[0]) return;
    if (/\.xls[xm]$/i.test(files[0])) return openXlsxPath(files[0]);
    try {
      const f = await rustApi.readFileDirect(files[0]);
      if (!f.base64 && f.size) throw new Error('fichier trop volumineux');
      await openCsvText(f.name, Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0)));
    } catch (err) {
      showToast('Impossible d’ouvrir ce fichier : ' + String(err));
    }
  });

  $('#rsSaveBtn').addEventListener('click', async () => {
    bookTitle = $<HTMLInputElement>('#rsTitle').value.trim() || 'classeur';
    let source = file.source;
    if (source) {
      try {
        const notes = await rustApi.checkXlsxRust({ sheets, source, ops: file.ops });
        if (notes.length && !await window.confirm(`Avant d’enregistrer :\n\n• ${notes.join('\n• ')}\n\nContinuer ?`)) return;
      } catch (err) {
        if (!String(err).includes('ORIGINAL_ABSENT')) { showToast('Impossible d’enregistrer le fichier : ' + String(err)); return; }
        // The copy of the original is gone: the workbook is written again.
        source = null;
        if (!losses.length) losses = ['la mise en page et les éléments propres à Excel'];
      }
    }
    if (!source && losses.length && !lossesAccepted) {
      if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return;
      lossesAccepted = true;
    }
    const base = safeFileName(bookTitle) + (!source && losses.length && bookTitle === openedTitle ? ' (copie)' : '');
    try {
      const outPath = await rustApi.saveFilePath(`${base}.${source && file.macros ? 'xlsm' : 'xlsx'}`, [source && file.macros ? { name: 'Classeur Excel avec macros (.xlsm)', extensions: ['xlsm'] } : { name: 'Classeur Excel (.xlsx)', extensions: ['xlsx'] }]);
      if (!outPath) return;
      const written = sheets;
      const lastStep = undoStack[undoStack.length - 1];
      await (source ? rustApi.writeXlsxRust(outPath, written, source, file.ops) : rustApi.writeXlsxRust(outPath, written));
      // Changes made while the file was being written are still unsaved.
      if (written === sheets && lastStep === undoStack[undoStack.length - 1]) dirty = false;
      scheduleDraft();
      showToast('Classeur Excel enregistré avec succès !');
    } catch (err) {
      showToast('Impossible d’enregistrer le fichier : ' + String(err));
    }
  });

  $('#rsExportCsv').addEventListener('click', async () => {
    const sh = sheets[activeSheetIdx];
    try {
      const outPath = await rustApi.saveFilePath(`${safeFileName(sh.name)}.csv`, [{ name: 'Fichier CSV', extensions: ['csv'] }]);
      if (!outPath) return;
      const used = usedRange(sh.cells);
      const rows: string[] = [];
      for (let r = 1; r <= used.rows; r++) {
        const cols: string[] = [];
        for (let c = 0; c < used.cols; c++) {
          const k = `${idxToCol(c)}${r}`;
          cols.push(csvField(computedValues[k] ?? '', computedNumeric[k] !== undefined));
        }
        rows.push(cols.join(';'));
      }
      // The mark at the start makes Excel read the accents correctly.
      const b64 = btoa(unescape(encodeURIComponent('\uFEFF' + rows.join('\r\n'))));
      await rustApi.writeBase64File(outPath, b64);
      showToast('Tableau exporté en CSV !');
    } catch (err) {
      showToast('Impossible d’exporter le CSV : ' + String(err));
    }
  });

  // --- Panels: sort, filter, colours, lists, summaries, charts ----------------
  const panel = $('#rsPanel');
  let panelKind = '';
  function closePanel() { panelKind = ''; panel.style.display = 'none'; panel.innerHTML = ''; }

  const field = (label: string, html: string) => `<label style="display:flex;flex-direction:column;gap:3px;font-size:0.78rem;">${label}${html}</label>`;
  const select = (id: string, list: [string, string][], now = '') => `<select class="t-select" id="${id}">${list.map(([v, n]) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const input = (id: string, value = '', hint = '') => `<input class="t-input" id="${id}" value="${esc(value)}" placeholder="${esc(hint)}" style="max-width:190px;" />`;
  const val = (id: string) => $<HTMLInputElement>(`#${id}`).value.trim();

  function openPanel(kind: string, title: string, fields: string, action: string, run: () => unknown, below = '') {
    panelKind = kind;
    panel.innerHTML = `<div class="t-between" style="margin-bottom:8px;"><strong>${title}</strong><button type="button" class="t-btn t-btn-sm" id="rsPanelClose">✕ Fermer</button></div>
      <div class="t-row" style="flex-wrap:wrap;align-items:flex-end;gap:10px;">${fields}<button type="button" class="t-btn t-btn-primary t-btn-sm" id="rsPanelOk">${action}</button></div>${below}`;
    panel.style.display = 'block';
    $('#rsPanelClose').addEventListener('click', closePanel);
    $('#rsPanelOk').addEventListener('click', async () => {
      try { await run(); } catch (err) { showToast(err instanceof Error ? err.message : String(err)); }
    });
  }
  const askRange = (id: string): Box => {
    const b = toBox(val(id));
    if (!b) throw new Error('Indiquez une plage comme B2:D20.');
    return b;
  };
  /** Lines "text + Supprimer" under the fields. */
  const entries = (list: [string, string][]) => (list.length ? `<div style="margin-top:10px;font-size:0.8rem;">${list.map(([id, t]) => `<div class="t-row" style="gap:8px;margin-top:4px;"><span>${esc(t)}</span><button type="button" class="t-btn t-btn-sm" data-del="${esc(id)}">Supprimer</button></div>`).join('')}</div>` : '');
  const onDelete = (run: (id: number) => unknown) => panel.querySelectorAll<HTMLElement>('[data-del]').forEach((b) => b.addEventListener('click', () => { void run(Number(b.dataset.del)); }));

  function sortPanel() {
    const b = target();
    const col = Math.min(Math.max(splitRef(selectedCell)!.col, b.c1), b.c2);
    const names = headers(b, shown());
    let top = false;
    for (let c = b.c1; c <= b.c2; c++) { const k = `${idxToCol(c)}${b.r1}`; if (computedValues[k] && computedNumeric[k] === undefined && computedDates[k] === undefined) top = true; }
    openPanel('sort', 'Trier', field('Plage', input('rsRange', boxText(b)))
      + field('Selon', select('rsBy', names.map((n, i): [string, string] => [String(b.c1 + i), `${idxToCol(b.c1 + i)} : ${n}`]), String(col)))
      + field('Ordre', select('rsDir', [['up', 'Croissant'], ['down', 'Décroissant']]))
      + field('Titres', select('rsHead', [['1', 'La première ligne est un titre'], ['0', 'Pas de ligne de titre']], top ? '1' : '0')), 'Trier', async () => {
      const box = askRange('rsRange');
      const r1 = box.r1 + Number(val('rsHead'));
      const by = idxToCol(Number(val('rsBy')));
      const sh = sheets[activeSheetIdx];
      const zone = { ...box, r1 };
      if ([...(sh.merges ?? []), ...(sh.locked ?? [])].some((m) => { const x = toBox(m); return x && meets(x, zone); })) throw new Error('Cette plage contient des cellules fusionnées ou une formule matricielle : elle ne peut pas être triée.');
      const rows: number[] = [];
      for (let r = r1; r <= box.r2; r++) rows.push(r);
      const now = shown(), down = val('rsDir') === 'down';
      const order = [...rows].sort((x, y) => compareCells(`${by}${x}`, `${by}${y}`, now, down) || x - y);
      const cells = { ...sh.cells }, formats = { ...sh.formats }, cached = { ...sh.cached };
      order.forEach((from, i) => {
        for (let c = box.c1; c <= box.c2; c++) {
          const a = `${idxToCol(c)}${from}`, z = `${idxToCol(c)}${rows[i]}`;
          const raw = sh.cells[a];
          if (raw) cells[z] = shiftFormula(raw, rows[i] - from, 0); else delete cells[z];
          if (sh.formats?.[a]) formats[z] = sh.formats[a]; else delete formats[z];
          const old = sh.cached?.[a];
          if (old) cached[z] = [shiftFormula(old[0], rows[i] - from, 0), old[1]]; else delete cached[z];
        }
      });
      await changeSheet({ cells, formats, cached });
      const f = extrasOf().filter;
      if (f && Object.keys(f.keep).length && !f.other) await changeExtras(withFilter(f));
    });
  }

  function textOf(key: string): string {
    const num = computedNumeric[key], fmt = sheets[activeSheetIdx].formats?.[key];
    return (num !== undefined && fmt && formatNumber(num, fmt)) || (computedValues[key] ?? '');
  }
  /** Extras once a filter is applied: other hidden rows stay hidden. */
  function withFilter(f: Extras['filter']): Partial<Extras> {
    const x = extrasOf();
    const old = x.filter && toBox(x.filter.range);
    const rest = x.hidden.filter((r) => !old || r <= old.r1 || r > old.r2);
    return { filter: f, hidden: [...new Set([...rest, ...(f ? filteredRows(f, textOf) : [])])].sort((a, b) => a - b) };
  }

  function filterPanel() {
    const x = extrasOf();
    const b = (x.filter && toBox(x.filter.range)) || target();
    const names = headers(b, shown());
    const col = Math.min(Math.max(splitRef(selectedCell)!.col, b.c1), b.c2) - b.c1;
    const values = () => {
      const i = Number(val('rsBy')), kept = x.filter?.keep[i];
      const seen = new Set<string>();
      for (let r = b.r1 + 1; r <= b.r2; r++) seen.add(textOf(`${idxToCol(b.c1 + i)}${r}`));
      const list = [...seen].sort(new Intl.Collator('fr', { numeric: true }).compare).slice(0, 1000);
      $('#rsValues').innerHTML = (seen.size > 1000 ? '<div>Trop de valeurs différentes : seules les 1000 premières sont proposées.</div>' : '')
        + `<label><input type="checkbox" id="rsAll"${kept ? '' : ' checked'} /> <strong>Tout</strong></label>` + list.map((v) => `<label><input type="checkbox" data-v="${esc(v)}"${!kept || kept.includes(v) ? ' checked' : ''} /> ${esc(v || '(vide)')}</label>`).join('');
      $('#rsAll').addEventListener('change', (e) => panel.querySelectorAll<HTMLInputElement>('[data-v]').forEach((c) => { c.checked = (e.target as HTMLInputElement).checked; }));
    };
    openPanel('filter', `Filtrer ${boxText(b)}`, field('Colonne', select('rsBy', names.map((n, i): [string, string] => [String(i), n]), String(col))), 'Appliquer', async () => {
      if (b.r2 <= b.r1) throw new Error('Sélectionnez un tableau avec une ligne de titres.');
      if (x.filter?.other) throw new Error('Ce tableau a un filtre avancé d’Excel : retirez-le d’abord.');
      const boxes = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-v]'));
      const keep = { ...x.filter?.keep };
      const chosen = boxes.filter((c) => c.checked).map((c) => c.dataset.v ?? '');
      if (!chosen.length) throw new Error('Cochez au moins une valeur.');
      if (chosen.length === boxes.length) delete keep[Number(val('rsBy'))]; else keep[Number(val('rsBy'))] = chosen;
      await changeExtras(withFilter({ range: boxText(b), keep, other: false }));
      filterPanel();
    }, `<div id="rsValues" style="display:flex;flex-wrap:wrap;gap:4px 14px;max-height:140px;overflow:auto;margin-top:10px;font-size:0.8rem;"></div>${x.filter ? '<button type="button" class="t-btn t-btn-sm" id="rsNoFilter" style="margin-top:8px;">Retirer le filtre</button>' : ''}`);
    values();
    $('#rsBy').addEventListener('change', values);
    panel.querySelector('#rsNoFilter')?.addEventListener('click', () => { void changeExtras(withFilter(null)).then(closePanel); });
  }

  const KINDS: [string, string][] = [['gt', 'Supérieur à'], ['ge', 'Supérieur ou égal à'], ['lt', 'Inférieur à'], ['le', 'Inférieur ou égal à'], ['eq', 'Égal à'], ['ne', 'Différent de'], ['between', 'Compris entre'], ['text', 'Contient le texte'],
    ['dup', 'Valeurs en double'], ['top', 'Les plus grandes valeurs'], ['bottom', 'Les plus petites valeurs'], ['above', 'Au-dessus de la moyenne'], ['below', 'En dessous de la moyenne'], ['scale', 'Dégradé de couleurs']];
  const PAINTS: Record<string, [string, string, string]> = { red: ['Rouge', '#ffc7ce', '#9c0006'], yellow: ['Jaune', '#ffeb9c', '#7f6000'], green: ['Vert', '#c6efce', '#006100'], blue: ['Bleu', '#cfe2ff', '#0b3d91'] };
  function condPanel() {
    const x = extrasOf();
    openPanel('cond', 'Couleurs automatiques (mise en forme conditionnelle)', field('Plage', input('rsRange', boxText(target()))) + field('Règle', select('rsKind', KINDS)) + field('Valeur', input('rsA', '', '100, Oui…')) + field('Et', input('rsB'))
      + field('Couleur', select('rsPaint', Object.entries(PAINTS).map(([k, v]): [string, string] => [k, v[0]]))), 'Ajouter', async () => {
      const kind = val('rsKind'), a = val('rsA'), b = val('rsB');
      if (['gt', 'ge', 'lt', 'le', 'eq', 'ne', 'between', 'text'].includes(kind) && (!a || (kind === 'between' && !b))) throw new Error('Indiquez la valeur à comparer.');
      const [, fill, font] = PAINTS[val('rsPaint')];
      const scale = kind === 'scale';
      const rule = { range: boxText(askRange('rsRange')), kind, a: scale ? '#f8696b,#ffeb84,#63be7b' : a || (/top|bottom/.test(kind) ? '10' : ''), b: kind === 'between' ? b : '', fill: scale ? '' : fill, font: scale ? '' : font, src: null };
      await changeExtras({ rules: [...extrasOf().rules, rule] });
      condPanel();
    }, entries(x.rules.map((r, i) => [String(i), `${r.range} : ${KINDS.find((k) => k[0] === r.kind)?.[1] ?? 'règle avancée d’Excel (conservée)'} ${r.kind === 'scale' || r.kind === 'other' ? '' : r.a}${r.b ? ` et ${r.b}` : ''}`])));
    const update = () => {
      const k = val('rsKind');
      $<HTMLInputElement>('#rsA').disabled = ['dup', 'above', 'below', 'scale'].includes(k);
      $<HTMLInputElement>('#rsB').disabled = k !== 'between';
      $<HTMLSelectElement>('#rsPaint').disabled = k === 'scale';
      $<HTMLInputElement>('#rsA').placeholder = /top|bottom/.test(k) ? 'Combien (10)' : '100, Oui…';
    };
    $('#rsKind').addEventListener('change', update);
    update();
    onDelete(async (i) => {
      const { rules, removed } = extrasOf(), r = rules[i];
      await changeExtras({ rules: rules.filter((_, j) => j !== i), removed: r.src === null ? removed : { ...removed, rules: [...removed.rules, r.src] } });
      condPanel();
    });
  }

  function listPanel() {
    openPanel('list', 'Liste déroulante', field('Cellules', input('rsRange', boxText(usedSelection()))) + field('Choix séparés par des virgules, ou plage', input('rsA', '', 'Oui,Non ou =$H$1:$H$9')), 'Créer', async () => {
      const box = askRange('rsRange');
      let source = val('rsA');
      if (!source) throw new Error('Indiquez les choix de la liste.');
      if (source.startsWith('=')) {
        const ref = splitSheetRef(source), own = toBox(source.slice(1));
        if (!ref && !own) throw new Error('La plage des choix n’est pas correcte. Exemple : =$H$1:$H$9.');
        source = '=' + (ref ? absRef(ref.sheet, ref.box) : absRef(sheets[activeSheetIdx].name, own!));
      } else source = source.split(/[;,]/).map((s) => s.trim()).filter(Boolean).join(',');
      if (extrasOf().lists.some((l) => toBoxes(l.range).some((b) => meets(b, box)))) throw new Error('Ces cellules ont déjà une liste ou une règle de saisie : supprimez-la d’abord.');
      await changeExtras({ lists: [...extrasOf().lists, { range: boxText(box), source, src: null }] });
      syncFormulaBar();
      listPanel();
    }, entries(extrasOf().lists.map((l, i) => [String(i), `${l.range} : ${l.source || 'autre règle de saisie d’Excel (conservée)'}`])));
    onDelete(async (i) => {
      const { lists, removed } = extrasOf(), l = lists[i];
      await changeExtras({ lists: lists.filter((_, j) => j !== i), removed: l.src === null ? removed : { ...removed, lists: [...removed.lists, l.src] } });
      syncFormulaBar();
      listPanel();
    });
  }

  /** Results of any sheet. */
  async function valuesOf(idx: number): Promise<Values> {
    if (idx === activeSheetIdx) return shown();
    const res = await rustApi.calcSheetRust(cellsForCalc(sheets, idx, file.names));
    return { text: res.values, num: res.numeric, dates: res.dates ?? {} };
  }

  async function refreshPivot() {
    const p = extrasOf().pivot!;
    const idx = sheets.findIndex((s) => s.name.toLowerCase() === p.sheet.toLowerCase());
    if (idx < 0) throw new Error(`La feuille « ${p.sheet} » n’existe plus.`);
    const own = activeSheetIdx;
    const cells = pivotCells(p, await valuesOf(idx));
    if (own !== activeSheetIdx) return;
    await changeSheet({ cells });
    showToast('Tableau croisé actualisé.');
  }

  function pivotPanel() {
    if (extrasOf().pivot) {
      const p = extrasOf().pivot!;
      return openPanel('pivot', 'Tableau croisé', `<span style="font-size:0.82rem;">${esc(PIVOT_HOW[p.how] ?? '')} de « ${esc(p.value)} » par ${esc([...p.rows, ...p.cols].join(', '))}, d’après ${esc(p.sheet)} ${esc(p.range)}. L’actualisation remplace le contenu de cette feuille.</span>`, 'Actualiser', refreshPivot);
    }
    const b = target(), names = headers(b, shown());
    const list = names.map((n): [string, string] => [n, n]);
    const number = names.findIndex((_, i) => computedNumeric[`${idxToCol(b.c1 + i)}${b.r1 + 1}`] !== undefined);
    openPanel('pivot', `Tableau croisé d’après ${boxText(b)}`, field('Lignes', select('rsRow1', list)) + field('Puis', select('rsRow2', [['', 'Aucun'], ...list])) + field('Colonnes', select('rsCol1', [['', 'Aucune'], ...list]))
      + field('Valeurs', select('rsVal', list, names[number] ?? '')) + field('Calcul', select('rsHow', Object.entries(PIVOT_HOW))), 'Créer', async () => {
      const src = sheets[activeSheetIdx];
      const rows = [val('rsRow1'), val('rsRow2')].filter((n, i, all) => n && all.indexOf(n) === i);
      const p = { sheet: src.name, range: boxText(b), rows, cols: [val('rsCol1')].filter((n) => n && !rows.includes(n)), value: val('rsVal'), how: val('rsHow') };
      const cells = pivotCells(p, shown());
      let name = 'Tableau croisé';
      for (let n = 2; sheets.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) name = `Tableau croisé ${n}`;
      const before = currentBook();
      sheets = [...sheets, { name, cells, extras: { ...emptyExtras(), pivot: p } }];
      pushStep({ before, after: currentBook() });
      activeSheetIdx = sheets.length - 1;
      selectedCell = anchor = 'A1';
      pageStart = 1;
      closePanel();
      touch();
      await recalcAndRender();
      showToast('Tableau croisé créé dans une nouvelle feuille.');
    });
  }

  function chartPanel() {
    openPanel('chart', 'Graphique', field('Plage', input('rsRange', boxText(target()))) + field('Type', select('rsKind', [['column', 'Colonnes'], ['bar', 'Barres'], ['line', 'Courbes'], ['pie', 'Secteurs'], ['scatter', 'Nuage de points']])) + field('Titre', input('rsA', '', 'Facultatif')), 'Créer', async () => {
      const ch = chartFrom(sheets[activeSheetIdx].name, askRange('rsRange'), shown(), val('rsKind'), val('rsA'));
      await changeExtras({ charts: [...extrasOf().charts, ch] });
      closePanel();
    });
  }

  let chartSeq = 0;
  async function renderCharts() {
    const seq = ++chartSeq;
    const box = $('#rsChartBox');
    const { charts } = extrasOf();
    box.style.display = charts.length ? 'flex' : 'none';
    if (!charts.length) { box.innerHTML = ''; return; }
    const known = new Map<string, Values>();
    const needed = new Set(charts.flatMap((c) => c.series.flatMap((s) => [s.val, s.cat, s.name])).map((r) => splitSheetRef(r)?.sheet.toLowerCase()).filter(Boolean));
    for (let i = 0; i < sheets.length; i++) {
      if (needed.has(sheets[i].name.toLowerCase())) try { known.set(sheets[i].name.toLowerCase(), await valuesOf(i)); } catch { /* drawn without it */ }
    }
    if (seq !== chartSeq) return;
    box.innerHTML = charts.map((c, i) => `<div class="t-card" style="flex:0 0 min(460px,90%);padding:8px;">${chartSvg(c, (s) => known.get(s.toLowerCase()))}<div style="text-align:right;margin-top:4px;"><button type="button" class="t-btn t-btn-sm" data-chart="${i}">Supprimer</button></div></div>`).join('');
    box.querySelectorAll<HTMLElement>('[data-chart]').forEach((b) => b.addEventListener('click', () => {
      const x = extrasOf(), i = Number(b.dataset.chart), gone = x.charts[i];
      void changeExtras({ charts: x.charts.filter((_, j) => j !== i), removed: gone.src === null ? x.removed : { ...x.removed, charts: [...x.removed.charts, gone.src] } });
    }));
  }

  const PANELS: Record<string, () => void> = { sort: sortPanel, filter: filterPanel, cond: condPanel, list: listPanel, pivot: pivotPanel, chart: chartPanel };
  root.querySelectorAll<HTMLElement>('[data-panel]').forEach((b) => b.addEventListener('click', () => {
    const kind = b.dataset.panel!;
    if (panelKind === kind) closePanel(); else PANELS[kind]();
  }));

  $('#rsFreezeBtn').addEventListener('click', () => {
    const p = splitRef(selectedCell)!, [r, c] = extrasOf().freeze;
    if (r || c) return void changeExtras({ freeze: [0, 0] });
    // On the first cell, the row of titles is meant.
    const next: [number, number] = p.row === 1 && p.col === 0 ? [1, 0] : [p.row - 1, p.col];
    if (next[0] > 30 || next[1] > 10) return showToast('Choisissez une cellule plus proche du début : 30 lignes et 10 colonnes au plus peuvent être figées.');
    void changeExtras({ freeze: next });
  });

  $<HTMLSelectElement>('#rsFmtSel').addEventListener('change', (e) => {
    const el = e.target as HTMLSelectElement;
    const code = FORMATS[Number(el.value)]?.[0];
    el.value = '-';
    if (code === undefined) return;
    const b = usedSelection(), formats = { ...sheets[activeSheetIdx].formats };
    for (let r = b.r1; r <= b.r2; r++) for (let c = b.c1; c <= b.c2; c++) { const k = `${idxToCol(c)}${r}`; if (code) formats[k] = code; else delete formats[k]; }
    void changeSheet({ formats });
  });

  $<HTMLSelectElement>('#rsStructSel').addEventListener('change', async (e) => {
    const el = e.target as HTMLSelectElement, what = el.value;
    el.value = '';
    const b = selection(), sheet = activeSheetIdx, name = sheets[sheet].name;
    if (what === 'ren') {
      openPanel('ren', 'Renommer la feuille', field('Nom', input('rsA', name)), 'Renommer', async () => { await restructure({ kind: 'rename', sheet, name: val('rsA') }); });
      $('#rsA').focus();
    } else if (what === 'del') {
      if (await window.confirm(`Supprimer la feuille « ${name} » ?\n\nVous pourrez encore annuler avec Ctrl+Z.`)) await restructure({ kind: 'delete', sheet });
    } else if (what) {
      const rows = what.endsWith('r');
      await restructure({ kind: 'shift', sheet, rows, at: rows ? b.r1 : b.c1 + 1, n: rows ? b.r2 - b.r1 + 1 : b.c2 - b.c1 + 1, del: what.startsWith('del') });
    }
  });

  async function openXlsxPath(filePath: string) {
    await ready;
    if (!await canReplace()) return;
    try {
      const res = await rustApi.readXlsxRust(filePath);
      const lost = res.warnings ?? [];
      const info: FileInfo = { source: res.source ?? null, ops: [], names: res.names ?? {}, macros: Boolean(res.macros) };
      await replaceBook({ title: res.title, sheets: res.sheets, losses: lost, openedTitle: res.title, file: info }, false);
      showToast(!info.source && lost.length
        ? `Classeur « ${res.title} » ouvert. Non pris en charge et perdus à l’enregistrement : ${lost.join(', ')}.`
        : [`Classeur « ${res.title} » ouvert !`, ...(res.notes ?? [])].join(' '));
    } catch (err) {
      showToast('Impossible d’ouvrir ce fichier Excel : ' + String(err));
    }
  }

  async function openCsvText(title: string, csvText: string | Uint8Array) {
    await ready;
    if (!await canReplace()) return;
    const cells: Record<string, string> = {};
    const lines = parseCsv(typeof csvText === 'string' ? csvText : decodeText(csvText), /\.tsv$/i.test(title) ? '\t' : undefined);
    lines.forEach((line, rIdx) => {
      line.forEach((val, cIdx) => {
        const clean = val.trim();
        // ="0612" is how some programs force a text; any other formula coming
        // from a CSV is shown, not run.
        const forced = clean.match(/^="([^"]*)"$/);
        if (clean) cells[`${idxToCol(cIdx)}${rIdx + 1}`] = forced ? `'${forced[1]}` : /^[=']/.test(clean) ? `'${clean}` : clean;
      });
    });
    await replaceBook({ title: title.replace(/\.[^.]+$/, ''), sheets: [{ name: 'Tableau importé', cells }], losses: [], openedTitle: '' }, false);
  }

  const ready = restoreDraft().then(() => recalcAndRender());
  return { openXlsxPath, openCsvText, hasUnsavedChanges: () => dirty, flush: flushDraft };
}
