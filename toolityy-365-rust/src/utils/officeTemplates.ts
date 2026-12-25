import { rustApi } from '../api/tauriBridge';
import {
  INTERNATIONAL_COUNTRIES,
  INTERNATIONAL_TEMPLATES,
  type InternationalTemplate
} from './internationalTemplates';

export interface ClassicDocField {
  id: string;
  label: string;
  placeholder: string;
  type?: string;
}

export interface ClassicDocTemplate {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  shortDesc: string;
  badge: string;
  fields?: ClassicDocField[];
  html: string;
}

export interface SoutienModelField {
  id: string;
  label: string;
  type: string;
  placeholder?: string;
}

export interface SoutienModel {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  jurisdiction: 'FR' | 'QC';
  shortDesc: string;
  legalRef: string;
  deliveryMode: string;
  replyDeadline: string;
  tips: string[];
  fields: SoutienModelField[];
  defaults: Record<string, string>;
  letter: {
    sender: string;
    recipient: string;
    date: string;
    subject: string;
    body: string;
    signatory: string;
  };
  previewUrl?: string;
}

export interface SoutienCatalog {
  version: string;
  source: string;
  sourceUrl: string;
  generatedAt: string;
  total: number;
  categories: { id: string; label: string }[];
  models: SoutienModel[];
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m] || m));
}

function todayFr(): string {
  return new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

export const CLASSIC_DOC_TEMPLATES: ClassicDocTemplate[] = [
  {
    id: 'cv-moderne',
    title: 'CV Moderne 2 colonnes — Complet & Professionnel',
    category: 'cv',
    categoryLabel: 'CV & Candidature',
    badge: 'CV Pro',
    shortDesc: 'CV structuré avec en-tête, résumé de profil, expériences chiffrées, compétences et formation.',
    fields: [
      { id: 'fullName', label: 'Nom & Prénom', placeholder: 'Camille MARTIN' },
      { id: 'jobTitle', label: 'Poste visé', placeholder: 'Chargée de Projet Digital & Marketing' },
      { id: 'email', label: 'E-mail', placeholder: 'camille.martin@email.com', type: 'email' },
      { id: 'phone', label: 'Téléphone', placeholder: '06 12 34 56 78', type: 'tel' },
      { id: 'city', label: 'Ville / Mobilité', placeholder: 'Lyon — Mobile France entière' }
    ],
    html: `<table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
      <thead><tr style="background:#1e3a8a;color:#ffffff;"><th style="padding:18px;text-align:left;width:68%;">
        <span style="font-size:22px;">{{fullName}}</span><br><span style="font-size:14px;font-weight:400;color:#bfdbfe;">{{jobTitle}}</span>
      </th><th style="padding:18px;text-align:right;font-size:11px;font-weight:400;">
        {{email}}<br>{{phone}}<br>{{city}}
      </th></tr></thead>
    </table>
    <h2>Profil Professionnel</h2>
    <p>Professionnel(le) rigoureux(se) et impliqué(e) avec <strong>5 ans d’expérience</strong> en gestion de projet, relation client et coordination d’équipes pluridisciplinaires. Capacité démontrée à livrer des résultats mesurables dans les délais impartis.</p>
    <table style="width:100%;border-collapse:collapse;margin:10px 0;">
      <tbody><tr>
        <td style="width:34%;vertical-align:top;padding:10px;background:#f8fafc;border:1px solid #e2e8f0;">
          <h3>Compétences Clés</h3>
          <ul><li>Gestion de projet Agile / Scrum</li><li>Analyse de données &amp; Excel avancé</li><li>Communication &amp; rédaction</li><li>Suite Bureautique / Outils Web</li></ul>
          <h3>Langues</h3>
          <ul><li>Français : Langue maternelle</li><li>Anglais : Courant (C1)</li><li>Espagnol : Intermédiaire (B1)</li></ul>
          <h3>Centres d’intérêt</h3>
          <p>Photographie, sport collectif, bénévolat associatif.</p>
        </td>
        <td style="width:66%;vertical-align:top;padding:12px;border:1px solid #e2e8f0;">
          <h3>Expériences Professionnelles</h3>
          <p><strong>{{jobTitle}} — Société Horizon</strong><br><em>Janvier 2023 – Présent • Paris / Hybride</em></p>
          <ul><li>Pilotage complet de 12 projets clients (+28 % de satisfaction).</li><li>Coordination de 5 intervenants et suivi budgétaire mensuel.</li><li>Mise en place de tableaux de bord et automatisation des rapports.</li></ul>
          <p><strong>Assistant(e) Chef de Projet — Agence Élan</strong><br><em>Septembre 2020 – Décembre 2022 • Lyon</em></p>
          <ul><li>Préparation des supports commerciaux et comptes-rendus clients.</li><li>Organisation d’événements professionnels jusqu’à 200 participants.</li></ul>
          <h3>Formation &amp; Diplômes</h3>
          <p><strong>Master / Licence Management &amp; Numérique</strong> — Université Lumière (2018 – 2020)</p>
          <p><strong>Certification Gestion de Projet</strong> — 2022</p>
        </td>
      </tr></tbody>
    </table>`
  },
  {
    id: 'cv-classique-ats',
    title: 'CV Classique Sobre (Compatible ATS Recruteurs)',
    category: 'cv',
    categoryLabel: 'CV & Candidature',
    badge: 'CV ATS',
    shortDesc: 'Mise en page linéaire 1 colonne optimisée pour passer 100 % des filtres RH et grands comptes.',
    fields: [
      { id: 'fullName', label: 'Nom & Prénom', placeholder: 'Thomas DUPONT' },
      { id: 'jobTitle', label: 'Titre du CV', placeholder: 'Technicien Supérieur / Gestionnaire Administratif' },
      { id: 'email', label: 'E-mail', placeholder: 'thomas.dupont@email.com', type: 'email' },
      { id: 'phone', label: 'Téléphone', placeholder: '06 45 78 90 12', type: 'tel' },
      { id: 'city', label: 'Ville', placeholder: 'Bordeaux (33000)' }
    ],
    html: `<h1 style="text-align:center;margin-bottom:4px;">{{fullName}}</h1>
    <p style="text-align:center;"><strong>{{jobTitle}}</strong><br>{{city}} • {{phone}} • {{email}}</p>
    <hr>
    <h2>SYNTHÈSE</h2>
    <p>Collaborateur polyvalent, méthodique et orienté résultats, spécialisé dans l’organisation opérationnelle, le suivi administratif et la qualité de service.</p>
    <h2>EXPÉRIENCES PROFESSIONNELLES</h2>
    <p><strong>Poste occupé — Entreprise Actuelle</strong> (2022 – 2026)</p>
    <ul><li>Gestion autonome d’un portefeuille de dossiers et respect des échéances réglementaires.</li><li>Amélioration des procédures internes réduisant les délais de traitement de 30 %.</li><li>Accueil, conseil et suivi personnalisé des clients ou usagers.</li></ul>
    <p><strong>Poste précédent — Société Partenaire</strong> (2019 – 2022)</p>
    <ul><li>Saisie, contrôle qualité et archivage numérique des pièces administratives.</li><li>Support quotidien à la direction et rédaction de notes de synthèse.</li></ul>
    <h2>FORMATION</h2>
    <ul><li><strong>2019 :</strong> Diplôme / BTS / Licence — Établissement, Ville</li><li><strong>2017 :</strong> Baccalauréat (Mention Bien) — Lycée, Ville</li></ul>
    <h2>COMPÉTENCES &amp; LANGUES</h2>
    <p><strong>Outils :</strong> Word, Excel (TCD, formules), PowerPoint, PDF Pro, Messagerie professionnelle.<br><strong>Langues :</strong> Français (natif), Anglais (professionnel B2).</p>`
  },
  {
    id: 'cv-etudiant',
    title: 'CV Étudiant / Stage / Alternance / Premier Emploi',
    category: 'cv',
    categoryLabel: 'CV & Candidature',
    badge: 'Étudiant / Stage',
    shortDesc: 'Modèle conçu pour valoriser vos études, projets académiques, jobs d’été et motivation sans expérience longue.',
    fields: [
      { id: 'fullName', label: 'Nom & Prénom', placeholder: 'Léa BERNARD' },
      { id: 'jobTitle', label: 'Recherche (Stage / Alternance / Emploi)', placeholder: 'Candidature Stage 6 mois / Alternance — Commerce & Gestion' },
      { id: 'email', label: 'E-mail', placeholder: 'lea.bernard@email.com', type: 'email' },
      { id: 'phone', label: 'Téléphone', placeholder: '07 81 23 45 67', type: 'tel' },
      { id: 'school', label: 'École / Université', placeholder: 'Université / IUT — L3 Économie & Gestion' }
    ],
    html: `<h1>{{fullName}}</h1>
    <p><strong>{{jobTitle}}</strong><br>{{school}} • {{phone}} • {{email}}</p>
    <hr>
    <h2>Objectif</h2>
    <p>Étudiant(e) dynamique et curieux(se), à la recherche d’un <strong>stage / contrat d’alternance</strong> à partir de septembre pour mettre en pratique mes connaissances académiques et contribuer activement aux projets de votre équipe.</p>
    <h2>Formation</h2>
    <ul><li><strong>2024 – 2026 :</strong> {{school}} (Projets tutorés, gestion de cas réels, travail en équipe)</li><li><strong>2023 :</strong> Baccalauréat Général / Technologique — Mention Très Bien</li></ul>
    <h2>Projets &amp; Premières Expériences</h2>
    <p><strong>Projet universitaire : Création d’un plan d’action commercial</strong> (2025)</p>
    <ul><li>Étude de marché auprès de 120 répondants et soutenance devant jury (Note : 17/20).</li></ul>
    <p><strong>Équipier(ère) polyvalent(e) / Job d’été — Commerce Local</strong> (Été 2024)</p>
    <ul><li>Accueil et encaissement des clients, gestion des stocks et travail sous cadence soutenue.</li></ul>
    <h2>Atouts &amp; Outils</h2>
    <ul><li><strong>Qualités :</strong> Ponctualité, esprit d’équipe, autonomie, apprentissage rapide.</li><li><strong>Informatique :</strong> Bureautique complète (Word, Excel, Slides), montage photo/vidéo, réseaux sociaux.</li><li><strong>Engagement :</strong> Bénévole à l’association étudiante du campus.</li></ul>`
  },
  {
    id: 'cv-creatif-rose',
    title: 'CV Créatif Pastel & Élégant (Communication / Design / Média)',
    category: 'cv',
    categoryLabel: 'CV & Candidature',
    badge: 'Créatif & Pastel',
    shortDesc: 'CV lumineux et soigné avec touche pastel rose/prune pour profils créatifs, artistiques, mode ou communication.',
    fields: [
      { id: 'fullName', label: 'Nom & Prénom', placeholder: 'Chloé LAURENT' },
      { id: 'jobTitle', label: 'Spécialité', placeholder: 'Créatrice de Contenu • Community Manager & Design' },
      { id: 'email', label: 'E-mail', placeholder: 'chloe.laurent@email.com', type: 'email' },
      { id: 'phone', label: 'Téléphone', placeholder: '06 98 76 54 32', type: 'tel' }
    ],
    html: `<table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
      <thead><tr style="background:#be185d;color:#ffffff;"><th style="padding:18px;text-align:left;">
        <span style="font-size:22px;">{{fullName}}</span><br><span style="font-size:13px;font-weight:400;color:#fce7f3;">{{jobTitle}}</span>
      </th><th style="padding:18px;text-align:right;font-size:11px;font-weight:400;">{{email}}<br>{{phone}}<br>Portfolio disponible sur demande</th></tr></thead>
    </table>
    <h2>À propos de moi</h2>
    <p>Passionnée par l’image, la narration de marque et le montage vidéo court, je conçois des campagnes visuelles cohérentes qui engagent les communautés sur Instagram, TikTok et YouTube.</p>
    <h2>Réalisations &amp; Expériences</h2>
    <ul>
      <li><strong>Création de contenus &amp; Retouche Studio (2023 – 2026) :</strong> Production de visuels, miniatures, Reels montés et identités graphiques pour 15+ marques et artistes.</li>
      <li><strong>Chargée de communication Junior — Maison Atelier (2021 – 2023) :</strong> Calendrier éditorial, shooting photo produit et croissance de l’audience (+45 %).</li>
    </ul>
    <h2>Boîte à Outils &amp; Formation</h2>
    <ul>
      <li><strong>Création :</strong> Retouche photo (calques, détourage, colorimétrie), montage vidéo multipiste, diaporamas &amp; chartes graphiques.</li>
      <li><strong>Diplôme :</strong> Licence / Bachelor Communication Visuelle &amp; Arts Numériques.</li>
    </ul>`
  },
  {
    id: 'lettre-motivation',
    title: 'Lettre de Motivation Classique & Convaincante',
    category: 'cv',
    categoryLabel: 'CV & Candidature',
    badge: 'Candidature',
    shortDesc: 'Structure éprouvée en 3 paragraphes (Vous, Moi, Nous) adaptée à tout poste, stage ou alternance.',
    fields: [
      { id: 'senderName', label: 'Votre nom complet', placeholder: 'Camille MARTIN' },
      { id: 'senderContact', label: 'Adresse, tél. et e-mail', placeholder: '12 Rue de la Paix, 75002 Paris • 06 12 34 56 78 • camille@email.com' },
      { id: 'companyName', label: 'Entreprise destinataire', placeholder: 'Société Exemple / Service Recrutement' },
      { id: 'jobTitle', label: 'Intitulé du poste / référence', placeholder: 'Chargé(e) de clientèle (Réf. 2026-04)' }
    ],
    html: `<p><strong>{{senderName}}</strong><br>{{senderContact}}</p>
    <p style="text-align:right;">À l’attention du Service Recrutement<br><strong>{{companyName}}</strong><br>Le ${todayFr()}</p>
    <h2>Objet : Candidature au poste de {{jobTitle}}</h2>
    <p>Madame, Monsieur,</p>
    <p>Actuellement à la recherche d’un nouveau défi professionnel, c’est avec un vif intérêt que je vous soumets ma candidature au poste de <strong>{{jobTitle}}</strong> au sein de <strong>{{companyName}}</strong>, dont je partage pleinement les valeurs d’exigence et d’innovation.</p>
    <p>Au cours de mes expériences précédentes, j’ai développé une solide maîtrise de [compétence clé 1] et de [compétence clé 2], me permettant de mener à bien [exemple concret de réussite ou chiffre marquant]. Organisé(e), réactif(ve) et doté(e) d’un excellent relationnel, je sais m’adapter rapidement aux priorités d’une équipe.</p>
    <p>Rejoindre {{companyName}} représenterait une formidable opportunité de mettre mon savoir-faire et mon enthousiasme au service de vos objectifs dès maintenant.</p>
    <p>Je serais ravi(e) de vous rencontrer lors d’un entretien afin de vous présenter plus en détail mon parcours et ma motivation. Dans cette attente, je vous prie d’agréer, Madame, Monsieur, l’expression de mes salutations distinguées.</p>
    <p style="text-align:right;"><strong>{{senderName}}</strong></p>`
  },
  {
    id: 'facture-pro',
    title: 'Facture Commerciale Professionnelle (HT / TVA / TTC)',
    category: 'business',
    categoryLabel: 'Gestion & Entreprise',
    badge: 'Comptabilité',
    shortDesc: 'Modèle de facture conforme avec numérotation, SIRET, tableau de prestations, calcul TVA et mentions légales.',
    fields: [
      { id: 'sellerName', label: 'Votre entreprise / nom', placeholder: 'Studio Exemple (EI)' },
      { id: 'sellerMeta', label: 'Adresse, SIRET & e-mail', placeholder: '10 Avenue Victor Hugo, 69002 Lyon • SIRET : 123 456 789 00012' },
      { id: 'clientName', label: 'Nom & adresse du client', placeholder: 'Entreprise Client SARL — 5 Rue Neuve, 75001 Paris' },
      { id: 'invoiceNum', label: 'N° de facture', placeholder: 'FAC-2026-001' }
    ],
    html: `<h1>FACTURE N° {{invoiceNum}}</h1>
    <p><strong>Date d’émission :</strong> ${todayFr()} &nbsp;|&nbsp; <strong>Échéance :</strong> Paiement sous 30 jours</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      <tbody><tr>
        <td style="width:50%;padding:10px;border:1px solid #cbd5e1;vertical-align:top;"><strong>Émetteur :</strong><br>{{sellerName}}<br>{{sellerMeta}}</td>
        <td style="width:50%;padding:10px;border:1px solid #cbd5e1;vertical-align:top;"><strong>Client facturé :</strong><br>{{clientName}}</td>
      </tr></tbody>
    </table>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      <thead><tr style="background:#1d4ed8;color:#ffffff;"><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Désignation</th><th style="border:1px solid #cbd5e1;padding:8px;">Qté</th><th style="border:1px solid #cbd5e1;padding:8px;">P.U. HT</th><th style="border:1px solid #cbd5e1;padding:8px;">Total HT</th></tr></thead>
      <tbody>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Prestation de service / Développement / Conseil</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:center;">1</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">850,00 €</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">850,00 €</td></tr>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Accompagnement &amp; suivi technique</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:center;">2 h</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">75,00 €</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">150,00 €</td></tr>
      </tbody>
    </table>
    <p style="text-align:right;"><strong>Total HT :</strong> 1 000,00 €<br><strong>TVA (20 %) :</strong> 200,00 € <em>(ou « TVA non applicable, art. 293 B du CGI » si micro-entreprise)</em><br><strong style="font-size:16px;">Net à payer TTC : 1 200,00 €</strong></p>
    <p><strong>Règlement par virement bancaire (IBAN) :</strong> FR76 XXXX XXXX XXXX XXXX XXXX XXX</p>
    <p><em>Conditions : En cas de retard de paiement, indemnité forfaitaire pour frais de recouvrement de 40 € (Art. L441-10 du Code de commerce).</em></p>`
  },
  {
    id: 'devis-commercial',
    title: 'Devis Commercial Détaillé (avec Bon pour Accord)',
    category: 'business',
    categoryLabel: 'Gestion & Entreprise',
    badge: 'Devis Client',
    shortDesc: 'Proposition tarifaire claire avec validité de 30 jours, acompte et zone de signature « Bon pour accord ».',
    fields: [
      { id: 'sellerName', label: 'Votre entreprise', placeholder: 'Entreprise Exemple' },
      { id: 'clientName', label: 'Client', placeholder: 'Nom / Société du Client' },
      { id: 'quoteNum', label: 'N° de devis', placeholder: 'DEV-2026-014' }
    ],
    html: `<h1>DEVIS N° {{quoteNum}}</h1>
    <p><strong>Date :</strong> ${todayFr()} &nbsp;|&nbsp; <strong>Validité :</strong> 30 jours &nbsp;|&nbsp; <strong>Émetteur :</strong> {{sellerName}} &nbsp;|&nbsp; <strong>Client :</strong> {{clientName}}</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      <thead><tr style="background:#0f766e;color:#ffffff;"><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Prestation proposée</th><th style="border:1px solid #cbd5e1;padding:8px;">Quantité</th><th style="border:1px solid #cbd5e1;padding:8px;">Montant HT</th></tr></thead>
      <tbody>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Conception &amp; réalisation du projet</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:center;">1 forfait</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">1 200,00 €</td></tr>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Livraison, formation et ajustements inclus</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:center;">Inclus</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">0,00 €</td></tr>
      </tbody>
    </table>
    <p style="text-align:right;"><strong>Total HT :</strong> 1 200,00 € • <strong>TVA (20 %) :</strong> 240,00 € • <strong>Total TTC : 1 440,00 €</strong></p>
    <p><strong>Conditions de règlement :</strong> 30 % d’acompte à la commande (432,00 €), solde à la livraison.</p>
    <table style="width:100%;border-collapse:collapse;margin-top:16px;">
      <tbody><tr><td style="border:1px solid #cbd5e1;padding:16px;"><strong>Acceptation du client :</strong><br>Mention manuscrite <em>« Bon pour accord »</em>, date et signature :<br><br><br></td></tr></tbody>
    </table>`
  },
  {
    id: 'quittance-loyer',
    title: 'Quittance de Loyer Officielle (Bailleur → Locataire)',
    category: 'admin',
    categoryLabel: 'Courriers & Administratif',
    badge: 'Logement',
    shortDesc: 'Reçu officiel gratuit justifiant le paiement intégral du loyer et des charges pour une période donnée.',
    fields: [
      { id: 'landlordName', label: 'Nom du propriétaire / bailleur', placeholder: 'Jean DUPONT' },
      { id: 'tenantName', label: 'Nom du locataire', placeholder: 'Sarah MOREAU' },
      { id: 'propertyAddress', label: 'Adresse du logement loué', placeholder: '14 Rue des Lilas, Appt 3B, 75019 Paris' },
      { id: 'period', label: 'Mois / Période concernée', placeholder: 'Mois de Novembre 2026' }
    ],
    html: `<h1 style="text-align:center;">QUITTANCE DE LOYER</h1>
    <p><strong>Bailleur :</strong> {{landlordName}}<br><strong>Locataire :</strong> {{tenantName}}<br><strong>Adresse du bien loué :</strong> {{propertyAddress}}</p>
    <hr>
    <p>Je soussigné(e) <strong>{{landlordName}}</strong>, propriétaire du logement désigné ci-dessus, déclare avoir reçu de <strong>{{tenantName}}</strong> la somme totale de <strong>[Montant total €]</strong> au titre du paiement du loyer et des charges pour la période : <strong>{{period}}</strong>, et lui en donne quittance sous réserve de tous mes droits.</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      <tbody>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Loyer principal hors charges</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">[720,00 €]</td></tr>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Provision pour charges locatives</td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;">[80,00 €]</td></tr>
        <tr style="background:#f1f5f9;"><td style="border:1px solid #cbd5e1;padding:8px;"><strong>TOTAL RÉGLÉ</strong></td><td style="border:1px solid #cbd5e1;padding:8px;text-align:right;"><strong>[800,00 €]</strong></td></tr>
      </tbody>
    </table>
    <p style="text-align:right;">Fait le ${todayFr()}<br>Signature du bailleur : <strong>{{landlordName}}</strong></p>`
  },
  {
    id: 'attestation-honneur',
    title: 'Attestation sur l’Honneur (Modèle Officiel)',
    category: 'admin',
    categoryLabel: 'Courriers & Administratif',
    badge: 'Officiel',
    shortDesc: 'Déclaration sur l’honneur conforme à l’article 441-7 du Code pénal pour toute démarche administrative.',
    fields: [
      { id: 'fullName', label: 'Prénom et Nom', placeholder: 'Marc LEFEBVRE' },
      { id: 'birthInfo', label: 'Date et lieu de naissance', placeholder: '14/05/1992 à Nantes (44)' },
      { id: 'address', label: 'Adresse complète', placeholder: '22 Rue Pasteur, 44000 Nantes' },
      { id: 'statement', label: 'Objet de l’attestation', placeholder: 'attester que les informations fournies dans mon dossier sont exactes et complètes.' }
    ],
    html: `<h1 style="text-align:center;">ATTESTATION SUR L’HONNEUR</h1>
    <p>Je soussigné(e) <strong>{{fullName}}</strong>, né(e) le <strong>{{birthInfo}}</strong>, et demeurant à <strong>{{address}}</strong>,</p>
    <p>déclare sur l’honneur : <strong>{{statement}}</strong></p>
    <p>J’ai pleinement connaissance des sanctions pénales encourues par l’auteur d’une fausse attestation (Article 441-7 du Code pénal punissant d’un an d’emprisonnement et de 15 000 € d’amende l’établissement d’une attestation faisant état de faits matériellement inexacts).</p>
    <p style="text-align:right;">Fait pour valoir ce que de droit,<br>Le ${todayFr()}<br><br>Signature : <strong>{{fullName}}</strong></p>`
  },
  {
    id: 'attestation-hebergement',
    title: 'Attestation d’Hébergement (Justificatif de Domicile)',
    category: 'admin',
    categoryLabel: 'Courriers & Administratif',
    badge: 'Préfecture / CAF',
    shortDesc: 'Document officiel attestant que vous hébergez un proche à titre gratuit (à joindre avec CNI et facture).',
    fields: [
      { id: 'hostName', label: 'Nom de l’hébergeant', placeholder: 'Sophie DUBOIS' },
      { id: 'hostAddress', label: 'Adresse du domicile', placeholder: '9 Allée des Chênes, 31000 Toulouse' },
      { id: 'guestName', label: 'Nom de la personne hébergée', placeholder: 'Yanis DUBOIS' },
      { id: 'sinceDate', label: 'Hébergé(e) depuis le', placeholder: '01/09/2025' }
    ],
    html: `<h1 style="text-align:center;">ATTESTATION D’HÉBERGEMENT</h1>
    <p>Je soussigné(e) <strong>{{hostName}}</strong>, né(e) le [Date de naissance], demeurant à <strong>{{hostAddress}}</strong>,</p>
    <p>certifie sur l’honneur héberger à titre gratuit à mon domicile mentionné ci-dessus : <strong>{{guestName}}</strong>, né(e) le [Date de naissance de la personne hébergée], et ce depuis le <strong>{{sinceDate}}</strong>.</p>
    <p><em>Pièces obligatoires jointes à la présente attestation :</em></p>
    <ul><li>Copie de la pièce d’identité en cours de validité de l’hébergeant</li><li>Justificatif de domicile récent de moins de 3 mois au nom de l’hébergeant</li></ul>
    <p style="text-align:right;">Fait le ${todayFr()}<br><br>Signature de l’hébergeant : <strong>{{hostName}}</strong></p>`
  },
  {
    id: 'demission',
    title: 'Lettre de Démission (CDI / Période d’essai)',
    category: 'travail-classic',
    categoryLabel: 'Vie Professionnelle',
    badge: 'Emploi',
    shortDesc: 'Courrier clair pour notifier votre démission à votre employeur en précisant votre préavis.',
    fields: [
      { id: 'senderName', label: 'Votre nom complet', placeholder: 'Lucie PETIT' },
      { id: 'jobTitle', label: 'Poste actuel', placeholder: 'Conseillère commerciale' },
      { id: 'companyName', label: 'Entreprise', placeholder: 'Société Exemple SAS' }
    ],
    html: `<p><strong>{{senderName}}</strong><br>[Votre adresse]</p>
    <p style="text-align:right;">À l’attention de la Direction / RH<br><strong>{{companyName}}</strong><br>Le ${todayFr()}</p>
    <h2>Objet : Notification de démission</h2>
    <p>Madame, Monsieur,</p>
    <p>Par la présente, je vous informe de ma décision de démissionner du poste de <strong>{{jobTitle}}</strong> que j’occupe au sein de <strong>{{companyName}}</strong> depuis le [Date d’embauche].</p>
    <p>Conformément aux dispositions de mon contrat de travail et de la convention collective applicable, j’effectuerai mon préavis d’une durée de [Durée du préavis], portant ainsi la date effective de mon départ au <strong>[Date de fin de contrat]</strong>.</p>
    <p>Je vous remercie de bien vouloir préparer pour mon dernier jour mon certificat de travail, mon reçu pour solde de tout compte ainsi que mon attestation France Travail.</p>
    <p style="text-align:right;"><strong>{{senderName}}</strong></p>`
  },
  {
    id: 'rupture-conventionnelle',
    title: 'Demande de Rupture Conventionnelle (Art. L1237-11)',
    category: 'travail-classic',
    categoryLabel: 'Vie Professionnelle',
    badge: 'Code du travail',
    shortDesc: 'Courrier diplomate pour demander un entretien en vue d’une rupture amiable de CDI.',
    fields: [
      { id: 'senderName', label: 'Votre nom complet', placeholder: 'Karim BENALI' },
      { id: 'companyName', label: 'Entreprise', placeholder: 'Société Exemple' }
    ],
    html: `<p><strong>{{senderName}}</strong><br>[Votre adresse]</p>
    <p style="text-align:right;"><strong>{{companyName}}</strong><br>Le ${todayFr()}</p>
    <h2>Objet : Demande de rupture conventionnelle (Art. L1237-11 du Code du travail)</h2>
    <p>Madame, Monsieur,</p>
    <p>Salarié(e) en contrat à durée indéterminée depuis le [Date d’embauche], je souhaite aujourd’hui donner une nouvelle orientation à mon parcours professionnel. Dans ce cadre, je vous propose de convenir d’une rupture amiable de mon contrat de travail selon la procédure de rupture conventionnelle prévue par les articles L1237-11 et suivants du Code du travail.</p>
    <p>Je reste entièrement disponible pour un premier entretien afin d’en définir ensemble les modalités et d’assurer une transition sereine de mes dossiers en cours.</p>
    <p style="text-align:right;"><strong>{{senderName}}</strong></p>`
  },
  {
    id: 'preavis-logement',
    title: 'Lettre de Préavis Logement / Résiliation de Bail',
    category: 'admin',
    categoryLabel: 'Courriers & Administratif',
    badge: 'Loi 6 juil. 1989',
    shortDesc: 'Congé officiel donné au propriétaire (préavis réduit 1 mois meublé/zone tendue ou 3 mois classique).',
    fields: [
      { id: 'tenantName', label: 'Nom du locataire', placeholder: 'Emma GIRARD' },
      { id: 'landlordName', label: 'Propriétaire / Agence', placeholder: 'Agence Immo Centre' },
      { id: 'propertyAddress', label: 'Adresse du logement', placeholder: '18 Rue Carnot, 75012 Paris' }
    ],
    html: `<p><strong>{{tenantName}}</strong><br>{{propertyAddress}}</p>
    <p style="text-align:right;"><strong>{{landlordName}}</strong><br>[Adresse propriétaire / agence]<br><em>Lettre recommandée avec AR</em><br>Le ${todayFr()}</p>
    <h2>Objet : Congé de location et résiliation de bail</h2>
    <p>Madame, Monsieur,</p>
    <p>Par la présente, je vous informe de mon intention de quitter le logement situé au <strong>{{propertyAddress}}</strong>, pour lequel j’ai signé un contrat de location le [Date du bail].</p>
    <p>Conformément aux articles 12 et 15 de la loi n° 89-462 du 6 juillet 1989, ce congé prendra effet à l’expiration du délai de préavis légal de <strong>[1 mois — logement meublé / zone tendue | OU 3 mois]</strong> à compter de la réception de ce courrier.</p>
    <p>Je vous propose de convenir dès à présent d’un rendez-vous pour réaliser l’état des lieux de sortie et vous restituer les clés.</p>
    <p style="text-align:right;"><strong>{{tenantName}}</strong></p>`
  },
  {
    id: 'report',
    title: 'Rapport Professionnel / Rapport de Stage structuré',
    category: 'business',
    categoryLabel: 'Gestion & Entreprise',
    badge: 'Rapport',
    shortDesc: 'Rapport prêt avec synthèse exécutive, tableau d’indicateurs clés et plan d’actions.',
    html: `<h1>Rapport de Projet / Activité — Synthèse 2026</h1>
    <p><em>Auteur : Votre Nom • Date : ${todayFr()}</em></p>
    <hr>
    <h2>1. Résumé exécutif</h2>
    <p>Ce document présente les objectifs principaux, l’avancement des réalisations, les résultats mesurés et les recommandations pour la période à venir.</p>
    <h2>2. Tableau des indicateurs clés</h2>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      <thead><tr style="background:#1d4ed8;color:#ffffff;"><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Indicateur</th><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Objectif</th><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Réalisé</th></tr></thead>
      <tbody>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Satisfaction client</td><td style="border:1px solid #cbd5e1;padding:8px;">95 %</td><td style="border:1px solid #cbd5e1;padding:8px;">98 %</td></tr>
        <tr><td style="border:1px solid #cbd5e1;padding:8px;">Respect des délais</td><td style="border:1px solid #cbd5e1;padding:8px;">100 %</td><td style="border:1px solid #cbd5e1;padding:8px;">97 %</td></tr>
      </tbody>
    </table>
    <h2>3. Conclusion &amp; Prochaines étapes</h2>
    <ul><li>Valider les priorités du trimestre suivant</li><li>Allouer les ressources nécessaires</li><li>Planifier la revue mensuelle</li></ul>`
  },
  {
    id: 'meeting',
    title: 'Compte-Rendu de Réunion / Procès-Verbal',
    category: 'business',
    categoryLabel: 'Gestion & Entreprise',
    badge: 'Réunion',
    shortDesc: 'Modèle clair pour noter participants, ordre du jour, décisions prises et liste d’actions.',
    html: `<h1>Compte-Rendu de Réunion</h1>
    <p><strong>Date :</strong> ${todayFr()} &nbsp;|&nbsp; <strong>Participants :</strong> Alice, Karim, Sophie</p>
    <h2>Ordre du jour</h2>
    <ol><li>Point d’avancement hebdomadaire</li><li>Validation du planning et budget</li><li>Répartition des actions à mener</li></ol>
    <h2>Décisions &amp; Actions</h2>
    <ul><li>☐ Finaliser la maquette (Responsable : Alice • Échéance : vendredi)</li><li>☐ Envoyer le devis client (Responsable : Karim • Échéance : lundi)</li><li>☑ Mettre à jour le dossier partagé (Terminé)</li></ul>`
  },
  {
    id: 'contract',
    title: 'Contrat de Prestation de Services & Confidentialité (NDA)',
    category: 'business',
    categoryLabel: 'Gestion & Entreprise',
    badge: 'Juridique Pro',
    shortDesc: 'Contrat commercial complet avec périmètre de mission, prix, confidentialité et doubles signatures.',
    html: `<h1 style="text-align:center;">CONTRAT DE PRESTATION DE SERVICES</h1>
    <p><strong>Entre les soussignés :</strong></p>
    <p><strong>Le Prestataire :</strong> [Nom / Société, SIRET], domicilié à [Adresse].</p>
    <p><strong>Le Client :</strong> [Nom / Société, SIRET], domicilié à [Adresse].</p>
    <h2>Article 1 — Objet de la mission</h2>
    <p>Le Prestataire s’engage à réaliser pour le Client les prestations suivantes : [Description précise des livrables et délais].</p>
    <h2>Article 2 — Prix &amp; Modalités de paiement</h2>
    <p>Le montant forfaitaire convenu est fixé à <strong>[Montant € HT]</strong>, payable à réception de facture sous 30 jours.</p>
    <h2>Article 3 — Confidentialité (NDA)</h2>
    <p>Chacune des parties s’engage à garder strictement confidentielles toutes les informations techniques, commerciales ou financières échangées dans le cadre du présent contrat pendant 3 ans.</p>
    <h2>Article 4 — Signatures</h2>
    <table style="width:100%;border-collapse:collapse;margin-top:16px;">
      <tbody><tr><td style="border:1px solid #cbd5e1;padding:18px;width:50%;"><strong>Pour le Prestataire :</strong><br>Fait à [Ville], le ${todayFr()}<br><br>Signature :</td><td style="border:1px solid #cbd5e1;padding:18px;width:50%;"><strong>Pour le Client :</strong><br><em>« Lu et approuvé »</em><br><br>Signature :</td></tr></tbody>
    </table>`
  }
];

function fillPlaceholders(text: string, values: Record<string, string>, defaults: Record<string, string>, escapeHtmlValues = false): string {
  const fmt = (raw: string) => (escapeHtmlValues ? esc(raw) : raw);
  return String(text ?? '').replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_all, rawKey: string) => {
    const exact = values[rawKey];
    if (exact && exact.trim()) return fmt(exact.trim());
    const ciKey = Object.keys(values).find((k) => k.toLowerCase() === rawKey.toLowerCase());
    if (ciKey && values[ciKey] && values[ciKey].trim()) return fmt(values[ciKey].trim());
    const defExact = defaults[rawKey];
    if (defExact) return fmt(`[${defExact}]`);
    const defCi = Object.keys(defaults).find((k) => k.toLowerCase() === rawKey.toLowerCase());
    if (defCi) return fmt(`[${defaults[defCi]}]`);
    return fmt(`[${rawKey}]`);
  });
}

export function renderClassicTemplateToHtml(tpl: ClassicDocTemplate, fieldValues: Record<string, string> = {}): string {
  const defaults: Record<string, string> = {};
  (tpl.fields || []).forEach((f) => {
    defaults[f.id] = f.placeholder || f.label;
  });
  return fillPlaceholders(tpl.html, fieldValues, defaults, true);
}

export function renderInternationalTemplateToHtml(tpl: InternationalTemplate, fieldValues: Record<string, string> = {}): string {
  const defaults: Record<string, string> = {};
  (tpl.fields || []).forEach((f) => {
    defaults[f.id] = f.placeholder || f.label;
  });
  return fillPlaceholders(tpl.html, fieldValues, defaults, true);
}

export function renderSoutienModelToDocHtml(model: SoutienModel, fieldValues: Record<string, string> = {}): string {
  const defaults = model.defaults || {};
  const l = model.letter || { sender: '', recipient: '', date: '', subject: model.title, body: '', signatory: '' };
  const sender = fillPlaceholders(l.sender, fieldValues, defaults);
  const recipient = fillPlaceholders(l.recipient, fieldValues, defaults);
  const dateStr = fillPlaceholders(l.date || `Fait le ${todayFr()}`, fieldValues, defaults);
  const subject = fillPlaceholders(l.subject || model.title, fieldValues, defaults);
  const body = fillPlaceholders(l.body, fieldValues, defaults);
  const signatory = fillPlaceholders(l.signatory, fieldValues, defaults);

  const linesToBr = (txt: string) =>
    esc(txt)
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .join('<br>');

  const bodyParas = body
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${linesToBr(p)}</p>`)
    .join('');

  return `
    ${sender ? `<p>${linesToBr(sender)}</p>` : ''}
    ${recipient ? `<p style="text-align:right;">${linesToBr(recipient)}</p>` : ''}
    ${dateStr ? `<p style="text-align:right;"><em>${esc(dateStr)}</em></p>` : ''}
    <h2>Objet : ${linesToBr(subject)}</h2>
    ${model.legalRef ? `<p><em>Référence légale : ${esc(model.legalRef)}${model.deliveryMode ? ` • Envoi conseillé : ${esc(model.deliveryMode)}` : ''}</em></p>` : ''}
    <hr>
    ${bodyParas || '<p></p>'}
    ${signatory ? `<p style="text-align:right;"><strong>${linesToBr(signatory)}</strong></p>` : ''}
  `.trim();
}

let cachedCatalog: SoutienCatalog | null = null;

function normalizeCatalog(raw: unknown): SoutienCatalog | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<SoutienCatalog>;
  if (!Array.isArray(obj.models) || obj.models.length === 0) return null;
  return {
    version: String(obj.version || '1.0'),
    source: String(obj.source || 'SoutienCitoyen.fr'),
    sourceUrl: String(obj.sourceUrl || 'https://soutiencitoyen.fr'),
    generatedAt: String(obj.generatedAt || ''),
    total: obj.models.length,
    categories: Array.isArray(obj.categories) ? obj.categories : [],
    models: obj.models
  };
}

export async function loadSoutienCatalog(): Promise<SoutienCatalog | null> {
  if (cachedCatalog) return cachedCatalog;

  try {
    const cachedRaw = await rustApi.getCachedSoutienModels();
    if (cachedRaw) {
      const parsed = normalizeCatalog(JSON.parse(cachedRaw));
      if (parsed) {
        cachedCatalog = parsed;
        return parsed;
      }
    }
  } catch {}

  try {
    const resp = await fetch('./data/soutien-models.json');
    if (resp.ok) {
      const parsed = normalizeCatalog(await resp.json());
      if (parsed) {
        cachedCatalog = parsed;
        return parsed;
      }
    }
  } catch {}

  return null;
}

export async function syncSoutienCatalogOnline(): Promise<{ ok: boolean; catalog: SoutienCatalog | null; error?: string }> {
  try {
    const raw = await rustApi.fetchSoutienModels();
    const parsed = normalizeCatalog(JSON.parse(raw));
    if (parsed) {
      cachedCatalog = parsed;
      return { ok: true, catalog: parsed };
    }
  } catch (rustErr) {
    try {
      const resp = await fetch('https://soutiencitoyen.fr/api/toolityy-models.json');
      if (resp.ok) {
        const parsed = normalizeCatalog(await resp.json());
        if (parsed) {
          cachedCatalog = parsed;
          return { ok: true, catalog: parsed };
        }
      }
    } catch {}
    return { ok: false, catalog: cachedCatalog, error: String(rustErr) };
  }
  return { ok: false, catalog: cachedCatalog, error: 'Catalogue vide.' };
}

export interface TemplatesGalleryCallbacks {
  /** False when the user keeps the document already open. */
  onSelectTemplate: (result: { title: string; html: string }) => Promise<boolean>;
  showToast: (msg: string) => void;
}

export async function openTemplatesGalleryModal(callbacks: TemplatesGalleryCallbacks) {
  document.getElementById('t365TplModalBack')?.remove();

  const back = document.createElement('div');
  back.id = 't365TplModalBack';
  back.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(15,23,42,0.62);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:18px;';

  const box = document.createElement('div');
  box.style.cssText = 'width:min(1080px,96vw);height:min(760px,90vh);background:var(--t-surface,#ffffff);color:var(--t-text,#0f172a);border:1px solid var(--t-border,#cbd5e1);border-radius:18px;box-shadow:0 24px 60px rgba(0,0,0,0.35);display:flex;flex-direction:column;overflow:hidden;';
  back.appendChild(box);
  document.body.appendChild(back);

  let catalog = await loadSoutienCatalog();
  let scope: 'all' | 'classic' | 'intl' | 'fr' | 'qc' = 'all';
  let catFilter = 'all';
  let countryFilter = 'all';
  let query = '';
  let selectedItem:
    | { kind: 'classic'; item: ClassicDocTemplate }
    | { kind: 'intl'; item: InternationalTemplate }
    | { kind: 'soutien'; item: SoutienModel } = {
    kind: 'classic',
    item: CLASSIC_DOC_TEMPLATES[0]
  };
  let fieldValues: Record<string, string> = {};

  const onKey = (e: KeyboardEvent) => {
    if (!back.isConnected) return document.removeEventListener('keydown', onKey, true);
    if (e.key !== 'Escape' || back.style.display === 'none') return;
    e.stopPropagation();
    close();
  };
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('click', (e) => {
    if (e.target === back) close();
  });

  box.innerHTML = `
    <div style="padding:14px 18px;border-bottom:1px solid var(--t-border,#e2e8f0);display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:var(--t-surface-2,#f8fafc);">
      <div style="flex:1;min-width:240px;">
        <h3 style="margin:0;font-size:1.08rem;">📚 Bibliothèque de Modèles — CV, Classiques &amp; SoutienCitoyen.fr</h3>
        <div id="tplStatusLine" class="t-muted" style="font-size:0.78rem;margin-top:2px;">Chargement des modèles…</div>
      </div>
      <button type="button" class="t-btn t-btn-sm" id="tplSyncBtn" title="Télécharger les derniers modèles types publiés sur SoutienCitoyen.fr">🔄 Récupérer depuis SoutienCitoyen.fr</button>
      <button type="button" class="t-btn t-btn-sm" id="tplSiteBtn">🌐 SoutienCitoyen.fr</button>
      <button type="button" class="t-btn t-btn-sm" id="tplCloseBtn">✕</button>
    </div>
    <div style="padding:10px 18px;border-bottom:1px solid var(--t-border,#e2e8f0);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <input class="t-input" id="tplSearchInp" placeholder="Rechercher (CV, USA, Canada, UK, España, Germany, fianza, FDCPA, caution…)" style="flex:1;min-width:210px;" />
      <select class="t-select" id="tplCountrySel" style="width:auto;max-width:205px;" title="Filtrer par pays (USA, Canada, UK, Espagne…)">
        <option value="all">🌍 Tous pays (Intl)</option>
        ${INTERNATIONAL_COUNTRIES.map((c) => `<option value="${esc(c.code)}">${esc(c.label)}</option>`).join('')}
      </select>
      <select class="t-select" id="tplCatSel" style="width:auto;max-width:215px;">
        <option value="all">Toutes catégories</option>
      </select>
      <div class="t-row" style="gap:6px;flex-wrap:wrap;">
        <button type="button" class="t-btn t-btn-sm t-btn-primary" data-tpl-scope="all">Tout</button>
        <button type="button" class="t-btn t-btn-sm" data-tpl-scope="classic">💼 CV &amp; Classiques (${CLASSIC_DOC_TEMPLATES.length})</button>
        <button type="button" class="t-btn t-btn-sm" data-tpl-scope="intl">🌍 International (${INTERNATIONAL_TEMPLATES.length})</button>
        <button type="button" class="t-btn t-btn-sm" data-tpl-scope="fr">⚖️ Soutien Citoyen FR</button>
        <button type="button" class="t-btn t-btn-sm" data-tpl-scope="qc">🍁 Québec</button>
      </div>
    </div>
    <div style="flex:1;min-height:0;display:grid;grid-template-columns:1.1fr 1fr;">
      <div id="tplListPane" style="overflow-y:auto;padding:12px;border-right:1px solid var(--t-border,#e2e8f0);display:flex;flex-direction:column;gap:8px;"></div>
      <div id="tplDetailPane" style="overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:12px;background:var(--t-surface-2,#f8fafc);"></div>
    </div>
  `;

  box.querySelector('#tplCloseBtn')!.addEventListener('click', close);
  box.querySelector('#tplSiteBtn')!.addEventListener('click', () => {
    void rustApi.openExternal('https://soutiencitoyen.fr/modeles');
  });

  const searchInp = box.querySelector('#tplSearchInp') as HTMLInputElement;
  const countrySel = box.querySelector('#tplCountrySel') as HTMLSelectElement;
  const catSel = box.querySelector('#tplCatSel') as HTMLSelectElement;
  const listPane = box.querySelector('#tplListPane') as HTMLElement;
  const detailPane = box.querySelector('#tplDetailPane') as HTMLElement;
  const statusLine = box.querySelector('#tplStatusLine') as HTMLElement;
  const syncBtn = box.querySelector('#tplSyncBtn') as HTMLButtonElement;

  const updateMetaControls = () => {
    const soutienModels = catalog?.models || [];
    const frCount = soutienModels.filter((m) => m.jurisdiction !== 'QC').length;
    const qcCount = soutienModels.filter((m) => m.jurisdiction === 'QC').length;
    statusLine.textContent = `✓ ${CLASSIC_DOC_TEMPLATES.length} CV & classiques + ${INTERNATIONAL_TEMPLATES.length} modèles USA/CA/UK/ES/EU + ${soutienModels.length} SoutienCitoyen.fr`;

    const allBtn = box.querySelector<HTMLButtonElement>('[data-tpl-scope="all"]');
    const intlBtn = box.querySelector<HTMLButtonElement>('[data-tpl-scope="intl"]');
    const frBtn = box.querySelector<HTMLButtonElement>('[data-tpl-scope="fr"]');
    const qcBtn = box.querySelector<HTMLButtonElement>('[data-tpl-scope="qc"]');
    if (allBtn) allBtn.textContent = `Tout (${CLASSIC_DOC_TEMPLATES.length + INTERNATIONAL_TEMPLATES.length + soutienModels.length})`;
    if (intlBtn) intlBtn.textContent = `🌍 International (${INTERNATIONAL_TEMPLATES.length})`;
    if (frBtn) frBtn.textContent = `⚖️ Soutien Citoyen FR (${frCount})`;
    if (qcBtn) qcBtn.textContent = `🍁 Québec (${qcCount})`;

    const prevCat = catFilter;
    const seenCats = new Map<string, string>();
    CLASSIC_DOC_TEMPLATES.forEach((t) => seenCats.set(t.category, t.categoryLabel));
    INTERNATIONAL_TEMPLATES.forEach((t) => {
      if (!seenCats.has(t.category)) seenCats.set(t.category, t.categoryLabel);
    });
    soutienModels.forEach((m) => {
      if (!seenCats.has(m.category)) seenCats.set(m.category, m.categoryLabel);
    });
    catSel.innerHTML = '<option value="all">Toutes catégories</option>' + Array.from(seenCats.entries()).map(([id, lbl]) => `<option value="${esc(id)}">${esc(lbl)}</option>`).join('');
    if (seenCats.has(prevCat)) catSel.value = prevCat;
    else catFilter = 'all';
  };

  const renderDetail = () => {
    const kind = selectedItem.kind;
    const m = selectedItem.item;
    const fields = kind === 'soutien' ? ((m as SoutienModel).fields || []) : (m.fields || []);
    const title = m.title;
    const badge = kind === 'classic'
      ? (m as ClassicDocTemplate).badge
      : kind === 'intl'
        ? `${(m as InternationalTemplate).badge} • ${(m as InternationalTemplate).language}`
        : ((m as SoutienModel).jurisdiction === 'QC' ? '🍁 Québec' : '⚖️ SoutienCitoyen.fr');
    const legalRef = kind === 'classic' ? '' : (m as InternationalTemplate | SoutienModel).legalRef;
    const delivery = kind === 'soutien'
      ? (m as SoutienModel).deliveryMode
      : kind === 'intl'
        ? (m as InternationalTemplate).deliveryAdvice
        : '';
    const tips = kind === 'soutien' ? (m as SoutienModel).tips : [];

    detailPane.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="t-badge-blue" style="font-size:0.72rem;padding:2px 8px;border-radius:99px;">${esc(badge)}</span>
        <span class="t-muted" style="font-size:0.78rem;">${esc(m.categoryLabel)}</span>
      </div>
      <h4 style="margin:0;font-size:1.05rem;line-height:1.35;">${esc(title)}</h4>
      <p class="t-muted" style="margin:0;font-size:0.84rem;line-height:1.45;">${esc(m.shortDesc)}</p>
      ${legalRef ? `<div style="padding:8px 10px;border-radius:10px;background:var(--t-surface,#fff);border:1px solid var(--t-border,#e2e8f0);font-size:0.78rem;"><strong>📜 Base légale :</strong> ${esc(legalRef)}${delivery ? `<br><strong>📮 Conseil / Envoi :</strong> ${esc(delivery)}` : ''}</div>` : ''}
      ${fields.length ? `
        <div style="display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:12px;background:var(--t-surface,#fff);border:1px solid var(--t-border,#e2e8f0);">
          <strong style="font-size:0.82rem;">✏️ Pré-remplissage rapide (facultatif) :</strong>
          ${fields.map((f) => `
            <div>
              <label class="t-label" style="font-size:0.74rem;margin-bottom:2px;">${esc(f.label)}</label>
              <input class="t-input" data-tpl-field="${esc(f.id)}" value="${esc(fieldValues[f.id] || '')}" placeholder="${esc(f.placeholder || '')}" style="padding:6px 9px;font-size:0.82rem;" />
            </div>
          `).join('')}
        </div>
      ` : ''}
      ${tips.length ? `
        <div style="font-size:0.77rem;line-height:1.45;" class="t-muted">
          <strong>💡 Conseils SoutienCitoyen :</strong>
          <ul style="margin:4px 0 0 16px;padding:0;">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
        </div>
      ` : ''}
      <div style="margin-top:auto;display:flex;flex-direction:column;gap:8px;padding-top:8px;">
        <button type="button" class="t-btn t-btn-primary" id="tplUseBtn">✨ Ouvrir ce modèle dans Écrire (.docx / PDF)</button>
        ${kind === 'soutien' && (m as SoutienModel).previewUrl ? `<button type="button" class="t-btn t-btn-sm" id="tplExtPreviewBtn" data-url="${esc((m as SoutienModel).previewUrl!)}">🌐 Ouvrir la fiche complète sur SoutienCitoyen.fr</button>` : ''}
      </div>
    `;

    detailPane.querySelector('#tplExtPreviewBtn')?.addEventListener('click', (e) => {
      const url = (e.currentTarget as HTMLButtonElement).dataset.url;
      if (url) void rustApi.openExternal(url);
    });

    detailPane.querySelectorAll<HTMLInputElement>('[data-tpl-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        fieldValues[inp.dataset.tplField!] = inp.value;
      });
    });

    detailPane.querySelector('#tplUseBtn')!.addEventListener('click', async () => {
      const cleanName = title
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60) || 'modele';
      const html = kind === 'classic'
        ? renderClassicTemplateToHtml(m as ClassicDocTemplate, fieldValues)
        : kind === 'intl'
          ? renderInternationalTemplateToHtml(m as InternationalTemplate, fieldValues)
          : renderSoutienModelToDocHtml(m as SoutienModel, fieldValues);
      // Kept aside while the question about the open document is asked.
      back.style.display = 'none';
      if (!await callbacks.onSelectTemplate({ title: cleanName, html }).catch(() => false)) {
        back.style.display = 'flex';
        return;
      }
      close();
      callbacks.showToast(`Modèle « ${title} » ouvert dans Écrire !`);
    });
  };

  const renderList = () => {
    const q = query.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    const items: Array<
      | { kind: 'classic'; item: ClassicDocTemplate }
      | { kind: 'intl'; item: InternationalTemplate }
      | { kind: 'soutien'; item: SoutienModel }
    > = [];

    if ((scope === 'all' || scope === 'classic') && countryFilter === 'all') {
      for (const c of CLASSIC_DOC_TEMPLATES) {
        if (catFilter !== 'all' && c.category !== catFilter) continue;
        if (q && !norm(`${c.title} ${c.shortDesc} ${c.categoryLabel} ${c.badge}`).includes(q)) continue;
        items.push({ kind: 'classic', item: c });
      }
    }

    if (scope === 'all' || scope === 'intl' || countryFilter !== 'all') {
      for (const t of INTERNATIONAL_TEMPLATES) {
        if (countryFilter !== 'all' && t.country !== countryFilter) continue;
        if (catFilter !== 'all' && t.category !== catFilter) continue;
        if (q && !norm(`${t.title} ${t.shortDesc} ${t.countryLabel} ${t.legalRef} ${t.badge} ${t.language}`).includes(q)) continue;
        items.push({ kind: 'intl', item: t });
      }
    }

    if ((scope === 'all' || scope === 'fr' || scope === 'qc') && (countryFilter === 'all' || (scope === 'qc' && countryFilter === 'CA'))) {
      for (const m of catalog?.models || []) {
        if (scope === 'fr' && m.jurisdiction === 'QC') continue;
        if (scope === 'qc' && m.jurisdiction !== 'QC') continue;
        if (catFilter !== 'all' && m.category !== catFilter) continue;
        if (q && !norm(`${m.title} ${m.shortDesc} ${m.categoryLabel} ${m.legalRef}`).includes(q)) continue;
        items.push({ kind: 'soutien', item: m });
      }
    }

    if (!items.length) {
      listPane.innerHTML = '<div class="t-muted" style="padding:24px;text-align:center;">Aucun modèle ne correspond à votre recherche.</div>';
      return;
    }

    listPane.innerHTML = `<div class="t-muted" style="font-size:0.76rem;">${items.length} modèle${items.length > 1 ? 's' : ''}${items.length > 300 ? ' : les 300 premiers sont affichés, précisez la recherche' : ''}</div>` + items.slice(0, 300).map((entry, idx) => {
      const active = selectedItem.kind === entry.kind && selectedItem.item.id === entry.item.id;
      const badge = entry.kind === 'classic'
        ? entry.item.badge
        : entry.kind === 'intl'
          ? entry.item.badge
          : (entry.item.jurisdiction === 'QC' ? '🍁 QC' : '⚖️ FR');
      return `
        <button type="button" data-tpl-idx="${idx}" style="text-align:left;padding:10px 12px;border-radius:12px;border:1.5px solid ${active ? 'var(--t-accent,#2563eb)' : 'var(--t-border,#e2e8f0)'};background:${active ? 'rgba(236,72,153,0.08)' : 'var(--t-surface,#fff)'};cursor:pointer;display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="font-size:0.86rem;color:var(--t-text,#0f172a);">${esc(entry.item.title)}</strong>
            <span class="t-badge-blue" style="font-size:0.68rem;padding:2px 7px;border-radius:99px;white-space:nowrap;">${esc(badge)}</span>
          </div>
          <span class="t-muted" style="font-size:0.75rem;line-height:1.35;">${esc(entry.item.shortDesc)}</span>
        </button>
      `;
    }).join('');

    listPane.querySelectorAll<HTMLButtonElement>('[data-tpl-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = items[Number(btn.dataset.tplIdx)];
        if (!picked) return;
        selectedItem = picked;
        fieldValues = {};
        renderList();
        renderDetail();
      });
    });
  };

  box.querySelectorAll<HTMLButtonElement>('[data-tpl-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      scope = btn.dataset.tplScope as typeof scope;
      if (scope !== 'intl') {
        countryFilter = 'all';
        countrySel.value = 'all';
      }
      box.querySelectorAll<HTMLButtonElement>('[data-tpl-scope]').forEach((b) => b.classList.toggle('t-btn-primary', b === btn));
      renderList();
    });
  });

  countrySel.addEventListener('change', () => {
    countryFilter = countrySel.value;
    if (countryFilter !== 'all') {
      scope = 'intl';
      box.querySelectorAll<HTMLButtonElement>('[data-tpl-scope]').forEach((b) => b.classList.toggle('t-btn-primary', b.dataset.tplScope === 'intl'));
    }
    renderList();
  });

  searchInp.addEventListener('input', () => {
    query = searchInp.value;
    renderList();
  });

  catSel.addEventListener('change', () => {
    catFilter = catSel.value;
    renderList();
  });

  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    syncBtn.textContent = '⏳ Récupération…';
    const res = await syncSoutienCatalogOnline();
    syncBtn.disabled = false;
    syncBtn.textContent = '🔄 Récupérer depuis SoutienCitoyen.fr';
    if (res.ok && res.catalog) {
      catalog = res.catalog;
      updateMetaControls();
      renderList();
      callbacks.showToast(`✅ ${res.catalog.total} modèles récupérés depuis SoutienCitoyen.fr !`);
    } else {
      callbacks.showToast(`ℹ️ Catalogue hors-ligne utilisé (${catalog?.total || 0} modèles prêts).`);
    }
  });

  updateMetaControls();
  renderList();
  renderDetail();

  // Auto-actualisation en direct depuis SoutienCitoyen.fr à l'ouverture de la galerie
  void syncSoutienCatalogOnline().then((res) => {
    if (res.ok && res.catalog && document.body.contains(back)) {
      catalog = res.catalog;
      updateMetaControls();
      renderList();
    }
  });
}
