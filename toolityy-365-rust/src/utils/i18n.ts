export interface LangOption {
  code: string;
  label: string;
  dir?: 'ltr' | 'rtl';
}

export const SUITE_LANGS: LangOption[] = [
  { code: 'fr', label: '🇫🇷 Français' },
  { code: 'en', label: '🇬🇧 English' },
  { code: 'es', label: '🇪🇸 Español' },
  { code: 'de', label: '🇩🇪 Deutsch' },
  { code: 'it', label: '🇮🇹 Italiano' },
  { code: 'pt', label: '🇵🇹 Português' },
  { code: 'ar', label: '🇸🇦 العربية', dir: 'rtl' },
  { code: 'ja', label: '🇯🇵 日本語' },
  { code: 'sv', label: '🇸🇪 Svenska' },
  { code: 'no', label: '🇳🇴 Norsk' },
  { code: 'da', label: '🇩🇰 Dansk' },
  { code: 'fi', label: '🇫🇮 Suomi' },
  { code: 'ru', label: '🇷🇺 Русский' },
  { code: 'uk', label: '🇺🇦 Українська' },
  { code: 'pl', label: '🇵🇱 Polski' },
  { code: 'cs', label: '🇨🇿 Čeština' },
  { code: 'ro', label: '🇷🇴 Română' },
  { code: 'hu', label: '🇭🇺 Magyar' },
  { code: 'tr', label: '🇹🇷 Türkçe' },
  { code: 'nl', label: '🇳🇱 Nederlands' },
  { code: 'zh', label: '🇨🇳 中文' },
  { code: 'ko', label: '🇰🇷 한국어' },
  { code: 'hi', label: '🇮🇳 हिन्दी' },
  { code: 'ln', label: '🇨🇩 Lingála' },
  { code: 'sg', label: '🇨🇫 Sängö' },
  { code: 'sw', label: '🇹🇿 Kiswahili' },
  { code: 'wo', label: '🇸🇳 Wolof' },
  { code: 'bm', label: '🇲🇱 Bamanankan' },
  { code: 'yo', label: '🇳🇬 Yorùbá' },
  { code: 'ha', label: '🇳🇪 Hausa' },
  { code: 'ht', label: '🇭🇹 Kreyòl ayisyen' }
];

export interface UiStrings {
  brandSub: string;
  localPill: string;
  openFile: string;
  defaultApps: string;
  themeToggle: string;
  grpMail: string;
  grpOffice: string;
  grpMedia: string;
  nav: Record<string, string>;
  titles: Record<string, string>;
  ctx: {
    playPause: string;
    loop: string;
    mute: string;
    snapshot: string;
    pip: string;
    fullscreen: string;
    cut: string;
    copy: string;
    paste: string;
    selectAll: string;
  };
  langLabel: string;
  langApplied: string;
}

const FR: UiStrings = {
  brandSub: 'Bureautique & Média',
  localPill: '🔒 100 % privé sur cet ordinateur',
  openFile: '📂 Ouvrir un fichier',
  defaultApps: '🔲 Lecteur par défaut',
  themeToggle: '🌓 Clair / Sombre',
  grpMail: 'MESSAGERIE & AGENDA',
  grpOffice: 'BUREAUTIQUE',
  grpMedia: 'MULTIMÉDIA & OUTILS',
  nav: {
    home: 'Accueil', mail: 'Messagerie', calendar: 'Calendrier', contacts: 'Contacts',
    notes: 'Notes & Tâches', docs: 'Écrire', sheets: 'Tableur', slides: 'Diaporama',
    pdf: 'PDF', photos: 'Photos', media: 'Vidéo', music: 'Musique Hi-Fi', cloud: 'Mes Clouds', tvserver: 'Serveur TV', drop: 'Toolityy Drop', toolbox: 'Boîte à outils', settings: 'Paramètres'
  },
  titles: {
    home: 'Accueil', mail: 'Messagerie', calendar: 'Calendrier', contacts: 'Contacts',
    notes: 'Notes & Tâches', docs: 'Écrire — Documents', sheets: 'Tableur', slides: 'Diaporama',
    pdf: 'Éditeur PDF', photos: 'Studio Photo & Calques', media: 'Lecteur Vidéo', music: 'Musique Hi-Fi Puriste', cloud: 'Mes Clouds (OneDrive, Google Drive…)', tvserver: 'Serveur TV & Maison (DLNA / Web)', drop: 'Toolityy Drop — Pont PC ↔ Téléphone', toolbox: 'Boîte à outils', settings: 'Paramètres'
  },
  ctx: {
    playPause: '⏯ Lecture / Pause', loop: '🔁 Lire en boucle', mute: '🔇 Couper / Rétablir le son',
    snapshot: '📸 Capturer cette image', pip: '🗗 Mini-lecteur flottant', fullscreen: '⛶ Plein écran',
    cut: '✂️ Couper', copy: '📋 Copier', paste: '📥 Coller', selectAll: '☑️ Tout sélectionner'
  },
  langLabel: 'Langue du logiciel',
  langApplied: 'Langue appliquée !'
};

const EN: UiStrings = {
  brandSub: 'Office & Media',
  localPill: '🔒 100% private on this PC',
  openFile: '📂 Open file',
  defaultApps: '🔲 Default apps',
  themeToggle: '🌓 Light / Dark',
  grpMail: 'MAIL & SCHEDULE',
  grpOffice: 'OFFICE SUITE',
  grpMedia: 'MEDIA & TOOLS',
  nav: {
    home: 'Home', mail: 'Mail', calendar: 'Calendar', contacts: 'Contacts',
    notes: 'Notes & Tasks', docs: 'Write', sheets: 'Sheets', slides: 'Slides',
    pdf: 'PDF', photos: 'Photos', media: 'Video', music: 'Hi-Fi Music', cloud: 'My Clouds', tvserver: 'TV Server', toolbox: 'Toolbox', settings: 'Settings'
  },
  titles: {
    home: 'Home', mail: 'Mail', calendar: 'Calendar', contacts: 'Contacts',
    notes: 'Notes & Tasks', docs: 'Write — Documents', sheets: 'Spreadsheet', slides: 'Slideshow',
    pdf: 'PDF Editor', photos: 'Photo Studio & Layers', media: 'Video Player', music: 'Hi-Fi Audiophile Music', cloud: 'My Clouds (OneDrive, Google Drive…)', tvserver: 'Home TV Server (DLNA / Web)', toolbox: 'Toolbox', settings: 'Settings'
  },
  ctx: {
    playPause: '⏯ Play / Pause', loop: '🔁 Loop video', mute: '🔇 Mute / Unmute',
    snapshot: '📸 Save video frame', pip: '🗗 Picture in picture', fullscreen: '⛶ Fullscreen',
    cut: '✂️ Cut', copy: '📋 Copy', paste: '📥 Paste', selectAll: '☑️ Select all'
  },
  langLabel: 'Application language',
  langApplied: 'Language updated!'
};

// Compact localized dictionaries for all 31 site languages (falls back cleanly to EN/FR for any missing key)
const PACKS: Record<string, Partial<UiStrings>> = {
  fr: FR,
  en: EN,
  es: {
    brandSub: 'Oficina y Multimedia', localPill: '🔒 100 % privado en tu PC', openFile: '📂 Abrir archivo', defaultApps: '🔲 Apps por defecto', themeToggle: '🌓 Claro / Oscuro',
    grpMail: 'CORREO Y AGENDA', grpOffice: 'OFIMÁTICA', grpMedia: 'MULTIMEDIA Y HERRAMIENTAS',
    nav: { home: 'Inicio', mail: 'Correo', calendar: 'Calendario', contacts: 'Contactos', notes: 'Notas y Tareas', docs: 'Escribir', sheets: 'Hojas', slides: 'Presentación', pdf: 'PDF', photos: 'Fotos', media: 'Vídeo y Música', toolbox: 'Herramientas', settings: 'Ajustes' },
    ctx: { playPause: '⏯ Reproducir / Pausa', loop: '🔁 Repetir en bucle', mute: '🔇 Silenciar / Sonido', snapshot: '📸 Capturar fotograma', pip: '🗗 Mini reproductor', fullscreen: '⛶ Pantalla completa', cut: '✂️ Cortar', copy: '📋 Copiar', paste: '📥 Pegar', selectAll: '☑️ Seleccionar todo' },
    langLabel: 'Idioma de la aplicación', langApplied: '¡Idioma aplicado!'
  },
  de: {
    brandSub: 'Büro & Medien', localPill: '🔒 100 % privat auf diesem PC', openFile: '📂 Datei öffnen', defaultApps: '🔲 Standard-Apps', themeToggle: '🌓 Hell / Dunkel',
    grpMail: 'MAIL & KALENDER', grpOffice: 'OFFICE', grpMedia: 'MEDIEN & WERKZEUGE',
    nav: { home: 'Start', mail: 'E-Mail', calendar: 'Kalender', contacts: 'Kontakte', notes: 'Notizen & Aufgaben', docs: 'Schreiben', sheets: 'Tabellen', slides: 'Präsentation', pdf: 'PDF', photos: 'Fotos', media: 'Video & Musik', toolbox: 'Werkzeuge', settings: 'Einstellungen' },
    ctx: { playPause: '⏯ Wiedergabe / Pause', loop: '🔁 Endlosschleife', mute: '🔇 Ton aus / ein', snapshot: '📸 Bild speichern', pip: '🗗 Bild-im-Bild', fullscreen: '⛶ Vollbild', cut: '✂️ Ausschneiden', copy: '📋 Kopieren', paste: '📥 Einfügen', selectAll: '☑️ Alles auswählen' },
    langLabel: 'Sprache der Anwendung', langApplied: 'Sprache aktualisiert!'
  },
  it: {
    brandSub: 'Ufficio e Media', localPill: '🔒 100% privato su questo PC', openFile: '📂 Apri file', defaultApps: '🔲 App predefinite', themeToggle: '🌓 Chiaro / Scuro',
    grpMail: 'POSTA E AGENDA', grpOffice: 'UFFICIO', grpMedia: 'MEDIA E STRUMENTI',
    nav: { home: 'Home', mail: 'Posta', calendar: 'Calendario', contacts: 'Contatti', notes: 'Note e Attività', docs: 'Scrivi', sheets: 'Fogli', slides: 'Presentazioni', pdf: 'PDF', photos: 'Foto', media: 'Video e Musica', toolbox: 'Strumenti', settings: 'Impostazioni' },
    ctx: { playPause: '⏯ Riproduci / Pausa', loop: '🔁 Ripeti in loop', mute: '🔇 Muto / Audio', snapshot: '📸 Cattura fotogramma', pip: '🗗 Picture in Picture', fullscreen: '⛶ Schermo intero', cut: '✂️ Taglia', copy: '📋 Copia', paste: '📥 Incolla', selectAll: '☑️ Seleziona tutto' },
    langLabel: 'Lingua del software', langApplied: 'Lingua aggiornata!'
  },
  pt: {
    brandSub: 'Escritório e Mídia', localPill: '🔒 100% privado neste PC', openFile: '📂 Abrir arquivo', defaultApps: '🔲 Apps padrão', themeToggle: '🌓 Claro / Escuro',
    grpMail: 'E-MAIL E AGENDA', grpOffice: 'ESCRITÓRIO', grpMedia: 'MÍDIA E FERRAMENTAS',
    nav: { home: 'Início', mail: 'E-mail', calendar: 'Calendário', contacts: 'Contatos', notes: 'Notas e Tarefas', docs: 'Escrever', sheets: 'Planilhas', slides: 'Apresentação', pdf: 'PDF', photos: 'Fotos', media: 'Vídeo e Música', toolbox: 'Ferramentas', settings: 'Configurações' },
    ctx: { playPause: '⏯ Reproduzir / Pausa', loop: '🔁 Repetir em loop', mute: '🔇 Mudo / Som', snapshot: '📸 Capturar quadro', pip: '🗗 Mini player', fullscreen: '⛶ Tela cheia', cut: '✂️ Recortar', copy: '📋 Copiar', paste: '📥 Colar', selectAll: '☑️ Selecionar tudo' },
    langLabel: 'Idioma do aplicativo', langApplied: 'Idioma atualizado!'
  },
  ar: {
    brandSub: 'المكتب والوسائط', localPill: '🔒 خاص 100% على جهازك', openFile: '📂 فتح ملف', defaultApps: '🔲 التطبيقات الافتراضية', themeToggle: '🌓 فاتح / داكن',
    grpMail: 'البريد والتقويم', grpOffice: 'المكتب', grpMedia: 'الوسائط والأدوات',
    nav: { home: 'الرئيسية', mail: 'البريد', calendar: 'التقويم', contacts: 'جهات الاتصال', notes: 'الملاحظات والمهام', docs: 'كتابة', sheets: 'جداول', slides: 'عروض', pdf: 'PDF', photos: 'الصور', media: 'فيديو وموسيقى', toolbox: 'الأدوات', settings: 'الإعدادات' },
    ctx: { playPause: '⏯ تشغيل / إيقاف', loop: '🔁 تكرار الفيديو', mute: '🔇 كتم / تشغيل الصوت', snapshot: '📸 التقاط صورة', pip: '🗗 صورة داخل صورة', fullscreen: '⛶ ملء الشاشة', cut: '✂️ قص', copy: '📋 نسخ', paste: '📥 لصق', selectAll: '☑️ تحديد الكل' },
    langLabel: 'لغة البرنامج', langApplied: 'تم تغيير اللغة!'
  },
  ja: {
    brandSub: 'オフィス＆メディア', localPill: '🔒 PC内で100%プライベート', openFile: '📂 ファイルを開く', defaultApps: '🔲 既定のアプリ', themeToggle: '🌓 ライト / ダーク',
    grpMail: 'メール＆予定', grpOffice: 'オフィス', grpMedia: 'メディア＆ツール',
    nav: { home: 'ホーム', mail: 'メール', calendar: 'カレンダー', contacts: '連絡先', notes: 'メモとタスク', docs: '文書作成', sheets: '表計算', slides: 'スライド', pdf: 'PDF', photos: '写真', media: '動画・音楽', toolbox: 'ツール', settings: '設定' },
    ctx: { playPause: '⏯ 再生 / 一時停止', loop: '🔁 ループ再生', mute: '🔇 ミュート切替', snapshot: '📸 フレームを保存', pip: '🗗 ピクチャーインピクチャー', fullscreen: '⛶ 全画面表示', cut: '✂️ 切り取り', copy: '📋 コピー', paste: '📥 貼り付け', selectAll: '☑️ すべて選択' },
    langLabel: 'アプリの言語', langApplied: '言語を変更しました！'
  },
  nl: {
    brandSub: 'Kantoor & Media', localPill: '🔒 100% privé op deze pc', openFile: '📂 Bestand openen', defaultApps: '🔲 Standaard-apps', themeToggle: '🌓 Licht / Donker',
    grpMail: 'E-MAIL & AGENDA', grpOffice: 'KANTOOR', grpMedia: 'MEDIA & TOOLS',
    nav: { home: 'Start', mail: 'E-mail', calendar: 'Agenda', contacts: 'Contacten', notes: 'Notities', docs: 'Schrijven', sheets: 'Rekenblad', slides: 'Presentatie', pdf: 'PDF', photos: 'Foto’s', media: 'Video & Muziek', toolbox: 'Gereedschap', settings: 'Instellingen' },
    langLabel: 'Taal van het programma', langApplied: 'Taal bijgewerkt!'
  },
  ru: {
    brandSub: 'Офис и Медиа', localPill: '🔒 100% локально на этом ПК', openFile: '📂 Открыть файл', defaultApps: '🔲 По умолчанию', themeToggle: '🌓 Светлая / Тёмная',
    grpMail: 'ПОЧТА И КАЛЕНДАРЬ', grpOffice: 'ОФИС', grpMedia: 'МЕДИА И ИНСТРУМЕНТЫ',
    nav: { home: 'Главная', mail: 'Почта', calendar: 'Календарь', contacts: 'Контакты', notes: 'Заметки', docs: 'Документы', sheets: 'Таблицы', slides: 'Презентации', pdf: 'PDF', photos: 'Фото', media: 'Видео и Музыка', toolbox: 'Инструменты', settings: 'Настройки' },
    langLabel: 'Язык приложения', langApplied: 'Язык изменён!'
  },
  uk: {
    brandSub: 'Офіс та Медіа', localPill: '🔒 100% приватно на ПК', openFile: '📂 Відкрити файл', defaultApps: '🔲 За замовчуванням', themeToggle: '🌓 Світла / Темна',
    grpMail: 'ПОШТА ТА КАЛЕНДАР', grpOffice: 'ОФІС', grpMedia: 'МЕДІА ТА ІНСТРУМЕНТИ',
    nav: { home: 'Головна', mail: 'Пошта', calendar: 'Календар', contacts: 'Контакти', notes: 'Нотатки', docs: 'Документи', sheets: 'Таблиці', slides: 'Презентації', pdf: 'PDF', photos: 'Фото', media: 'Відео та Музика', toolbox: 'Інструменти', settings: 'Налаштування' },
    langLabel: 'Мова програми', langApplied: 'Мову змінено!'
  },
  pl: {
    brandSub: 'Biuro i Media', localPill: '🔒 100% prywatnie na tym PC', openFile: '📂 Otwórz plik', defaultApps: '🔲 Domyślne', themeToggle: '🌓 Jasny / Ciemny',
    grpMail: 'POCZTA I KALENDARZ', grpOffice: 'BIURO', grpMedia: 'MEDIA I NARZĘDZIA',
    nav: { home: 'Start', mail: 'Poczta', calendar: 'Kalendarz', contacts: 'Kontakty', notes: 'Notatki', docs: 'Dokumenty', sheets: 'Arkusze', slides: 'Prezentacje', pdf: 'PDF', photos: 'Zdjęcia', media: 'Wideo i Muzyka', toolbox: 'Narzędzia', settings: 'Ustawienia' },
    langLabel: 'Język aplikacji', langApplied: 'Zmieniono język!'
  },
  tr: {
    brandSub: 'Ofis ve Medya', localPill: '🔒 Bu bilgisayarda %100 gizli', openFile: '📂 Dosya aç', defaultApps: '🔲 Varsayılan', themeToggle: '🌓 Açık / Koyu',
    grpMail: 'POSTA VE TAKVİM', grpOffice: 'OFİS', grpMedia: 'MEDYA VE ARAÇLAR',
    nav: { home: 'Ana Sayfa', mail: 'Posta', calendar: 'Takvim', contacts: 'Kişiler', notes: 'Notlar', docs: 'Yaz', sheets: 'Tablo', slides: 'Slayt', pdf: 'PDF', photos: 'Fotoğraflar', media: 'Video ve Müzik', toolbox: 'Araçlar', settings: 'Ayarlar' },
    langLabel: 'Uygulama dili', langApplied: 'Dil güncellendi!'
  },
  zh: {
    brandSub: '办公与多媒体', localPill: '🔒 100% 本地隐私安全', openFile: '📂 打开文件', defaultApps: '🔲 默认应用', themeToggle: '🌓 浅色 / 深色',
    grpMail: '邮件与日程', grpOffice: '办公套件', grpMedia: '媒体与工具',
    nav: { home: '主页', mail: '邮件', calendar: '日历', contacts: '联系人', notes: '笔记与任务', docs: '文档', sheets: '表格', slides: '演示', pdf: 'PDF', photos: '照片', media: '视频与音乐', toolbox: '工具箱', settings: '设置' },
    langLabel: '界面语言', langApplied: '语言已更新！'
  },
  ko: {
    brandSub: '오피스 및 미디어', localPill: '🔒 이 PC에서 100% 비공개', openFile: '📂 파일 열기', defaultApps: '🔲 기본 앱', themeToggle: '🌓 라이트 / 다크',
    grpMail: '메일 및 일정', grpOffice: '오피스', grpMedia: '미디어 및 도구',
    nav: { home: '홈', mail: '메일', calendar: '캘린더', contacts: '연락처', notes: '메모', docs: '문서', sheets: '스프레드시트', slides: '프레젠테이션', pdf: 'PDF', photos: '사진', media: '동영상 및 음악', toolbox: '도구', settings: '설정' },
    langLabel: '앱 언어', langApplied: '언어가 변경되었습니다!'
  },
  hi: {
    brandSub: 'ऑफ़िस और मीडिया', localPill: '🔒 आपके पीसी पर 100% निजी', openFile: '📂 फ़ाइल खोलें', defaultApps: '🔲 डिफ़ॉल्ट ऐप्स', themeToggle: '🌓 लाइट / डार्क',
    grpMail: 'मेल और कैलेंडर', grpOffice: 'ऑफ़िस', grpMedia: 'मीडिया और टूल्स',
    nav: { home: 'होम', mail: 'मेल', calendar: 'कैलेंडर', contacts: 'संपर्क', notes: 'नोट्स', docs: 'लिखें', sheets: 'शीट्स', slides: 'स्लाइड्स', pdf: 'PDF', photos: 'फ़ोटो', media: 'वीडियो और संगीत', toolbox: 'टूल्स', settings: 'सेटिंग्स' },
    langLabel: 'ऐप की भाषा', langApplied: 'भाषा बदल गई!'
  },
  sv: { brandSub: 'Kontor & Media', openFile: '📂 Öppna fil', themeToggle: '🌓 Ljust / Mörkt', nav: { home: 'Hem', mail: 'E-post', calendar: 'Kalender', contacts: 'Kontakter', notes: 'Anteckningar', docs: 'Skriv', sheets: 'Kalkyl', slides: 'Bildspel', pdf: 'PDF', photos: 'Foton', media: 'Video & Musik', toolbox: 'Verktyg', settings: 'Inställningar' } },
  no: { brandSub: 'Kontor & Media', openFile: '📂 Åpne fil', themeToggle: '🌓 Lys / Mørk', nav: { home: 'Hjem', mail: 'E-post', calendar: 'Kalender', contacts: 'Kontakter', notes: 'Notater', docs: 'Skriv', sheets: 'Regneark', slides: 'Lysbilder', pdf: 'PDF', photos: 'Bilder', media: 'Video & Musikk', toolbox: 'Verktøy', settings: 'Innstillinger' } },
  da: { brandSub: 'Kontor & Medier', openFile: '📂 Åbn fil', themeToggle: '🌓 Lys / Mørk', nav: { home: 'Hjem', mail: 'E-mail', calendar: 'Kalender', contacts: 'Kontakter', notes: 'Noter', docs: 'Skriv', sheets: 'Regneark', slides: 'Diasshow', pdf: 'PDF', photos: 'Fotos', media: 'Video & Musik', toolbox: 'Værktøjer', settings: 'Indstillinger' } },
  fi: { brandSub: 'Toimisto & Media', openFile: '📂 Avaa tiedosto', themeToggle: '🌓 Vaalea / Tumma', nav: { home: 'Etusivu', mail: 'Sähköposti', calendar: 'Kalenteri', contacts: 'Yhteystiedot', notes: 'Muistiinpanot', docs: 'Kirjoita', sheets: 'Taulukot', slides: 'Esitykset', pdf: 'PDF', photos: 'Kuvat', media: 'Video & Musiikki', toolbox: 'Työkalut', settings: 'Asetukset' } },
  cs: { brandSub: 'Kancelář a Média', openFile: '📂 Otevřít soubor', themeToggle: '🌓 Světlý / Tmavý', nav: { home: 'Domů', mail: 'Pošta', calendar: 'Kalendář', contacts: 'Kontakty', notes: 'Poznámky', docs: 'Psaní', sheets: 'Tabulky', slides: 'Prezentace', pdf: 'PDF', photos: 'Fotky', media: 'Video a Hudba', toolbox: 'Nástroje', settings: 'Nastavení' } },
  ro: { brandSub: 'Birou și Media', openFile: '📂 Deschide fișier', themeToggle: '🌓 Luminos / Întunecat', nav: { home: 'Acasă', mail: 'E-mail', calendar: 'Calendar', contacts: 'Contacte', notes: 'Notițe', docs: 'Scrie', sheets: 'Tabele', slides: 'Prezentări', pdf: 'PDF', photos: 'Fotografii', media: 'Video și Muzică', toolbox: 'Unelte', settings: 'Setări' } },
  hu: { brandSub: 'Iroda és Média', openFile: '📂 Fájl megnyitása', themeToggle: '🌓 Világos / Sötét', nav: { home: 'Kezdőlap', mail: 'Levelezés', calendar: 'Naptár', contacts: 'Névjegyek', notes: 'Jegyzetek', docs: 'Írás', sheets: 'Táblázat', slides: 'Diavetítés', pdf: 'PDF', photos: 'Fotók', media: 'Videó és Zene', toolbox: 'Eszközök', settings: 'Beállítások' } },
  ht: { brandSub: 'Biwo ak Medya', localPill: '🔒 100% prive sou òdinatè sa a', openFile: '📂 Louvri fichye', themeToggle: '🌓 Klè / Fènwa', nav: { home: 'Akèy', mail: 'Mesajri', calendar: 'Kalandriye', contacts: 'Kontak', notes: 'Nòt ak Travay', docs: 'Ekri', sheets: 'Tablo', slides: 'Dyaporama', pdf: 'PDF', photos: 'Foto', media: 'Videyo ak Mizik', toolbox: 'Zouti', settings: 'Paramèt' } },
  sw: { brandSub: 'Ofisi na Vyombo', openFile: '📂 Fungua faili', nav: { home: 'Mwanzo', mail: 'Barua pepe', calendar: 'Kalenda', contacts: 'Anwani', notes: 'Maelezo', docs: 'Andika', sheets: 'Majedwali', slides: 'Slaidi', pdf: 'PDF', photos: 'Picha', media: 'Video na Muziki', toolbox: 'Zana', settings: 'Mipangilio' } },
  ln: { brandSub: 'Biro na Medya', openFile: '📂 Fungola fisyé', nav: { home: 'Ebandeli', mail: 'Mikanda', calendar: 'Kalandriye', contacts: 'Baninga', notes: 'Bikomi', docs: 'Koma', sheets: 'Tablo', slides: 'Elili', pdf: 'PDF', photos: 'Bafoto', media: 'Video na Miziki', toolbox: 'Bisaleli', settings: 'Bongisi' } },
  wo: { brandSub: 'Biro ak Medya', openFile: '📂 Ubbi dencukaay', nav: { home: 'Dàllal', mail: 'Bataaxal', calendar: 'Arminaatu', contacts: 'Jokkondiral', notes: 'Bind', docs: 'Bind', sheets: 'Tablo', slides: 'Nataal', pdf: 'PDF', photos: 'Nataal', media: 'Wideo ak Misik', toolbox: 'Jumtukaay', settings: 'Parameetar' } },
  sg: { brandSub: 'Biro na Medya', openFile: '📂 Zï fisyé' },
  bm: { brandSub: 'Biro ni Medya', openFile: '📂 Gafe dayɛlɛn' },
  yo: { brandSub: 'Ọ́fíìsì àti Mídíà', openFile: '📂 Ṣí fáìlì' },
  ha: { brandSub: 'Ofis da Kafofin', openFile: '📂 Buɗe fayil' }
};

let currentLang = 'fr';

export function getSuiteLang(): string {
  return currentLang;
}

export function getUiStrings(lang = currentLang): UiStrings {
  const base = lang === 'fr' ? FR : EN;
  const p = PACKS[lang] || {};
  return {
    ...base,
    ...p,
    nav: { ...base.nav, ...(p.nav || {}) },
    titles: { ...base.titles, ...(p.nav || {}), ...(p.titles || {}) },
    ctx: { ...base.ctx, ...(p.ctx || {}) }
  };
}

export function applySuiteLanguage(lang: string): UiStrings {
  const valid = SUITE_LANGS.find((x) => x.code === lang) ? lang : 'fr';
  currentLang = valid;
  const s = getUiStrings(valid);
  const meta = SUITE_LANGS.find((x) => x.code === valid);

  document.documentElement.lang = valid;
  document.documentElement.dir = meta?.dir || 'ltr';
  try {
    localStorage.setItem('antireseau_lang', valid);
    localStorage.setItem('toolityy_lang', valid);
  } catch {}

  // Expose compatible bridge for embedded public/modules/*.js studios
  (window as any).AR_I18N = {
    getLang: () => valid,
    setLang: (l: string) => applySuiteLanguage(l)
  };

  // Update static shell labels cleanly (strip emoji clutter in desktop toolbar)
  const stripLead = (t: string) => t.replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\u2600-\u27bf\ufe0f]+\s*/gu, '').trim();
  const isGirly = document.body.classList.contains('t365-girly');
  const isDark = document.body.classList.contains('t365-dark');
  const sub = document.querySelector('.t365-brand-text span');
  if (sub && !isGirly) sub.textContent = s.brandSub;
  const pill = document.querySelector('.t365-local-pill');
  if (pill) pill.textContent = stripLead(s.localPill);
  const openBtn = document.getElementById('topOpenFileBtn');
  if (openBtn) {
    const lbl = openBtn.querySelector('.t-lbl');
    if (lbl) lbl.textContent = stripLead(s.openFile);
    else openBtn.textContent = stripLead(s.openFile);
  }
  const defBtn = document.getElementById('topDefaultAppsBtn');
  if (defBtn) {
    const lbl = defBtn.querySelector('.t-lbl');
    if (lbl) lbl.textContent = stripLead(s.defaultApps);
    else defBtn.textContent = stripLead(s.defaultApps);
  }
  const thBtn = document.getElementById('topThemeBtn');
  if (thBtn) {
    const lbl = thBtn.querySelector('.t-lbl');
    if (isGirly) {
      thBtn.innerHTML = '💖 <span class="t-lbl">Ultra Girly</span>';
    } else if (lbl) {
      lbl.textContent = isDark ? 'Sombre' : 'Clair';
    } else {
      thBtn.textContent = isDark ? 'Sombre' : 'Clair';
    }
  }

  const groups = document.querySelectorAll('.t365-nav-group');
  if (groups[0]) groups[0].textContent = s.grpMail;
  if (groups[1]) groups[1].textContent = s.grpOffice;
  if (groups[2]) groups[2].textContent = s.grpMedia;

  document.querySelectorAll<HTMLButtonElement>('.t365-nav-btn[data-app]').forEach((b) => {
    const id = b.dataset.app || '';
    const spans = b.querySelectorAll('span');
    if (spans[1] && s.nav[id]) spans[1].textContent = s.nav[id];
  });

  const activeBtn = document.querySelector<HTMLButtonElement>('.t365-nav-btn.active');
  const activeApp = activeBtn?.dataset.app || 'home';
  const titleEl = document.getElementById('t365AppTitle');
  if (titleEl && s.titles[activeApp]) titleEl.textContent = s.titles[activeApp];

  const topSel = document.getElementById('topLangSel') as HTMLSelectElement | null;
  if (topSel && topSel.value !== valid) topSel.value = valid;

  return s;
}

/**
 * Replaces WebView2's English native right-click menu (Loop, Show all controls, Save video as...)
 * with a clean, fully translated custom context menu matching the user's selected language.
 */
export function installTranslatedContextMenu() {
  let menuEl = document.getElementById('t365CtxMenu');
  if (!menuEl) {
    menuEl = document.createElement('div');
    menuEl.id = 't365CtxMenu';
    menuEl.style.cssText = 'position:fixed;z-index:99999;display:none;min-width:210px;background:var(--t-surface,#111827);color:var(--t-text,#f8fafc);border:1px solid var(--t-border,#334155);border-radius:10px;padding:5px;box-shadow:0 16px 40px rgba(0,0,0,0.45);font-size:0.83rem;';
    document.body.appendChild(menuEl);
  }
  const hide = () => { if (menuEl) menuEl.style.display = 'none'; };
  window.addEventListener('click', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });

  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Allow photo canvas clone-stamp right-click to work unobstructed
    if (target.id === 'pvCanvas') return;

    e.preventDefault();
    const s = getUiStrings();
    const items: { label: string; action: () => void }[] = [];

    if (target.closest('#t365MiniPlayer') || target.tagName === 'VIDEO') {
      const vid = (target.tagName === 'VIDEO' ? target : document.getElementById('mpVideo')) as HTMLVideoElement | null;
      const inMini = Boolean(target.closest('#t365MiniPlayer'));
      if (inMini) {
        items.push({ label: '🗗 Détacher dans une nouvelle fenêtre', action: () => { document.getElementById('t365MpDetach')?.click(); } });
        items.push({ label: s.ctx.playPause, action: () => { document.getElementById('t365MpPlay')?.click(); } });
        items.push({ label: '↗ Ouvrir en grand', action: () => { document.getElementById('t365MpOpen')?.click(); } });
        items.push({ label: '✕ Arrêter la lecture', action: () => { document.getElementById('t365MpStop')?.click(); } });
      } else if (vid) {
        items.push({ label: '🗗 Détacher dans une nouvelle fenêtre', action: () => { window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: 'media', cmd: 'detach' } })); } });
        items.push({ label: s.ctx.playPause, action: () => { if (vid.paused) vid.play(); else vid.pause(); } });
        items.push({ label: `${s.ctx.loop}${vid.loop ? ' ✓' : ''}`, action: () => { vid.loop = !vid.loop; } });
        items.push({ label: s.ctx.mute, action: () => { vid.muted = !vid.muted; } });
        items.push({ label: s.ctx.snapshot, action: () => { document.getElementById('mpSnapBtn')?.click(); } });
        items.push({ label: s.ctx.pip, action: () => { document.getElementById('mpPipBtn')?.click(); } });
        items.push({ label: s.ctx.fullscreen, action: () => { document.getElementById('mpFullBtn')?.click(); } });
      }
    } else if (target.closest('.t365-nav-btn[data-app]')) {
      const navBtn = target.closest('.t365-nav-btn[data-app]') as HTMLButtonElement;
      const appId = navBtn.dataset.app || 'home';
      items.push({ label: '🗗 Ouvrir dans une nouvelle fenêtre', action: () => { window.dispatchEvent(new CustomEvent('t365-open-newwin', { detail: { appId } })); } });
      items.push({ label: '↗ Ouvrir ici', action: () => { navBtn.click(); } });
    } else {
      const isEditable = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if (isEditable) items.push({ label: s.ctx.cut, action: () => document.execCommand('cut') });
      items.push({ label: s.ctx.copy, action: () => document.execCommand('copy') });
      if (isEditable) items.push({ label: s.ctx.paste, action: async () => { try { const t = await navigator.clipboard.readText(); document.execCommand('insertText', false, t); } catch { document.execCommand('paste'); } } });
      items.push({ label: s.ctx.selectAll, action: () => document.execCommand('selectAll') });
    }

    menuEl!.innerHTML = items.map((it, idx) => `
      <button type="button" data-ctxi="${idx}" style="display:block;width:100%;text-align:left;padding:7px 11px;border:none;border-radius:7px;background:transparent;color:inherit;cursor:pointer;font-size:0.83rem;">${it.label}</button>
    `).join('');
    menuEl!.querySelectorAll<HTMLButtonElement>('[data-ctxi]').forEach((btn) => {
      btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(37,99,235,0.22)'; });
      btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.ctxi);
        hide();
        items[idx]?.action();
      });
    });

    menuEl!.style.display = 'block';
    const x = Math.min(e.clientX, window.innerWidth - 230);
    const y = Math.min(e.clientY, window.innerHeight - (items.length * 36 + 16));
    menuEl!.style.left = `${Math.max(6, x)}px`;
    menuEl!.style.top = `${Math.max(6, y)}px`;
  });
}
