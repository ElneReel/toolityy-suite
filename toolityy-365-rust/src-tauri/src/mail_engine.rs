use crate::store;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{SmtpConnection, Tls, TlsParameters};
use lettre::transport::smtp::commands::{Data, Mail, Rcpt};
use lettre::transport::smtp::extension::{ClientId, Extension, MailBodyParameter, MailParameter};
use lettre::{Message, SmtpTransport};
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
    #[serde(default, rename = "replyTo")]
    pub reply_to: String,
    #[serde(default, rename = "messageId")]
    pub message_id: String,
    /// Conversation so far, to be repeated in an answer.
    #[serde(default)]
    pub references: String,
    /// Text of the invitation carried by the message, if any.
    #[serde(default)]
    pub calendar: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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
    #[serde(default, rename = "inReplyTo")]
    pub in_reply_to: String,
    #[serde(default)]
    pub references: String,
    /// Answer to an invitation (text/calendar) and its method.
    #[serde(default)]
    pub calendar: String,
    #[serde(default, rename = "calendarMethod")]
    pub calendar_method: String,
    /// Fixed by the queue, so that a message can be recognised later.
    #[serde(default, rename = "messageId")]
    pub message_id: String,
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
    if acc.auth_type == "oauth2" {
        let token = usable_token(&acc, &pass)?;
        return Ok((acc, token));
    }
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
    /// Final line of the last successful command.
    last_ok: String,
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
            last_ok: String::new(),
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
        self.read_answer(&tag)
    }

    /// A command that ends with raw bytes (`{n}`), such as APPEND or an accented search.
    fn cmd_sending(&mut self, command: &str, data: &[u8]) -> Result<Vec<ImapEntry>, String> {
        self.tag_seq += 1;
        let tag = format!("A{:04}", self.tag_seq);
        self.stream.write_all_flush(format!("{} {} {{{}}}\r\n", tag, command, data.len()).as_bytes())?;
        loop {
            let line = self.stream.read_raw_line()?.ok_or("Connexion interrompue par le serveur.")?;
            let line = String::from_utf8_lossy(&line).into_owned();
            if line.starts_with('+') {
                break;
            }
            if is_tagged_ok(&line, &tag).is_some() {
                return Err(line.trim().to_string());
            }
        }
        self.stream.write_all_flush(data)?;
        self.stream.write_all_flush(b"\r\n")?;
        self.read_answer(&tag)
    }

    fn read_answer(&mut self, tag: &str) -> Result<Vec<ImapEntry>, String> {
        let mut entries = Vec::new();
        loop {
            let Some(first_raw) = self.stream.read_raw_line()? else {
                return Err("Connexion interrompue par le serveur.".into());
            };
            let first_line = String::from_utf8_lossy(&first_raw).into_owned();
            if let Some(done) = is_tagged_ok(&first_line, tag) {
                match done {
                    Ok(()) => {
                        self.last_ok = first_line;
                        return Ok(entries);
                    }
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
        // A browser sign-in is stored as a whole; the server wants its short-lived part.
        read_bundle(&acc.password).map(|b| b.access).unwrap_or_else(|| acc.password.clone())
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
    let folders = folders_of(&mut sess);
    sess.logout();
    folders
}

fn folders_of(sess: &mut ImapSession) -> Result<Vec<MailFolder>, String> {
    let entries = sess.cmd_with_literals("LIST \"\" \"*\"")?;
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

fn open_account(account_id: &str) -> Result<ImapSession, String> {
    let (acc, pass) = find_account_with_pass(account_id)?;
    ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)
}

fn select(sess: &mut ImapSession, folder: &str) -> Result<usize, String> {
    let lines = sess.cmd(&format!("SELECT \"{}\"", escape_imap_string(folder)))?;
    Ok(lines
        .iter()
        .filter(|l| l.to_ascii_uppercase().contains(" EXISTS"))
        .filter_map(|l| l.split_whitespace().nth(1).and_then(|s| s.parse().ok()))
        .last()
        .unwrap_or(0))
}

const FETCH_ITEMS: &str = "(UID FLAGS BODYSTRUCTURE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.3072>)";

/// `set` is a set of positions, or of UIDs when `by_uid`.
fn fetch_summaries(sess: &mut ImapSession, folder: &str, set: &str, by_uid: bool) -> Result<Vec<MailMessageDto>, String> {
    let verb = if by_uid { "UID FETCH" } else { "FETCH" };
    let entries = match sess.cmd_with_literals(&format!("{} {} {}", verb, set, FETCH_ITEMS)) {
        Ok(rows) => rows,
        // Fallback for minimal IMAP servers that disallow BODY.PEEK[TEXT]<0.N> or BODYSTRUCTURE in batch
        Err(_) => sess.cmd_with_literals(&format!("{} {} (UID FLAGS BODY.PEEK[HEADER])", verb, set))?,
    };
    let mut out: Vec<MailMessageDto> = entries.iter().filter_map(|e| summary_of(e, folder)).collect();
    out.sort_by(|a, b| b.uid.cmp(&a.uid));
    Ok(out)
}

fn uid_of(line: &str) -> Option<u32> {
    let pos = line.to_ascii_uppercase().find("UID ")?;
    line[pos + 4..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok()
}

fn summary_of(entry: &ImapEntry, folder: &str) -> Option<MailMessageDto> {
    let line_upper = entry.line.to_ascii_uppercase();
    let uid = uid_of(&entry.line)?;
    if line_upper.contains("\\DELETED") {
        return None;
    }
    let part = |names: &[&str]| entry.literals.iter().find(|(k, _)| names.iter().any(|n| k.contains(n))).map(|(_, b)| b.as_slice()).unwrap_or(&[]);
    let header_bytes = part(&["BODY[HEADER", "RFC822.HEADER"]);
    let text_bytes = part(&["BODY[TEXT"]);
    let mut sample = Vec::with_capacity(header_bytes.len() + text_bytes.len() + 4);
    sample.extend_from_slice(header_bytes);
    if !header_bytes.ends_with(b"\n") {
        sample.extend_from_slice(b"\r\n");
    }
    sample.extend_from_slice(b"\r\n");
    sample.extend_from_slice(text_bytes);
    let mut dto = parse_raw_email_bytes(&sample, folder, uid, false);
    dto.seen = line_upper.contains("\\SEEN");
    dto.flagged = line_upper.contains("\\FLAGGED");
    if line_upper.contains("\"ATTACHMENT\"") || String::from_utf8_lossy(header_bytes).to_ascii_lowercase().contains("multipart/mixed") {
        dto.has_attachments = true;
    }
    Some(dto)
}

/// The messages just before `before_uid`, newest first.
pub fn fetch_older(account_id: &str, folder: &str, before_uid: u32, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    let mut sess = open_account(account_id)?;
    select(&mut sess, folder)?;
    let uids = search_uids(&mut sess, &format!("UID 1:{}", before_uid.saturating_sub(1).max(1)), None)?;
    let set = newest(uids.into_iter().filter(|u| *u < before_uid).collect(), limit);
    let out = if set.is_empty() { vec![] } else { fetch_summaries(&mut sess, folder, &set, true)? };
    sess.logout();
    Ok(out)
}

fn newest(mut uids: Vec<u32>, limit: usize) -> String {
    uids.sort_unstable();
    uids.dedup();
    let from = uids.len().saturating_sub(limit.clamp(1, 200));
    uids[from..].iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",")
}

fn search_uids(sess: &mut ImapSession, criteria: &str, text: Option<&[u8]>) -> Result<Vec<u32>, String> {
    let rows = match text {
        Some(t) => sess.cmd_sending(&format!("UID SEARCH {}", criteria), t)?,
        None => sess.cmd_with_literals(&format!("UID SEARCH {}", criteria))?,
    };
    Ok(rows
        .iter()
        .filter(|r| r.line.to_ascii_uppercase().starts_with("* SEARCH"))
        .flat_map(|r| r.line.split_whitespace().skip(2).filter_map(|n| n.parse().ok()).collect::<Vec<u32>>())
        .collect())
}

/// Search made by the server, in the whole folder and not only in the messages shown.
pub fn search_messages(account_id: &str, folder: &str, query: &str, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    let q: String = query.chars().filter(|c| !c.is_control()).collect();
    let q = q.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let mut sess = open_account(account_id)?;
    select(&mut sess, folder)?;
    let uids = if q.is_ascii() {
        search_uids(&mut sess, &format!("TEXT \"{}\"", escape_imap_string(q)), None)?
    } else {
        search_uids(&mut sess, "CHARSET UTF-8 TEXT", Some(q.as_bytes())).map_err(|e| format!("Ce serveur ne sait pas chercher des lettres accentuées ({}).", e))?
    };
    let set = newest(uids, limit);
    let out = if set.is_empty() { vec![] } else { fetch_summaries(&mut sess, folder, &set, true)? };
    sess.logout();
    Ok(out)
}

pub fn fetch_folder_messages(account_id: &str, folder: &str, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    let cache_name = format!("mail-cache/{}_{}.json", account_id, folder.replace(|c: char| !c.is_ascii_alphanumeric(), "_"));
    let cache_path = store::get_appdata_root().join(&cache_name);
    let (acc, pass) = find_account_with_pass(account_id)?;

    let res: Result<Vec<MailMessageDto>, String> = (|| {
        let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
        let exists = select(&mut sess, folder)?;
        if exists == 0 {
            sess.logout();
            return Ok(vec![]);
        }
        let start = exists.saturating_sub(limit.clamp(1, 400) - 1).max(1);
        let out = fetch_summaries(&mut sess, folder, &format!("{}:{}", start, exists), false)?;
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
                (Some(n), Some(e)) => written_address(n, e),
                (None, Some(e)) => e.to_string(),
                _ => "(Inconnu)".into(),
            }
        }).unwrap_or_else(|| "(Inconnu)".into());
        let reply_to = msg.reply_to().map(|a| {
            a.iter().filter_map(|x| x.address()).collect::<Vec<_>>().join(", ")
        }).unwrap_or_default();
        let message_id = msg.message_id().map(|s| format!("<{}>", s)).unwrap_or_default();
        let mut thread: Vec<String> = Vec::new();
        for h in [msg.references(), msg.in_reply_to()] {
            for id in h.as_text_list().map(|l| l.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap_or_default() {
                let id = format!("<{}>", id);
                if !thread.contains(&id) {
                    thread.push(id);
                }
            }
        }
        let calendar = if include_body {
            msg.parts.iter()
                .find(|p| p.content_type().is_some_and(|c| {
                    let sub = c.c_subtype.as_deref().unwrap_or("");
                    (c.c_type.eq_ignore_ascii_case("text") && sub.eq_ignore_ascii_case("calendar"))
                        || (c.c_type.eq_ignore_ascii_case("application") && sub.eq_ignore_ascii_case("ics"))
                }))
                .map(|p| String::from_utf8_lossy(p.contents()).into_owned())
                .unwrap_or_default()
        } else {
            String::new()
        };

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
            reply_to,
            message_id,
            references: thread.join(" "),
            calendar,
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
            reply_to: String::new(), message_id: String::new(), references: String::new(), calendar: String::new(),
        }
    }
}

pub fn parse_eml_file(file_path: &str) -> Result<MailMessageDto, String> {
    let bytes = fs::read(file_path).map_err(|e| e.to_string())?;
    Ok(parse_raw_email_bytes(&bytes, "EML", chrono::Utc::now().timestamp() as u32, true))
}

// =========================================================================
// SENDING
// =========================================================================
/// Cuts a list of addresses, not the commas inside quoted names.
fn split_addresses(list: &str) -> Vec<String> {
    let (mut out, mut cur) = (Vec::new(), String::new());
    let (mut quoted, mut angle, mut escaped) = (false, false, false);
    for c in list.chars() {
        if escaped {
            escaped = false;
            cur.push(c);
            continue;
        }
        match c {
            '\\' if quoted => { escaped = true; cur.push(c); }
            '"' => { quoted = !quoted; cur.push(c); }
            '<' if !quoted => { angle = true; cur.push(c); }
            '>' if !quoted => { angle = false; cur.push(c); }
            ',' | ';' if !quoted && !angle => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

fn one_address(text: &str) -> Option<Mailbox> {
    let t = text.trim();
    if t.chars().any(|c| c.is_control()) {
        return None;
    }
    if let (Some(open), true) = (t.rfind('<'), t.ends_with('>')) {
        let addr = t[open + 1..t.len() - 1].trim().parse().ok()?;
        let raw = t[..open].trim();
        let name = match raw.strip_prefix('"').and_then(|r| r.strip_suffix('"')) {
            Some(q) => q.replace("\\\"", "\"").replace("\\\\", "\\"),
            None => raw.to_string(),
        };
        return Some(Mailbox::new(Some(name).filter(|n| !n.is_empty()), addr));
    }
    t.parse().ok().map(|a| Mailbox::new(None, a))
}

fn addresses(list: &str, field: &str) -> Result<Vec<Mailbox>, String> {
    split_addresses(list)
        .iter()
        .map(|a| one_address(a).ok_or_else(|| format!("Adresse invalide dans « {} » : {}. Rien n’a été envoyé.", field, a)))
        .collect()
}

/// A name with a comma must be quoted, or it would be read as two people.
fn written_address(name: &str, email: &str) -> String {
    if name.contains([',', ';', '<', '>', '"', '@']) {
        format!("\"{}\" <{}>", name.replace('\\', "\\\\").replace('"', "\\\""), email)
    } else {
        format!("{} <{}>", name, email)
    }
}

/// Images written inside the HTML (`data:`) are refused by most mail programs:
/// they become parts of the message, called by `cid:`.
fn take_inline_images(html: &str) -> (String, Vec<(String, String, Vec<u8>)>) {
    let (mut out, mut images, mut rest) = (String::with_capacity(html.len()), Vec::new(), html);
    while let Some(pos) = rest.find("data:image/") {
        let before = &rest[..pos];
        let quote = before.chars().last().unwrap_or(' ');
        let is_src = (quote == '"' || quote == '\'') && before[..before.len() - 1].trim_end().to_ascii_lowercase().ends_with("src=");
        let data = &rest[pos..];
        let end = if is_src { data.find(quote) } else { None };
        let found = end.and_then(|e| {
            let (head, b64) = data[..e].split_once(";base64,")?;
            let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            Some((e, head.trim_start_matches("data:").to_string(), B64.decode(clean).ok()?))
        });
        match found {
            Some((e, ctype, bytes)) => {
                let cid = format!("img{}.{:08x}@toolityy", images.len() + 1, rand::random::<u32>());
                out.push_str(before);
                out.push_str("cid:");
                out.push_str(&cid);
                images.push((cid, ctype, bytes));
                rest = &data[e..];
            }
            None => {
                out.push_str(&rest[..pos + 11]);
                rest = &rest[pos + 11..];
            }
        }
    }
    out.push_str(rest);
    (out, images)
}

fn type_of_file(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "zip" => "application/zip",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "ics" => "text/calendar",
        _ => "application/octet-stream",
    }
}

pub fn new_message_id(email: &str) -> String {
    let domain: String = email.rsplit('@').next().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect();
    format!("<{:032x}@{}>", rand::random::<u128>(), if domain.is_empty() { "toolityy.invalid" } else { &domain })
}

/// Every problem is an error here: a message must never leave without one of
/// its recipients or one of its files.
fn build_message(acc: &MailAccountStored, p: &SendMailPayload) -> Result<Message, String> {
    let own = Mailbox::new(
        Some(acc.name.trim().to_string()).filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case(&acc.email)),
        acc.email.trim().parse().map_err(|_| "L’adresse de votre compte est invalide.".to_string())?,
    );
    let other = p.from_override.trim();
    let from = if other.is_empty() { own.clone() } else { one_address(other).ok_or_else(|| format!("Adresse d’expéditeur invalide : {}", other))? };
    let mut b = Message::builder().from(from.clone()).subject(p.subject.replace(['\r', '\n'], " "));
    if !other.is_empty() {
        b = b.sender(own);
    }
    let to = addresses(&p.to, "À")?;
    if to.is_empty() {
        return Err("Veuillez indiquer au moins un destinataire valide.".into());
    }
    for m in to {
        b = b.to(m);
    }
    for m in addresses(&p.cc, "Copie")? {
        b = b.cc(m);
    }
    for m in addresses(&p.bcc, "Copie cachée")? {
        b = b.bcc(m);
    }
    let reply = if p.reply_to.trim().is_empty() { acc.reply_to.trim() } else { p.reply_to.trim() };
    for m in addresses(reply, "Répondre à")? {
        b = b.reply_to(m);
    }
    let ids = |s: &str| s.split_whitespace().filter(|i| i.starts_with('<') && i.ends_with('>')).collect::<Vec<_>>().join(" ");
    let (parent, thread) = (ids(&p.in_reply_to), ids(&p.references));
    if !parent.is_empty() {
        b = b.in_reply_to(parent.clone());
        b = b.references(if thread.split(' ').any(|i| i == parent) { thread } else { format!("{} {}", thread, parent).trim().to_string() });
    }
    b = b.message_id(Some(if p.message_id.is_empty() { new_message_id(&acc.email) } else { p.message_id.clone() }));
    let header = |name: &'static str, v: String| lettre::message::header::HeaderValue::new(lettre::message::header::HeaderName::new_from_ascii_str(name), v);
    match p.priority.as_str() {
        "high" => b = b.raw_header(header("Importance", "High".into())),
        "low" => b = b.raw_header(header("Importance", "Low".into())),
        _ => {}
    }
    if p.request_read_receipt {
        b = b.raw_header(header("Disposition-Notification-To", from.email.to_string()));
    }

    let has_html = !p.html.trim().is_empty();
    let text = if p.text.trim().is_empty() && has_html { html_to_plain_text(&p.html) } else { p.text.clone() };
    if !has_html && p.calendar.is_empty() && p.attachment_paths.is_empty() {
        return b.singlepart(SinglePart::plain(text)).map_err(|e| e.to_string());
    }
    let mut body = MultiPart::alternative().singlepart(SinglePart::plain(text));
    if has_html {
        let (html, images) = take_inline_images(&p.html);
        let part = SinglePart::html(html);
        body = if images.is_empty() {
            body.singlepart(part)
        } else {
            let mut related = MultiPart::related().singlepart(part);
            for (cid, ctype, bytes) in images {
                let ct = ContentType::parse(&ctype).map_err(|_| "Une image du message a un format inconnu.".to_string())?;
                related = related.singlepart(Attachment::new_inline(cid).body(bytes, ct));
            }
            body.multipart(related)
        };
    }
    if !p.calendar.is_empty() {
        let method: String = p.calendar_method.chars().filter(|c| c.is_ascii_alphabetic()).collect();
        let ct = ContentType::parse(&format!("text/calendar; method={}; charset=UTF-8", method)).map_err(|e| e.to_string())?;
        body = body.singlepart(SinglePart::builder().header(ct).body(p.calendar.clone()));
    }
    if p.attachment_paths.is_empty() {
        return b.multipart(body).map_err(|e| e.to_string());
    }
    let mut mixed = MultiPart::mixed().multipart(body);
    for path in &p.attachment_paths {
        let name = Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or("fichier").to_string();
        let bytes = fs::read(path).map_err(|e| format!("La pièce jointe « {} » est illisible ({}). Rien n’a été envoyé.", name, e))?;
        let ct = ContentType::parse(type_of_file(&name)).map_err(|e| e.to_string())?;
        mixed = mixed.singlepart(Attachment::new(name).body(bytes, ct));
    }
    b.multipart(mixed).map_err(|e| e.to_string())
}

/// Same checks as sending, without sending.
pub fn check_message(account_id: &str, payload: &SendMailPayload) -> Result<String, String> {
    let list: Vec<MailAccountStored> = store::read_list_strict("accounts")?;
    let acc = list.into_iter().find(|a| a.id == account_id).ok_or("Choisissez le compte qui envoie ce message.")?;
    build_message(&acc, payload)?;
    Ok(new_message_id(&acc.email))
}

#[derive(Debug, PartialEq)]
pub enum Delivery {
    Sent,
    /// Certain: the server never accepted the message.
    NotSent(String),
    /// The connection broke after the text had been given to the server.
    Unknown(String),
}

fn smtp_connect(acc: &MailAccountStored, pass: &str) -> Result<SmtpConnection, String> {
    let host = acc.smtp_host.as_str();
    let is_local = host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost");
    let tls = TlsParameters::builder(host.to_string()).dangerous_accept_invalid_certs(is_local).build().map_err(|e| e.to_string())?;
    let hello = ClientId::default();
    let fail = |e: lettre::transport::smtp::Error| format!("Connexion au serveur d’envoi impossible : {}", e);
    let direct = if acc.smtp_secure { Some(&tls) } else { None };
    let mut conn = SmtpConnection::connect((host, acc.smtp_port), Some(Duration::from_secs(20)), &hello, direct, None).map_err(fail)?;
    if !acc.smtp_secure && (!is_local || conn.can_starttls()) {
        conn.starttls(&tls, &hello).map_err(fail)?;
    }
    let ways: &[Mechanism] = if acc.auth_type == "oauth2" { &[Mechanism::Xoauth2] } else { &[Mechanism::Plain, Mechanism::Login] };
    conn.auth(ways, &Credentials::new(acc.email.clone(), pass.trim().to_string())).map_err(|e| format!("Le serveur d’envoi refuse la connexion à votre compte : {}", e))?;
    Ok(conn)
}

/// Goes step by step so as to know whether the server may have the message.
fn deliver(acc: &MailAccountStored, pass: &str, mail: &Message) -> Delivery {
    let raw = mail.formatted();
    let mut conn = match smtp_connect(acc, pass) {
        Ok(c) => c,
        Err(e) => return Delivery::NotSent(e),
    };
    let before = (|| -> Result<(), String> {
        let env = mail.envelope();
        let mut opts = Vec::new();
        if env.from().into_iter().chain(env.to()).any(|a| !AsRef::<str>::as_ref(a).is_ascii()) {
            if !conn.server_info().supports_feature(Extension::SmtpUtfEight) {
                return Err("Ce serveur n’accepte pas les adresses avec des lettres accentuées.".into());
            }
            opts.push(MailParameter::SmtpUtfEight);
        }
        if !raw.is_ascii() {
            if !conn.server_info().supports_feature(Extension::EightBitMime) {
                return Err("Ce serveur n’accepte pas ce message (8BITMIME).".into());
            }
            opts.push(MailParameter::Body(MailBodyParameter::EightBitMime));
        }
        conn.command(Mail::new(env.from().cloned(), opts)).map_err(|e| format!("Expéditeur refusé par le serveur : {}", e))?;
        for to in env.to() {
            conn.command(Rcpt::new(to.clone(), vec![])).map_err(|e| format!("Destinataire refusé par le serveur ({}) : {}", to, e))?;
        }
        let r = conn.command(Data).map_err(|e| format!("Message refusé par le serveur : {}", e))?;
        if !r.has_code(354) {
            return Err("Réponse inattendue du serveur d’envoi.".into());
        }
        Ok(())
    })();
    if let Err(e) = before {
        conn.abort();
        return Delivery::NotSent(e);
    }
    // Servers may check the content for a long time before answering.
    let _ = conn.set_timeout(Some(Duration::from_secs(180)));
    let res = match conn.message(&raw) {
        Ok(r) if r.has_code(250) => Delivery::Sent,
        Ok(r) => Delivery::Unknown(format!("réponse inattendue {}", r.code())),
        Err(e) if e.is_permanent() || e.is_transient() => Delivery::NotSent(format!("Message refusé par le serveur : {}", e)),
        Err(e) => Delivery::Unknown(e.to_string()),
    };
    let _ = conn.set_timeout(Some(Duration::from_secs(5)));
    conn.abort();
    res
}

/// Sends once. The second value explains why no copy was put in « Envoyés ».
pub fn send_once(account_id: &str, payload: &SendMailPayload) -> (Delivery, Option<String>) {
    let ready = find_account_with_pass(account_id).and_then(|(acc, pass)| build_message(&acc, payload).map(|m| (acc, pass, m)));
    let (acc, pass, mail) = match ready {
        Ok(r) => r,
        Err(e) => return (Delivery::NotSent(e), None),
    };
    let res = deliver(&acc, &pass, &mail);
    let note = if res == Delivery::Sent { keep_in_sent(&acc, &pass, &mail).err() } else { None };
    (res, note)
}

/// These services file the message themselves: a copy would appear twice.
fn files_sent_itself(smtp_host: &str) -> bool {
    let h = smtp_host.to_ascii_lowercase();
    ["gmail.com", "googlemail.com", "office365.com", "outlook.com"].iter().any(|d| h == *d || h.ends_with(&format!(".{d}")))
}

fn keep_in_sent(acc: &MailAccountStored, pass: &str, mail: &Message) -> Result<(), String> {
    if files_sent_itself(&acc.smtp_host) {
        return Ok(());
    }
    let id = mail.headers().get_raw("Message-ID").unwrap_or("").to_string();
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, pass, &acc.auth_type)?;
    let Some(folder) = special_folder(&mut sess, "\\Sent")? else {
        sess.logout();
        return Err("aucun dossier « Envoyés » sur le serveur".into());
    };
    append_sent(&mut sess, &folder, &id, &mail.formatted())?;
    sess.logout();
    Ok(())
}

fn append_sent(sess: &mut ImapSession, folder: &str, id: &str, raw: &[u8]) -> Result<(), String> {
    select(sess, folder)?;
    if !id.is_empty() && !search_uids(sess, &format!("HEADER Message-ID \"{}\"", escape_imap_string(id)), None)?.is_empty() {
        return Ok(());
    }
    sess.cmd_sending(&format!("APPEND \"{}\" (\\Seen)", escape_imap_string(folder)), raw).map(|_| ())
}

pub fn send_mail(account_id: &str, payload: SendMailPayload) -> Result<String, String> {
    match send_once(account_id, &payload).0 {
        Delivery::Sent => Ok("sent".into()),
        Delivery::NotSent(e) => Err(e),
        Delivery::Unknown(e) => Err(format!("La connexion s’est coupée pendant l’envoi ({}). Le message est peut-être parti : vérifiez avant de recommencer.", e)),
    }
}

// =========================================================================
// TRASH, MOVES AND FLAGS
// =========================================================================
/// Folder marked by the server for this use, otherwise one with a known name.
fn special_folder(sess: &mut ImapSession, use_: &str) -> Result<Option<String>, String> {
    let want = use_.to_ascii_uppercase();
    for e in sess.cmd_with_literals("LIST \"\" \"*\"")? {
        if let Some((attrs, path)) = parse_imap_list_entry(&e.line, &e.literals) {
            if attrs.split_whitespace().any(|a| a.trim_matches(['(', ')']) == want) {
                return Ok(Some(path));
            }
        }
    }
    Ok(folders_of(sess)?.into_iter().find(|f| f.special_use.eq_ignore_ascii_case(use_)).map(|f| f.path))
}

fn uid_set(uids: &[u32]) -> String {
    uids.iter().map(|u| u.to_string()).collect::<Vec<_>>().join(",")
}

/// `[COPYUID <validity> <from> <to>]`: where each message went.
fn parse_copyuid(line: &str) -> Vec<(u32, u32)> {
    let up = line.to_ascii_uppercase();
    let Some(pos) = up.find("[COPYUID ") else { return vec![] };
    let mut words = line[pos + 9..].split(']').next().unwrap_or("").split_whitespace().skip(1);
    let expand = |s: &str| -> Vec<u32> {
        s.split(',')
            .flat_map(|r| {
                let (a, b) = r.split_once(':').unwrap_or((r, r));
                match (a.parse::<u32>(), b.parse::<u32>()) {
                    (Ok(a), Ok(b)) if a.abs_diff(b) < 100_000 => (a.min(b)..=a.max(b)).collect(),
                    _ => vec![],
                }
            })
            .collect()
    };
    let (from, to) = (expand(words.next().unwrap_or("")), expand(words.next().unwrap_or("")));
    if from.len() == to.len() { from.into_iter().zip(to).collect() } else { vec![] }
}

fn has_capability(sess: &mut ImapSession, name: &str) -> bool {
    sess.cmd("CAPABILITY").map(|l| l.iter().any(|c| c.to_ascii_uppercase().split_whitespace().any(|w| w == name))).unwrap_or(false)
}

/// Removes only these messages. Plain EXPUNGE would also remove the ones that
/// another program has marked.
fn expunge_only(sess: &mut ImapSession, uids: &[u32], uidplus: bool) -> Result<(), String> {
    if uidplus {
        return sess.cmd(&format!("UID EXPUNGE {}", uid_set(uids))).map(|_| ());
    }
    let marked = search_uids(sess, "DELETED", None)?;
    if marked.iter().all(|u| uids.contains(u)) {
        sess.cmd("EXPUNGE")?;
    }
    Ok(())
}

fn move_selected(sess: &mut ImapSession, uids: &[u32], to: &str) -> Result<Vec<(u32, u32)>, String> {
    let (set, dest) = (uid_set(uids), escape_imap_string(to));
    if has_capability(sess, "MOVE") {
        let lines = sess.cmd(&format!("UID MOVE {} \"{}\"", set, dest))?;
        let last = sess.last_ok.clone();
        return Ok(lines.iter().chain([&last]).map(|l| parse_copyuid(l)).find(|v| !v.is_empty()).unwrap_or_default());
    }
    let uidplus = has_capability(sess, "UIDPLUS");
    // Nothing is removed from here before the server has confirmed the copy.
    sess.cmd(&format!("UID COPY {} \"{}\"", set, dest))?;
    let map = parse_copyuid(&sess.last_ok);
    sess.cmd(&format!("UID STORE {} +FLAGS (\\Deleted)", set))?;
    expunge_only(sess, uids, uidplus)?;
    Ok(map)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveResult {
    pub folder: String,
    /// New number of each message, when the server gives it: needed to undo.
    pub uids: Vec<(u32, u32)>,
    pub permanent: bool,
}

pub fn move_many(account_id: &str, from: &str, to: &str, uids: &[u32]) -> Result<MoveResult, String> {
    if uids.is_empty() || from == to {
        return Ok(MoveResult { folder: to.into(), uids: vec![], permanent: false });
    }
    let mut sess = open_account(account_id)?;
    select(&mut sess, from)?;
    let map = move_selected(&mut sess, uids, to)?;
    sess.logout();
    Ok(MoveResult { folder: to.into(), uids: map, permanent: false })
}

/// Moves to the trash. Erases for good only with `permanent`, asked by the user.
pub fn delete_many(account_id: &str, folder: &str, uids: &[u32], permanent: bool) -> Result<MoveResult, String> {
    if uids.is_empty() {
        return Err("Aucun message choisi.".into());
    }
    let mut sess = open_account(account_id)?;
    let trash = match special_folder(&mut sess, "\\Trash")? {
        Some(t) => t,
        None => {
            sess.cmd("CREATE \"Trash\"").map_err(|_| "Aucune corbeille sur ce serveur : rien n’a été supprimé.".to_string())?;
            "Trash".to_string()
        }
    };
    select(&mut sess, folder)?;
    let res = if folder == trash {
        if !permanent {
            sess.logout();
            return Err("PERMANENT".into());
        }
        let uidplus = has_capability(&mut sess, "UIDPLUS");
        sess.cmd(&format!("UID STORE {} +FLAGS (\\Deleted)", uid_set(uids)))?;
        expunge_only(&mut sess, uids, uidplus)?;
        MoveResult { folder: String::new(), uids: vec![], permanent: true }
    } else {
        MoveResult { uids: move_selected(&mut sess, uids, &trash)?, folder: trash, permanent: false }
    };
    sess.logout();
    Ok(res)
}

pub fn delete_message(account_id: &str, folder: &str, uid: u32) -> Result<bool, String> {
    delete_many(account_id, folder, &[uid], false).map(|_| true)
}

pub fn flag_many(account_id: &str, folder: &str, uids: &[u32], flag: &str, on: bool) -> Result<bool, String> {
    let flag = match flag {
        "seen" => "\\Seen",
        "flagged" => "\\Flagged",
        _ => return Err("Marque inconnue.".into()),
    };
    if uids.is_empty() {
        return Ok(true);
    }
    let mut sess = open_account(account_id)?;
    select(&mut sess, folder)?;
    sess.cmd(&format!("UID STORE {} {}FLAGS ({})", uid_set(uids), if on { '+' } else { '-' }, flag))?;
    sess.logout();
    Ok(true)
}

async fn off_thread<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mail_fetch_older(account_id: String, folder: String, before_uid: u32, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    off_thread(move || fetch_older(&account_id, &folder, before_uid, limit)).await
}

#[tauri::command]
pub async fn mail_search(account_id: String, folder: String, query: String, limit: usize) -> Result<Vec<MailMessageDto>, String> {
    off_thread(move || search_messages(&account_id, &folder, &query, limit)).await
}

#[tauri::command]
pub async fn mail_delete_many(account_id: String, folder: String, uids: Vec<u32>, permanent: bool) -> Result<MoveResult, String> {
    off_thread(move || delete_many(&account_id, &folder, &uids, permanent)).await
}

#[tauri::command]
pub async fn mail_move_many(account_id: String, from_folder: String, to_folder: String, uids: Vec<u32>) -> Result<MoveResult, String> {
    off_thread(move || move_many(&account_id, &from_folder, &to_folder, &uids)).await
}

#[tauri::command]
pub async fn mail_flag_many(account_id: String, folder: String, uids: Vec<u32>, flag: String, on: bool) -> Result<bool, String> {
    off_thread(move || flag_many(&account_id, &folder, &uids, &flag, on)).await
}

/// Attachments of a received message, written to disk to be forwarded.
#[tauri::command]
pub async fn mail_attachments_to_files(files: Vec<(String, String)>) -> Result<Vec<String>, String> {
    off_thread(move || {
        let dir = store::get_appdata_root().join("mail-forward").join(format!("{}-{:08x}", chrono::Utc::now().timestamp_millis(), rand::random::<u32>()));
        files
            .iter()
            .enumerate()
            .map(|(i, (name, b64))| {
                let d = dir.join(i.to_string());
                fs::create_dir_all(&d).map_err(|e| e.to_string())?;
                let p = d.join(safe_file_name(name));
                fs::write(&p, B64.decode(b64).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
                Ok(p.to_string_lossy().to_string())
            })
            .collect()
    })
    .await
}

/// Name given by a stranger, made harmless for the disk.
pub fn safe_file_name(name: &str) -> String {
    let base: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).take(120).collect();
    let base = base.trim().trim_end_matches('.').to_string();
    let stem = base.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    if base.is_empty() || base.chars().all(|c| c == '.') { "piece-jointe".into() } else if reserved { format!("_{base}") } else { base }
}

fn encode_imap_utf7(s: &str) -> String {
    let (mut out, mut wide): (String, Vec<u8>) = (String::new(), Vec::new());
    let flush = |out: &mut String, wide: &mut Vec<u8>| {
        if !wide.is_empty() {
            out.push('&');
            out.push_str(&B64.encode(&wide).trim_end_matches('=').replace('/', ","));
            out.push('-');
            wide.clear();
        }
    };
    for c in s.chars() {
        if (' '..='~').contains(&c) {
            flush(&mut out, &mut wide);
            out.push(c);
            if c == '&' {
                out.push('-');
            }
        } else {
            let mut b = [0u16; 2];
            wide.extend(c.encode_utf16(&mut b).iter().flat_map(|u| u.to_be_bytes()));
        }
    }
    flush(&mut out, &mut wide);
    out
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
    move_many(account_id, from_folder, to_folder, &[uid]).map(|_| true)
}
pub fn create_folder(account_id: &str, folder_name: &str) -> Result<bool, String> {
    let clean = folder_name.trim();
    if clean.is_empty() {
        return Err("Nom de dossier vide.".into());
    }
    let (acc, pass) = find_account_with_pass(account_id)?;
    let mut sess = ImapSession::connect(&acc.imap_host, acc.imap_port, acc.imap_secure, &acc.email, &pass, &acc.auth_type)?;
    sess.cmd(&format!("CREATE \"{}\"", escape_imap_string(&encode_imap_utf7(clean))))?;
    sess.logout();
    Ok(true)
}

// =========================================================================
// OAUTH2
// =========================================================================
/// Kept encrypted in place of the password. Older accounts only have a bare token.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct OauthBundle {
    t365oauth: u8,
    provider: String,
    client_id: String,
    client_secret: String,
    access: String,
    refresh: String,
    /// Seconds since 1970.
    expires: i64,
}

fn read_bundle(pass: &str) -> Option<OauthBundle> {
    serde_json::from_str(pass).ok().filter(|b: &OauthBundle| b.t365oauth == 1)
}

fn is_microsoft(provider: &str) -> bool {
    provider == "hotmail" || provider == "outlook"
}

/// The access token, renewed when it is about to expire.
fn usable_token(acc: &MailAccountStored, pass: &str) -> Result<String, String> {
    static RENEW: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let Some(first) = read_bundle(pass) else { return Ok(pass.to_string()) };
    let now = chrono::Utc::now().timestamp();
    if first.expires > now + 60 {
        return Ok(first.access);
    }
    let _one = RENEW.lock().unwrap_or_else(|e| e.into_inner());
    // Another check may have renewed it while this one was waiting.
    let mut list: Vec<MailAccountStored> = store::read_list_strict("accounts")?;
    let pos = list.iter().position(|a| a.id == acc.id);
    let bundle = pos.and_then(|p| read_bundle(&store::decrypt_secret(&list[p].password_enc))).unwrap_or(first);
    if bundle.expires > now + 60 {
        return Ok(bundle.access);
    }
    if bundle.refresh.is_empty() {
        return Err("L’autorisation de cette boîte a expiré (OAuth2). Reconnectez-vous par le navigateur dans « Compte ».".into());
    }
    let fresh = token_request(&bundle, &format!("grant_type=refresh_token&refresh_token={}", form_encode(&bundle.refresh)))?;
    let enc = store::encrypt_secret(&serde_json::to_string(&fresh).map_err(|e| e.to_string())?);
    if let (Some(p), false) = (pos, enc.is_empty()) {
        list[p].password_enc = enc;
        store::write_list_strict("accounts", &list)?;
    }
    Ok(fresh.access)
}

fn form_encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{:02X}", b) })
        .collect()
}

fn token_request(b: &OauthBundle, grant: &str) -> Result<OauthBundle, String> {
    let (host, path) = if is_microsoft(&b.provider) {
        ("login.microsoftonline.com", "/common/oauth2/v2.0/token")
    } else {
        ("oauth2.googleapis.com", "/token")
    };
    let mut body = format!("{}&client_id={}", grant, form_encode(&b.client_id));
    if !b.client_secret.is_empty() {
        body.push_str(&format!("&client_secret={}", form_encode(&b.client_secret)));
    }
    let tcp = TcpStream::connect((host, 443)).map_err(|e| format!("Connexion au serveur OAuth impossible : {}", e))?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(15)));
    let connector = TlsConnector::new().map_err(|e| e.to_string())?;
    let mut tls = connector.connect(host, tcp).map_err(|e| e.to_string())?;
    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        path, host, body.len(), body
    );
    tls.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    let _ = tls.take(1024 * 1024).read_to_end(&mut raw);
    let txt = String::from_utf8_lossy(&raw);
    let start = txt.find('{').ok_or("Réponse OAuth invalide.")?;
    let end = txt.rfind('}').filter(|e| *e > start).ok_or("Réponse OAuth incomplète.")?;
    let json: serde_json::Value = serde_json::from_str(&txt[start..=end]).map_err(|e| format!("Réponse OAuth illisible : {}", e))?;
    bundle_from(b, &json, chrono::Utc::now().timestamp())
}

fn bundle_from(b: &OauthBundle, json: &serde_json::Value, now: i64) -> Result<OauthBundle, String> {
    let get = |k: &str| json.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    if get("access_token").is_empty() {
        let why = [get("error_description"), get("error"), "réponse vide".into()].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        return Err(format!("Autorisation OAuth2 refusée ({}). Reconnectez-vous par le navigateur dans « Compte ».", why));
    }
    // The refresh token is sent only once by some services.
    let refresh = if get("refresh_token").is_empty() { b.refresh.clone() } else { get("refresh_token") };
    let life = json.get("expires_in").and_then(|v| v.as_i64()).unwrap_or(3600);
    Ok(OauthBundle { access: get("access_token"), refresh, expires: now + life, ..b.clone() })
}

const OAUTH_WAIT: Duration = Duration::from_secs(180);

/// First request with the right `state`, or an error once the time is over.
fn wait_for_code(listener: &std::net::TcpListener, state: &str, wait: Duration) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let end = std::time::Instant::now() + wait;
    while std::time::Instant::now() < end {
        let mut stream = match listener.accept() {
            Ok((s, _)) => s,
            Err(_) => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).unwrap_or(0);
        let req = String::from_utf8_lossy(&buf[..n]).into_owned();
        let target = req.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("").to_string();
        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
        let field = |k: &str| query.split('&').find_map(|p| p.strip_prefix(k).and_then(|r| r.strip_prefix('='))).unwrap_or("").to_string();
        let ours = target.starts_with("/callback?") && field("state") == state;
        let code = if ours { field("code") } else { String::new() };
        let (title, text) = if !code.is_empty() {
            ("Autorisation réussie", "Vous pouvez fermer cet onglet et revenir dans Toolityy Suite.")
        } else if ours {
            ("Autorisation annulée", "Vous pouvez fermer cet onglet.")
        } else {
            ("Page inconnue", "Revenez dans Toolityy Suite.")
        };
        let html = format!("<html><meta charset='utf-8'><body style='font-family:Segoe UI,sans-serif;text-align:center;padding:60px'><h2>{title}</h2><p>{text}</p></body></html>");
        let _ = stream.write_all(format!("HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", if ours { "200 OK" } else { "404 Not Found" }, html.len(), html).as_bytes());
        if ours {
            return if code.is_empty() { Err("Autorisation refusée ou annulée dans le navigateur.".into()) } else { Ok(code) };
        }
    }
    Err("Aucune réponse du navigateur après 3 minutes. Recommencez quand vous êtes prêt.".into())
}

/// Opens the system default browser for OAuth2 authorization, catches the redirect on localhost,
/// and exchanges the authorization code. The answer goes where the password goes.
pub fn oauth_browser_login(provider: &str, client_id: &str, client_secret: &str) -> Result<String, String> {
    let cid = client_id.trim();
    if cid.is_empty() {
        return Err("CLIENT_ID_REQUIRED".into());
    }
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Impossible d’ouvrir le port de retour local : {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = form_encode(&format!("http://127.0.0.1:{}/callback", port));
    let state = format!("{:032x}", rand::random::<u128>());
    let (base, scope, extra) = if is_microsoft(provider) {
        ("https://login.microsoftonline.com/common/oauth2/v2.0/authorize", "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access", "")
    } else {
        ("https://accounts.google.com/o/oauth2/v2/auth", "https://mail.google.com/", "&access_type=offline&prompt=consent")
    };
    let url = format!("{}?client_id={}&redirect_uri={}&response_type=code&state={}&scope={}{}", base, form_encode(cid), redirect, state, form_encode(scope), extra);
    // Not through cmd: it would cut the address at the first « & ».
    #[cfg(target_os = "windows")]
    let opened = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let opened = std::process::Command::new("xdg-open").arg(&url).spawn();
    opened.map_err(|e| format!("Impossible d’ouvrir le navigateur : {}", e))?;

    let code = wait_for_code(&listener, &state, OAUTH_WAIT)?;
    let blank = OauthBundle {
        t365oauth: 1, provider: provider.into(), client_id: cid.into(), client_secret: client_secret.trim().into(),
        access: String::new(), refresh: String::new(), expires: 0,
    };
    // `code` is already encoded, as it was in the address.
    let done = token_request(&blank, &format!("grant_type=authorization_code&code={}&redirect_uri={}", code, redirect))?;
    serde_json::to_string(&done).map_err(|e| e.to_string())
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

    fn local_account(port: u16) -> MailAccountStored {
        serde_json::from_value(serde_json::json!({
            "id": "t", "name": "Moi, Test", "email": "moi@ex.fr", "provider": "custom", "imapHost": "127.0.0.1", "imapPort": port, "imapSecure": false,
            "smtpHost": "127.0.0.1", "smtpPort": port, "smtpSecure": false
        })).unwrap()
    }

    fn letter() -> SendMailPayload {
        SendMailPayload { to: "\"Dupont, Jean\" <jean@ex.fr>; b@ex.fr".into(), subject: "Été".into(), text: "Bonjour".into(), ..Default::default() }
    }

    /// Fake SMTP server: `end` is what it answers once it has the whole message (None: it hangs up).
    fn smtp_server(refuse: &'static str, end: Option<&'static str>) -> (u16, thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut seen = vec![];
            s.write_all(b"220 test\r\n").unwrap();
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 { break; }
                let up = line.to_ascii_uppercase();
                seen.push(line.trim().to_string());
                let answer = if !refuse.is_empty() && up.starts_with(refuse) { "550 non\r\n" }
                    else if up.starts_with("EHLO") { "250-test\r\n250-8BITMIME\r\n250 AUTH PLAIN\r\n" }
                    else if up.starts_with("AUTH") { "235 ok\r\n" }
                    else if up.starts_with("DATA") {
                        s.write_all(b"354 go\r\n").unwrap();
                        loop { let mut d = String::new(); if r.read_line(&mut d).unwrap_or(0) == 0 || d == ".\r\n" { break; } seen.push(d.trim_end().to_string()); }
                        match end { Some(a) => a, None => break }
                    }
                    else { "250 ok\r\n" };
                s.write_all(answer.as_bytes()).unwrap();
            }
            seen
        });
        (port, h)
    }

    fn try_send(refuse: &'static str, end: Option<&'static str>) -> (Delivery, Vec<String>) {
        let (port, h) = smtp_server(refuse, end);
        let acc = local_account(port);
        let m = build_message(&acc, &letter()).unwrap();
        let d = deliver(&acc, "x", &m);
        (d, h.join().unwrap())
    }

    #[test]
    fn delivery_is_sent_refused_or_unknown() {
        let (d, seen) = try_send("", Some("250 ok\r\n"));
        assert_eq!(d, Delivery::Sent);
        assert_eq!(seen.iter().filter(|l| l.starts_with("RCPT")).count(), 2);
        assert!(matches!(try_send("RCPT", Some("250 ok\r\n")).0, Delivery::NotSent(_)));
        assert!(matches!(try_send("", Some("554 spam\r\n")).0, Delivery::NotSent(_)));
        assert!(matches!(try_send("", None).0, Delivery::Unknown(_)));
        let free = { let l = TcpListener::bind("127.0.0.1:0").unwrap(); l.local_addr().unwrap().port() };
        let acc = local_account(free);
        assert!(matches!(deliver(&acc, "x", &build_message(&acc, &letter()).unwrap()), Delivery::NotSent(_)));
    }

    #[test]
    fn nothing_leaves_incomplete() {
        let acc = local_account(1);
        let bad = |f: fn(&mut SendMailPayload)| { let mut p = letter(); f(&mut p); build_message(&acc, &p).unwrap_err() };
        assert!(bad(|p| p.cc = "pas une adresse".into()).contains("Copie"));
        assert!(bad(|p| p.bcc = "x@".into()).contains("Copie cachée"));
        assert!(bad(|p| p.attachment_paths = vec!["Z:/absent/facture.pdf".into()]).contains("facture.pdf"));
        assert!(bad(|p| p.to = " , ".into()).contains("destinataire"));
        assert!(bad(|p| p.to = "a@ex.fr\r\nBcc: z@ex.fr".into()).contains("invalide"));
    }

    #[test]
    fn rich_message_has_text_html_and_images() {
        let acc = local_account(1);
        let p = SendMailPayload {
            html: "<p>Bonjour <b>Jean</b></p><img alt='x' src=\"data:image/png;base64,iVBORw0KGgo=\">".into(), text: String::new(),
            in_reply_to: "<a@b>".into(), references: "<0@b>".into(), message_id: "<fixe@ex.fr>".into(), bcc: "cache@ex.fr".into(), ..letter()
        };
        let m = build_message(&acc, &p).unwrap();
        let raw = String::from_utf8(m.formatted()).unwrap();
        for x in ["multipart/alternative", "multipart/related", "text/plain", "text/html", "image/png", "In-Reply-To: <a@b>", "References: <0@b> <a@b>", "Message-ID: <fixe@ex.fr>"] {
            assert!(raw.contains(x), "{x}\n{raw}");
        }
        assert!(!raw.contains("data:image") && !raw.contains("cache@ex.fr"));
        assert_eq!(m.envelope().to().len(), 3);
        let back = parse_raw_email_bytes(raw.as_bytes(), "INBOX", 1, true);
        assert!(back.html.contains("data:image/png;base64,iVBORw0KGgo="), "{}", back.html);
        assert!(back.text.contains("Bonjour Jean"));
        assert_eq!(back.references, "<0@b> <a@b>");
        assert_eq!(back.from, "\"Moi, Test\" <moi@ex.fr>");
    }

    #[test]
    fn invitation_is_read_and_answer_is_a_calendar_part() {
        let raw = "From: a@ex.fr\r\nTo: b@ex.fr\r\nSubject: R\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=B\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nx\r\n--B\r\nContent-Type: text/calendar; method=REQUEST; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\nQkVHSU46VkNBTEVOREFSCk1FVEhPRDpSRVFVRVNUCkVORDpWQ0FMRU5EQVI=\r\n--B--\r\n";
        assert!(parse_raw_email_bytes(raw.as_bytes(), "INBOX", 1, true).calendar.contains("METHOD:REQUEST"));
        let p = SendMailPayload { calendar: "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR\r\n".into(), calendar_method: "REPLY".into(), ..letter() };
        let out = String::from_utf8(build_message(&local_account(1), &p).unwrap().formatted()).unwrap();
        assert!(out.to_ascii_lowercase().contains("text/calendar; method=reply"), "{out}");
    }

    /// Fake IMAP server that answers from a list of (word of the command, answer lines).
    fn imap_server(rules: Vec<(&'static str, &'static str)>) -> (u16, thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut seen = vec![];
            s.write_all(b"* OK [CAPABILITY IMAP4rev1] ready\r\n").unwrap();
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 { break; }
                let (tag, cmd) = line.trim_end().split_once(' ').map(|(a, b)| (a.to_string(), b.to_string())).unwrap();
                seen.push(cmd.clone());
                if let Some((n, _)) = parse_trailing_literal_len(&line) {
                    s.write_all(b"+ go\r\n").unwrap();
                    let mut b = vec![0; n + 2];
                    r.read_exact(&mut b).unwrap();
                    seen.push(String::from_utf8_lossy(&b[..n]).into_owned());
                }
                let (mut body, mut ok) = (String::new(), format!("{tag} OK done\r\n"));
                if let Some((_, a)) = rules.iter().find(|(w, _)| cmd.starts_with(w)) {
                    for x in a.lines() { if let Some(t) = x.strip_prefix("OK ") { ok = format!("{tag} OK {t}\r\n"); } else { body.push_str(x); body.push_str("\r\n"); } }
                }
                s.write_all((body + &ok).as_bytes()).unwrap();
                if cmd == "LOGOUT" { break; }
            }
            seen
        });
        (port, h)
    }

    fn imap(port: u16) -> ImapSession {
        ImapSession::connect("127.0.0.1", port, false, "u", "p", "password").unwrap()
    }

    #[test]
    fn moving_copies_first_and_removes_only_these_messages() {
        let (port, h) = imap_server(vec![("CAPABILITY", "* CAPABILITY IMAP4rev1 UIDPLUS"), ("UID COPY", "OK [COPYUID 9 4:5,8 101:103] done")]);
        let mut s = imap(port);
        assert_eq!(move_selected(&mut s, &[4, 5, 8], "Trash").unwrap(), vec![(4, 101), (5, 102), (8, 103)]);
        s.logout();
        let seen = h.join().unwrap();
        assert!(seen.contains(&"UID EXPUNGE 4,5,8".to_string()) && !seen.contains(&"EXPUNGE".to_string()));

        // Another program marked message 99: a plain EXPUNGE would destroy it.
        let (port, h) = imap_server(vec![("UID SEARCH", "* SEARCH 4 99")]);
        let mut s = imap(port);
        move_selected(&mut s, &[4], "Trash").unwrap();
        s.logout();
        assert!(!h.join().unwrap().contains(&"EXPUNGE".to_string()));
    }

    #[test]
    fn special_folder_prefers_the_mark_of_the_server() {
        let (port, h) = imap_server(vec![("LIST", "* LIST (\\HasNoChildren) \"/\" \"Trash\"\n* LIST (\\HasNoChildren \\Trash) \"/\" \"[Gmail]/Corbeille\"")]);
        let mut s = imap(port);
        assert_eq!(special_folder(&mut s, "\\Trash").unwrap().unwrap(), "[Gmail]/Corbeille");
        s.logout();
        h.join().unwrap();
    }

    #[test]
    fn copy_in_sent_only_when_missing_and_accents_are_searched() {
        let (port, h) = imap_server(vec![("UID SEARCH HEADER", "* SEARCH"), ("UID SEARCH CHARSET", "* SEARCH 3 7")]);
        let mut s = imap(port);
        append_sent(&mut s, "Sent", "<a@b>", b"Subject: x\r\n\r\ny").unwrap();
        assert_eq!(search_uids(&mut s, "CHARSET UTF-8 TEXT", Some("été".as_bytes())).unwrap(), vec![3, 7]);
        s.logout();
        let seen = h.join().unwrap();
        assert!(seen.iter().any(|l| l.starts_with("APPEND \"Sent\"")) && seen.contains(&"été".to_string()));

        let (port, h) = imap_server(vec![("UID SEARCH", "* SEARCH 12")]);
        let mut s = imap(port);
        append_sent(&mut s, "Sent", "<a@b>", b"x").unwrap();
        s.logout();
        assert!(!h.join().unwrap().iter().any(|l| l.starts_with("APPEND")));
        assert!(files_sent_itself("smtp.gmail.com") && !files_sent_itself("notgmail.com"));
    }

    #[test]
    fn small_helpers_of_the_mail() {
        assert_eq!(newest(vec![9, 1, 5, 5], 2), "5,9");
        assert_eq!(encode_imap_utf7("Reçus & Co"), "Re&AOc-us &- Co");
        assert_eq!(decode_imap_utf7(&encode_imap_utf7("Été/日本")), "Été/日本");
        assert_eq!(safe_file_name("..\\..\\a:b?.pdf"), ".._.._a_b_.pdf");
        assert_eq!(safe_file_name("nul.txt"), "_nul.txt");
    }

    #[test]
    fn oauth_keeps_the_refresh_token_and_stops_waiting() {
        let b = OauthBundle { t365oauth: 1, provider: "gmail".into(), client_id: "c".into(), client_secret: String::new(), access: "old".into(), refresh: "r".into(), expires: 0 };
        let n = bundle_from(&b, &serde_json::json!({ "access_token": "new", "expires_in": 100 }), 1000).unwrap();
        assert_eq!((n.access.as_str(), n.refresh.as_str(), n.expires), ("new", "r", 1100));
        assert!(bundle_from(&b, &serde_json::json!({ "error": "invalid_grant" }), 0).unwrap_err().contains("invalid_grant"));
        assert!(read_bundle("ya29.token").is_none());

        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(wait_for_code(&l, "s", Duration::from_millis(150)).is_err());
        let port = l.local_addr().unwrap().port();
        let t = thread::spawn(move || {
            for target in ["/callback?code=faux&state=autre", "/callback?state=s&code=4%2Fbon"] {
                let mut c = TcpStream::connect(("127.0.0.1", port)).unwrap();
                c.write_all(format!("GET {target} HTTP/1.1\r\n\r\n").as_bytes()).unwrap();
                let _ = c.read_to_end(&mut Vec::new());
            }
        });
        assert_eq!(wait_for_code(&l, "s", Duration::from_secs(5)).unwrap(), "4%2Fbon");
        t.join().unwrap();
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
