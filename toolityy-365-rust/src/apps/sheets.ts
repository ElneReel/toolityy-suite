import { rustApi, SheetData } from '../api/tauriBridge';
import { populateFontSelect } from '../api/fonts';

export interface SheetsController {
  openXlsxPath: (filePath: string) => Promise<void>;
  openCsvText: (title: string, csvText: string) => Promise<void>;
}

const COLS = 16;
const ROWS = 40;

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
        <button type="button" class="t-btn t-btn-sm" id="rsOpenBtn">📂 Ouvrir un fichier Excel</button>
        <button type="button" class="t-btn t-btn-primary t-btn-sm" id="rsSaveBtn">💾 Enregistrer (.xlsx)</button>
        <button type="button" class="t-btn t-btn-sm" id="rsExportCsv">⬇ Exporter CSV</button>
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
        <span id="rsStatsBar" class="t-muted" style="margin-left:auto;font-size:0.79rem;"></span>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;

  populateFontSelect($<HTMLSelectElement>('#rsFontSel'), (fontName) => {
    activeFont = fontName;
    $('#rsGridWrap').style.fontFamily = `'${activeFont}', sans-serif`;
  });

  $('#rsGridWrap').addEventListener('click', (e) => {
    const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('[data-cell]');
    if (!td) return;
    selectedCell = td.dataset.cell || 'A1';
    $('#rsGridWrap').querySelectorAll('.rs-sel').forEach((x) => x.classList.remove('rs-sel'));
    td.classList.add('rs-sel');
    syncFormulaBar();
  });
  $('#rsGridWrap').addEventListener('dblclick', (e) => {
    const td = (e.target as HTMLElement).closest<HTMLTableCellElement>('[data-cell]');
    if (!td) return;
    selectedCell = td.dataset.cell || 'A1';
    syncFormulaBar();
    const inp = $<HTMLInputElement>('#rsFormulaInput');
    inp.focus();
    inp.select();
  });

  async function recalcAndRender() {
    const sh = sheets[activeSheetIdx];
    const res = await rustApi.calcSheetRust(sh.cells);
    computedValues = res.values;
    computedNumeric = res.numeric;
    $('#rsPerfBadge').textContent = '✓ Calculs à jour';

    renderGrid();
    renderTabs();
    syncFormulaBar();
    updateQuickStats();
  }

  function renderGrid() {
    const sh = sheets[activeSheetIdx];
    let maxRow = ROWS;
    for (const k of Object.keys(sh.cells)) {
      const m = k.match(/\d+$/);
      if (m) maxRow = Math.max(maxRow, Math.min(250, parseInt(m[0], 10) + 5));
    }

    let html = `<table class="rs-table" style="font-family:'${esc(activeFont)}', sans-serif;"><thead><tr><th class="rs-corner"></th>`;
    for (let c = 0; c < COLS; c++) html += `<th>${idxToCol(c)}</th>`;
    html += '</tr></thead><tbody>';

    for (let r = 1; r <= maxRow; r++) {
      html += `<tr><td class="rs-rowhdr">${r}</td>`;
      for (let c = 0; c < COLS; c++) {
        const key = `${idxToCol(c)}${r}`;
        const raw = sh.cells[key] || '';
        const disp = computedValues[key] ?? raw;
        const isNum = computedNumeric[key] !== undefined;
        const isErr = disp.startsWith('#');
        const sel = key === selectedCell ? ' rs-sel' : '';
        const hdr = r === 1 ? ' rs-hdr-row' : '';
        html += `<td class="rs-cell${sel}${hdr}${isNum ? ' rs-num' : ''}${isErr ? ' rs-err' : ''}" data-cell="${key}" title="${esc(raw)}">${esc(disp)}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table>';
    $('#rsGridWrap').innerHTML = html;

    // Cell selection is handled by delegation on #rsGridWrap (bound once at
    // mount): this function rebuilds the whole table on every recalculation,
    // so per-cell listeners would be re-attached thousands of times.
  }

  function renderTabs() {
    $('#rsTabsList').innerHTML = sheets
      .map((s, idx) => `<button type="button" class="t-btn t-btn-sm ${idx === activeSheetIdx ? 't-btn-primary' : ''}" data-sh-idx="${idx}">${esc(s.name)}</button>`)
      .join('');
    $('#rsTabsList').querySelectorAll<HTMLButtonElement>('[data-sh-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        activeSheetIdx = Number(b.dataset.shIdx);
        selectedCell = 'A1';
        recalcAndRender();
      });
    });
  }

  function syncFormulaBar() {
    const sh = sheets[activeSheetIdx];
    $('#rsCellBadge').textContent = selectedCell;
    $<HTMLInputElement>('#rsFormulaInput').value = sh.cells[selectedCell] || '';
  }

  function updateQuickStats() {
    const nums = Object.values(computedNumeric);
    if (!nums.length) { $('#rsStatsBar').textContent = ''; return; }
    const sum = nums.reduce((a, b) => a + b, 0);
    $('#rsStatsBar').textContent = `Nombres : ${nums.length}  •  Somme : ${sum.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}  •  Moyenne : ${(sum / nums.length).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`;
  }

  async function commitFormulaInput() {
    const sh = sheets[activeSheetIdx];
    const val = $<HTMLInputElement>('#rsFormulaInput').value;
    if (val === '') delete sh.cells[selectedCell];
    else sh.cells[selectedCell] = val;
    await recalcAndRender();
  }

  $<HTMLInputElement>('#rsFormulaInput').addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await commitFormulaInput();
      const m = selectedCell.match(/^([A-Z]+)(\d+)$/);
      if (m) {
        selectedCell = `${m[1]}${parseInt(m[2], 10) + 1}`;
        renderGrid();
        syncFormulaBar();
      }
    }
  });
  $<HTMLInputElement>('#rsFormulaInput').addEventListener('blur', commitFormulaInput);

  root.querySelectorAll<HTMLButtonElement>('[data-fn]').forEach((b) => {
    b.addEventListener('click', () => {
      const inp = $<HTMLInputElement>('#rsFormulaInput');
      inp.value = b.dataset.fn || '';
      inp.focus();
    });
  });

  $('#rsAddSheetBtn').addEventListener('click', () => {
    sheets.push({ name: `Feuille ${sheets.length + 1}`, cells: {} });
    activeSheetIdx = sheets.length - 1;
    selectedCell = 'A1';
    recalcAndRender();
  });

  $<HTMLSelectElement>('#rsTplSel').addEventListener('change', async (e) => {
    const sel = e.target as HTMLSelectElement;
    const tpl = SHEET_TEMPLATES[sel.value];
    if (!tpl) return;
    bookTitle = tpl.title;
    sheets = [{ name: tpl.sheetName, cells: { ...tpl.cells } }];
    activeSheetIdx = 0;
    selectedCell = 'A1';
    $<HTMLInputElement>('#rsTitle').value = bookTitle;
    sel.value = '';
    await recalcAndRender();
    showToast(`Modèle « ${tpl.sheetName} » chargé !`);
  });

  $('#rsOpenBtn').addEventListener('click', async () => {
    const files = await rustApi.pickFile([{ name: 'Classeur Excel (.xlsx)', extensions: ['xlsx'] }]);
    if (files[0]) await openXlsxPath(files[0]);
  });

  $('#rsSaveBtn').addEventListener('click', async () => {
    bookTitle = $<HTMLInputElement>('#rsTitle').value.trim() || 'classeur';
    const outPath = await rustApi.saveFilePath(`${bookTitle}.xlsx`, [{ name: 'Classeur Excel (.xlsx)', extensions: ['xlsx'] }]);
    if (!outPath) return;
    try {
      await rustApi.writeXlsxRust(outPath, sheets);
      showToast('Classeur Excel enregistré avec succès !');
    } catch (err) {
      showToast('Impossible d’enregistrer le fichier : ' + String(err));
    }
  });

  $('#rsExportCsv').addEventListener('click', async () => {
    const sh = sheets[activeSheetIdx];
    const outPath = await rustApi.saveFilePath(`${sh.name}.csv`, [{ name: 'Fichier CSV', extensions: ['csv'] }]);
    if (!outPath) return;
    const rows: string[] = [];
    for (let r = 1; r <= ROWS; r++) {
      const cols: string[] = [];
      for (let c = 0; c < COLS; c++) {
        const k = `${idxToCol(c)}${r}`;
        cols.push(`"${String(computedValues[k] || '').replace(/"/g, '""')}"`);
      }
      if (cols.some((x) => x !== '""')) rows.push(cols.join(';'));
    }
    const b64 = btoa(unescape(encodeURIComponent(rows.join('\r\n'))));
    await rustApi.writeBase64File(outPath, b64);
    showToast('Tableau exporté en CSV !');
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
    try {
      const res = await rustApi.readXlsxRust(filePath);
      bookTitle = res.title;
      sheets = res.sheets;
      activeSheetIdx = 0;
      selectedCell = 'A1';
      $<HTMLInputElement>('#rsTitle').value = bookTitle;
      await recalcAndRender();
      showToast(`Classeur « ${res.title} » ouvert !`);
    } catch (err) {
      showToast('Impossible d’ouvrir ce fichier Excel : ' + String(err));
    }
  }

  async function openCsvText(title: string, csvText: string) {
    const cells: Record<string, string> = {};
    const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const sep = lines[0]?.includes(';') ? ';' : ',';
    lines.slice(0, 250).forEach((line, rIdx) => {
      line.split(sep).slice(0, COLS).forEach((val, cIdx) => {
        const clean = val.trim().replace(/^"|"$/g, '');
        if (clean) cells[`${idxToCol(cIdx)}${rIdx + 1}`] = clean;
      });
    });
    bookTitle = title.replace(/\.[^.]+$/, '');
    sheets = [{ name: 'Tableau importé', cells }];
    activeSheetIdx = 0;
    $<HTMLInputElement>('#rsTitle').value = bookTitle;
    await recalcAndRender();
  }

  recalcAndRender();
  return { openXlsxPath, openCsvText };
}
