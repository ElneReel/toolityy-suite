//! PDF certificate signatures (PAdES-B-B), their verification, personal certificates and
//! PDF passwords. Everything is done in memory, nothing goes online.
//!
//! A signature is always an incremental update: the bytes already in the file are kept as
//! they are, so the signatures made before stay valid.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use cms::{
    cert::{CertificateChoices, IssuerAndSerialNumber},
    content_info::{CmsVersion, ContentInfo},
    signed_data::{CertificateSet, EncapsulatedContentInfo, SignedData, SignerIdentifier, SignerInfo, SignerInfos},
};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use p12_keystore::{rand::rng, KeyStore, KeyStoreEntry, Pkcs12Archive, PrivateKey, PrivateKeyChain};
use rsa::{
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey},
    Pkcs1v15Sign, PrivateKey as RsaPrivateKey, Pss, PublicKey as RsaPublicKey,
};
use serde::{Deserialize, Serialize};
use sha2_pdf::{Digest, Sha256, Sha384, Sha512};
use std::collections::{BTreeMap, BTreeSet};
use x509_cert::{
    attr::Attribute,
    der::{
        asn1::{ObjectIdentifier, OctetString, SetOfVec},
        Any, Decode, Encode, Tag,
    },
    ext::pkix::{ExtendedKeyUsage, KeyUsage, KeyUsages, SubjectKeyIdentifier},
    name::Name,
    spki::AlgorithmIdentifierOwned,
    Certificate,
};
use zeroize::Zeroizing;

type Res<T> = Result<T, String>;

const fn oid(s: &str) -> ObjectIdentifier {
    ObjectIdentifier::new_unwrap(s)
}
const DATA: ObjectIdentifier = oid("1.2.840.113549.1.7.1");
const SIGNED_DATA: ObjectIdentifier = oid("1.2.840.113549.1.7.2");
const CONTENT_TYPE: ObjectIdentifier = oid("1.2.840.113549.1.9.3");
const MESSAGE_DIGEST: ObjectIdentifier = oid("1.2.840.113549.1.9.4");
const SIGNING_TIME: ObjectIdentifier = oid("1.2.840.113549.1.9.5");
const SIGNING_CERT_V2: ObjectIdentifier = oid("1.2.840.113549.1.9.16.2.47");
const SHA256: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.1");
const SHA384: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.2");
const SHA512: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.3");
const RSA: ObjectIdentifier = oid("1.2.840.113549.1.1.1");
const RSA_SHA256: ObjectIdentifier = oid("1.2.840.113549.1.1.11");
const RSA_SHA384: ObjectIdentifier = oid("1.2.840.113549.1.1.12");
const RSA_SHA512: ObjectIdentifier = oid("1.2.840.113549.1.1.13");
const RSA_PSS: ObjectIdentifier = oid("1.2.840.113549.1.1.10");
const ECDSA_SHA256: ObjectIdentifier = oid("1.2.840.10045.4.3.2");
const ECDSA_SHA384: ObjectIdentifier = oid("1.2.840.10045.4.3.3");
const EMAIL_PROTECTION: ObjectIdentifier = oid("1.3.6.1.5.5.7.3.4");

// =========================================================================
// COMMANDS
// =========================================================================
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignRequest {
    pdf: String,
    certificate: String,
    password: String,
    #[serde(default)]
    reason: String,
    visible: Option<VisibleBox>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisibleBox {
    /// First page is 1.
    page: u32,
    /// "haut" or "bas", then "gauche", "centre" or "droite".
    position: String,
    image: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignResult {
    pdf: String,
    signer: String,
    self_signed: bool,
}

#[tauri::command]
pub async fn pdf_sign(request: SignRequest) -> Res<SignResult> {
    in_background(move || {
        let password = Zeroizing::new(request.password);
        let pdf = decode(&request.pdf)?;
        let p12 = Zeroizing::new(decode(&request.certificate)?);
        let id = Identity::open(&p12, &password)?;
        drop(password);
        let image = match request.visible.as_ref().and_then(|v| v.image.as_ref()) {
            Some(b) => Some(decode(b)?),
            None => None,
        };
        let place = request.visible.as_ref().map(|v| Place { page: v.page, position: &v.position, image: image.as_deref() });
        let out = sign(&pdf, &id, request.reason.trim(), place)?;
        Ok(SignResult { pdf: B64.encode(out), signer: display_name(id.leaf().tbs_certificate().subject()), self_signed: is_self_signed(id.leaf()) })
    })
    .await
}

#[tauri::command]
pub async fn pdf_sign_verify(pdf: String) -> Res<Vec<SignatureReport>> {
    in_background(move || verify(&decode(&pdf)?)).await
}

#[tauri::command]
pub async fn pdf_sign_create_certificate(name: String, email: String, password: String) -> Res<String> {
    in_background(move || {
        let password = Zeroizing::new(password);
        if password.chars().count() < 8 {
            return Err("Choisissez un mot de passe d’au moins 8 caractères.".into());
        }
        let key = RsaPrivateKey::new(&mut rng(), 3072).map_err(|_| "La clé n’a pas pu être créée.")?;
        let signer = rsa::pkcs1v15::SigningKey::<Sha256>::new(key.clone());
        let der = Zeroizing::new(key.to_pkcs8_der().map_err(|_| "La clé n’a pas pu être créée.")?.as_bytes().to_vec());
        Ok(B64.encode(create_certificate::<_, rsa::pkcs1v15::Signature>(name.trim(), email.trim(), &password, &signer, &der)?))
    })
    .await
}

#[tauri::command]
pub async fn pdf_protect(pdf: String, password: String) -> Res<String> {
    in_background(move || {
        let password = Zeroizing::new(password);
        Ok(B64.encode(protect(&decode(&pdf)?, &password)?))
    })
    .await
}

async fn in_background<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "L’opération s’est arrêtée de façon inattendue.".to_string())?
}

fn decode(s: &str) -> Res<Vec<u8>> {
    B64.decode(s).map_err(|_| "Fichier illisible.".into())
}

// =========================================================================
// CERTIFICATE AND PRIVATE KEY
// =========================================================================
enum Key {
    Rsa(Box<RsaPrivateKey>),
    P256(p256::ecdsa::SigningKey),
    P384(p384::ecdsa::SigningKey),
}

struct Identity {
    key: Key,
    /// Signer first, then its authorities when the file holds them.
    chain: Vec<Certificate>,
}

impl Identity {
    fn leaf(&self) -> &Certificate {
        &self.chain[0]
    }

    // Library errors are not repeated to the user: none may carry the password.
    fn open(p12: &[u8], password: &str) -> Res<Self> {
        use p12_keystore::error::Error as E;
        let archive = Pkcs12Archive::from_pkcs12(p12, password).map_err(|e| match e {
            E::MacError(_) | E::UnpadError | E::Pkcs5Error(_) => "Mot de passe du certificat incorrect.",
            E::UnsupportedEncryptionScheme | E::UnsupportedMacAlgorithm => "Ce certificat utilise un chiffrement non pris en charge.",
            _ => "Certificat illisible : choisissez un fichier .p12 ou .pfx valide et vérifiez le mot de passe.",
        })?;
        let mut unknown = false;
        for bag in &archive.keys {
            let der = bag.key.as_der();
            let (key, public) = if let Ok(k) = RsaPrivateKey::from_pkcs8_der(der) {
                let public = k.to_public_key().to_public_key_der();
                (Key::Rsa(Box::new(k)), public)
            } else if let Ok(k) = p256::ecdsa::SigningKey::from_pkcs8_der(der) {
                let public = k.verifying_key().to_public_key_der();
                (Key::P256(k), public)
            } else if let Ok(k) = p384::ecdsa::SigningKey::from_pkcs8_der(der) {
                let public = k.verifying_key().to_public_key_der();
                (Key::P384(k), public)
            } else {
                unknown = true;
                continue;
            };
            let Ok(public) = public else { continue };
            let certs: Vec<Certificate> = archive.certs.iter().filter_map(|c| Certificate::from_der(c.cert.as_der()).ok()).collect();
            let Some(leaf) = certs.iter().find(|c| c.tbs_certificate().subject_public_key_info().to_der().is_ok_and(|d| d == public.as_bytes())).cloned() else {
                continue;
            };
            let mut chain = vec![leaf];
            while let Some(up) = certs.iter().find(|c| c.tbs_certificate().subject() == chain[chain.len() - 1].tbs_certificate().issuer() && !chain.contains(c)) {
                chain.push(up.clone());
            }
            return Ok(Self { key, chain });
        }
        Err(if unknown {
            "Type de clé non pris en charge : il faut une clé RSA, ou ECDSA P-256 / P-384.".into()
        } else {
            "Ce fichier ne contient pas de clé privée : il ne permet pas de signer. Exportez le certificat avec sa clé privée.".into()
        })
    }

    fn sign(&self, attrs: &[u8]) -> Res<(ObjectIdentifier, ObjectIdentifier, Vec<u8>)> {
        use p256::ecdsa::signature::hazmat::PrehashSigner;
        let failed = |_| "La signature n’a pas pu être calculée.".to_string();
        Ok(match &self.key {
            Key::Rsa(k) => (SHA256, RSA_SHA256, k.sign_with_rng(&mut rng(), Pkcs1v15Sign::new::<Sha256>(), &Sha256::digest(attrs)).map_err(|_| "La signature n’a pas pu être calculée.")?),
            Key::P256(k) => {
                let s: p256::ecdsa::Signature = k.sign_prehash(&Sha256::digest(attrs)).map_err(failed)?;
                (SHA256, ECDSA_SHA256, s.to_der().as_bytes().to_vec())
            }
            Key::P384(k) => {
                let s: p384::ecdsa::Signature = k.sign_prehash(&Sha384::digest(attrs)).map_err(failed)?;
                (SHA384, ECDSA_SHA384, s.to_der().as_bytes().to_vec())
            }
        })
    }

    fn digest_alg(&self) -> ObjectIdentifier {
        if matches!(self.key, Key::P384(_)) { SHA384 } else { SHA256 }
    }
}

fn hash(alg: ObjectIdentifier, parts: &[&[u8]]) -> Option<Vec<u8>> {
    fn run<D: Digest>(parts: &[&[u8]]) -> Vec<u8> {
        let mut h = D::new();
        parts.iter().for_each(|p| h.update(p));
        h.finalize().to_vec()
    }
    match alg {
        SHA256 => Some(run::<Sha256>(parts)),
        SHA384 => Some(run::<Sha384>(parts)),
        SHA512 => Some(run::<Sha512>(parts)),
        _ => None,
    }
}

fn name_part(n: &Name, id: ObjectIdentifier) -> Option<String> {
    n.iter().find(|a| a.oid == id).map(|a| match a.value.tag() {
        Tag::BmpString => String::from_utf16_lossy(&a.value.value().chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        _ => String::from_utf8_lossy(a.value.value()).into_owned(),
    })
}

fn display_name(n: &Name) -> String {
    ["2.5.4.3", "2.5.4.10", "1.2.840.113549.1.9.1"].iter().find_map(|o| name_part(n, oid(o)).filter(|s| !s.trim().is_empty())).unwrap_or_else(|| n.to_string())
}

fn is_self_signed(c: &Certificate) -> bool {
    c.tbs_certificate().subject() == c.tbs_certificate().issuer()
}

use x509_cert::der::Tagged;

/// Self-signed certificate for signing documents, as a protected .p12 file.
fn create_certificate<S, Sig>(name: &str, email: &str, password: &str, signer: &S, key_der: &[u8]) -> Res<Vec<u8>>
where
    S: x509_cert::spki::DynSignatureAlgorithmIdentifier + rsa::signature::Keypair + rsa::signature::Signer<Sig>,
    S::VerifyingKey: EncodePublicKey,
    Sig: x509_cert::spki::SignatureBitStringEncoding,
{
    use x509_cert::{
        builder::{Builder, CertificateBuilder},
        name::{RdnSequence, RelativeDistinguishedName},
        serial_number::SerialNumber,
        spki::SubjectPublicKeyInfoOwned,
        time::Validity,
    };
    if name.is_empty() {
        return Err("Indiquez votre nom.".into());
    }
    let failed = "Le certificat n’a pas pu être créé.";
    let mut rdn = RdnSequence::default();
    let mut add = |id: &str, tag: Tag, text: &str| -> Res<()> {
        let mut r = RelativeDistinguishedName::default();
        r.insert(x509_cert::attr::AttributeTypeAndValue { oid: oid_of(id), value: Any::new(tag, text.as_bytes()).map_err(|_| failed)? }).map_err(|_| failed)?;
        rdn.push(r);
        Ok(())
    };
    add("2.5.4.3", Tag::Utf8String, name)?;
    if !email.is_empty() {
        if !email.is_ascii() || !email.contains('@') {
            return Err("Adresse e-mail non valide.".into());
        }
        add("1.2.840.113549.1.9.1", Tag::Ia5String, email)?;
    }
    let spki = SubjectPublicKeyInfoOwned::from_key(&signer.verifying_key()).map_err(|_| failed)?;
    let five_years = std::time::Duration::from_secs(5 * 365 * 24 * 3600);
    let cert = CertificateBuilder::new(
        Personal(rdn.to_der().and_then(|d| Name::from_der(&d)).map_err(|_| failed)?),
        SerialNumber::generate(&mut rng()),
        Validity::from_now(five_years).map_err(|_| failed)?,
        spki,
    )
    .and_then(|b| b.build::<S, Sig>(signer))
    .map_err(|_| failed)?;
    let der = cert.to_der().map_err(|_| failed)?;
    let mut store = KeyStore::new();
    store.add_entry(
        name,
        KeyStoreEntry::PrivateKeyChain(PrivateKeyChain::new(
            &Sha256::digest(&der)[..20],
            PrivateKey::from_der(key_der).map_err(|_| failed)?,
            [p12_keystore::Certificate::from_der(&der).map_err(|_| failed)?],
        )),
    );
    store.writer(password).encryption_iterations(200_000).mac_iterations(200_000).write().map_err(|_| failed.into())
}

fn oid_of(s: &str) -> ObjectIdentifier {
    ObjectIdentifier::new_unwrap(s)
}

struct Personal(Name);

impl x509_cert::builder::profile::BuilderProfile for Personal {
    fn get_issuer(&self, subject: &Name) -> Name {
        subject.clone()
    }
    fn get_subject(&self) -> Name {
        self.0.clone()
    }
    fn build_extensions(
        &self,
        spk: x509_cert::spki::SubjectPublicKeyInfoRef<'_>,
        _issuer: x509_cert::spki::SubjectPublicKeyInfoRef<'_>,
        tbs: &x509_cert::certificate::TbsCertificate,
    ) -> x509_cert::builder::Result<Vec<x509_cert::ext::Extension>> {
        use x509_cert::ext::ToExtension;
        let mut out = Vec::new();
        out.push(KeyUsage(KeyUsages::DigitalSignature | KeyUsages::NonRepudiation).to_extension(tbs.subject(), &out)?);
        out.push(ExtendedKeyUsage(vec![EMAIL_PROTECTION]).to_extension(tbs.subject(), &out)?);
        let id = Sha256::digest(spk.subject_public_key.raw_bytes())[..20].to_vec();
        out.push(SubjectKeyIdentifier(OctetString::new(id)?).to_extension(tbs.subject(), &out)?);
        Ok(out)
    }
}

// =========================================================================
// SIGNING
// =========================================================================
struct Place<'a> {
    page: u32,
    position: &'a str,
    image: Option<&'a [u8]>,
}

fn load(pdf: &[u8]) -> Res<Document> {
    Document::load_mem(pdf).map_err(|_| "Ce PDF est illisible ou endommagé.".into())
}

fn follow<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map_or(&Object::Null, |(_, v)| v)
}
fn dict_at<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    d.get(key).ok().and_then(|o| follow(doc, o).as_dict().ok())
}
fn array_at<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8]) -> Option<&'a Vec<Object>> {
    d.get(key).ok().and_then(|o| follow(doc, o).as_array().ok())
}
/// Page attribute, possibly inherited from the page tree.
fn inherited<'a>(doc: &'a Document, page: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    let mut cur = page;
    for _ in 0..40 {
        if let Ok(v) = cur.get(key) {
            return Some(follow(doc, v));
        }
        cur = dict_at(doc, cur, b"Parent")?;
    }
    None
}
fn rect_of(doc: &Document, o: &Object) -> Option<[f64; 4]> {
    let a = o.as_array().ok()?;
    let n: Vec<f64> = a.iter().filter_map(|v| number(follow(doc, v))).collect();
    (n.len() == 4).then(|| [n[0].min(n[2]), n[1].min(n[3]), n[0].max(n[2]), n[1].max(n[3])])
}
fn number(o: &Object) -> Option<f64> {
    match o {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(*r),
        _ => None,
    }
}

/// (field name, signature dictionary) of every signed field.
fn signed_fields(doc: &Document) -> Vec<(String, &Dictionary)> {
    fn walk<'a>(doc: &'a Document, field: &'a Dictionary, name: String, ft: Option<&'a [u8]>, depth: u8, out: &mut Vec<(String, &'a Dictionary)>) {
        let part = field.get(b"T").ok().and_then(|t| lopdf::decode_text_string(follow(doc, t)).ok()).unwrap_or_default();
        let name = if name.is_empty() { part } else if part.is_empty() { name } else { format!("{name}.{part}") };
        let ft = field.get(b"FT").ok().and_then(|o| follow(doc, o).as_name().ok()).or(ft);
        if ft == Some(b"Sig") {
            if let Some(v) = dict_at(doc, field, b"V") {
                out.push((name.clone(), v));
            }
        }
        if depth < 30 {
            for k in array_at(doc, field, b"Kids").into_iter().flatten() {
                if let Ok(d) = follow(doc, k).as_dict() {
                    walk(doc, d, name.clone(), ft, depth + 1, out);
                }
            }
        }
    }
    let mut out = Vec::new();
    let fields = doc.catalog().ok().and_then(|c| dict_at(doc, c, b"AcroForm")).and_then(|f| array_at(doc, f, b"Fields"));
    for f in fields.into_iter().flatten() {
        if let Ok(d) = follow(doc, f).as_dict() {
            walk(doc, d, String::new(), None, 0, &mut out);
        }
    }
    out
}

/// Has the author of a certified PDF forbidden any later change?
fn is_locked(doc: &Document) -> bool {
    signed_fields(doc).iter().any(|(_, s)| {
        array_at(doc, s, b"Reference").into_iter().flatten().any(|r| {
            follow(doc, r).as_dict().ok().is_some_and(|r| {
                r.get(b"TransformMethod").ok().and_then(|m| m.as_name().ok()) == Some(b"DocMDP")
                    && dict_at(doc, r, b"TransformParams").and_then(|p| p.get(b"P").ok()).and_then(|p| p.as_i64().ok()) == Some(1)
            })
        })
    })
}

fn sign(pdf: &[u8], id: &Identity, reason: &str, place: Option<Place>) -> Res<Vec<u8>> {
    let now = chrono::Local::now();
    let validity = id.leaf().tbs_certificate().validity();
    let secs = now.timestamp().max(0) as u64;
    if secs > validity.not_after.to_unix_duration().as_secs() {
        return Err("Ce certificat a expiré : il ne peut plus servir à signer.".into());
    }
    if secs < validity.not_before.to_unix_duration().as_secs() {
        return Err("Ce certificat n’est pas encore valable : vérifiez la date de l’ordinateur.".into());
    }

    let doc = load(pdf)?;
    if doc.is_encrypted() || doc.was_encrypted() {
        return Err("Ce PDF est protégé par un mot de passe : signez-le avant de le protéger, ou retirez la protection.".into());
    }
    let (prev, xref_is_table) = last_xref(pdf).filter(|_| doc.xref_recovery.is_none()).ok_or("La structure de ce PDF est abîmée : exportez-le d’abord en PDF, puis signez la copie.")?;
    if is_locked(&doc) {
        return Err("L’auteur de ce PDF l’a certifié en interdisant tout ajout : une nouvelle signature annulerait la sienne.".into());
    }
    let broken = "La structure de ce PDF ne permet pas de le signer.";
    let root_id = doc.trailer.get(b"Root").and_then(|r| r.as_reference()).map_err(|_| broken)?;
    let mut root = doc.get_dictionary(root_id).map_err(|_| broken)?.clone();
    let pages = doc.get_pages();
    let page_id = *match &place {
        Some(p) => pages.get(&p.page).ok_or("Cette page n’existe pas.")?,
        None => pages.values().next().ok_or(broken)?,
    };
    let page = doc.get_dictionary(page_id).map_err(|_| broken)?;

    let mut next = doc.max_id.max(doc.trailer.get(b"Size").and_then(|s| s.as_i64()).unwrap_or(0).max(1) as u32 - 1);
    let mut new_id = || {
        next += 1;
        (next, 0u16)
    };
    let mut objects: BTreeMap<ObjectId, Object> = BTreeMap::new();
    let sig_id = new_id();
    let widget_id = new_id();

    // ---- the field, shown on the page or not
    let signer = display_name(id.leaf().tbs_certificate().subject());
    let mut widget = Dictionary::new();
    widget.set("Type", Object::Name(b"Annot".to_vec()));
    widget.set("Subtype", Object::Name(b"Widget".to_vec()));
    widget.set("FT", Object::Name(b"Sig".to_vec()));
    widget.set("V", Object::Reference(sig_id));
    widget.set("P", Object::Reference(page_id));
    widget.set("F", Object::Integer(132)); // print, locked
    match place {
        None => widget.set("Rect", Object::Array(vec![Object::Integer(0); 4])),
        Some(p) => {
            let (rect, rot) = signature_rect(&doc, page, p.position);
            widget.set("Rect", Object::Array(rect.iter().map(|v| Object::Real(*v)).collect()));
            let form = new_id();
            let image = match p.image {
                Some(bytes) => {
                    let (img, mask) = (new_id(), new_id());
                    let (i, m, w, h) = image_objects(bytes, mask)?;
                    objects.insert(img, i);
                    objects.insert(mask, m);
                    Some((img, w, h))
                }
                None => None,
            };
            objects.insert(form, appearance(&signer, &now.format("%d/%m/%Y %H:%M (%:z)").to_string(), reason, rot, image));
            let mut ap = Dictionary::new();
            ap.set("N", Object::Reference(form));
            widget.set("AP", Object::Dictionary(ap));
        }
    }

    // ---- form and page updated around it
    let form_ref = root.get(b"AcroForm").ok().and_then(|o| o.as_reference().ok());
    let mut form = dict_at(&doc, &root, b"AcroForm").cloned().unwrap_or_default();
    let mut fields = array_at(&doc, &form, b"Fields").cloned().unwrap_or_default();
    let used: BTreeSet<String> = fields.iter().filter_map(|f| follow(&doc, f).as_dict().ok()?.get(b"T").ok().and_then(|t| lopdf::decode_text_string(follow(&doc, t)).ok())).collect();
    let name = (1..).map(|n| format!("Signature{n}")).find(|n| !used.contains(n)).unwrap_or_default();
    widget.set("T", text(&name));
    objects.insert(widget_id, Object::Dictionary(widget));
    fields.push(Object::Reference(widget_id));
    form.set("Fields", Object::Array(fields));
    form.set("SigFlags", Object::Integer(3));
    match form_ref {
        Some(r) => {
            objects.insert(r, Object::Dictionary(form));
        }
        None => {
            root.set("AcroForm", Object::Dictionary(form));
            objects.insert(root_id, Object::Dictionary(root));
        }
    }
    let mut annots = array_at(&doc, page, b"Annots").cloned().unwrap_or_default();
    annots.push(Object::Reference(widget_id));
    match page.get(b"Annots").ok().and_then(|a| a.as_reference().ok()) {
        Some(r) => objects.insert(r, Object::Array(annots)),
        None => {
            let mut p = page.clone();
            p.set("Annots", Object::Array(annots));
            objects.insert(page_id, Object::Dictionary(p))
        }
    };

    // ---- written after the original bytes, which do not move
    let room = id.chain.iter().map(|c| c.to_der().map_or(4096, |d| d.len())).sum::<usize>() + 4096;
    let mut out = pdf.to_vec();
    if !out.ends_with(b"\n") {
        out.push(b'\n');
    }
    let mut offsets: BTreeMap<ObjectId, usize> = BTreeMap::new();
    for (oid, obj) in &objects {
        offsets.insert(*oid, out.len());
        out.extend(format!("{} {} obj\n", oid.0, oid.1).bytes());
        write_object(&mut out, obj);
        out.extend(b"\nendobj\n");
    }
    offsets.insert(sig_id, out.len());
    let mut sig = Dictionary::new();
    sig.set("Name", text(&signer));
    let zone = now.format("%z").to_string();
    sig.set("M", Object::String(format!("D:{}{}'{}'", now.format("%Y%m%d%H%M%S"), &zone[..3], &zone[3..5]).into_bytes(), StringFormat::Literal));
    if !reason.is_empty() {
        sig.set("Reason", text(reason));
    }
    out.extend(format!("{} 0 obj\n<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/ETSI.CAdES.detached", sig_id.0).bytes());
    for (k, v) in sig.iter() {
        write_name(&mut out, k);
        out.push(b' ');
        write_object(&mut out, v);
    }
    out.extend(b"/ByteRange ");
    let range_at = out.len();
    const RANGE: usize = 48;
    out.extend([b' '; RANGE]);
    out.extend(b"/Contents ");
    let gap = out.len();
    out.push(b'<');
    out.resize(out.len() + room * 2, b'0');
    out.push(b'>');
    let after = out.len();
    out.extend(b">>\nendobj\n");

    write_xref(&mut out, &doc, &offsets, prev, xref_is_table, next, root_id);

    let range = format!("[0 {} {} {}]", gap, after, out.len() - after);
    out[range_at..range_at + range.len()].copy_from_slice(range.as_bytes());

    let cms = build_cms(id, &[&out[..gap], &out[after..]])?;
    let hexa = hex::encode(cms);
    if hexa.len() > room * 2 {
        return Err("Le certificat est trop volumineux.".into());
    }
    out[gap + 1..gap + 1 + hexa.len()].copy_from_slice(hexa.as_bytes());

    // Never hand over a file that would not verify.
    let ok = verify(&out)?.last().is_some_and(|r| r.status == "valide" && r.after == "aucune");
    if !ok {
        return Err("La signature produite n’a pas pu être vérifiée : aucun fichier n’a été créé.".into());
    }
    Ok(out)
}

fn build_cms(id: &Identity, parts: &[&[u8]]) -> Res<Vec<u8>> {
    let make = || -> Result<Vec<u8>, Box<dyn std::error::Error>> {
        let alg = id.digest_alg();
        let digest = hash(alg, parts).ok_or("hash")?;
        // signing-certificate-v2: ties the signature to this exact certificate (PAdES).
        let mut ess = vec![0x30, 0x26, 0x30, 0x24, 0x30, 0x22, 0x04, 0x20];
        ess.extend(Sha256::digest(id.leaf().to_der()?));
        let attr = |oid, value| -> x509_cert::der::Result<Attribute> { Ok(Attribute { oid, values: SetOfVec::try_from(vec![value])? }) };
        let attrs = SetOfVec::try_from(vec![
            attr(CONTENT_TYPE, Any::encode_from(&DATA)?)?,
            attr(MESSAGE_DIGEST, Any::encode_from(&OctetString::new(digest)?)?)?,
            attr(SIGNING_CERT_V2, Any::from_der(&ess)?)?,
        ])?;
        let (digest_oid, sig_oid, signature) = id.sign(&attrs.to_der()?)?;
        let algorithm = |oid, null: bool| AlgorithmIdentifierOwned { oid, parameters: null.then(Any::null) };
        let tbs = id.leaf().tbs_certificate();
        let info = SignerInfo {
            version: CmsVersion::V1,
            sid: SignerIdentifier::IssuerAndSerialNumber(IssuerAndSerialNumber { issuer: tbs.issuer().clone(), serial_number: tbs.serial_number().clone() }),
            digest_alg: algorithm(digest_oid, false),
            signed_attrs: Some(attrs),
            signature_algorithm: algorithm(sig_oid, sig_oid == RSA_SHA256),
            signature: OctetString::new(signature)?,
            unsigned_attrs: None,
        };
        let data = SignedData {
            version: CmsVersion::V1,
            digest_algorithms: SetOfVec::try_from(vec![algorithm(digest_oid, false)])?,
            encap_content_info: EncapsulatedContentInfo { econtent_type: DATA, econtent: None },
            certificates: Some(CertificateSet(SetOfVec::try_from(id.chain.iter().cloned().map(CertificateChoices::Certificate).collect::<Vec<_>>())?)),
            crls: None,
            signer_infos: SignerInfos(SetOfVec::try_from(vec![info])?),
        };
        Ok(ContentInfo { content_type: SIGNED_DATA, content: Any::encode_from(&data)? }.to_der()?)
    };
    make().map_err(|_| "La signature n’a pas pu être calculée.".into())
}

const BOX_W: f64 = 210.0;
const BOX_H: f64 = 62.0;

/// Place of the visible signature in page space, and the rotation of the page.
fn signature_rect(doc: &Document, page: &Dictionary, position: &str) -> ([f64; 4], i64) {
    let media = inherited(doc, page, b"MediaBox").and_then(|o| rect_of(doc, o)).unwrap_or([0.0, 0.0, 595.0, 842.0]);
    let b = inherited(doc, page, b"CropBox")
        .and_then(|o| rect_of(doc, o))
        .map(|c| [c[0].max(media[0]), c[1].max(media[1]), c[2].min(media[2]), c[3].min(media[3])])
        .filter(|c| c[2] > c[0] && c[3] > c[1])
        .unwrap_or(media);
    let rot = inherited(doc, page, b"Rotate").and_then(number).map_or(0, |r| ((r / 90.0).round() as i64 * 90).rem_euclid(360));
    let (pw, ph) = (b[2] - b[0], b[3] - b[1]);
    let (w, h) = if rot % 180 == 0 { (pw, ph) } else { (ph, pw) }; // as shown
    let k = ((w - 20.0) / BOX_W).min((h - 20.0) / BOX_H).clamp(0.1, 1.0);
    let (bw, bh) = (BOX_W * k, BOX_H * k);
    let m = 28.0f64.min((w - bw) / 2.0).max(0.0);
    let u = if position.contains("gauche") { m } else if position.contains("centre") { (w - bw) / 2.0 } else { w - bw - m };
    let up = !position.contains("haut");
    let to_page = |u: f64, v: f64| match rot {
        90 => (b[0] + pw - v, b[1] + u),
        180 => (b[0] + pw - u, b[1] + ph - v),
        270 => (b[0] + v, b[1] + ph - u),
        _ => (b[0] + u, b[1] + v),
    };
    let taken: Vec<[f64; 4]> = array_at(doc, page, b"Annots")
        .into_iter()
        .flatten()
        .filter_map(|a| follow(doc, a).as_dict().ok())
        .filter(|a| a.get(b"FT").ok().and_then(|f| f.as_name().ok()) == Some(b"Sig"))
        .filter_map(|a| a.get(b"Rect").ok().and_then(|r| rect_of(doc, follow(doc, r))))
        .collect();
    let mut rect = [0.0; 4];
    for n in 0..8 {
        let step = n as f64 * (bh + 6.0);
        let v = if up { m + step } else { h - bh - m - step };
        if n > 0 && (v < 0.0 || v + bh > h) {
            break;
        }
        let (a, c) = (to_page(u, v), to_page(u + bw, v + bh));
        rect = [a.0.min(c.0), a.1.min(c.1), a.0.max(c.0), a.1.max(c.1)];
        if !taken.iter().any(|t| t[0] < rect[2] && t[2] > rect[0] && t[1] < rect[3] && t[3] > rect[1]) {
            break;
        }
    }
    (rect, rot)
}

fn image_objects(bytes: &[u8], mask: ObjectId) -> Res<(Object, Object, u32, u32)> {
    let img = image::load_from_memory(bytes).map_err(|_| "Image de signature illisible : utilisez un PNG ou un JPEG.")?;
    let img = if img.width().max(img.height()) > 900 { img.resize(900, 900, image::imageops::FilterType::Triangle) } else { img };
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let make = |space: &str, data: Vec<u8>| {
        let mut d = Dictionary::new();
        d.set("Type", Object::Name(b"XObject".to_vec()));
        d.set("Subtype", Object::Name(b"Image".to_vec()));
        d.set("Width", Object::Integer(w.into()));
        d.set("Height", Object::Integer(h.into()));
        d.set("BitsPerComponent", Object::Integer(8));
        d.set("ColorSpace", Object::Name(space.as_bytes().to_vec()));
        d.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        Stream::new(d, deflate(&data))
    };
    let mut color = make("DeviceRGB", rgba.pixels().flat_map(|p| [p[0], p[1], p[2]]).collect());
    color.dict.set("SMask", Object::Reference(mask));
    Ok((Object::Stream(color), Object::Stream(make("DeviceGray", rgba.pixels().map(|p| p[3]).collect())), w, h))
}

fn deflate(data: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    let _ = e.write_all(data);
    e.finish().unwrap_or_default()
}

fn win_ansi(s: &str) -> Vec<u8> {
    s.chars()
        .map(|c| match c {
            ' '..='~' | '\u{a0}'..='\u{ff}' => c as u8,
            '€' => 0x80,
            'Œ' => 0x8c,
            'œ' => 0x9c,
            'Š' => 0x8a,
            'š' => 0x9a,
            'Ž' => 0x8e,
            'ž' => 0x9e,
            'Ÿ' => 0x9f,
            '’' => 0x92,
            '‘' => 0x91,
            '“' => 0x93,
            '”' => 0x94,
            '–' => 0x96,
            '—' => 0x97,
            '…' => 0x85,
            _ => b'?',
        })
        .collect()
}

fn appearance(signer: &str, date: &str, reason: &str, rot: i64, image: Option<(ObjectId, u32, u32)>) -> Object {
    let mut c = Vec::new();
    c.extend(format!("q 1 1 1 rg 0.4 0.45 0.55 RG 0.7 w 0.5 0.5 {} {} re B Q\n", BOX_W - 1.0, BOX_H - 1.0).bytes());
    let mut left = 8.0;
    if let Some((_, w, h)) = image {
        let k = (72.0 / w as f64).min((BOX_H - 10.0) / h as f64);
        let (iw, ih) = (w as f64 * k, h as f64 * k);
        c.extend(format!("q {iw:.3} 0 0 {ih:.3} {:.3} {:.3} cm /Im Do Q\n", 5.0 + (72.0 - iw) / 2.0, (BOX_H - ih) / 2.0).bytes());
        left = 83.0;
    }
    let mut line = |y: f64, size: f64, s: &str| {
        let bytes = win_ansi(s);
        // Helvetica letters are about 0.56 em wide on average: shrink, then cut.
        let size = size.min((BOX_W - left - 6.0) / (bytes.len().max(1) as f64 * 0.56)).max(4.5);
        let max = ((BOX_W - left - 6.0) / (size * 0.5)) as usize;
        c.extend(format!("BT /F {size:.2} Tf 0.07 0.09 0.15 rg {left} {y} Td <{}> Tj ET\n", hex::encode(&bytes[..bytes.len().min(max)])).bytes());
    };
    line(46.0, 7.5, "Signé électroniquement par");
    line(31.0, 12.0, signer);
    line(19.0, 7.5, &format!("Le {date}"));
    if !reason.is_empty() {
        line(8.0, 7.5, reason);
    }

    let name = |s: &str| Object::Name(s.as_bytes().to_vec());
    let mut font = Dictionary::new();
    font.set("Type", name("Font"));
    font.set("Subtype", name("Type1"));
    font.set("BaseFont", name("Helvetica"));
    font.set("Encoding", name("WinAnsiEncoding"));
    let mut fonts = Dictionary::new();
    fonts.set("F", Object::Dictionary(font));
    let mut res = Dictionary::new();
    res.set("Font", Object::Dictionary(fonts));
    if let Some((id, ..)) = image {
        let mut x = Dictionary::new();
        x.set("Im", Object::Reference(id));
        res.set("XObject", Object::Dictionary(x));
    }
    let ints = |v: &[i64]| Object::Array(v.iter().map(|i| Object::Integer(*i)).collect());
    let mut d = Dictionary::new();
    d.set("Type", name("XObject"));
    d.set("Subtype", name("Form"));
    d.set("BBox", Object::Array([0.0, 0.0, BOX_W, BOX_H].iter().map(|v| Object::Real(*v)).collect()));
    // The box turns with the page: turn its content back.
    d.set("Matrix", match rot { 90 => ints(&[0, 1, -1, 0, 0, 0]), 180 => ints(&[-1, 0, 0, -1, 0, 0]), 270 => ints(&[0, -1, 1, 0, 0, 0]), _ => ints(&[1, 0, 0, 1, 0, 0]) });
    d.set("Resources", Object::Dictionary(res));
    Object::Stream(Stream::new(d, c))
}

// =========================================================================
// WRITING PDF OBJECTS
// =========================================================================
fn text(s: &str) -> Object {
    let bytes = if s.is_ascii() { s.as_bytes().to_vec() } else { [0xfe, 0xff].into_iter().chain(s.encode_utf16().flat_map(u16::to_be_bytes)).collect() };
    Object::String(bytes, StringFormat::Hexadecimal)
}

fn write_name(out: &mut Vec<u8>, name: &[u8]) {
    out.push(b'/');
    for &b in name {
        if b.is_ascii_alphanumeric() || b"_-.+*:@$&',;=?!^|~".contains(&b) {
            out.push(b);
        } else {
            out.extend(format!("#{b:02X}").bytes());
        }
    }
}

fn write_object(out: &mut Vec<u8>, o: &Object) {
    match o {
        Object::Null => out.extend(b"null"),
        Object::Boolean(b) => out.extend(if *b { &b"true"[..] } else { b"false" }),
        Object::Integer(i) => out.extend(i.to_string().bytes()),
        Object::Real(r) => out.extend(format!("{r:.6}").trim_end_matches('0').trim_end_matches('.').bytes()),
        Object::Name(n) => write_name(out, n),
        Object::String(s, StringFormat::Literal) if s.iter().all(|b| (32..127).contains(b) && !b"()\\".contains(b)) => {
            out.push(b'(');
            out.extend(s);
            out.push(b')');
        }
        Object::String(s, _) => out.extend(format!("<{}>", hex::encode(s)).bytes()),
        Object::Array(a) => {
            out.push(b'[');
            for (i, v) in a.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write_object(out, v);
            }
            out.push(b']');
        }
        Object::Dictionary(d) => write_dict(out, d),
        Object::Stream(s) => {
            let mut d = s.dict.clone();
            d.set("Length", Object::Integer(s.content.len() as i64));
            write_dict(out, &d);
            out.extend(b"\nstream\n");
            out.extend(&s.content);
            out.extend(b"\nendstream");
        }
        Object::Reference(r) => out.extend(format!("{} {} R", r.0, r.1).bytes()),
    }
}

fn write_dict(out: &mut Vec<u8>, d: &Dictionary) {
    out.extend(b"<<");
    for (k, v) in d.iter() {
        write_name(out, k);
        out.push(b' ');
        write_object(out, v);
    }
    out.extend(b">>");
}

/// Offset of the last cross-reference section, and whether it is an old-style table.
fn last_xref(pdf: &[u8]) -> Option<(usize, bool)> {
    let tail = pdf.len().saturating_sub(2048);
    let at = tail + pdf[tail..].windows(9).rposition(|w| w == b"startxref")? + 9;
    let digits: String = pdf[at..].iter().map(|b| *b as char).skip_while(|c| c.is_ascii_whitespace()).take_while(char::is_ascii_digit).collect();
    let pos: usize = digits.parse().ok()?;
    let rest = pdf.get(pos..)?;
    let skip = rest.iter().take_while(|b| b.is_ascii_whitespace()).count();
    Some((pos, rest[skip..].starts_with(b"xref")))
}

fn write_xref(out: &mut Vec<u8>, doc: &Document, offsets: &BTreeMap<ObjectId, usize>, prev: usize, as_table: bool, last: u32, root: ObjectId) {
    let mut d = Dictionary::new();
    d.set("Root", Object::Reference(root));
    d.set("Prev", Object::Integer(prev as i64));
    for k in ["Info", "ID"] {
        if let Ok(v) = doc.trailer.get(k.as_bytes()) {
            d.set(k, v.clone());
        }
    }
    let start = out.len();
    if as_table {
        d.set("Size", Object::Integer(i64::from(last) + 1));
        out.extend(b"xref\n");
        for (id, at) in offsets {
            out.extend(format!("{} 1\n{at:010} {:05} n\r\n", id.0, id.1).bytes());
        }
        out.extend(b"trailer\n");
        write_dict(out, &d);
    } else {
        // The previous section is a stream: the new one has to be a stream too.
        let own = last + 1;
        let mut rows: Vec<(u32, u16, usize)> = offsets.iter().map(|(id, at)| (id.0, id.1, *at)).collect();
        rows.push((own, 0, start));
        d.set("Type", Object::Name(b"XRef".to_vec()));
        d.set("Size", Object::Integer(i64::from(own) + 1));
        d.set("W", Object::Array(vec![Object::Integer(1), Object::Integer(8), Object::Integer(2)]));
        d.set("Index", Object::Array(rows.iter().flat_map(|r| [Object::Integer(r.0.into()), Object::Integer(1)]).collect()));
        let data = rows.iter().flat_map(|r| [1u8].into_iter().chain((r.2 as u64).to_be_bytes()).chain(r.1.to_be_bytes())).collect();
        out.extend(format!("{own} 0 obj\n").bytes());
        write_object(out, &Object::Stream(Stream::new(d, data)));
        out.extend(b"\nendobj");
    }
    out.extend(format!("\nstartxref\n{start}\n%%EOF\n").bytes());
}

// =========================================================================
// VERIFICATION
// =========================================================================
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SignatureReport {
    field: String,
    /// "valide", "alteree" or "inconnue" (cannot be checked here).
    status: &'static str,
    /// What was added to the file afterwards: "aucune", "signatures" or "modifie".
    after: &'static str,
    detail: String,
    signer: String,
    issuer: String,
    self_signed: bool,
    /// Announced by the signer's computer, not proven.
    date: String,
    reason: String,
    valid_from: String,
    valid_to: String,
    outside_validity: bool,
}

fn verify(pdf: &[u8]) -> Res<Vec<SignatureReport>> {
    let doc = load(pdf)?;
    Ok(signed_fields(&doc)
        .into_iter()
        .map(|(field, sig)| {
            let read = |k: &[u8]| sig.get(k).ok().and_then(|o| lopdf::decode_text_string(follow(&doc, o)).ok()).unwrap_or_default();
            let mut r = SignatureReport { field, status: "inconnue", after: "aucune", reason: read(b"Reason"), date: pdf_date(&read(b"M")), ..Default::default() };
            match check(pdf, &doc, sig, &mut r) {
                Ok(()) => r.status = "valide",
                Err(Problem::Altered(d)) => (r.status, r.detail) = ("alteree", d.into()),
                Err(Problem::Unknown(d)) => (r.status, r.detail) = ("inconnue", d.into()),
            }
            r
        })
        .collect())
}

enum Problem {
    Altered(&'static str),
    Unknown(&'static str),
}

/// "D:20261224101500+01'00'" -> "2026-12-24T10:15:00+01:00"
fn pdf_date(s: &str) -> String {
    let s = s.trim_start_matches("D:");
    let d: String = s.chars().take_while(char::is_ascii_digit).collect();
    if d.len() < 8 {
        return String::new();
    }
    let t = format!("{d:0<14}");
    let zone: String = s[d.len()..].chars().filter(|c| *c != '\'').collect();
    let zone = match zone.len() {
        5 if zone.is_ascii() => format!("{}:{}", &zone[..3], &zone[3..]),
        _ => "Z".into(),
    };
    format!("{}-{}-{}T{}:{}:{}{zone}", &t[..4], &t[4..6], &t[6..8], &t[8..10], &t[10..12], &t[12..14])
}

fn check(pdf: &[u8], doc: &Document, sig: &Dictionary, r: &mut SignatureReport) -> Result<(), Problem> {
    use Problem::*;
    let range: Vec<usize> = array_at(doc, sig, b"ByteRange").map(|a| a.iter().filter_map(|v| v.as_i64().ok()?.try_into().ok()).collect()).unwrap_or_default();
    let bad = "La zone signée du fichier n’est pas cohérente.";
    let [0, gap, after, len] = range[..] else { return Err(Altered(bad)) };
    let end = after.checked_add(len).filter(|e| gap < after && *e <= pdf.len()).ok_or(Altered(bad))?;
    // The only part left out of the signature must be the signature itself.
    let hole = &pdf[gap..after];
    let inner = hole.strip_prefix(b"<").and_then(|h| h.strip_suffix(b">")).ok_or(Altered(bad))?;
    let digits: Vec<u8> = inner.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
    let raw = hex::decode(&digits).map_err(|_| Altered(bad))?;
    if !doc.was_encrypted() && !doc.is_encrypted() && sig.get(b"Contents").ok().and_then(|c| c.as_str().ok()) != Some(&raw[..]) {
        return Err(Altered(bad));
    }

    r.after = if pdf[end..].iter().all(u8::is_ascii_whitespace) { "aucune" } else { later_changes(&pdf[..end], doc) };

    let kind = sig.get(b"SubFilter").ok().and_then(|n| n.as_name().ok()).unwrap_or_default();
    if kind == b"ETSI.RFC3161" {
        return Err(Unknown("Horodatage du document : il n’est pas vérifié par Toolityy."));
    }
    if ![&b"adbe.pkcs7.detached"[..], b"ETSI.CAdES.detached"].contains(&kind) {
        return Err(Unknown("Ancien format de signature, non pris en charge."));
    }
    let unread = Unknown("La signature utilise une écriture non prise en charge.");
    let Some(cms) = der_prefix(&raw) else { return Err(unread) };
    let Ok(data) = ContentInfo::from_der(cms).and_then(|c| c.content.to_der()).and_then(|d| SignedData::from_der(&d)) else { return Err(unread) };
    let Some(info) = data.signer_infos.0.as_slice().first() else { return Err(unread) };
    let cert = data.certificates.iter().flat_map(|c| c.0.iter()).find_map(|c| match c {
        CertificateChoices::Certificate(c) if is_signer(c, &info.sid) => Some(c),
        _ => None,
    });
    let Some(cert) = cert else { return Err(Unknown("Le certificat du signataire manque dans la signature.")) };
    let tbs = cert.tbs_certificate();
    let day = |t: &x509_cert::time::Time| chrono::DateTime::from_timestamp(t.to_unix_duration().as_secs() as i64, 0).map_or(String::new(), |d| d.to_rfc3339());
    r.signer = display_name(tbs.subject());
    r.issuer = display_name(tbs.issuer());
    r.self_signed = is_self_signed(cert);
    r.valid_from = day(&tbs.validity().not_before);
    r.valid_to = day(&tbs.validity().not_after);

    let Some(digest) = hash(info.digest_alg.oid, &[&pdf[..gap], &pdf[after..end]]) else {
        return Err(Unknown("Empreinte trop ancienne ou inconnue (par exemple SHA-1) : signature non vérifiée."));
    };
    let changed = Altered("Le contenu signé a été modifié : la signature ne correspond plus.");
    let signed = match &info.signed_attrs {
        None => digest,
        Some(attrs) => {
            let value = |oid| attrs.iter().find(|a| a.oid == oid).and_then(|a| a.values.get(0));
            if r.date.is_empty() {
                if let Some(t) = value(SIGNING_TIME).and_then(|v| v.decode_as::<x509_cert::time::Time>().ok()) {
                    r.date = day(&t);
                }
            }
            if value(MESSAGE_DIGEST).map(Any::value) != Some(&digest[..]) {
                return Err(changed);
            }
            match attrs.to_der().ok().and_then(|d| hash(info.digest_alg.oid, &[&d])) {
                Some(h) => h,
                None => return Err(unread),
            }
        }
    };
    if let (Ok(d), Ok(a), Ok(b)) = (chrono::DateTime::parse_from_rfc3339(&r.date), chrono::DateTime::parse_from_rfc3339(&r.valid_from), chrono::DateTime::parse_from_rfc3339(&r.valid_to)) {
        r.outside_validity = d < a || d > b;
    }

    let Ok(spki) = tbs.subject_public_key_info().to_der() else { return Err(unread) };
    match check_signature(info, &spki, &signed) {
        Some(true) => Ok(()),
        Some(false) => Err(Altered("La signature ne correspond pas au certificat.")),
        None => Err(Unknown("Méthode de signature non prise en charge.")),
    }
}

/// The signature without the zeros that fill its reserved space.
fn der_prefix(b: &[u8]) -> Option<&[u8]> {
    let first = *b.get(1)? as usize;
    let (head, len) = if first < 0x80 {
        (2, first)
    } else {
        let n = first & 0x7f;
        if n == 0 || n > 4 {
            return None;
        }
        (2 + n, b.get(2..2 + n)?.iter().fold(0usize, |a, x| a << 8 | *x as usize))
    };
    b.get(..head.checked_add(len)?)
}

fn is_signer(c: &Certificate, sid: &SignerIdentifier) -> bool {
    match sid {
        SignerIdentifier::IssuerAndSerialNumber(i) => &i.issuer == c.tbs_certificate().issuer() && &i.serial_number == c.tbs_certificate().serial_number(),
        SignerIdentifier::SubjectKeyIdentifier(k) => matches!(c.tbs_certificate().get_extension::<SubjectKeyIdentifier>(), Ok(Some((_, s))) if &s == k),
    }
}

fn check_signature(info: &SignerInfo, spki: &[u8], hashed: &[u8]) -> Option<bool> {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    let sig = info.signature.as_bytes();
    let alg = info.signature_algorithm.oid;
    if [RSA, RSA_SHA256, RSA_SHA384, RSA_SHA512, RSA_PSS].contains(&alg) {
        let key = RsaPublicKey::from_public_key_der(spki).ok()?;
        let digest = info.digest_alg.oid;
        if alg == RSA_PSS {
            let p = info.signature_algorithm.parameters.as_ref()?.to_der().ok()?;
            let salt = <rsa::pkcs1::RsaPssParams<Any> as Decode>::from_der(&p).ok()?.salt_len as usize;
            return Some(match digest {
                SHA256 => key.verify(Pss::<Sha256>::new_with_salt(salt), hashed, sig),
                SHA384 => key.verify(Pss::<Sha384>::new_with_salt(salt), hashed, sig),
                _ => key.verify(Pss::<Sha512>::new_with_salt(salt), hashed, sig),
            }
            .is_ok());
        }
        let scheme = match digest {
            SHA256 => Pkcs1v15Sign::new::<Sha256>(),
            SHA384 => Pkcs1v15Sign::new::<Sha384>(),
            _ => Pkcs1v15Sign::new::<Sha512>(),
        };
        return Some(key.verify(scheme, hashed, sig).is_ok());
    }
    if let Ok(k) = p256::ecdsa::VerifyingKey::from_public_key_der(spki) {
        return Some(p256::ecdsa::Signature::from_der(sig).is_ok_and(|s| k.verify_prehash(hashed, &s).is_ok()));
    }
    let k = p384::ecdsa::VerifyingKey::from_public_key_der(spki).ok()?;
    Some(p384::ecdsa::Signature::from_der(sig).is_ok_and(|s| k.verify_prehash(hashed, &s).is_ok()))
}

/// Compares the file as it was signed with what it became. Only new signature fields are
/// harmless; anything else is reported as a change.
fn later_changes(signed: &[u8], now: &Document) -> &'static str {
    let Ok(old) = Document::load_mem(signed) else { return "modifie" };
    let plumbing = |o: &Object| {
        let d = match o {
            Object::Stream(s) => &s.dict,
            Object::Dictionary(d) => d,
            _ => return false,
        };
        matches!(d.get(b"Type").ok().and_then(|t| t.as_name().ok()), Some(b"XRef" | b"ObjStm"))
    };
    let is_sig = |o: &Object| {
        follow(now, o).as_dict().ok().is_some_and(|d| d.get(b"FT").ok().and_then(|f| f.as_name().ok()) == Some(b"Sig") && !d.has(b"Kids"))
    };
    // Same list, plus signature fields at the end.
    let only_sigs_added = |a: Option<&Vec<Object>>, b: Option<&Vec<Object>>| {
        let (a, b) = (a.map_or(&[][..], |v| v), b.map_or(&[][..], |v| v));
        b.len() >= a.len() && b[..a.len()] == *a && b[a.len()..].iter().all(|o| o.as_reference().is_ok() && is_sig(o))
    };
    let without = |d: &Dictionary, keys: &[&[u8]]| {
        let mut d = d.clone();
        keys.iter().for_each(|k| {
            d.remove(k);
        });
        d
    };
    let form_ok = |a: &Dictionary, b: &Dictionary| {
        let keys: &[&[u8]] = &[b"Fields", b"SigFlags"];
        without(a, keys) == without(b, keys) && only_sigs_added(array_at(&old, a, b"Fields"), array_at(now, b, b"Fields"))
    };
    let empty = Dictionary::new();
    let root = |d: &Document| d.trailer.get(b"Root").ok().and_then(|r| r.as_reference().ok());
    if root(&old) != root(now) {
        return "modifie";
    }
    let form_id = |d: &Document| d.catalog().ok().and_then(|c| c.get(b"AcroForm").ok()).and_then(|r| r.as_reference().ok());
    for (id, a) in &old.objects {
        let Some(b) = now.objects.get(id) else {
            if plumbing(a) {
                continue;
            }
            return "modifie";
        };
        if a == b || plumbing(a) {
            continue;
        }
        let ok = match (a, b) {
            (Object::Array(x), Object::Array(y)) => only_sigs_added(Some(x), Some(y)),
            (Object::Dictionary(x), Object::Dictionary(y)) => {
                if Some(*id) == root(now) {
                    let keys: &[&[u8]] = &[b"AcroForm"];
                    without(x, keys) == without(y, keys) && form_ok(dict_at(&old, x, b"AcroForm").unwrap_or(&empty), dict_at(now, y, b"AcroForm").unwrap_or(&empty))
                } else if Some(*id) == form_id(now) {
                    form_ok(x, y)
                } else if x.get(b"Type").ok().and_then(|t| t.as_name().ok()) == Some(b"Page") {
                    let keys: &[&[u8]] = &[b"Annots"];
                    without(x, keys) == without(y, keys) && only_sigs_added(array_at(&old, x, b"Annots"), array_at(now, y, b"Annots"))
                } else {
                    false
                }
            }
            _ => false,
        };
        if !ok {
            return "modifie";
        }
    }
    "signatures"
}

// =========================================================================
// PASSWORD PROTECTION
// =========================================================================
/// Full rewrite with AES-256 encryption; the password is needed to open the file.
fn protect(pdf: &[u8], password: &str) -> Res<Vec<u8>> {
    use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
    if password.chars().count() < 6 {
        return Err("Choisissez un mot de passe d’au moins 6 caractères.".into());
    }
    let mut doc = load(pdf)?;
    if doc.is_encrypted() || doc.was_encrypted() {
        return Err("Ce PDF a déjà un mot de passe.".into());
    }
    if !signed_fields(&doc).is_empty() {
        return Err("Ce PDF est signé : ajouter un mot de passe annulerait la signature.".into());
    }
    let failed = "La protection n’a pas pu être ajoutée.";
    let mut key = Zeroizing::new([0u8; 32]);
    p12_keystore::rand::Rng::fill_bytes(&mut rng(), &mut key[..]);
    let mut owner = Zeroizing::new([0u8; 32]);
    p12_keystore::rand::Rng::fill_bytes(&mut rng(), &mut owner[..]);
    let owner = Zeroizing::new(hex::encode(&owner[..]));
    let filter: std::sync::Arc<dyn CryptFilter> = std::sync::Arc::new(Aes256CryptFilter);
    if doc.trailer.get(b"ID").is_err() {
        let id = Object::String(Sha256::digest(pdf)[..16].to_vec(), StringFormat::Hexadecimal);
        doc.trailer.set("ID", Object::Array(vec![id.clone(), id]));
    }
    let state = lopdf::EncryptionState::try_from(lopdf::EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key[..],
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        // Nobody knows the owner password: the permissions below allow everything anyway.
        owner_password: &owner,
        user_password: password,
        permissions: lopdf::Permissions::all(),
    })
    .map_err(|_| "Ce mot de passe contient des caractères non acceptés.")?;
    doc.encrypt(&state).map_err(|_| failed)?;
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|_| failed)?;
    // Check that the file opens with this password before handing it over.
    open_with(&out, password).map_err(|_| failed)?;
    Ok(out)
}

fn open_with(pdf: &[u8], password: &str) -> lopdf::Result<Document> {
    Document::load_mem_with_options(pdf, lopdf::LoadOptions::with_password(password))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PWD: &str = "un-mot-de-passe-é";

    fn sample(streams: bool) -> Vec<u8> {
        let mut doc = Document::with_version("1.7");
        let pages = doc.new_object_id();
        let content = doc.add_object(Stream::new(Dictionary::new(), b"BT /F 12 Tf (Bonjour) Tj ET".to_vec()));
        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Parent", Object::Reference(pages));
        page.set("Contents", Object::Reference(content));
        page.set("Rotate", Object::Integer(90));
        let page = doc.add_object(Object::Dictionary(page));
        let mut tree = Dictionary::new();
        tree.set("Type", Object::Name(b"Pages".to_vec()));
        tree.set("Kids", Object::Array(vec![Object::Reference(page)]));
        tree.set("Count", Object::Integer(1));
        tree.set("MediaBox", Object::Array(vec![0.into(), 0.into(), 595.into(), 842.into()]));
        doc.objects.insert(pages, Object::Dictionary(tree));
        let mut root = Dictionary::new();
        root.set("Type", Object::Name(b"Catalog".to_vec()));
        root.set("Pages", Object::Reference(pages));
        let root = doc.add_object(Object::Dictionary(root));
        doc.trailer.set("Root", Object::Reference(root));
        let mut out = Vec::new();
        if streams {
            doc.save_modern(&mut out).unwrap();
        } else {
            doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
            doc.save_to(&mut out).unwrap();
        }
        out
    }

    fn ec(name: &str) -> Vec<u8> {
        use p256::elliptic_curve::Generate;
        let key = p256::ecdsa::SigningKey::generate_from_rng(&mut rng());
        let der = key.to_pkcs8_der().unwrap().as_bytes().to_vec();
        create_certificate::<_, p256::ecdsa::DerSignature>(name, "a@exemple.fr", PWD, &key, &der).unwrap()
    }

    fn png() -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(30, 10, image::Rgba([10, 20, 200, 128])).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn signs_twice_and_detects_changes() {
        let a = Identity::open(&ec("Zoé Martin"), PWD).unwrap();
        let b = Identity::open(&ec("Paul Durand"), PWD).unwrap();
        for streams in [false, true] {
            let pdf = sample(streams);
            assert_eq!(last_xref(&pdf).unwrap().1, !streams);
            let image = png();
            let one = sign(&pdf, &a, "Bon pour accord", Some(Place { page: 1, position: "bas-droite", image: Some(&image) })).unwrap();
            assert!(one.starts_with(&pdf));
            let r = verify(&one).unwrap();
            assert_eq!((r.len(), r[0].status, r[0].after, r[0].signer.as_str(), r[0].self_signed), (1, "valide", "aucune", "Zoé Martin", true));
            assert_eq!(r[0].reason, "Bon pour accord");
            assert!(!r[0].outside_validity && r[0].date.starts_with("20"), "{:?}", r[0]);

            // The second signature leaves the first one valid.
            let two = sign(&one, &b, "", None).unwrap();
            let r = verify(&two).unwrap();
            assert_eq!(r.iter().map(|x| (x.status, x.after, x.signer.as_str())).collect::<Vec<_>>(), [("valide", "signatures", "Zoé Martin"), ("valide", "aucune", "Paul Durand")]);
            assert_eq!((r[0].field.as_str(), r[1].field.as_str()), ("Signature1", "Signature2"));

            // One byte changed in the signed part.
            let mut bad = one.clone();
            let at = bad.windows(4).position(|w| w == b"/Pag").unwrap();
            assert!(at < pdf.len() || streams);
            bad[10] ^= 1;
            assert_eq!(verify(&bad).unwrap()[0].status, "alteree");

            // A page replaced by a later revision.
            let doc = load(&one).unwrap();
            let page = *doc.get_pages().values().next().unwrap();
            let mut changed = doc.get_dictionary(page).unwrap().clone();
            changed.set("Rotate", Object::Integer(0));
            let mut late = one.clone();
            let mut offsets = BTreeMap::new();
            offsets.insert(page, late.len());
            late.extend(format!("{} 0 obj\n", page.0).bytes());
            write_object(&mut late, &Object::Dictionary(changed));
            late.extend(b"\nendobj\n");
            let root = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
            let (prev, table) = last_xref(&one).unwrap();
            write_xref(&mut late, &doc, &offsets, prev, table, doc.max_id + 1, root);
            let r = verify(&late).unwrap();
            assert_eq!((r[0].status, r[0].after), ("valide", "modifie"));

            if let Ok(dir) = std::env::var("PDF_SIGN_OUT") {
                std::fs::write(format!("{dir}/signe-{streams}.pdf"), &two).unwrap();
            }
        }
    }

    #[test]
    fn signs_with_rsa() {
        let key = RsaPrivateKey::new(&mut rng(), 2048).unwrap();
        let signer = rsa::pkcs1v15::SigningKey::<Sha256>::new(key.clone());
        let der = key.to_pkcs8_der().unwrap().as_bytes().to_vec();
        let p12 = create_certificate::<_, rsa::pkcs1v15::Signature>("Entreprise", "", PWD, &signer, &der).unwrap();
        let out = sign(&sample(true), &Identity::open(&p12, PWD).unwrap(), "", None).unwrap();
        assert_eq!(verify(&out).unwrap()[0].status, "valide");
        if let Ok(dir) = std::env::var("PDF_SIGN_OUT") {
            std::fs::write(format!("{dir}/rsa.pdf"), &out).unwrap();
        }
    }

    #[test]
    fn wrong_password_is_a_clean_error() {
        let p12 = ec("Zoé");
        let e = Identity::open(&p12, "motdepasse-secret").err().unwrap();
        assert_eq!(e, "Mot de passe du certificat incorrect.");
        assert!(Identity::open(b"pas un certificat", PWD).is_err());
        assert!(sign(b"pas un pdf", &Identity::open(&p12, PWD).unwrap(), "", None).is_err());
    }

    #[test]
    fn password_protects_the_file() {
        let out = protect(&sample(true), "mot de passe").unwrap();
        assert!(!out.windows(7).any(|w| w == b"Bonjour"));
        assert!(open_with(&out, "autre").is_err());
        let doc = open_with(&out, "mot de passe").unwrap();
        let page = *doc.get_pages().values().next().unwrap();
        assert!(doc.get_page_content(page).windows(7).any(|w| w == b"Bonjour"));
        if let Ok(dir) = std::env::var("PDF_SIGN_OUT") {
            std::fs::write(format!("{dir}/protege.pdf"), &out).unwrap();
        }
    }
}
