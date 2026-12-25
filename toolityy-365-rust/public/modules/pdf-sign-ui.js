// Certificate signature, verification and password of the PDF studio (Security tab).
// The work is done by the Rust side (pdf_sign.rs), on this computer.
(() => {
  'use strict';

  const toBase64 = (bytes) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).slice(String(fr.result).indexOf(',') + 1));
    fr.onerror = () => reject(new Error('Fichier illisible.'));
    fr.readAsDataURL(new Blob([bytes]));
  });
  const fromBase64 = (s) => {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  const bytesOf = async (file) => new Uint8Array(await file.arrayBuffer());
  const date = (iso, time = true) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('fr-FR', time ? { dateStyle: 'long', timeStyle: 'short' } : { dateStyle: 'long' });
  };

  /** Plain sentences for one signature, first one is the verdict. */
  function describe(r) {
    const out = [];
    if (r.status === 'valide') {
      out.push(r.after === 'modifie' ? '⚠ Signature intacte, mais le document a été modifié après'
        : '✓ Signature intacte : le contenu signé n’a pas été modifié');
      if (r.after === 'signatures') out.push('Une autre signature a été ajoutée ensuite, sans autre changement.');
      if (r.after === 'modifie') out.push('Ce que vous voyez peut être différent de ce qui a été signé.');
    } else if (r.status === 'alteree') out.push('✕ Signature non valable', r.detail);
    else out.push('? Signature non vérifiée', r.detail);
    if (r.signer) out.push(`Signataire indiqué par le certificat : ${r.signer}`);
    if (r.issuer) out.push(r.selfSigned ? 'Certificat créé par le signataire lui-même : son identité n’est garantie par personne.' : `Certificat délivré par : ${r.issuer} (confiance non vérifiée)`);
    if (r.date) out.push(`Date annoncée par l’ordinateur du signataire : ${date(r.date)}`);
    if (r.validTo) out.push(`Certificat valable du ${date(r.validFrom, false)} au ${date(r.validTo, false)}${r.outsideValidity ? ' ⚠ signé hors de cette période' : ''}`);
    if (r.reason) out.push(`Motif : ${r.reason}`);
    return out;
  }

  /**
   * host: { showToast, deliver(blob, name, msg), currentPdf() -> { bytes, signed, changed }, pageNumber(), fileBase(), savedSignature() -> png base64 }
   */
  function mount(box, host) {
    const invoke = (cmd, args) => {
      const t = window.__TAURI_INTERNALS__;
      if (!t) return Promise.reject(new Error('Disponible seulement dans l’application installée.'));
      return t.invoke(cmd, args);
    };
    const field = 'class="input" style="padding:6px 8px;font-size:0.8rem;"';
    const small = 'style="font-size:0.76rem;color:var(--text-muted);margin:0;"';
    box.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-title">Signature par certificat</div>
        <p ${small}>À faire en dernier : toute modification ensuite annule la signature.</p>
        <div class="field"><label for="psCertFile">Certificat (.p12 ou .pfx)</label><input type="file" id="psCertFile" accept=".p12,.pfx" ${field} /></div>
        <div class="field"><label for="psCertPwd">Mot de passe du certificat</label><input type="password" id="psCertPwd" autocomplete="off" ${field} /></div>
        <input id="psCertReason" placeholder="Motif (facultatif)" maxlength="120" ${field} />
        <select id="psCertPlace" class="select" title="Emplacement de la signature" style="padding:6px 8px;font-size:0.8rem;">
          <option value="bas-droite">Visible : bas droite de la page affichée</option>
          <option value="bas-gauche">Visible : bas gauche</option>
          <option value="bas-centre">Visible : bas centre</option>
          <option value="haut-droite">Visible : haut droite</option>
          <option value="haut-gauche">Visible : haut gauche</option>
          <option value="">Invisible</option>
        </select>
        <select id="psCertImage" class="select" title="Image dans la signature" style="padding:6px 8px;font-size:0.8rem;">
          <option value="">Sans image</option>
          <option value="saved">Avec ma signature manuscrite</option>
          <option value="file">Avec une image…</option>
        </select>
        <input type="file" id="psCertImageFile" accept="image/png,image/jpeg" ${field.replace('style="', 'style="display:none;')} />
        <button type="button" class="btn btn-sm btn-primary" id="psCertSign">Signer et enregistrer</button>
      </div>
      <div class="inspector-section">
        <div class="inspector-title">Vérifier les signatures</div>
        <button type="button" class="btn btn-sm" id="psCertVerify">Vérifier le document ouvert</button>
        <label class="btn btn-sm" style="cursor:pointer;text-align:center;">Vérifier un autre PDF…<input type="file" id="psCertVerifyFile" accept="application/pdf" style="display:none;" /></label>
        <div id="psCertReport" style="font-size:0.76rem;display:none;background:var(--bg-soft);padding:8px;border-radius:8px;"></div>
      </div>
      <div class="inspector-section">
        <div class="inspector-title">Créer un certificat personnel</div>
        <p ${small}>Gratuit et valable 5 ans, il montre que le document n’a pas changé. Mais personne ne garantit votre identité : Adobe et les autres lecteurs l’afficheront comme non approuvé. Pour une signature reconnue, achetez un certificat auprès d’une autorité.</p>
        <input id="psCertName" placeholder="Votre nom" maxlength="64" ${field} />
        <input id="psCertMail" placeholder="E-mail (facultatif)" maxlength="120" ${field} />
        <input type="password" id="psCertNewPwd" placeholder="Mot de passe (8 caractères ou plus)" autocomplete="new-password" ${field} />
        <input type="password" id="psCertNewPwd2" placeholder="Répétez le mot de passe" autocomplete="new-password" ${field} />
        <button type="button" class="btn btn-sm" id="psCertCreate">Créer mon certificat</button>
      </div>
      <div class="inspector-section">
        <div class="inspector-title">Mot de passe du PDF</div>
        <p ${small}>Il sera demandé à chaque ouverture (chiffrement AES 256 bits). Sans lui, le fichier est perdu : personne ne peut le retrouver.</p>
        <input type="password" id="psLockPwd" placeholder="Mot de passe (6 caractères ou plus)" autocomplete="new-password" ${field} />
        <input type="password" id="psLockPwd2" placeholder="Répétez le mot de passe" autocomplete="new-password" ${field} />
        <button type="button" class="btn btn-sm" id="psLockBtn">Enregistrer une copie protégée</button>
      </div>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const pdfBlob = (b64) => new Blob([fromBase64(b64)], { type: 'application/pdf' });

    // One job at a time; password boxes are emptied whatever happens.
    const job = (btnId, busy, pwds, fn) => {
      const btn = $(btnId);
      btn.addEventListener('click', async () => {
        const label = btn.textContent;
        btn.disabled = true;
        btn.textContent = busy;
        try {
          await fn();
        } catch (err) {
          host.showToast(typeof err === 'string' ? err : (err && err.message) || 'L’opération a échoué.');
        } finally {
          pwds.forEach((id) => { $(id).value = ''; });
          btn.disabled = false;
          btn.textContent = label;
        }
      });
    };

    $('psCertImage').addEventListener('change', () => { $('psCertImageFile').style.display = $('psCertImage').value === 'file' ? '' : 'none'; });

    job('psCertSign', 'Signature…', ['psCertPwd'], async () => {
      const file = $('psCertFile').files[0];
      if (!file) return host.showToast('Choisissez d’abord votre certificat (.p12 ou .pfx).');
      const position = $('psCertPlace').value;
      let image = null;
      if (position && $('psCertImage').value === 'saved') {
        image = host.savedSignature();
        if (!image) return host.showToast('Créez d’abord votre signature manuscrite avec l’outil « Signature ».');
      } else if (position && $('psCertImage').value === 'file') {
        const img = $('psCertImageFile').files[0];
        if (!img) return host.showToast('Choisissez l’image à placer dans la signature.');
        image = await toBase64(await bytesOf(img));
      }
      const pdf = await host.currentPdf();
      if (!pdf) return;
      if (pdf.signed && pdf.changed && !(await window.confirm('Ce PDF était déjà signé et vous l’avez modifié : les signatures existantes seront retirées. Continuer ?'))) return;
      const res = await invoke('pdf_sign', {
        request: {
          pdf: await toBase64(pdf.bytes), certificate: await toBase64(await bytesOf(file)), password: $('psCertPwd').value,
          reason: $('psCertReason').value, visible: position ? { page: host.pageNumber(), position, image } : null
        }
      });
      await host.deliver(pdfBlob(res.pdf), `${host.fileBase()}-signe.pdf`,
        `PDF signé par ${res.signer}. Ne le modifiez plus.${res.selfSigned ? ' Ce certificat personnel sera affiché comme non approuvé par les lecteurs.' : ''}`);
    });

    const report = async (bytes, name) => {
      const out = $('psCertReport');
      const list = await invoke('pdf_sign_verify', { pdf: await toBase64(bytes) });
      out.style.display = '';
      out.textContent = '';
      const add = (text, bold) => { const d = document.createElement(bold ? 'strong' : 'div'); d.style.display = 'block'; d.textContent = text; out.appendChild(d); };
      add(name, true);
      if (!list.length) return add('Aucune signature par certificat dans ce PDF.');
      for (const r of list) {
        out.appendChild(document.createElement('hr'));
        describe(r).forEach((t, i) => add(t, i === 0));
      }
      out.appendChild(document.createElement('hr'));
      add('Toolityy vérifie que le document n’a pas changé. Il ne vérifie pas si l’autorité du certificat est digne de confiance, ni si le certificat a été annulé.');
    };
    job('psCertVerify', 'Vérification…', [], async () => {
      const pdf = await host.currentPdf(true);
      if (pdf) await report(pdf.bytes, pdf.changed ? 'Fichier d’origine, sans vos modifications en cours' : 'Document ouvert');
    });
    $('psCertVerifyFile').addEventListener('change', async () => {
      const f = $('psCertVerifyFile').files[0];
      $('psCertVerifyFile').value = '';
      if (!f) return;
      try { await report(await bytesOf(f), f.name); } catch (err) { host.showToast(typeof err === 'string' ? err : 'Vérification impossible.'); }
    });

    job('psCertCreate', 'Création…', ['psCertNewPwd', 'psCertNewPwd2'], async () => {
      if ($('psCertNewPwd').value !== $('psCertNewPwd2').value) return host.showToast('Les deux mots de passe sont différents.');
      const name = $('psCertName').value.trim();
      const p12 = await invoke('pdf_sign_create_certificate', { name, email: $('psCertMail').value.trim(), password: $('psCertNewPwd').value });
      await host.deliver(new Blob([fromBase64(p12)], { type: 'application/x-pkcs12' }), `certificat-${name.replace(/[\\/:*?"<>|]+/g, '-')}.p12`,
        'Certificat créé. Gardez ce fichier et son mot de passe pour vous : ils permettent de signer en votre nom.');
    });

    job('psLockBtn', 'Protection…', ['psLockPwd', 'psLockPwd2'], async () => {
      if ($('psLockPwd').value !== $('psLockPwd2').value) return host.showToast('Les deux mots de passe sont différents.');
      const pdf = await host.currentPdf();
      if (!pdf) return;
      const out = await invoke('pdf_protect', { pdf: await toBase64(pdf.bytes), password: $('psLockPwd').value });
      await host.deliver(pdfBlob(out), `${host.fileBase()}-protege.pdf`, 'Copie protégée par mot de passe enregistrée.');
    });
  }

  window.ToolityyPdfSign = { mount, describe };
})();
