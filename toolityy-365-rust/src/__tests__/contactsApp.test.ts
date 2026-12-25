// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createListStore, decodeText, findDuplicates, matches, mergeContacts, mountContacts, nextBirthdays, parseBirthday, parseContactsFile, parseCsv, parseVcf, planImport, storeIo, toCsv, toVcf, type Contact } from '../apps/contactsApp';

const old = (id: string, name: string, email = '', phone = '', x: object = {}) => ({ id, name, email, phone, company: '', notes: '', ...x }) as Contact;
const wait = () => new Promise((r) => setTimeout(r, 5));
const bytes = (s: string) => new TextEncoder().encode(s);
function disk<T>(start: T[] | null) {
  const s = { list: start, fail: false, saves: 0 };
  return { s, io: { load: async () => s.list && structuredClone(s.list), save: async (l: T[]) => { if (s.fail) throw new Error('plein'); s.saves++; s.list = structuredClone(l); } } };
}

describe('shared list', () => {
  it('keeps the changes of another window and retries after a failure', async () => {
    const { s, io } = disk<Contact>([old('a', 'A')]);
    const st = createListStore<Contact>('t', io);
    await st.init();
    s.list = [old('a', 'A'), old('b', 'B')];
    await st.commit((l) => [...l, old('c', 'C')]);
    expect(s.list.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    s.fail = true;
    expect(await st.commit((l) => l.filter((c) => c.id !== 'a'))).toBeNull();
    expect(st.hasPending()).toBe(true);
    s.fail = false;
    await st.commit((l) => l.filter((c) => c.id !== 'b'));
    expect(s.list.map((c) => c.id)).toEqual(['c']);
    s.list = null;
    await st.commit((l) => [...l, old('d', 'D')]);
    expect((s.list as Contact[] | null)!.map((c) => c.id)).toEqual(['c', 'd']);
  });
  it('tells the other lists that share the storage', async () => {
    const mem: any = { k: [old('a', 'A')] };
    const io = storeIo<Contact>('k', async (k) => mem[k], async (k, v) => { mem[k] = v; return true; });
    const [x, y] = [createListStore('x', io), createListStore('x', io)];
    await x.init(); await y.init();
    await x.commit((l) => [...l, old('b', 'B')]);
    await wait();
    expect(y.items()).toHaveLength(2);
  });
});

describe('files', () => {
  it('reads Google, English and French', () => {
    const [a] = parseCsv('First Name,Middle Name,Last Name,Phonetic First Name,Organization Name,Birthday,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value,Address 1 - Street,Address 1 - City,Address 1 - Postal Code\nZoé,,Martin,x,ACME,--04-12,"ligne 1\nligne 2",Amis ::: * myContacts ::: * starred,Work,z@ex.fr ::: z2@ex.fr,Mobile,+33 6 01 02 03 04,1 rue A,Lyon,69001').contacts;
    expect(a).toMatchObject({ name: 'Zoé Martin', firstName: 'Zoé', lastName: 'Martin', email: 'z@ex.fr', phone: '+33 6 01 02 03 04', company: 'ACME', birthday: '--04-12', notes: 'ligne 1\nligne 2', groups: ['Amis'], favorite: true, address: { street: '1 rue A', city: 'Lyon', postalCode: '69001' } });
    expect(a.emails).toEqual([{ label: 'Travail', value: 'z@ex.fr' }, { label: 'Travail', value: 'z2@ex.fr' }]);
    const [b] = parseCsv('Name,Given Name,Family Name,E-mail 1 - Type,E-mail 1 - Value,Organization 1 - Name\nLéa Roy,Léa,Roy,* Home,l@ex.fr,Org').contacts;
    expect(b).toMatchObject({ name: 'Léa Roy', lastName: 'Roy', email: 'l@ex.fr', company: 'Org' });
    const [c] = parseCsv('Prénom,Nom de famille,Nom de l’organisation,Libellés,E-mail 1 - Libellé,E-mail 1 - Valeur,Téléphone 1 - Libellé,Téléphone 1 - Valeur\nInès,Petit,Org,Amis,Domicile,i@ex.fr,Mobile,0601020304').contacts;
    expect(c).toMatchObject({ name: 'Inès Petit', email: 'i@ex.fr', phone: '0601020304', company: 'Org', groups: ['Amis'] });
  });
  it('reads Outlook, English and French in Windows-1252', () => {
    const [a] = parseCsv('First Name,Last Name,Company,Job Title,Home Street,Home City,Home Postal Code,Home Country/Region,Business Phone,Mobile Phone,Birthday,E-mail Address,E-mail Type,E-mail Display Name,E-mail 2 Address,Notes\nJohn,Doe,ACME,Boss,1 Main St,Paris,75001,France,111,222,4/12/1985,j@ex.com,SMTP,John D,j2@ex.com,Hi').contacts;
    expect(a).toMatchObject({ name: 'John Doe', email: 'j@ex.com', phone: '111', birthday: '1985-04-12', company: 'ACME', notes: 'Hi\nFonction : Boss', address: { street: '1 Main St', city: 'Paris', postalCode: '75001', country: 'France' } });
    expect(a.emails!.map((x) => x.value)).toEqual(['j@ex.com', 'j2@ex.com']);
    const fr = '"Titre";"Prénom";"Nom";"Société";"Rue (domicile)";"Ville (domicile)";"Dép/Région (domicile)";"Code postal (domicile)";"Pays/Région (domicile)";"Téléphone (bureau)";"Tél. mobile";"Adresse de messagerie";"Type de messagerie";"Nom complet de l\'adresse de messagerie";"Anniversaire";"Notes"\r\n"M.";"Rémi";"Durand";"Été";"2 rue B";"Nice";"06";"06000";"France";"333";"444";"r@ex.fr";"SMTP";"Rémi D";"05/11/1990";"Bonjour"';
    const latin = Uint8Array.from(fr, (ch) => ch.charCodeAt(0));
    const [b] = parseContactsFile('c.csv', latin).contacts;
    expect(b).toMatchObject({ name: 'Rémi Durand', firstName: 'Rémi', lastName: 'Durand', company: 'Été', email: 'r@ex.fr', birthday: '1990-11-05', notes: 'Bonjour', address: { street: '2 rue B', city: 'Nice', postalCode: '06000', region: '06', country: 'France' } });
    expect(b.phones).toEqual([{ label: 'Travail', value: '333' }, { label: 'Mobile', value: '444' }]);
  });
  it('still reads the older export of the suite', () => {
    const [a] = parseCsv('\ufeffNom;E-mail;Téléphone;Société;Notes\r\n"Ana ""B"" Roy";"a@ex.fr";"01";"S";"n;1"').contacts;
    expect(a).toMatchObject({ name: 'Ana "B" Roy', email: 'a@ex.fr', phone: '01', company: 'S', notes: 'n;1' });
  });
  it('reads vCard 2.1, 3.0 and 4.0', () => {
    const r = parseVcf('BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Lef=C3=A8vre;Zo=C3=\r\n=A9;;;\r\nTEL;CELL;PREF:06\r\nNOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=ISO-8859-1:=E9t=E9=0D=0Afin\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe\\, Jr;Jane;;;\r\nFN:Jane Doe\r\nitem1.EMAIL;type=INTERNET:j@ex\r\n .com\r\nitem1.X-ABLabel:École\r\nBDAY;X-APPLE-OMIT-YEAR=1604:1604-04-12\r\nADR;TYPE=HOME:;;1 rue A\\nBat B;Lyon;;69001;France\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:4.0\r\nFN:Max\r\nTEL;VALUE=uri;TYPE="voice,work";PREF=1:tel:+33-1\r\nBDAY:--0229\r\nEND:VCARD').contacts;
    expect(r[0]).toMatchObject({ name: 'Zoé Lefèvre', phone: '06', phones: [{ label: 'Mobile', value: '06' }], notes: 'été\nfin' });
    expect(r[1]).toMatchObject({ name: 'Jane Doe', lastName: 'Doe, Jr', email: 'j@ex.com', emails: [{ label: 'École', value: 'j@ex.com' }], birthday: '--04-12', address: { street: '1 rue A\nBat B', city: 'Lyon', postalCode: '69001', country: 'France' } });
    expect(r[2]).toMatchObject({ phone: '+33-1', birthday: '--02-29' });
  });
  const full = { id: 'x', name: 'Zoé d’Été-Martin', firstName: 'Zoé', lastName: 'd’Été-Martin', email: 'z@ex.fr', phone: '+33 6 01', company: 'A; B, C', notes: 'é'.repeat(90) + '\nligne ; 2, fin \\ ok', emails: [{ label: 'Travail', value: 'z@ex.fr' }, { label: 'École', value: 'z2@ex.fr' }], phones: [{ label: 'Mobile', value: '+33 6 01' }], address: { street: '1 rue A', city: 'Lyon', postalCode: '69001', region: 'Rhône', country: 'France' }, birthday: '1985-04-12', groups: ['Amis', 'Vélo'], favorite: true } as Contact;
  it.each(['2.1', '3.0', '4.0'] as const)('writes vCard %s that reads back the same', (v) => {
    const { id, ...want } = full;
    const txt = toVcf([full], v);
    expect(txt.split('\r\n').every((l) => bytes(l).length <= 76)).toBe(true);
    expect(parseVcf(txt).contacts[0]).toEqual(want);
    const simple = parseVcf(toVcf([old('o', 'Jean Tout')], v)).contacts[0];
    expect(simple.name).toBe('Jean Tout');
    expect(simple.lastName).toBeUndefined();
  });
  it.each(['excel', 'google', 'outlook-fr', 'outlook-en'] as const)('writes CSV %s that reads back', (k) => {
    const back = parseCsv(toCsv([full, old('o', '=1+1', '', '+33 6')], k)).contacts;
    expect(back[0]).toMatchObject({ firstName: 'Zoé', lastName: 'd’Été-Martin', email: 'z@ex.fr', phone: '+33 6 01', company: 'A; B, C', notes: full.notes, address: full.address, birthday: '1985-04-12', groups: ['Amis', 'Vélo'] });
    expect(back[0].emails).toHaveLength(2);
    expect(back[1]).toMatchObject({ name: '=1+1', phone: '+33 6' });
    if (k === 'excel') expect(toCsv([old('o', '=1+1')])).toContain(`"'=1+1"`);
  });
  it('reads dates and encodings', () => {
    expect(parseBirthday('31/12/1980')).toBe('1980-12-31');
    expect(parseBirthday('12/31/1980', true)).toBe('1980-12-31');
    expect(parseBirthday('31/02/1980')).toBe('');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toContain('A');
  });
});

describe('list', () => {
  it('searches without accents, and finds and merges duplicates', () => {
    const l = [old('a', 'Zoé Roy', 'Z@ex.fr', '06 01 02 03 04', { custom: 1 }), old('b', 'Roy Zoe', '', '+33601020304', { company: 'X', other: 2 }), old('c', 'Max')];
    expect(matches(l[0], 'zoe 0601')).toBe(true);
    expect(findDuplicates(l)).toEqual([{ ids: ['a', 'b'], reasons: ['même numéro', 'même nom'] }]);
    expect(mergeContacts([l[0], l[1]])).toMatchObject({ id: 'a', name: 'Zoé Roy', company: 'X', custom: 1, other: 2, notes: 'Autre nom : Roy Zoe' });
    expect(planImport(l, [{ name: 'Autre', email: 'z@EX.fr', phone: '', company: '', notes: '' }, { name: 'max', email: '', phone: '1', company: '', notes: '' }]).map((r) => r.sameAs)).toEqual(['a', 'c']);
  });
  it('gives the next birthdays', () => {
    const ev = nextBirthdays([old('a', 'A', '', '', { birthday: '2000-02-29' }), old('b', 'B', '', '', { birthday: '--12-31' })], new Date(2026, 11, 24));
    expect(ev.map((e) => [e.date, e.title])).toEqual([['2026-12-31', 'Anniversaire de B'], ['2027-02-28', 'Anniversaire de A (27 ans)']]);
  });
});

describe('page', () => {
  let host: HTMLElement;
  let mem: ReturnType<typeof disk<Contact>>;
  const toast = vi.fn();
  const click = async (s: string) => { host.querySelector<HTMLElement>(s)!.click(); await wait(); };
  const set = (s: string, v: string, ev = 'input') => { const e = host.querySelector<HTMLInputElement>(s)!; e.value = v; e.dispatchEvent(new Event(ev, { bubbles: true })); };
  const submit = async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await wait(); };
  const open = async (l: Contact[], x: object = {}) => {
    mem = disk<Contact>(l);
    host = document.body.appendChild(document.createElement('div'));
    return mountContacts(host, { io: mem.io, toast, pickFile: async () => null, saveFile: async () => {}, composeMail: () => {}, ...x });
  };
  beforeEach(() => { document.body.innerHTML = ''; toast.mockClear(); });

  it('opens old data without writing, edits only what changed, keeps unknown fields', async () => {
    const mail = vi.fn();
    await open([old('a', 'Ana', 'a@ex.fr', '01', { custom: { k: 1 } })], { composeMail: mail });
    expect(mem.s.saves).toBe(0);
    await click('[data-id="a"]');
    await click('[data-mail]');
    expect(mail).toHaveBeenCalledWith('a@ex.fr');
    await click('[data-act="edit"]');
    mem.s.list![0].notes = 'écrit ailleurs';
    set('[data-f="company"]', 'ACME');
    await submit();
    expect(mem.s.list![0]).toMatchObject({ name: 'Ana', email: 'a@ex.fr', phone: '01', company: 'ACME', notes: 'écrit ailleurs', custom: { k: 1 } });
  });
  it('searches without losing the focus or the form, deletes and undoes', async () => {
    await open([old('a', 'Ana'), old('b', 'Éric')]);
    await click('[data-act="new"]');
    set('[data-f="firstName"]', 'Lou');
    const q = host.querySelector<HTMLInputElement>('[data-q]')!;
    q.focus();
    set('[data-q]', 'eri');
    expect(document.activeElement).toBe(q);
    expect(host.querySelectorAll('.ct-row')).toHaveLength(1);
    expect(host.querySelector<HTMLInputElement>('[data-f="firstName"]')!.value).toBe('Lou');
    await submit();
    expect(mem.s.list![0]).toMatchObject({ name: 'Lou', firstName: 'Lou', email: '', phone: '' });
    await click('[data-id="b"]');
    await click('[data-act="del"]');
    expect(mem.s.list).toHaveLength(2);
    await click('[data-act="undo"]');
    expect(mem.s.list!.some((c) => c.id === 'b')).toBe(true);
  });
  it('previews an import, merges duplicates on request, and undoes the merge', async () => {
    const c = await open([old('a', 'Ana', 'a@ex.fr')]);
    c.importFile('x.csv', bytes('Prénom;Nom;E-mail;Téléphone\nAna;Roy;a@ex.fr;01\nMax;Roy;m@ex.fr;02'));
    expect(mem.s.list).toHaveLength(1);
    expect(host.querySelectorAll('[data-row]')).toHaveLength(2);
    host.querySelector<HTMLSelectElement>('[data-dupmode]')!.value = 'add';
    await click('[data-act="doimport"]');
    expect(mem.s.list).toHaveLength(3);
    await click('[data-act="dups"]');
    expect(host.querySelector('[data-preview]')!.textContent).toContain('a@ex.fr');
    await click('[data-act="merge"]');
    expect(mem.s.list).toHaveLength(2);
    await click('[data-act="undo"]');
    expect(mem.s.list).toHaveLength(3);
  });
});
