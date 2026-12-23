import { rustApi, SheetData as BaseSheetData } from '../api/tauriBridge';
import { populateFontSelect } from '../api/fonts';

/** The Rust reader also returns formats, merged areas and column widths; they
 *  are handed back untouched when the workbook is saved. */
type SheetData = BaseSheetData & { formats?: Record<string, string>; merges?: string[]; widths?: [number, number, number][] };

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

function idxToCol(c: number): string {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function splitRef(key: string): { col: number; row: number } | null {
  const m = key.match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
  return { col: col - 1, row: parseInt(m[2], 10) };
}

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
function cellsForCalc(sheets: SheetData[], idx: number): Record<string, string> {
  const own = sheets[idx].cells;
  if (!Object.values(own).some((v) => v.startsWith('=') && v.includes('!'))) return own;
  const all = { ...own };
  for (const s of sheets) for (const [k, v] of Object.entries(s.cells)) all[`${s.name}!${k}`] = v;
  return all;
}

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

  let sheets: SheetData[] = [
    {
      name: SHEET_TEMPLATES.budget.sheetName,
      cells: { ...SHEET_TEMPLATES.budget.cells }
    }
  ];

  let computedValues: Record<string, string> = {};
  let computedNumeric: Record<string, number> = {};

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
        <button type="button" class="t-btn t-btn-sm" id="rsChartBtn">📊 Graphique</button>
        <select class="t-select" id="rsFontSel" style="max-width:170px;padding:5px 8px;font-size:0.78rem;" title="Police du tableau"></select>
        <span id="rsPerfBadge" style="margin-left:auto;font-size:0.76rem;font-weight:600;color:var(--t-ok);">✓ Calculs à jour</span>
      </div>

      <div class="rs-formula-bar">
        <div id="rsCellBadge" style="min-width:60px;text-align:center;font-weight:800;font-family:var(--font-mono);background:var(--t-surface-2);border:1px solid var(--t-border);border-radius:7px;padding:6px 8px;">A1</div>
        <span style="font-weight:800;color:var(--t-accent);font-style:italic;padding:0 4px;">fx</span>
        <input class="t-input" id="rsFormulaInput" placeholder="Saisissez un texte, un nombre ou une formule (=SOMME(B2:E2), =MOYENNE(…), =SI(…))" style="flex:1;" />
        <button type="button" class="t-btn t-btn-sm" data-fn="=SOMME()">Σ Somme</button>
        <button type="button" class="t-btn t-btn-sm" data-fn="=MOYENNE()">Moyenne</button>
        <button type="button" class="t-btn t-btn-sm" data-fn='=SI(A1>0;"Oui";"Non")'>Condition SI</button>
      </div>

      <div id="rsChartBox" class="t-card" style="display:none;margin:8px 12px;">
        <div class="t-between" style="margin-bottom:8px;">
          <strong>📊 Graphique du tableau</strong>
          <button type="button" class="t-btn t-btn-sm" id="rsChartClose">✕ Fermer</button>
        </div>
        <canvas id="rsChartCanvas" width="760" height="280" style="width:100%;max-width:760px;background:#fff;border:1px solid var(--t-border);border-radius:8px;display:block;margin:0 auto;"></canvas>
      </div>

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
  interface Book { title: string; sheets: SheetData[]; losses: string[]; openedTitle: string }
  type Step = { sheet: number; changes: Change[] } | { before: Book; after: Book };
  let undoStack: Step[] = [];
  let redoStack: Step[] = [];

  const currentBook = (): Book => ({ title: bookTitle, sheets, losses, openedTitle });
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

  function setBook(b: Book) {
    bookTitle = b.title;
    sheets = b.sheets;
    losses = b.losses;
    openedTitle = b.openedTitle;
    lossesAccepted = false;
    activeSheetIdx = 0;
    selectedCell = 'A1';
    pageStart = 1;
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
      if (step.changes.length) selectedCell = step.changes[0][0];
    } else {
      setBook(undoing ? step.before : step.after);
    }
    touch();
    showSelected();
    await recalcAndRender();
  }

  /** Writes cells of the active sheet as one undoable step. */
  function setCells(values: [string, string][]): boolean {
    const cells = sheets[activeSheetIdx].cells;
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

  /** Turns to the page of the selected cell. Returns true when it changed. */
  function showSelected(): boolean {
    const row = splitRef(selectedCell)?.row ?? 1;
    const size = rowsPerPage();
    const start = Math.floor((row - 1) / size) * size + 1;
    const changed = start !== pageStart;
    pageStart = start;
    return changed;
  }

  function selectCell(key: string) {
    selectedCell = key;
    if (showSelected()) renderGrid();
    grid.querySelectorAll('.rs-sel').forEach((x) => x.classList.remove('rs-sel'));
    const td = grid.querySelector<HTMLElement>(`[data-cell="${key}"]`);
    td?.classList.add('rs-sel');
    td?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    syncFormulaBar();
  }

  function moveSelection(dRow: number, dCol: number) {
    const p = splitRef(selectedCell);
    if (!p) return;
    const row = Math.max(1, Math.min(MAX_ROWS, p.row + dRow));
    const col = Math.max(0, Math.min(shownCols() - 1, p.col + dCol));
    selectCell(`${idxToCol(col)}${row}`);
  }

  grid.tabIndex = 0;
  grid.style.outline = 'none';
  grid.addEventListener('click', (e) => {
    const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('[data-cell]');
    if (!td) return;
    selectCell(td.dataset.cell || 'A1');
    grid.focus({ preventScroll: true });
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
    if (moves[e.key]) { e.preventDefault(); moveSelection(...moves[e.key]); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (setCells([[selectedCell, '']])) void recalcAndRender();
    } else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); formulaInput.focus(); }
    else if (e.key.length === 1 && !e.altKey) { e.preventDefault(); formulaInput.value = e.key; formulaInput.focus(); }
  });

  let clip: { text: string; raw: string; key: string } | null = null;
  grid.addEventListener('copy', (e) => {
    const raw = sheets[activeSheetIdx].cells[selectedCell] || '';
    const text = computedValues[selectedCell] ?? raw;
    clip = { text, raw, key: selectedCell };
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
  });
  grid.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const at = splitRef(selectedCell);
    if (!text || !at) return;
    e.preventDefault();
    let values: [string, string][];
    if (clip && clip.text === text) {
      const from = splitRef(clip.key)!;
      values = [[selectedCell, shiftFormula(clip.raw, at.row - from.row, at.col - from.col)]];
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
    const cells = cellsForCalc(sheets, activeSheetIdx);
    let ok = true;
    let values: Record<string, string> = {};
    let numeric: Record<string, number> = {};
    try {
      const res = await rustApi.calcSheetRust(cells);
      values = res.values;
      numeric = res.numeric;
      ok = res.evaluated_count > 0 || !Object.keys(sheets[activeSheetIdx].cells).length;
    } catch { ok = false; }
    // A more recent change is already being calculated.
    if (seq !== calcSeq) return;
    computedValues = values;
    computedNumeric = numeric;
    badge(ok ? '✓ Calculs à jour' : '⚠ Calcul impossible', ok);

    renderGrid();
    renderTabs();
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
    for (let c = 0; c < cols; c++) html += `<th>${idxToCol(c)}</th>`;
    html += '</tr></thead><tbody>';

    for (let r = pageStart; r <= maxRow; r++) {
      html += `<tr><td class="rs-rowhdr">${r}</td>`;
      for (let c = 0; c < cols; c++) {
        const key = `${idxToCol(c)}${r}`;
        const raw = sh.cells[key] || '';
        const num = computedNumeric[key];
        const isNum = num !== undefined;
        const fmt = sh.formats?.[key];
        const disp = (isNum && fmt && formatNumber(num, fmt)) || (computedValues[key] ?? raw);
        const isErr = raw !== '' && disp.startsWith('#');
        const sel = key === selectedCell ? ' rs-sel' : '';
        const hdr = r === 1 ? ' rs-hdr-row' : '';
        html += `<td class="rs-cell${sel}${hdr}${isNum ? ' rs-num' : ''}${isErr ? ' rs-err' : ''}" data-cell="${key}" title="${esc(raw)}">${esc(disp)}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table>';
    grid.innerHTML = html;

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

  const turnPage = (dir: number) => {
    pageStart = Math.max(1, pageStart + dir * rowsPerPage());
    selectedCell = `A${pageStart}`;
    renderGrid();
    syncFormulaBar();
    grid.scrollTop = 0;
  };
  $('#rsPagePrev').addEventListener('click', () => turnPage(-1));
  $('#rsPageNext').addEventListener('click', () => turnPage(1));

  function renderTabs() {
    $('#rsTabsList').innerHTML = sheets
      .map((s, idx) => `<button type="button" class="t-btn t-btn-sm ${idx === activeSheetIdx ? 't-btn-primary' : ''}" data-sh-idx="${idx}">${esc(s.name)}</button>`)
      .join('');
    $('#rsTabsList').querySelectorAll<HTMLButtonElement>('[data-sh-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        activeSheetIdx = Number(b.dataset.shIdx);
        selectedCell = 'A1';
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
  }

  function updateQuickStats() {
    const nums = Object.values(computedNumeric);
    if (!nums.length) { $('#rsStatsBar').textContent = ''; return; }
    const sum = nums.reduce((a, b) => a + b, 0);
    $('#rsStatsBar').textContent = `Nombres : ${nums.length}  •  Somme : ${sum.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}  •  Moyenne : ${(sum / nums.length).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`;
  }

  async function commitFormulaInput() {
    if (setCells([[selectedCell, formulaInput.value]])) await recalcAndRender();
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
    selectedCell = 'A1';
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
    const files = await rustApi.pickFile([{ name: 'Classeur Excel ou CSV', extensions: ['xlsx', 'csv', 'tsv'] }]);
    if (!files[0]) return;
    if (/\.xlsx$/i.test(files[0])) return openXlsxPath(files[0]);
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
    if (losses.length && !lossesAccepted) {
      if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return;
      lossesAccepted = true;
    }
    const base = safeFileName(bookTitle) + (losses.length && bookTitle === openedTitle ? ' (copie)' : '');
    try {
      const outPath = await rustApi.saveFilePath(`${base}.xlsx`, [{ name: 'Classeur Excel (.xlsx)', extensions: ['xlsx'] }]);
      if (!outPath) return;
      const written = sheets;
      const lastStep = undoStack[undoStack.length - 1];
      await rustApi.writeXlsxRust(outPath, written);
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

  $('#rsChartBtn').addEventListener('click', () => {
    const box = $('#rsChartBox');
    box.style.display = 'block';
    const cv = $<HTMLCanvasElement>('#rsChartCanvas');
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    const items: { label: string; val: number }[] = [];
    for (let r = 2; r <= 20; r++) {
      const lbl = computedValues[`A${r}`];
      const v = computedNumeric[`F${r}`] ?? computedNumeric[`B${r}`];
      if (lbl && v !== undefined && !lbl.toUpperCase().includes('TOTAL')) {
        items.push({ label: lbl.slice(0, 18), val: v });
      }
    }
    if (!items.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '15px Segoe UI';
      ctx.fillText('Ajoutez des libellés en colonne A et des montants en colonne B ou F.', 40, 140);
      return;
    }
    const maxV = Math.max(...items.map((x) => Math.abs(x.val)), 1);
    const barW = Math.min(72, Math.floor((cv.width - 100) / items.length) - 18);
    const colors = ['#2563eb', '#4f46e5', '#059669', '#d97706', '#dc2626', '#0891b2'];
    items.forEach((it, i) => {
      const x = 60 + i * (barW + 24);
      const h = Math.round((Math.abs(it.val) / maxV) * 180);
      const y = 225 - h;
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(x, y, barW, h);
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 12px Segoe UI';
      ctx.fillText(String(Math.round(it.val)), x, y - 6);
      ctx.fillStyle = '#475569';
      ctx.font = '11px Segoe UI';
      ctx.fillText(it.label, x, 248);
    });
  });
  $('#rsChartClose').addEventListener('click', () => { $('#rsChartBox').style.display = 'none'; });

  async function openXlsxPath(filePath: string) {
    await ready;
    if (!await canReplace()) return;
    try {
      const res = (await rustApi.readXlsxRust(filePath)) as Awaited<ReturnType<typeof rustApi.readXlsxRust>> & { warnings?: string[] };
      const lost = res.warnings ?? [];
      await replaceBook({ title: res.title, sheets: res.sheets, losses: lost, openedTitle: res.title }, false);
      showToast(lost.length
        ? `Classeur « ${res.title} » ouvert. Non pris en charge et perdus à l’enregistrement : ${lost.join(', ')}.`
        : `Classeur « ${res.title} » ouvert !`);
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
