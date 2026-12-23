/* Toolityy — Studio Photo d'Identité Officielle & Planche 10×15 (300 DPI, 100 % Local, Mobile & Desktop) */
(() => {
  'use strict';

  const STANDARDS = [
    { id: 'fr_eu', label: '🇫🇷🇪🇺🇨🇭 France / UE / Suisse (35×45 mm)', wMm: 35, hMm: 45, headTop: 0.10, eyeY: 0.43, chinY: 0.80 },
    { id: 'ca',    label: '🇨🇦 Canada Passeport (50×70 mm)',         wMm: 50, hMm: 70, headTop: 0.13, eyeY: 0.44, chinY: 0.72 },
    { id: 'us',    label: '🇺🇸 USA Passeport / Visa (51×51 mm)',    wMm: 51, hMm: 51, headTop: 0.12, eyeY: 0.44, chinY: 0.76 },
    { id: 'tr',    label: '🇹🇷 Turquie Biométrique (50×60 mm)',     wMm: 50, hMm: 60, headTop: 0.11, eyeY: 0.43, chinY: 0.77 },
    { id: 'cn',    label: '🇨🇳 Chine Passeport / Visa (33×48 mm)',  wMm: 33, hMm: 48, headTop: 0.10, eyeY: 0.44, chinY: 0.76 },
    { id: 'jp_cv', label: '🇯🇵 Japon CV Rirekisho (30×40 mm)',      wMm: 30, hMm: 40, headTop: 0.11, eyeY: 0.44, chinY: 0.78 },
    { id: 'uk',    label: '🇬🇧 Royaume-Uni (35×45 mm)',             wMm: 35, hMm: 45, headTop: 0.11, eyeY: 0.44, chinY: 0.79 },
    { id: 'in',    label: '🇮🇳 Inde Passeport / Visa (51×51 mm)',   wMm: 51, hMm: 51, headTop: 0.12, eyeY: 0.44, chinY: 0.76 }
  ];

  const BG_COLORS = [
    { id: 'none',  label: 'Original (sans retouche fond)', hex: null },
    { id: 'gray',  label: 'Gris clair officiel (ANTS / UE)', hex: '#e7ebf0' },
    { id: 'white', label: 'Blanc pur (USA / Canada / Visa)', hex: '#ffffff' },
    { id: 'blue',  label: 'Bleu clair administratif', hex: '#dce9f7' }
  ];

  const DPI = 300;
  const MM_TO_PX = DPI / 25.4; // 11.811 px/mm @ 300 DPI
  const MM_TO_PT = 72 / 25.4;  // 2.83465 pt/mm

  function hexToRgb(hex) {
    const n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // A canvas writes no resolution: without it, print software picks its own size.
  async function with300Dpi(blob) {
    const u8 = new Uint8Array(await blob.arrayBuffer());
    if (u8[0] === 0x89 && u8[1] === 0x50) {
      const chunk = new Uint8Array(21); // length 9, "pHYs", x and y pixels per metre, unit, CRC
      const dv = new DataView(chunk.buffer);
      dv.setUint32(0, 9);
      chunk.set([0x70, 0x48, 0x59, 0x73], 4);
      dv.setUint32(8, 11811);
      dv.setUint32(12, 11811);
      chunk[16] = 1;
      let crc = 0xFFFFFFFF;
      for (let i = 4; i < 17; i++) {
        crc ^= chunk[i];
        for (let k = 0; k < 8; k++) crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
      }
      dv.setUint32(17, ~crc >>> 0);
      return new Blob([u8.subarray(0, 33), chunk, u8.subarray(33)], { type: blob.type }); // after IHDR
    }
    if (u8[0] === 0xFF && u8[2] === 0xFF && u8[3] === 0xE0 && u8[6] === 0x4A && u8[7] === 0x46) {
      u8.set([1, DPI >> 8, DPI & 255, DPI >> 8, DPI & 255], 13); // JFIF density, dots per inch
    }
    return new Blob([u8], { type: blob.type });
  }

  window.renderIdPhotoStudio = function renderIdPhotoStudio(root, helpers) {
    const { $, showToast, downloadBlob, incrementProcessed, bindDropzone } = helpers;

    root.innerHTML = `
      <div id="idpUploadWrap">
        <div class="dropzone" id="idpDrop" style="padding:44px 20px;">
          <input type="file" id="idpInput" accept="image/*" />
          <div class="dropzone-title" style="font-size:1.15rem;">Importez un selfie ou une photo portrait</div>
          <div class="dropzone-sub">Gabarits biométriques indicatifs (8 pays) + planche 10×15 cm — conformité à vérifier selon l’administration concernée (100 % local)</div>
        </div>
      </div>

      <div id="idpWorkspace" style="display:none;">
        <div class="split-layout">
          <div class="controls-stack">
            <div class="field">
              <label>Gabarit / Pays (à vérifier selon l’administration)</label>
              <select class="select" id="idpStd">
                ${STANDARDS.map((s) => `<option value="${s.id}">${s.label}</option>`).join('')}
              </select>
            </div>

            <div class="field">
              <label>Zoom <span class="val" id="idpZoomVal">100%</span></label>
              <input type="range" id="idpZoom" min="60" max="280" value="100" />
            </div>

            <div class="field">
              <label>Redressement fin <span class="val" id="idpRotVal">0°</span></label>
              <input type="range" id="idpRot" min="-15" max="15" step="0.5" value="0" />
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div class="field">
                <label>Luminosité <span class="val" id="idpBrightVal">0</span></label>
                <input type="range" id="idpBright" min="-35" max="35" value="0" />
              </div>
              <div class="field">
                <label>Contraste <span class="val" id="idpContVal">0</span></label>
                <input type="range" id="idpCont" min="-30" max="35" value="0" />
              </div>
            </div>

            <div class="field">
              <label>Uniformiser le fond (optionnel)</label>
              <select class="select" id="idpBgMode">
                ${BG_COLORS.map((b) => `<option value="${b.id}">${b.label}</option>`).join('')}
              </select>
            </div>

            <div class="field" id="idpBgTolWrap" style="display:none;">
              <label>Sensibilité fond <span class="val" id="idpBgTolVal">38</span></label>
              <input type="range" id="idpBgTol" min="15" max="85" value="38" />
            </div>

            <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;color:var(--text-muted);cursor:pointer;">
              <input type="checkbox" id="idpShowGuides" checked />
              <span>Afficher les repères biométriques (yeux &amp; tête)</span>
            </label>

            <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;color:var(--text-muted);cursor:pointer;">
              <input type="checkbox" id="idpCropMarks" checked />
              <span>Ajouter les traits de coupe sur la planche</span>
            </label>

            <div style="font-size:0.76rem;color:var(--text-muted);line-height:1.45;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-card);">
              ℹ️ <strong>Aide au recadrage :</strong> les dimensions et repères sont fournis à titre indicatif — vérifiez toujours la conformité (fond uni sans ombre, expression neutre, normes récentes) selon l’administration concernée.
            </div>
            <div class="actions-row" style="flex-wrap:wrap; gap:8px; margin-top:6px;">
              <button type="button" class="btn btn-primary" id="idpDlSheetJpg">🖨 Planche 10×15 (JPG 300 DPI)</button>
              <button type="button" class="btn btn-primary" id="idpDlSheetPdf">📄 Planche PDF A4 &amp; 10×15</button>
              <button type="button" class="btn btn-secondary" id="idpDlSinglePng">👤 Photo seule (PNG HD)</button>
              <button type="button" class="btn btn-sm" id="idpResetBtn">↺ Centrer</button>
              <button type="button" class="btn btn-sm" id="idpChangeBtn">📂 Autre photo</button>
            </div>
          </div>

          <div class="preview-stage" style="flex-direction:column; gap:14px; padding:18px;">
            <div style="font-size:0.82rem;color:var(--text-muted);text-align:center;" id="idpDragHint">
              Glissez la photo au doigt ou à la souris pour aligner les yeux sur la ligne verte
            </div>
            <canvas id="idpPreview" width="350" height="450" style="max-width:300px;width:100%;height:auto;border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,0.28);cursor:grab;touch-action:none;background:#fff;"></canvas>
            <div style="width:100%;max-width:360px;">
              <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:6px;text-align:center;" id="idpSheetInfo">
                Aperçu planche 10×15 cm (300 DPI)
              </div>
              <canvas id="idpSheetPreview" width="450" height="300" style="width:100%;height:auto;border-radius:8px;border:1px solid var(--border);background:#fff;"></canvas>
            </div>
          </div>
        </div>
      </div>
    `;

    let srcImg = null;
    let std = STANDARDS[0];
    let zoomPct = 100;
    let rotDeg = 0;
    let bright = 0;
    let cont = 0;
    let bgMode = 'none';
    let bgTol = 38;
    let offsetX = 0; // normalized to canvas width
    let offsetY = 0; // normalized to canvas height

    const prevCanvas = $('#idpPreview', root);
    const prevCtx = prevCanvas.getContext('2d');
    const sheetPrevCanvas = $('#idpSheetPreview', root);
    const sheetPrevCtx = sheetPrevCanvas.getContext('2d');

    function renderSinglePhotoToCanvas(canvasEl, withGuides) {
      const w = canvasEl.width;
      const h = canvasEl.height;
      const ctx = canvasEl.getContext('2d');
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      if (srcImg) {
        const coverScale = Math.max(w / srcImg.naturalWidth, h / srcImg.naturalHeight);
        const scale = coverScale * (zoomPct / 100);
        const dw = srcImg.naturalWidth * scale;
        const dh = srcImg.naturalHeight * scale;

        ctx.translate(w / 2 + offsetX * w, h / 2 + offsetY * h);
        ctx.rotate((rotDeg * Math.PI) / 180);
        ctx.drawImage(srcImg, -dw / 2, -dh / 2, dw, dh);
      }
      ctx.restore();

      // Universal cross-browser pixel pass (iOS Safari, Android, Desktop):
      // brightness/contrast (without relying on ctx.filter) + optional uniform background cleanup
      const needAdjust = srcImg && (bright !== 0 || cont !== 0);
      const bgObj = (srcImg && bgMode !== 'none') ? BG_COLORS.find((b) => b.id === bgMode) : null;
      if (needAdjust || (bgObj && bgObj.hex)) {
        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;

        if (needAdjust) {
          const bOff = bright * 2.1;
          const cFactor = (100 + cont) / 100;
          for (let i = 0; i < d.length; i += 4) {
            let r = (d[i] - 128) * cFactor + 128 + bOff;
            let g = (d[i + 1] - 128) * cFactor + 128 + bOff;
            let b = (d[i + 2] - 128) * cFactor + 128 + bOff;
            d[i] = r < 0 ? 0 : (r > 255 ? 255 : r);
            d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
            d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
          }
        }

        if (bgObj && bgObj.hex) {
          const [tr, tg, tb] = hexToRgb(bgObj.hex);
          // Sample top-left & top-right corners to estimate wall color
          const samples = [
            [4, 4], [w - 5, 4], [4, Math.round(h * 0.25)], [w - 5, Math.round(h * 0.25)]
          ];
          let sr = 0, sg = 0, sb = 0;
          for (const [sx, sy] of samples) {
            const idx = (sy * w + sx) * 4;
            sr += d[idx]; sg += d[idx + 1]; sb += d[idx + 2];
          }
          sr /= samples.length; sg /= samples.length; sb /= samples.length;

          const tolSq = bgTol * bgTol * 3;
          const cx = w * 0.5, cy = h * 0.48;
          const rx = w * 0.30, ry = h * 0.34;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              // Protect central face oval & lower torso interior
              const nx = (x - cx) / rx;
              const ny = (y - cy) / ry;
              if (nx * nx + ny * ny < 0.92) continue;
              if (y > h * 0.72 && Math.abs(x - cx) < w * 0.36) continue;
              const idx = (y * w + x) * 4;
              const dr = d[idx] - sr;
              const dg = d[idx + 1] - sg;
              const db = d[idx + 2] - sb;
              const distSq = dr * dr + dg * dg + db * db;
              if (distSq < tolSq) {
                const blend = Math.max(0, Math.min(1, 1 - distSq / tolSq));
                const f = Math.min(1, blend * 1.45);
                d[idx] = Math.round(d[idx] * (1 - f) + tr * f);
                d[idx + 1] = Math.round(d[idx + 1] * (1 - f) + tg * f);
                d[idx + 2] = Math.round(d[idx + 2] * (1 - f) + tb * f);
              }
            }
          }
        }
        ctx.putImageData(imgData, 0, 0);
      }

      // Draw biometric guides ONLY in live preview
      if (withGuides) {
        ctx.save();
        // Oval silhouette guide
        const topY = std.headTop * h;
        const chinY = std.chinY * h;
        const eyeY = std.eyeY * h;
        const headH = chinY - topY;
        const ovalCy = topY + headH * 0.5;
        const ovalRx = headH * 0.36;
        const ovalRy = headH * 0.5;

        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.ellipse(w / 2, ovalCy, ovalRx, ovalRy, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Eye line
        ctx.beginPath();
        ctx.moveTo(w * 0.14, eyeY);
        ctx.lineTo(w * 0.86, eyeY);
        ctx.stroke();

        // Vertical center axis
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(w / 2, topY * 0.4);
        ctx.lineTo(w / 2, h - topY * 0.4);
        ctx.stroke();

        // Top & chin horizontal ticks
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(w * 0.32, topY); ctx.lineTo(w * 0.68, topY);
        ctx.moveTo(w * 0.32, chinY); ctx.lineTo(w * 0.68, chinY);
        ctx.stroke();
        ctx.restore();
      }
    }

    function computeGridFor10x15() {
      // Standard 150 x 100 mm (landscape 10x15 cm print)
      const sheetW = 150;
      const sheetH = 100;
      const gap = 3; // 3mm cutting gap
      const cols = Math.max(1, Math.floor((sheetW - 6 + gap) / (std.wMm + gap)));
      const rows = Math.max(1, Math.floor((sheetH - 6 + gap) / (std.hMm + gap)));
      return { sheetW, sheetH, cols, rows, gap, total: cols * rows };
    }

    function buildSheetCanvas(dpiScale) {
      const { sheetW, sheetH, cols, rows, gap } = computeGridFor10x15();
      const pxPerMm = dpiScale;
      const cw = Math.round(sheetW * pxPerMm);
      const ch = Math.round(sheetH * pxPerMm);
      const pw = Math.round(std.wMm * pxPerMm);
      const ph = Math.round(std.hMm * pxPerMm);
      const gapPx = Math.round(gap * pxPerMm);

      // Render crisp single photo first
      const single = document.createElement('canvas');
      single.width = pw;
      single.height = ph;
      renderSinglePhotoToCanvas(single, false);

      const sheet = document.createElement('canvas');
      sheet.width = cw;
      sheet.height = ch;
      const ctx = sheet.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);

      const gridW = cols * pw + (cols - 1) * gapPx;
      const gridH = rows * ph + (rows - 1) * gapPx;
      const startX = Math.round((cw - gridW) / 2);
      const startY = Math.round((ch - gridH) / 2);
      const showMarks = $('#idpCropMarks', root).checked;

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = startX + c * (pw + gapPx);
          const y = startY + r * (ph + gapPx);
          ctx.drawImage(single, x, y, pw, ph);
          if (showMarks) {
            ctx.strokeStyle = '#94a3b8';
            ctx.lineWidth = Math.max(1, pxPerMm * 0.14);
            ctx.strokeRect(x, y, pw, ph);
          }
        }
      }
      return { sheet, total: cols * rows, cols, rows };
    }

    function updateAll() {
      const ratio = std.wMm / std.hMm;
      prevCanvas.width = 360;
      prevCanvas.height = Math.round(360 / ratio);
      renderSinglePhotoToCanvas(prevCanvas, $('#idpShowGuides', root).checked);

      const { sheet, total } = buildSheetCanvas(3);
      sheetPrevCanvas.width = sheet.width;
      sheetPrevCanvas.height = sheet.height;
      sheetPrevCtx.drawImage(sheet, 0, 0);
      let info = `10×15 cm (300 DPI) • ${total} × (${std.wMm}×${std.hMm} mm)`;
      if (srcImg) {
        const cover = Math.max((std.wMm * MM_TO_PX) / srcImg.naturalWidth, (std.hMm * MM_TO_PX) / srcImg.naturalHeight);
        const realDpi = Math.round(DPI / (cover * (zoomPct / 100)));
        if (realDpi < 200) info += ` • ⚠ photo trop petite à ce zoom (≈ ${realDpi} DPI réels) : impression floue`;
      }
      $('#idpSheetInfo', root).textContent = info;
    }

    // Touch & mouse dragging directly on preview canvas
    let dragging = false;
    let lastX = 0, lastY = 0;
    prevCanvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      prevCanvas.setPointerCapture(e.pointerId);
      prevCanvas.style.cursor = 'grabbing';
    });
    prevCanvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const rect = prevCanvas.getBoundingClientRect();
      offsetX += (e.clientX - lastX) / Math.max(1, rect.width);
      offsetY += (e.clientY - lastY) / Math.max(1, rect.height);
      lastX = e.clientX;
      lastY = e.clientY;
      updateAll();
    });
    const stopDrag = () => {
      dragging = false;
      prevCanvas.style.cursor = 'grab';
    };
    prevCanvas.addEventListener('pointerup', stopDrag);
    prevCanvas.addEventListener('pointercancel', stopDrag);

    // Controls bindings
    $('#idpStd', root).addEventListener('change', (e) => {
      std = STANDARDS.find((s) => s.id === e.target.value) || STANDARDS[0];
      updateAll();
    });
    $('#idpZoom', root).addEventListener('input', (e) => {
      zoomPct = Number(e.target.value);
      $('#idpZoomVal', root).textContent = `${zoomPct}%`;
      updateAll();
    });
    $('#idpRot', root).addEventListener('input', (e) => {
      rotDeg = Number(e.target.value);
      $('#idpRotVal', root).textContent = `${rotDeg}°`;
      updateAll();
    });
    $('#idpBright', root).addEventListener('input', (e) => {
      bright = Number(e.target.value);
      $('#idpBrightVal', root).textContent = String(bright);
      updateAll();
    });
    $('#idpCont', root).addEventListener('input', (e) => {
      cont = Number(e.target.value);
      $('#idpContVal', root).textContent = String(cont);
      updateAll();
    });
    $('#idpBgMode', root).addEventListener('change', (e) => {
      bgMode = e.target.value;
      $('#idpBgTolWrap', root).style.display = bgMode === 'none' ? 'none' : 'block';
      updateAll();
    });
    $('#idpBgTol', root).addEventListener('input', (e) => {
      bgTol = Number(e.target.value);
      $('#idpBgTolVal', root).textContent = String(bgTol);
      updateAll();
    });
    $('#idpShowGuides', root).addEventListener('change', updateAll);
    $('#idpCropMarks', root).addEventListener('change', updateAll);

    $('#idpResetBtn', root).addEventListener('click', () => {
      zoomPct = 100; rotDeg = 0; bright = 0; cont = 0; offsetX = 0; offsetY = 0;
      $('#idpZoom', root).value = 100; $('#idpZoomVal', root).textContent = '100%';
      $('#idpRot', root).value = 0; $('#idpRotVal', root).textContent = '0°';
      $('#idpBright', root).value = 0; $('#idpBrightVal', root).textContent = '0';
      $('#idpCont', root).value = 0; $('#idpContVal', root).textContent = '0';
      updateAll();
    });

    $('#idpChangeBtn', root).addEventListener('click', () => {
      // The current photo stays in place if the choice is cancelled.
      $('#idpInput', root).click();
    });

    // File upload
    bindDropzone($('#idpDrop', root), $('#idpInput', root), (files) => {
      const f = files[0];
      $('#idpInput', root).value = ''; // so that the same photo can be chosen again
      if (!f || (f.type && !f.type.startsWith('image/'))) return showToast('Sélectionnez une photo portrait.');
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        srcImg = img;
        offsetX = 0; offsetY = 0; zoomPct = 100; rotDeg = 0;
        $('#idpZoom', root).value = 100; $('#idpZoomVal', root).textContent = '100%';
        $('#idpRot', root).value = 0; $('#idpRotVal', root).textContent = '0°';
        $('#idpUploadWrap', root).style.display = 'none';
        $('#idpWorkspace', root).style.display = 'block';
        updateAll();
        showToast('Photo chargée ! Alignez les yeux sur le repère vert.');
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        showToast('Impossible de lire cette image (format non pris en charge, comme HEIC, ou fichier abîmé).');
      };
      img.src = url;
    });

    async function exportCanvas(c, mime, quality, name, doneMsg) {
      try {
        const raw = await new Promise((res) => c.toBlob(res, mime, quality));
        if (!raw) throw new Error('encode failed');
        if (await downloadBlob(await with300Dpi(raw), name) === false) return;
        incrementProcessed(1);
        showToast(doneMsg);
      } catch (err) {
        console.error(err);
        showToast('Erreur lors de la création de l’image.');
      }
    }

    // Export 1: Single HD PNG (300 DPI exact)
    $('#idpDlSinglePng', root).addEventListener('click', () => {
      if (!srcImg) return;
      const c = document.createElement('canvas');
      c.width = Math.round(std.wMm * MM_TO_PX);
      c.height = Math.round(std.hMm * MM_TO_PX);
      renderSinglePhotoToCanvas(c, false);
      exportCanvas(c, 'image/png', undefined, `photo-identite-${std.wMm}x${std.hMm}mm-300dpi.png`, 'Photo d’identité 300 DPI téléchargée !');
    });

    // Export 2: 10x15 cm Print Sheet JPG @ 300 DPI
    $('#idpDlSheetJpg', root).addEventListener('click', () => {
      if (!srcImg) return;
      const { sheet, total } = buildSheetCanvas(MM_TO_PX);
      exportCanvas(sheet, 'image/jpeg', 0.96, `planche-10x15-${total}-photos-300dpi.jpg`, 'Planche 10×15 cm (300 DPI) téléchargée !');
    });

    // Export 3: Exact 1:1 Print PDF (Page 1: 10×15 cm + Page 2: A4 centered at 100% scale!)
    $('#idpDlSheetPdf', root).addEventListener('click', async () => {
      if (!srcImg) return;
      if (!window.PDFLib) return showToast('Module PDF indisponible : relancez l’application ou utilisez la planche JPG.');
      const btn = $('#idpDlSheetPdf', root);
      btn.disabled = true;
      try {
        const { sheet, total } = buildSheetCanvas(MM_TO_PX);
        const jpgBlob = await new Promise((res) => sheet.toBlob(res, 'image/jpeg', 0.96));
        if (!jpgBlob) throw new Error('JPEG encode failed');
        const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
        const doc = await window.PDFLib.PDFDocument.create();
        const emb = await doc.embedJpg(jpgBytes);

        // Page 1: Exact 150x100mm (10x15 photo paper)
        const w10 = 150 * MM_TO_PT;
        const h10 = 100 * MM_TO_PT;
        const p1 = doc.addPage([w10, h10]);
        p1.drawImage(emb, { x: 0, y: 0, width: w10, height: h10 });

        // Page 2: A4 portrait with 10x15 sheet centered at exact 1:1 millimeter scale
        const p2 = doc.addPage([595.28, 841.89]);
        p2.drawImage(emb, {
          x: (595.28 - w10) / 2,
          y: (841.89 - h10) / 2,
          width: w10,
          height: h10
        });

        doc.setTitle(`ID Photo Sheet 10x15 (${std.wMm}x${std.hMm} mm)`);
        doc.setProducer('toolityy.com');
        const bytes = await doc.save();
        if (await downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `planche-identite-${total}-photos.pdf`) === false) return;
        incrementProcessed(1);
        showToast('Planche PDF 1:1 (A4 + 10×15) prête à imprimer !');
      } catch (err) {
        console.error(err);
        showToast('Erreur lors de la création du PDF.');
      } finally {
        btn.disabled = false;
      }
    });
  };
})();
