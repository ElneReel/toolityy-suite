use crate::store;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use lettre::message::{header::ContentType, Attachment, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{Message, SmtpTransport, Transport};
use mail_parser::{MessageParser, MimeHeaders};
use native_tls::TlsConnector;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderPreset {
    pub label: String,
    #[serde(rename = "imapHost")]
    pub imap_host: String,
    #[serde(rename = "imapPort")]
    pub imap_port: u16,
    #[serde(rename = "imapSecure")]
    pub imap_secure: bool,
    #[serde(rename = "smtpHost")]
    pub smtp_host: String,
    #[serde(rename = "smtpPort")]
    pub smtp_port: u16,
    #[serde(rename = "smtpSecure")]
    pub smtp_secure: bool,
    pub hint: String,
}

pub fn get_providers() -> HashMap<String, ProviderPreset> {
    let mut m = HashMap::new();
    let presets = [
        ("gmail", "Gmail (Google)", "imap.gmail.com", 993, true, "smtp.gmail.com", 465, true, "Pour Gmail, créez un « Mot de passe d’application » à 16 lettres sur myaccount.google.com → Sécurité (la validation en 2 étapes doit être activée)."),
        ("orange", "Orange / Wanadoo", "imap.orange.fr", 993, true, "smtp.orange.fr", 465, true, "Utilisez votre adresse Orange et votre mot de passe de messagerie."),
        ("free", "Free.fr", "imap.free.fr", 993, true, "smtp.free.fr", 465, true, "Activez « SMTP authentifié » dans votre espace abonné Free si nécessaire."),
        ("sfr", "SFR / Neuf", "imap.sfr.fr", 993, true, "smtp.sfr.fr", 465, true, "Utilisez votre adresse SFR et votre mot de passe de messagerie."),
        ("laposte", "LaPoste.net", "imap.laposte.net", 993, true, "smtp.laposte.net", 465, true, "Activez l’accès IMAP/SMTP dans les réglages de votre boîte LaPoste.net."),
        ("hotmail", "Hotmail / Live / MSN", "outlook.office365.com", 993, true, "smtp.office365.com", 587, false, "Utilisez votre adresse @hotmail, @live ou @outlook.fr avec IMAP activé."),
        ("icloud", "iCloud Mail (Apple)", "imap.mail.me.com", 993, true, "smtp.mail.me.com", 587, false, "Créez un mot de passe spécifique d’application sur account.apple.com."),
        ("yahoo", "Yahoo Mail", "imap.mail.yahoo.com", 993, true, "smtp.mail.yahoo.com", 465, true, "Générez un mot de passe d’application dans Sécurité de votre compte Yahoo."),
        ("ovh", "OVHcloud Mail", "ssl0.ovh.net", 993, true, "ssl0.ovh.net", 465, true, "Serveurs standards OVH MX Plan / Mail Pro."),
        ("infomaniak", "Infomaniak Mail", "mail.infomaniak.com", 993, true, "mail.infomaniak.com", 465, true, "Compatible directement avec vos identifiants Infomaniak."),
        ("proton", "Proton Mail Bridge", "127.0.0.1", 1143, false, "127.0.0.1", 1025, false, "Utilisez le mot de passe local affiché dans Proton Mail Bridge."),
        ("custom", "Autre fournisseur", "", 993, true, "", 465, true, "Renseignez les serveurs de réception (IMAP) et d’envoi (SMTP) fournis par votre opérateur."),
    ];
    for (k, label, ih, ip, isec, sh, sp, ssec, hint) in presets {
        m.insert(k.to_string(), ProviderPreset {
            label: label.into(), imap_host: ih.into(), imap_port: ip, imap_secure: isec,
            smtp_host: sh.into(), smtp_port: sp, smtp_secure: ssec, hint: hint.into(),
        });
    }
    m
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailAccountStored {
    pub id: String,
    pub name: String,
    pub email: String,
    pub provider: String,
    #[serde(default = "default_auth_type", rename = "authType")]
    pub auth_type: String, // "password" | "oauth2"
    #[serde(rename = "imapHost")]
    pub imap_host: String,
    #[serde(rename = "imapPort")]
    pub imap_port: u16,
    #[serde(rename = "imapSecure")]
    pub imap_secure: bool,
    #[serde(rename = "smtpHost")]
    pub smtp_host: String,
    #[serde(rename = "smtpPort")]
    pub smtp_port: u16,
    #[serde(rename = "smtpSecure")]
    pub smtp_secure: bool,
    #[serde(default)]
    pub signature: String,
    #[serde(default, rename = "signatureHtml")]
    pub signature_html: String,
    #[serde(default, rename = "replyTo")]
    pub reply_to: String,
    #[serde(default)]
    pub password_enc: String,
    #[serde(default)]
    pub created_at: String,
}

fn default_auth_type() -> String {
    "password".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailAccountInput {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default = "default_auth_type", rename = "authType")]
    pub auth_type: String,
    #[serde(rename = "imapHost")]
    pub imap_host: String,
    #[serde(rename = "imapPort")]
    pub imap_port: u16,
    #[serde(rename = "imapSecure")]
    pub imap_secure: bool,
    #[serde(rename = "smtpHost")]
    pub smtp_host: String,
    #[serde(rename = "smtpPort")]
    pub smtp_port: u16,
    #[serde(rename = "smtpSecure")]
    pub smtp_secure: bool,
    #[serde(default)]
    pub signature: String,
    #[serde(default, rename = "signatureHtml")]
    pub signature_html: String,
    #[serde(default, rename = "replyTo")]
    pub reply_to: String,
    #[serde(default)]
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailFolder {
    pub path: String,
    pub name: String,
    #[serde(rename = "specialUse")]
    pub special_use: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailAttachmentDto {
    pub idx: usize,
    pub filename: String,
    #[serde(rename = "contentType")]
    pub content_type: String,
    pub size: usize,
    #[serde(rename = "contentBase64")]
    pub content_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailMessageDto {
    pub uid: u32,
    pub folder: String,
    pub seen: bool,
    pub flagged: bool,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub cc: String,
    pub subject: String,
    pub date: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub html: String,
    #[serde(default)]
    pub text: String,
    #[serde(default, rename = "hasAttachments")]
    pub has_attachments: bool,
    #[serde(default)]
    pub attachments: Vec<MailAttachmentDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendMailPayload {
    pub to: String,
    #[serde(default)]
    pub cc: String,
    #[serde(default)]
    pub bcc: String,
    #[serde(default, rename = "replyTo")]
    pub reply_to: String,
    #[serde(default, rename = "fromOverride")]
    pub from_override: String,
    #[serde(default)]
    pub priority: String,
    #[serde(default, rename = "requestReadReceipt")]
    pub request_read_receipt: bool,
    pub subject: String,
    pub text: String,
    #[serde(default)]
    pub html: String,
    #[serde(default, rename = "attachmentPaths")]
    pub attachment_paths: Vec<String>,
}

pub fn get_accounts_public() -> Vec<MailAccountStored> {
    let mut list: Vec<MailAccountStored> = store::read_list_strict("accounts").unwrap_or_default();
    for a in &mut list {
        a.password_enc.clear();
    }
    list
}

fn find_account_with_pass(id: &str) -> Result<(MailAccountStored, String), String> {
    let list: Vec<MailAccountStored> = store::read_list_strict("accounts")?;
    let acc = list.into_iter().find(|a| a.id == id).ok_or_else(|| "Compte introuvable.".to_string())?;
    let pass = store::decrypt_secret(&acc.password_enc);
    Ok((acc, pass))
}

pub fn save_account(input: MailAccountInput) -> Result<MailAccountStored, String> {
    let mut list: Vec<MailAccountStored> = store::read_list_strict("accounts")?;
    let id = if input.id.is_empty() {
        format!("acc_{}", chrono::Utc::now().timestamp_millis())
    } else {
        input.id.clone()
    };
    let existing = list.iter().find(|a| a.id == id);
    let existing_enc = existing.map(|a| a.password_enc.clone()).unwrap_or_default();
    let password_enc = if input.password.is_empty() {
        existing_enc
    } else {
        store::encrypt_secret(&input.password)
    };
    let created_at = existing
        .map(|a| a.created_at.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());

    let stored = MailAccountStored {
        id: id.clone(),
        name: if input.name.trim().is_empty() { input.email.clone() } else { input.name.trim().to_string() },
        email: input.email.trim().to_string(),
        provider: if input.provider.is_empty() { "custom".into() } else { input.provider },
        auth_type: if input.auth_type == "oauth2" { "oauth2".into() } else { "password".into() },
        imap_host: input.imap_host.trim().to_string(),
        imap_port: input.imap_port,
        imap_secure: input.imap_secure,
        smtp_host: input.smtp_host.trim().to_string(),
        smtp_port: input.smtp_port,
        smtp_secure: input.smtp_secure,
        signature: input.signature,
        signature_html: input.signature_html,
        reply_to: input.reply_to.trim().to_string(),
        password_enc,
        created_at,
    };
    if let Some(pos) = list.iter().position(|a| a.id == id) {
        list[pos] = stored.clone();
    } else {
        list.push(stored.clone());
    }
    store::write_list_strict("accounts", &list)?;
    let mut pub_copy = stored;
    pub_copy.password_enc.clear();
    Ok(pub_copy)
}

pub fn delete_account(id: &str) -> Result<bool, String> {
    let list: Vec<MailAccountStored> = store::read_list_strict("accounts")?;
    let next: Vec<MailAccountStored> = list.into_iter().filter(|a| a.id != id).collect();
    store::write_list_strict("accounts", &next)?;
    Ok(true)
}

// =========================================================================
// IMAP4rev1 + SMTP OVER NATIVE TLS
// =========================================================================
enum ImapStream {
    Plain(BufReader<TcpStream>),
    Tls(BufReader<native_tls::TlsStream<TcpStream>>),
}

impl ImapStream {
    fn read_raw_line(&mut self) -> Result<Option<Vec<u8>>, String> {
        let mut buf = Vec::new();
        let n = match self {
            ImapStream::Plain(r) => r.read_until(b'\n', &mut buf),
            ImapStream::Tls(r) => r.read_until(b'\n', &mut buf),
        }
        .map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(None);
        }
        Ok(Some(buf))
    }

    fn read_exact_bytes(&mut self, buf: &mut [u8]) -> Result<(), String> {
        match self {
            ImapStream::Plain(r) => r.read_exact(buf),
            ImapStream::Tls(r) => r.read_exact(buf),
        }
        .map_err(|e| e.to_string())
    }

    fn write_all_flush(&mut self, data: &[u8]) -> Result<(), String> {
        match self {
            ImapStream::Plain(r) => {
                r.get_mut().write_all(data).map_err(|e| e.to_string())?;
                r.get_mut().flush().map_err(|e| e.to_string())
            }
            ImapStream::Tls(r) => {
                r.get_mut().write_all(data).map_err(|e| e.to_string())?;
                r.get_mut().flush().map_err(|e| e.to_string())
            }
        }
    }

    fn set_read_timeout(&self, dur: Duration) {
        match self {
            ImapStream::Plain(r) => {
                let _ = r.get_ref().set_read_timeout(Some(dur));
            }
            ImapStream::Tls(r) => {
                let _ = r.get_ref().get_ref().set_read_timeout(Some(dur));
            }
        }
    }

    fn upgrade_to_tls(self, host: &str) -> Result<Self, String> {
        match self {
            ImapStream::Plain(r) => {
                let tcp = r.into_inner();
                let is_local = host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost");
                let connector = TlsConnector::builder()
                    .danger_accept_invalid_certs(is_local)
                    .build()
                    .map_err(|e| e.to_string())?;
                let tls = connector
                    .connect(host, tcp)
                    .map_err(|e| format!("Négociation STARTTLS impossible avec {} : {}", host, e))?;
                Ok(ImapStream::Tls(BufReader::new(tls)))
            }
            already => Ok(already),
        }
    }
}

struct ImapEntry {
    line: String,
    literals: Vec<(String, Vec<u8>)>,
}

struct ImapSession {
    stream: ImapStream,
    tag_seq: u32,
}

fn friendly_auth_error(raw: &str, host: &str) -> String {
    let low = raw.to_ascii_lowercase();
    if low.contains("authenticationfailed")
        || low.contains("invalid credentials")
        || low.contains("login failed")
        || low.contains("authentication failed")
        || low.contains("bad username")
        || low.contains("incorrect")
        || low.contains(" no ")
        || low.starts_with("no ")
    {
        if host.contains("gmail") {
            return "Mot de passe refusé par Gmail. Pour Gmail, vous devez utiliser un « Mot de passe d’application » à 16 lettres (créé dans votre Compte Google → Sécurité), et non votre mot de passe habituel.".into();
        }
        return format!(
            "Identifiant ou mot de passe refusé par le serveur ({}). Vérifiez vos identifiants dans « Modifier le compte ».",
            host
        );
    }
    if low.contains("privacyrequired") || low.contains("cleartext") || low.contains("tls") {
        return format!(
            "Le serveur ({}) exige une connexion chiffrée (SSL/TLS ou STARTTLS) avant l’authentification : {}",
            host,
            raw.trim()
        );
    }
    format!("Authentification impossible sur {} : {}", host, raw.trim())
}

fn parse_trailing_literal_len(segment: &str) -> Option<(usize, String)> {
    let trimmed = segment.trim_end_matches(['\r', '\n']);
    if !trimmed.ends_with('}') {
        return None;
    }
    let open = trimmed.rfind('{')?;
    let inside = &trimmed[open + 1..trimmed.len() - 1];
    let digits = inside.strip_suffix('+').unwrap_or(inside);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let len = digits.parse::<usize>().ok()?;
    if len > 50 * 1024 * 1024 {
        return None;
    }
    let prefix = trimmed[..open].trim_end();
    let key = prefix
        .split_whitespace()
        .last()
        .unwrap_or("")
        .to_ascii_uppercase();
    Some((len, key))
}

fn is_tagged_ok(line: &str, tag: &str) -> Option<Result<(), String>> {
    let prefix = format!("{} ", tag);
    if !line.starts_with(&prefix) {
        return None;
    }
    let status_part = line[prefix.len()..].trim_start();
    if status_part.len() >= 2 && status_part[..2].eq_ignore_ascii_case("OK") {
        Some(Ok(()))
    } else {
        Some(Err(line.trim().to_string()))
    }
}

impl ImapSession {
    fn connect(host: &str, port: u16, secure: bool, user: &str, pass: &str, auth_type: &str) -> Result<Self, String> {
        let tcp = TcpStream::connect((host, port))
            .map_err(|e| format!("Connexion au serveur {}:{} impossible ({}). Vérifiez votre connexion Internet ou l’adresse du serveur.", host, port, e))?;
        let _ = tcp.set_read_timeout(Some(Duration::from_secs(25)));
        let _ = tcp.set_write_timeout(Some(Duration::from_secs(25)));

        let is_local = host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost");
        let stream = if secure {
            let connector = TlsConnector::builder()
                .danger_accept_invalid_certs(is_local)
                .build()
                .map_err(|e| e.to_string())?;
            let tls = connector
                .connect(host, tcp)
                .map_err(|e| format!("Connexion sécurisée impossible avec {} : {}", host, e))?;
            ImapStream::Tls(BufReader::new(tls))
        } else {
            ImapStream::Plain(BufReader::new(tcp))
        };

        let mut sess = Self {
            stream,
            tag_seq: 0,
        };
        let greet_bytes = sess
            .stream
            .read_raw_line()?
            .ok_or_else(|| "Le serveur a fermé la connexion immédiatement.".to_string())?;
        let greet = String::from_utf8_lossy(&greet_bytes).into_owned();
        if greet.to_ascii_uppercase().starts_with("* BYE") {
            return Err(format!("Connexion refusée par {} : {}", host, greet.trim()));
        }

        if !secure {
            let mut has_starttls = greet.to_ascii_uppercase().contains("STARTTLS");
            if !has_starttls {
                if let Ok(caps) = sess.cmd("CAPABILITY") {
                    has_starttls = caps
                        .iter()
                        .any(|c| c.to_ascii_uppercase().contains("STARTTLS"));
                }
            }
            if has_starttls && sess.cmd("STARTTLS").is_ok() {
                sess.stream = sess.stream.upgrade_to_tls(host)?;
            }
        }

        if auth_type == "oauth2" {
            let xoauth = format!("user={}\x01auth=Bearer {}\x01\x01", user, pass.trim());
            let b64 = B64.encode(xoauth.as_bytes());
            sess.cmd(&format!("AUTHENTICATE XOAUTH2 {}", b64))
                .map_err(|e| format!("Token Web OAuth2 refusé ou expiré par {} ({}). Générez un nouveau token puis réessayez.", host, e))?;
        } else {
            let escaped_user = user.replace('\\', "\\\\").replace('"', "\\\"");
            let escaped_pass = pass.replace('\\', "\\\\").replace('"', "\\\"");
            sess.cmd(&format!("LOGIN \"{}\" \"{}\"", escaped_user, escaped_pass))
                .map_err(|e| friendly_auth_error(&e, host))?;
        }
        Ok(sess)
    }

    fn cmd_with_literals(&mut self, command: &str) -> Result<Vec<ImapEntry>, String> {
        self.tag_seq += 1;
        let tag = format!("A{:04}", self.tag_seq);
        let wire = format!("{} {}\r\n", tag, command);
        self.stream.write_all_flush(wire.as_bytes())?;

        let mut entries = Vec::new();
        loop {
            let Some(first_raw) = self.stream.read_raw_line()? else {
                return Err("Connexion interrompue par le serveur.".into());
            };
            let first_line = String::from_utf8_lossy(&first_raw).into_owned();
            if let Some(done) = is_tagged_ok(&first_line, &tag) {
                match done {
                    Ok(()) => return Ok(entries),
                    Err(err_line) => return Err(err_line),
                }
            }

            let mut combined = first_line.trim_end_matches(['\r', '\n']).to_string();
            let mut current = combined.clone();
            let mut literals = Vec::new();

            while let Some((lit_len, key)) = parse_trailing_literal_len(&current) {
                let mut lit_buf = vec![0u8; lit_len];
                self.stream.read_exact_bytes(&mut lit_buf)?;
                literals.push((key, lit_buf));

                let Some(next_raw) = self.stream.read_raw_line()? else {
                    return Err("Connexion interrompue pendant la lecture d’un message.".into());
                };
                let next_seg = String::from_utf8_lossy(&next_raw)
                    .trim_end_matches(['\r', '\n'])
                    .to_string();
                combined.push_str(&next_seg);
                current = next_seg;
            }

            entries.push(ImapEntry {
                line: combined,
                literals,
            });
        }
    }

    fn cmd(&mut self, command: &str) -> Result<Vec<String>, String> {
        let entries = self.cmd_with_literals(command)?;
        Ok(entries.into_iter().map(|e| e.line).collect())
    }

    fn logout(mut self) {
        let _ = self.cmd("LOGOUT");
    }
}

fn build_smtp_transport(host: &str, port: u16, secure: bool, user: &str, pass: &str, auth_type: &str) -> Result<SmtpTransport, String> {
    let creds = Credentials::new(user.to_string(), pass.trim().to_string());
    let is_local = host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost");
    let mut builder = if secure {
        if is_local {
            let tls_params = TlsParameters::builder(host.to_string())
                .dangerous_accept_invalid_certs(true)
                .build()
                .map_err(|e| e.to_string())?;
            SmtpTransport::builder_dangerous(host).tls(Tls::Wrapper(tls_params))
        } else {
            SmtpTransport::relay(host).map_err(|e| e.to_string())?
        }
    } else if is_local {
        let tls_params = TlsParameters::builder(host.to_string())
            .dangerous_accept_invalid_certs(true)
            .build()
            .map_err(|e| e.to_string())?;
        SmtpTransport::builder_dangerous(host).tls(Tls::Opportunistic(tls_params))
    } else {
        SmtpTransport::starttls_relay(host).map_err(|e| e.to_string())?
    };
    builder = builder
        .port(port)
        .timeout(Some(Duration::from_secs(20)))
        .credentials(creds);
    if auth_type == "oauth2" {
        builder = builder.authentication(vec![Mechanism::Xoauth2]);
    }
    Ok(builder.build())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InboxStatusDto {
    pub messages: u32,
    pub unseen: u32,
    pub uidnext: u32,
}

pub fn check_inbox_status(account_id: &str, folder: &str) -> Result<InboxStatusDto, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    let lines = sess.cmd(&format!("STATUS \"{}\" (MESSAGES UNSEEN UIDNEXT)", escape_imap_string(folder)))?;
    sess.logout();

    let mut messages = 0u32;
    let mut unseen = 0u32;
    let mut uidnext = 0u32;
    for l in lines {
        let tokens: Vec<&str> = l.split(|c: char| c.is_whitespace() || c == '(' || c == ')').filter(|s| !s.is_empty()).collect();
        for w in tokens.windows(2) {
            match w[0].to_ascii_uppercase().as_str() {
                "MESSAGES" => if let Ok(v) = w[1].parse::<u32>() { messages = v; },
                "UNSEEN" => if let Ok(v) = w[1].parse::<u32>() { unseen = v; },
                "UIDNEXT" => if let Ok(v) = w[1].parse::<u32>() { uidnext = v; },
                _ => {}
            }
        }
    }
    Ok(InboxStatusDto { messages, unseen, uidnext })
}

pub fn test_connection(acc: MailAccountInput) -> Result<bool, String> {
    // If editing an existing account with empty password field, reuse saved password
    let pass = if acc.password.is_empty() && !acc.id.is_empty() {
        find_account_with_pass(&acc.id).map(|(_, p)| p).unwrap_or_default()
    } else {
        acc.password.clone()
    };
    let sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.logout();
    let mailer = build_smtp_transport(&acc.smtp_host, acc.smtp_port, acc.smtp_secure, &acc.email, &pass, &acc.auth_type)?;
    mailer.test_connection().map_err(|e| format!("Réception OK, mais serveur d’envoi refusé : {}", e))?;
    Ok(true)
}

fn decode_imap_utf7(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'-' {
                out.push('&');
                i += 2;
                continue;
            }
            if let Some(rel_end) = bytes[i + 1..].iter().position(|&b| b == b'-') {
                let b64_mod = &input[i + 1..i + 1 + rel_end];
                let mut std_b64 = b64_mod.replace(',', "/");
                while std_b64.len() % 4 != 0 {
                    std_b64.push('=');
                }
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(&std_b64) {
                    let u16s: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
                    if let Ok(decoded) = String::from_utf16(&u16s) {
                        out.push_str(&decoded);
                        i += rel_end + 2;
                        continue;
                    }
                }
            }
        }
        if let Some(ch) = input[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

fn unescape_imap_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn parse_imap_list_entry(line: &str, literals: &[(String, Vec<u8>)]) -> Option<(String, String)> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let upper_prefix = trimmed.get(..6)?.to_ascii_uppercase();
    if upper_prefix != "* LIST" && upper_prefix != "* LSUB" {
        return None;
    }
    let attr_start = trimmed.find('(')?;
    let attr_rel_end = trimmed[attr_start + 1..].find(')')?;
    let attr_end = attr_start + 1 + attr_rel_end;
    let attrs_upper = trimmed[attr_start + 1..attr_end].to_ascii_uppercase();

    let mut rest = trimmed[attr_end + 1..].trim_start();
    // Skip hierarchy delimiter ("/" or NIL)
    if let Some(after_q) = rest.strip_prefix('"') {
        let mut esc = false;
        let mut end_idx = None;
        for (idx, ch) in after_q.char_indices() {
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                end_idx = Some(idx);
                break;
            }
        }
        if let Some(ei) = end_idx {
            rest = after_q[ei + 1..].trim_start();
        }
    } else if let Some(ws) = rest.find(char::is_whitespace) {
        rest = rest[ws..].trim_start();
    }

    let path_raw = if !literals.is_empty() && rest.trim_start().starts_with('{') {
        String::from_utf8_lossy(&literals.last().unwrap().1).into_owned()
    } else {
        let mbox_part = rest.trim();
        if let Some(after_q) = mbox_part.strip_prefix('"') {
            let mut esc = false;
            let mut raw_inner = String::new();
            for ch in after_q.chars() {
                if esc {
                    raw_inner.push('\\');
                    raw_inner.push(ch);
                    esc = false;
                } else if ch == '\\' {
                    esc = true;
                } else if ch == '"' {
                    break;
                } else {
                    raw_inner.push(ch);
                }
            }
            unescape_imap_quoted(&raw_inner)
        } else {
            mbox_part.to_string()
        }
    };

    if path_raw.is_empty() {
        return None;
    }
    Some((attrs_upper, path_raw))
}

pub fn list_folders(account_id: &str) -> Result<Vec<MailFolder>, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    let entries = sess.cmd_with_literals("LIST \"\" \"*\"")?;
    sess.logout();

    let mut folders = Vec::new();
    for entry in entries {
        let Some((attrs_upper, path_raw)) = parse_imap_list_entry(&entry.line, &entry.literals) else {
            continue;
        };
        let decoded_name = decode_imap_utf7(&path_raw);
        let lower = decoded_name.to_ascii_lowercase();
        if (attrs_upper.contains("\\NOSELECT") || attrs_upper.contains("\\NONEXISTENT")) && lower != "inbox" {
            continue;
        }
        let short_name = decoded_name
            .rsplit(|c| c == '/' || c == '.')
            .next()
            .unwrap_or(&decoded_name)
            .to_string();

        let (special, label) = if lower == "inbox" {
            ("\\Inbox", "Boîte de réception".to_string())
        } else if attrs_upper.contains("\\SENT")
            || lower == "sent"
            || lower == "sent items"
            || lower == "sent messages"
            || lower.ends_with("/sent")
            || lower.ends_with(".sent")
            || lower.contains("envoy")
        {
            ("\\Sent", "Messages envoyés".to_string())
        } else if attrs_upper.contains("\\DRAFTS")
            || lower == "drafts"
            || lower.ends_with("/drafts")
            || lower.ends_with(".drafts")
            || lower.contains("brouillon")
        {
            ("\\Drafts", "Brouillons".to_string())
        } else if attrs_upper.contains("\\TRASH")
            || lower == "trash"
            || lower == "deleted"
            || lower == "deleted items"
            || lower == "deleted messages"
            || lower.ends_with("/trash")
            || lower.ends_with(".trash")
            || lower.contains("corbeille")
            || lower.contains("éléments supprimés")
        {
            ("\\Trash", "Corbeille".to_string())
        } else if attrs_upper.contains("\\JUNK")
            || lower == "spam"
            || lower == "junk"
            || lower == "junk email"
            || lower.contains("indesir")
            || lower.contains("indésir")
        {
            ("\\Junk", "Indésirables".to_string())
        } else if attrs_upper.contains("\\ARCHIVE") || lower == "archive" || lower == "archives" {
            ("\\Archive", "Archives".to_string())
        } else {
            ("", short_name)
        };
        folders.push(MailFolder { path: path_raw, name: label, special_use: special.into() });
    }
    if folders.is_empty() {
        folders.push(MailFolder { path: "INBOX".into(), name: "Boîte de réception".into(), special_use: "\\Inbox".into() });
    }
    folders.sort_by(|a, b| {
        let rank = |s: &str| match s {
            "\\Inbox" => 0,
            "\\Drafts" => 1,
            "\\Sent" => 2,
            "\\Junk" => 3,
            "\\Archive" => 4,
            "\\Trash" => 5,
            _ => 6,
        };
        rank(&a.special_use)
            .cmp(&rank(&b.special_use))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(folders)
}

fn escape_imap_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

pub fn fetch_folder_messages(account_id: &str, folder: &str, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    let cache_name = format!("mail-cache/{}_{}.json", account_id, folder.replace(|c: char| !c.is_ascii_alphanumeric(), "_"));
    let cache_path = store::get_appdata_root().join(&cache_name);
    let (acc, pass) = find_account_with_pass(account_id)?;

    let res: Result<Vec<MailMessageDto>, String> = (|| {
        let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
        let sel_lines = sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
        let mut exists: usize = 0;
        for l in sel_lines {
            if l.to_ascii_uppercase().contains(" EXISTS") {
                if let Some(num) = l.split_whitespace().nth(1).and_then(|s| s.parse::<usize>().ok()) {
                    exists = num;
                }
            }
        }
        if exists == 0 {
            sess.logout();
            return Ok(vec![]);
        }
        let take_n = limit.max(1).min(50);
        let start = exists.saturating_sub(take_n - 1).max(1);

        let batch_cmd = format!(
            "FETCH {}:{} (UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.3072>)",
            start, exists
        );
        let entries = match sess.cmd_with_literals(&batch_cmd) {
            Ok(rows) => rows,
            Err(_) => {
                // Fallback for minimal IMAP servers that disallow BODY.PEEK[TEXT]<0.N> or BODYSTRUCTURE in batch
                sess.cmd_with_literals(&format!("FETCH {}:{} (UID FLAGS BODY.PEEK[HEADER])", start, exists))?
            }
        };

        let mut out = Vec::new();
        for entry in entries {
            let line_upper = entry.line.to_ascii_uppercase();
            let uid_opt = line_upper
                .find("UID ")
                .and_then(|pos| {
                    let digits: String = entry.line[pos + 4..].chars().take_while(|c| c.is_ascii_digit()).collect();
                    digits.parse::<u32>().ok()
                });
            let Some(uid) = uid_opt else {
                continue;
            };
            let seen = line_upper.contains("\\SEEN");
            let flagged = line_upper.contains("\\FLAGGED");
            let header_bytes = entry
                .literals
                .iter()
                .find(|(k, _)| k.contains("BODY[HEADER") || k.contains("RFC822.HEADER"))
                .map(|(_, b)| b.as_slice())
                .unwrap_or(&[]);
            let text_bytes = entry
                .literals
                .iter()
                .find(|(k, _)| k.contains("BODY[TEXT"))
                .map(|(_, b)| b.as_slice())
                .unwrap_or(&[]);

            let mut combined_sample = Vec::with_capacity(header_bytes.len() + text_bytes.len() + 4);
            combined_sample.extend_from_slice(header_bytes);
            if !header_bytes.ends_with(b"\n") {
                combined_sample.extend_from_slice(b"\r\n");
            }
            combined_sample.extend_from_slice(b"\r\n");
            combined_sample.extend_from_slice(text_bytes);

            let mut dto = parse_raw_email_bytes(&combined_sample, folder, uid, false);
            dto.seen = seen;
            dto.flagged = flagged;
            if line_upper.contains("\"ATTACHMENT\"")
                || String::from_utf8_lossy(header_bytes).to_ascii_lowercase().contains("multipart/mixed")
            {
                dto.has_attachments = true;
            }
            out.push(dto);
        }
        out.reverse();
        sess.logout();
        Ok(out)
    })();

    match res {
        Ok(list) => {
            if let Some(parent) = cache_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(txt) = serde_json::to_string_pretty(&list) {
                let _ = fs::write(&cache_path, txt);
            }
            Ok(list)
        }
        Err(err) => {
            if err.contains("Mot de passe") || err.contains("refusé") || err.contains("OAuth2") {
                return Err(err);
            }
            if let Ok(txt) = fs::read_to_string(&cache_path) {
                if let Ok(cached) = serde_json::from_str::<Vec<MailMessageDto>>(&txt) {
                    return Ok(cached);
                }
            }
            Err(err)
        }
    }
}

pub fn fetch_message_body(account_id: &str, folder: &str, uid: u32) -> Result<MailMessageDto, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
    sess.stream.set_read_timeout(Duration::from_secs(60));
    let entries = sess
        .cmd_with_literals(&format!("UID FETCH {} (FLAGS BODY.PEEK[])", uid))
        .map_err(|e| format!("Impossible de télécharger le message : {}", e))?;
    sess.stream.set_read_timeout(Duration::from_secs(25));

    let mut flagged = false;
    let mut raw_opt: Option<Vec<u8>> = None;
    for entry in entries {
        if entry.line.to_ascii_uppercase().contains("\\FLAGGED") {
            flagged = true;
        }
        if raw_opt.is_none() {
            if let Some((_, bytes)) = entry
                .literals
                .iter()
                .find(|(k, _)| k.contains("BODY[]") || k.contains("RFC822"))
            {
                raw_opt = Some(bytes.clone());
            } else if let Some((_, bytes)) = entry.literals.iter().max_by_key(|(_, b)| b.len()) {
                raw_opt = Some(bytes.clone());
            }
        }
    }
    let raw = raw_opt.ok_or_else(|| "Ce message n’existe plus sur le serveur ou est vide.".to_string())?;
    let _ = sess.cmd(&format!("UID STORE {} +FLAGS (\\Seen)", uid));
    sess.logout();
    let mut dto = parse_raw_email_bytes(&raw, folder, uid, true);
    dto.seen = true;
    dto.flagged = flagged;
    Ok(dto)
}

fn strip_tag_block(input: &str, open_tag: &str, close_tag: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        if let Some(start) = lower.find(open_tag) {
            out.push_str(&rest[..start]);
            let after = &rest[start..];
            let after_low = &lower[start..];
            if let Some(end_rel) = after_low.find(close_tag) {
                rest = &after[end_rel + close_tag.len()..];
            } else {
                break;
            }
        } else {
            out.push_str(rest);
            break;
        }
    }
    out
}

fn decode_html_entities(s: &str) -> String {
    let basic = s
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&eacute;", "é")
        .replace("&egrave;", "è")
        .replace("&ecirc;", "ê")
        .replace("&agrave;", "à")
        .replace("&ccedil;", "ç");
    let mut out = String::with_capacity(basic.len());
    let mut rest = basic.as_str();
    while let Some(amp) = rest.find("&#") {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 2..];
        if let Some(semi) = after.find(';').filter(|&pos| pos > 0 && pos <= 8) {
            let num_str = &after[..semi];
            let code = if let Some(hex_str) = num_str.strip_prefix('x').or_else(|| num_str.strip_prefix('X')) {
                u32::from_str_radix(hex_str, 16).ok()
            } else {
                num_str.parse::<u32>().ok()
            };
            if let Some(ch) = code.and_then(char::from_u32) {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push_str("&#");
        rest = after;
    }
    out.push_str(rest);
    out
}

pub(crate) fn html_to_plain_text(html: &str) -> String {
    let cleaned = strip_tag_block(html, "<style", "</style>");
    let cleaned = strip_tag_block(&cleaned, "<script", "</script>");
    let cleaned = strip_tag_block(&cleaned, "<head", "</head>");
    let cleaned = strip_tag_block(&cleaned, "<!--", "-->");

    let mut plain = String::with_capacity(cleaned.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in cleaned.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let tag_low = tag_buf.trim().to_ascii_lowercase();
                let name = tag_low.split_whitespace().next().unwrap_or("").trim_start_matches('/');
                if matches!(name, "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "blockquote") {
                    plain.push('\n');
                }
                tag_buf.clear();
            } else if tag_buf.len() < 128 {
                tag_buf.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else {
            plain.push(ch);
        }
    }
    decode_html_entities(&plain)
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn replace_cid_ignore_case(html: &str, cid: &str, data_uri: &str) -> (String, bool) {
    let target = format!("cid:{}", cid);
    let target_low = target.to_ascii_lowercase();
    let html_low = html.to_ascii_lowercase();
    if !html_low.contains(&target_low) {
        return (html.to_string(), false);
    }
    let mut out = String::with_capacity(html.len() + data_uri.len());
    let mut last = 0;
    let mut matched = false;
    while let Some(pos) = html_low[last..].find(&target_low) {
        let abs = last + pos;
        let after_idx = abs + target.len();
        let next_ch = html[after_idx..].chars().next();
        if matches!(next_ch, None | Some('"') | Some('\'') | Some(')') | Some(' ') | Some('>')) {
            out.push_str(&html[last..abs]);
            out.push_str(data_uri);
            last = after_idx;
            matched = true;
        } else {
            out.push_str(&html[last..abs + 4]);
            last = abs + 4;
        }
    }
    out.push_str(&html[last..]);
    (out, matched)
}

pub fn parse_raw_email_bytes(raw: &[u8], folder: &str, uid: u32, include_body: bool) -> MailMessageDto {
    let parsed = MessageParser::default().parse(raw);
    if let Some(msg) = parsed {
        let from = msg.from().and_then(|a| a.first()).map(|addr| {
            match (addr.name(), addr.address()) {
                (Some(n), Some(e)) => format!("{} <{}>", n, e),
                (None, Some(e)) => e.to_string(),
                _ => "(Inconnu)".into(),
            }
        }).unwrap_or_else(|| "(Inconnu)".into());

        let to = msg.to().map(|a| {
            a.iter().filter_map(|x| x.address()).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default();

        let cc = msg.cc().map(|a| {
            a.iter().filter_map(|x| x.address()).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default();

        let subject = msg.subject().unwrap_or("(Sans objet)").to_string();
        let date = msg.date().map(|d| d.to_rfc3339()).unwrap_or_else(|| chrono::Utc::now().to_rfc3339());

        let mut text = msg.body_text(0).map(|s| s.replace('\u{00a0}', " ")).unwrap_or_default();
        let mut html = msg.body_html(0).map(|s| s.to_string()).unwrap_or_default();

        if text.trim().is_empty() && !html.trim().is_empty() {
            text = html_to_plain_text(&html);
        }

        let mut attachments = Vec::new();
        let mut has_attachments = false;

        for (idx, att) in msg.attachments().enumerate() {
            let data = att.contents();
            let ctype = att
                .content_type()
                .map(|ct| format!("{}/{}", ct.c_type, ct.c_subtype.as_deref().unwrap_or("octet-stream")))
                .unwrap_or_else(|| "application/octet-stream".into());

            if include_body && !html.is_empty() {
                if let Some(cid_raw) = att.content_id() {
                    let cid = cid_raw.trim().trim_start_matches('<').trim_end_matches('>');
                    if !cid.is_empty() {
                        let data_uri = format!("data:{};base64,{}", ctype, B64.encode(data));
                        let (next_html, replaced) = replace_cid_ignore_case(&html, cid, &data_uri);
                        html = next_html;
                        if replaced {
                            continue;
                        }
                    }
                }
            } else if att.content_id().is_some() && ctype.starts_with("image/") && att.attachment_name().is_none() {
                continue;
            }

            has_attachments = true;
            if include_body {
                attachments.push(MailAttachmentDto {
                    idx,
                    filename: att.attachment_name().unwrap_or("piece-jointe").to_string(),
                    content_type: ctype,
                    size: data.len(),
                    content_base64: B64.encode(data),
                });
            }
        }

        let snippet: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(140)
            .collect();

        MailMessageDto {
            uid,
            folder: folder.into(),
            seen: true,
            flagged: false,
            from,
            to,
            cc,
            subject,
            date,
            snippet,
            html: if include_body { html } else { String::new() },
            text: if include_body { text } else { String::new() },
            has_attachments,
            attachments,
        }
    } else {
        let lossy = String::from_utf8_lossy(raw).to_string();
        MailMessageDto {
            uid, folder: folder.into(), seen: true, flagged: false,
            from: "(Inconnu)".into(), to: String::new(), cc: String::new(),
            subject: "(Message illisible)".into(), date: chrono::Utc::now().to_rfc3339(),
            snippet: String::new(), html: String::new(), text: if include_body { lossy } else { String::new() },
            has_attachments: false,
            attachments: vec![],
        }
    }
}

pub fn parse_eml_file(file_path: &str) -> Result<MailMessageDto, String> {
    let bytes = fs::read(file_path).map_err(|e| e.to_string())?;
    Ok(parse_raw_email_bytes(&bytes, "EML", chrono::Utc::now().timestamp() as u32, true))
}

pub fn send_mail(account_id: &str, payload: SendMailPayload) -> Result<String, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let default_from = if acc.name.is_empty() || acc.name.eq_ignore_ascii_case(&acc.email) {
        acc.email.clone()
    } else {
        format!("{} <{}>", acc.name, acc.email)
    };
    let from_str = if !payload.from_override.trim().is_empty() {
        payload.from_override.trim().to_string()
    } else {
        default_from.clone()
    };
    let from_mb: lettre::message::Mailbox = from_str.parse().map_err(|e| format!("Adresse expéditeur invalide : {}", e))?;

    let mut builder = Message::builder().from(from_mb.clone()).subject(payload.subject);
    if !payload.from_override.trim().is_empty() {
        if let Ok(sender_mb) = default_from.parse::<lettre::message::Mailbox>() {
            builder = builder.sender(sender_mb);
        }
    }

    let mut to_count = 0usize;
    for raw_addr in payload.to.split(|c| c == ',' || c == ';') {
        let addr = raw_addr.trim();
        if addr.is_empty() { continue; }
        let mb: lettre::message::Mailbox = addr.parse().map_err(|e| format!("Adresse destinataire invalide ({}) : {}", addr, e))?;
        builder = builder.to(mb);
        to_count += 1;
    }
    if to_count == 0 {
        return Err("Veuillez indiquer au moins un destinataire valide.".into());
    }
    for raw_addr in payload.cc.split(|c| c == ',' || c == ';') {
        let addr = raw_addr.trim();
        if !addr.is_empty() {
            if let Ok(mb) = addr.parse() { builder = builder.cc(mb); }
        }
    }
    for raw_addr in payload.bcc.split(|c| c == ',' || c == ';') {
        let addr = raw_addr.trim();
        if !addr.is_empty() {
            if let Ok(mb) = addr.parse() { builder = builder.bcc(mb); }
        }
    }
    let reply_addr = if !payload.reply_to.trim().is_empty() { payload.reply_to.trim() } else { acc.reply_to.trim() };
    if !reply_addr.is_empty() {
        if let Ok(mb) = reply_addr.parse() { builder = builder.reply_to(mb); }
    }
    if payload.priority == "high" {
        builder = builder.raw_header(lettre::message::header::HeaderValue::new(
            lettre::message::header::HeaderName::new_from_ascii_str("Importance"),
            "High".to_string(),
        ));
    } else if payload.priority == "low" {
        builder = builder.raw_header(lettre::message::header::HeaderValue::new(
            lettre::message::header::HeaderName::new_from_ascii_str("Importance"),
            "Low".to_string(),
        ));
    }
    if payload.request_read_receipt {
        builder = builder.raw_header(lettre::message::header::HeaderValue::new(
            lettre::message::header::HeaderName::new_from_ascii_str("Disposition-Notification-To"),
            from_mb.to_string(),
        ));
    }

    let has_html = !payload.html.trim().is_empty();
    let email = if payload.attachment_paths.is_empty() {
        if has_html {
            let alt = MultiPart::alternative()
                .singlepart(SinglePart::plain(payload.text))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(payload.html));
            builder.multipart(alt).map_err(|e| e.to_string())?
        } else {
            builder.body(payload.text).map_err(|e| e.to_string())?
        }
    } else {
        let mut mp = if has_html {
            let alt = MultiPart::alternative()
                .singlepart(SinglePart::plain(payload.text))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(payload.html));
            MultiPart::mixed().multipart(alt)
        } else {
            MultiPart::mixed().singlepart(SinglePart::plain(payload.text))
        };
        for p_str in &payload.attachment_paths {
            if let Ok(bytes) = fs::read(p_str) {
                let fname = Path::new(p_str).file_name().and_then(|s| s.to_str()).unwrap_or("fichier").to_string();
                let ct = "application/octet-stream".parse().unwrap();
                mp = mp.singlepart(Attachment::new(fname).body(bytes, ct));
            }
        }
        builder.multipart(mp).map_err(|e| e.to_string())?
    };

    let mailer = build_smtp_transport(&acc.smtp_host, acc.smtp_port, acc.smtp_secure, &acc.email, &pass, &acc.auth_type)?;
    mailer.send(&email).map_err(|e| format!("Erreur lors de l’envoi du message : {}", e))?;
    Ok("sent".into())
}

pub fn delete_message(account_id: &str, folder: &str, uid: u32) -> Result<bool, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
    sess.cmd(&format!("UID STORE {} +FLAGS (\\Deleted)", uid))?;
    let _ = sess.cmd("EXPUNGE");
    sess.logout();
    Ok(true)
}

pub fn toggle_flag(account_id: &str, folder: &str, uid: u32, flagged: bool) -> Result<bool, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
    let op = if flagged { "+FLAGS" } else { "-FLAGS" };
    sess.cmd(&format!("UID STORE {} {} (\\Flagged)", uid, op))?;
    sess.logout();
    Ok(true)
}

pub fn set_seen(account_id: &str, folder: &str, uid: u32, seen: bool) -> Result<bool, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
    let op = if seen { "+FLAGS" } else { "-FLAGS" };
    sess.cmd(&format!("UID STORE {} {} (\\Seen)", uid, op))?;
    sess.logout();
    Ok(true)
}

pub fn move_message(account_id: &str, from_folder: &str, to_folder: &str, uid: u32) -> Result<bool, String> {
    if from_folder == to_folder {
        return Ok(true);
    }
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(from_folder)))?;
    sess.cmd(&format!("UID COPY {} \"{}\"", uid, escape_imap_string(to_folder)))?;
    sess.cmd(&format!("UID STORE {} +FLAGS (\\Deleted)", uid))?;
    let _ = sess.cmd("EXPUNGE");
    sess.logout();
    Ok(true)
}

pub fn create_folder(account_id: &str, folder_name: &str) -> Result<bool, String> {
    let clean = folder_name.trim();
    if clean.is_empty() {
        return Err("Nom de dossier vide.".into());
    }
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("CREATE \"{}\"", escape_imap_string(clean)))?;
    sess.logout();
    Ok(true)
}

/// Opens the system default browser for OAuth2 authorization, catches the redirect on localhost,
/// and exchanges the authorization code for an OAuth2 access token.
pub fn oauth_browser_login(provider: &str, client_id: &str, client_secret: &str) -> Result<String, String> {
    let cid = client_id.trim();
    if cid.is_empty() {
        return Err("CLIENT_ID_REQUIRED".into());
    }
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Impossible d’ouvrir le port de retour local : {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{}/callback", port);

    let auth_url = if provider == "hotmail" || provider == "outlook" {
        format!(
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id={}&redirect_uri={}&response_type=code&scope=https%3A%2F%2Foutlook.office.com%2FIMAP.AccessAsUser.All%20https%3A%2F%2Foutlook.office.com%2FSMTP.Send%20offline_access",
            cid, redirect_uri
        )
    } else {
        format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope=https%3A%2F%2Fmail.google.com%2F&access_type=offline&prompt=consent",
            cid, redirect_uri
        )
    };

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &auth_url])
            .creation_flags(0x08000000)
            .spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&auth_url).spawn();
    }

    let (mut stream, _) = listener.accept().map_err(|e| format!("Délai d’attente dépassé : {}", e))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).unwrap_or(0);
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let target = first_line.split_whitespace().nth(1).unwrap_or("");

    let code = target
        .split_once("code=")
        .map(|(_, rest)| rest.split('&').next().unwrap_or("").to_string())
        .unwrap_or_default();

    let html_resp = if code.is_empty() {
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<html><body style='font-family:Segoe UI,sans-serif;text-align:center;padding:60px;background:#0f172a;color:#f8fafc;'><h2>❌ Autorisation annulée</h2><p>Vous pouvez fermer cet onglet.</p></body></html>"
    } else {
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<html><body style='font-family:Segoe UI,sans-serif;text-align:center;padding:60px;background:#0f172a;color:#f8fafc;'><h2 style='color:#34d399;'>✅ Autorisation réussie !</h2><p>Votre messagerie est connectée. Vous pouvez fermer cet onglet et revenir dans <strong>Toolityy Suite</strong>.</p></body></html>"
    };
    let _ = stream.write_all(html_resp.as_bytes());
    let _ = stream.flush();

    if code.is_empty() {
        return Err("Autorisation refusée ou annulée dans le navigateur.".into());
    }

    let (token_host, token_path) = if provider == "hotmail" || provider == "outlook" {
        ("login.microsoftonline.com", "/common/oauth2/v2.0/token")
    } else {
        ("oauth2.googleapis.com", "/token")
    };

    let mut body = format!(
        "code={}&client_id={}&redirect_uri={}&grant_type=authorization_code",
        code, cid, redirect_uri
    );
    let csec = client_secret.trim();
    if !csec.is_empty() {
        body.push_str(&format!("&client_secret={}", csec));
    }

    let tcp = TcpStream::connect((token_host, 443))
        .map_err(|e| format!("Connexion au serveur OAuth impossible : {}", e))?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(15)));
    let connector = TlsConnector::new().map_err(|e| e.to_string())?;
    let mut tls = connector.connect(token_host, tcp).map_err(|e| e.to_string())?;
    let http_req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        token_path, token_host, body.len(), body
    );
    tls.write_all(http_req.as_bytes()).map_err(|e| e.to_string())?;
    let mut resp_raw = Vec::new();
    let _ = tls.read_to_end(&mut resp_raw);
    let resp_str = String::from_utf8_lossy(&resp_raw);
    let json_start = resp_str.find('{').ok_or_else(|| "Réponse OAuth invalide.".to_string())?;
    let json_end = resp_str.rfind('}').ok_or_else(|| "Réponse OAuth incomplète.".to_string())?;
    let json: serde_json::Value = serde_json::from_str(&resp_str[json_start..=json_end])
        .map_err(|e| format!("Réponse OAuth illisible : {}", e))?;
    let token = json.get("access_token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if token.is_empty() {
        let err_desc = json.get("error_description").and_then(|v| v.as_str()).unwrap_or("token vide");
        return Err(format!("Le serveur OAuth a refusé l’échange ({}).", err_desc));
    }
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn test_parse_imap_list_with_spaces_quotes_and_literals() {
        let r1 = parse_imap_list_entry(r#"* LIST (\HasNoChildren \Sent) "/" "[Gmail]/Messages envoy&AOk-s""#, &[]);
        assert_eq!(
            r1,
            Some(("\\HASNOCHILDREN \\SENT".into(), "[Gmail]/Messages envoy&AOk-s".into()))
        );

        let r2 = parse_imap_list_entry(r#"* LIST (\HasNoChildren) NIL "Sent Items""#, &[]);
        assert_eq!(r2, Some(("\\HASNOCHILDREN".into(), "Sent Items".into())));

        let r3 = parse_imap_list_entry(
            r#"* LIST (\HasNoChildren \Drafts) "/" {10}"#,
            &[("\"/\"".into(), b"Brouillons".to_vec())],
        );
        assert_eq!(r3, Some(("\\HASNOCHILDREN \\DRAFTS".into(), "Brouillons".into())));
    }

    #[test]
    fn test_parse_trailing_literal_ignores_midline_braces() {
        assert_eq!(
            parse_trailing_literal_len("* 42 FETCH (UID 101 BODY[HEADER] {245}"),
            Some((245, "BODY[HEADER]".into()))
        );
        assert_eq!(
            parse_trailing_literal_len("* 42 FETCH (UID 101 BODY[TEXT]<0> {812+}"),
            Some((812, "BODY[TEXT]<0>".into()))
        );
        assert_eq!(parse_trailing_literal_len("Subject: Note {123} importante"), None);
    }

    #[test]
    fn test_is_tagged_ok_exact_tag_match() {
        assert_eq!(is_tagged_ok("A0001 OK Completed\r\n", "A0001"), Some(Ok(())));
        assert_eq!(is_tagged_ok("A00010 OK Completed\r\n", "A0001"), None);
        assert!(is_tagged_ok("A0002 NO Folder does not look OK", "A0002").unwrap().is_err());
    }

    #[test]
    fn test_html_only_email_and_cid_resolution() {
        let raw = concat!(
            "From: Alice <alice@example.com>\r\n",
            "To: bob@example.com\r\n",
            "Subject: Facture Toolityy\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/mixed; boundary=\"MIX\"\r\n\r\n",
            "--MIX\r\n",
            "Content-Type: multipart/related; boundary=\"REL\"\r\n\r\n",
            "--REL\r\n",
            "Content-Type: text/html; charset=utf-8\r\n\r\n",
            "<html><style>body{color:red}</style><body><p>Bonjour&nbsp;<strong>Jean</strong></p><img src=\"cid:logo123\"></body></html>\r\n",
            "--REL\r\n",
            "Content-Type: image/png\r\n",
            "Content-ID: <logo123>\r\n",
            "Content-Transfer-Encoding: base64\r\n\r\n",
            "iVBORw0KGgo=\r\n",
            "--REL--\r\n",
            "--MIX\r\n",
            "Content-Type: application/pdf; name=\"facture.pdf\"\r\n",
            "Content-Disposition: attachment; filename=\"facture.pdf\"\r\n",
            "Content-Transfer-Encoding: base64\r\n\r\n",
            "JVBERi0xLjQ=\r\n",
            "--MIX--\r\n"
        );
        let dto = parse_raw_email_bytes(raw.as_bytes(), "INBOX", 77, true);
        assert_eq!(dto.subject, "Facture Toolityy");
        assert!(dto.snippet.contains("Bonjour Jean"), "snippet was: {}", dto.snippet);
        assert!(dto.text.contains("Bonjour Jean"));
        assert!(dto.html.contains("data:image/png;base64,iVBORw0KGgo="));
        assert!(dto.has_attachments);
        assert_eq!(dto.attachments.len(), 1);
        assert_eq!(dto.attachments[0].filename, "facture.pdf");

        let list_dto = parse_raw_email_bytes(raw.as_bytes(), "INBOX", 77, false);
        assert!(list_dto.has_attachments);
        assert!(list_dto.snippet.contains("Bonjour Jean"));
        assert!(list_dto.html.is_empty());
    }

    #[test]
    fn test_mock_imap_latin1_and_multiline_literal_session() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(sock.try_clone().unwrap());
            sock.write_all(b"* OK [CAPABILITY IMAP4rev1] Mock Ready\r\n").unwrap();

            loop {
                let mut cmd = String::new();
                if reader.read_line(&mut cmd).unwrap_or(0) == 0 {
                    break;
                }
                let tag = cmd.split_whitespace().next().unwrap_or("A0");
                let upper = cmd.to_ascii_uppercase();
                if upper.contains("CAPABILITY") {
                    sock.write_all(b"* CAPABILITY IMAP4rev1\r\n").unwrap();
                    sock.write_all(format!("{} OK CAPABILITY completed\r\n", tag).as_bytes()).unwrap();
                } else if upper.contains("LOGIN") {
                    sock.write_all(format!("{} OK Logged in\r\n", tag).as_bytes()).unwrap();
                } else if upper.contains("LIST") {
                    // Send a Latin-1 byte (0xe9) safely inside an untagged LIST line to verify lossy reading never errors
                    let mut raw_list = b"* LIST (\\HasNoChildren \\Sent) \"/\" \"Messages envoy\xe9s\"\r\n".to_vec();
                    raw_list.extend_from_slice(format!("{} OK LIST done\r\n", tag).as_bytes());
                    sock.write_all(&raw_list).unwrap();
                } else if upper.contains("UID FETCH") {
                    let body = b"Subject: Test {42} non-utf8 \xe9\r\n\r\nCorps";
                    let header = format!("* 1 FETCH (UID 501 FLAGS (\\Seen \\Flagged) BODY[] {{{}}}\r\n", body.len());
                    sock.write_all(header.as_bytes()).unwrap();
                    sock.write_all(body).unwrap();
                    sock.write_all(b")\r\n").unwrap();
                    sock.write_all(format!("{} OK FETCH done\r\n", tag).as_bytes()).unwrap();
                } else {
                    sock.write_all(format!("{} OK done\r\n", tag).as_bytes()).unwrap();
                    if upper.contains("LOGOUT") {
                        break;
                    }
                }
            }
        });

        let mut sess = ImapSession::connect("127.0.0.1", port, false, "user@test", "secret", "password").unwrap();
        let list_entries = sess.cmd_with_literals("LIST \"\" \"*\"").unwrap();
        assert_eq!(list_entries.len(), 1);
        let (_, mbox) = parse_imap_list_entry(&list_entries[0].line, &list_entries[0].literals).unwrap();
        assert!(mbox.starts_with("Messages envoy"));

        let fetch_entries = sess.cmd_with_literals("UID FETCH 501 (FLAGS BODY.PEEK[])").unwrap();
        assert_eq!(fetch_entries.len(), 1);
        assert_eq!(fetch_entries[0].literals.len(), 1);
        assert!(fetch_entries[0].literals[0].1.starts_with(b"Subject: Test {42}"));
        sess.logout();
        handle.join().unwrap();
    }
}
