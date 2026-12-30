// Google Drive for Rent Manager Pro. Every device signs in to the same Google account, and Google lets this app
// reach only the files it made itself (the drive.file permission). Each device writes its own records file and reads
// the others', so two people saving at the same moment can never overwrite each other; core.js merges the copies.
(() => {
  'use strict';
  const LOGIN = 'https://oauth2.googleapis.com/';
  const API = 'https://www.googleapis.com/drive/v3/files';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const KEY = 'rms-google-drive', FOLDER = 'Rent Manager Pro', FOLDER_TYPE = 'application/vnd.google-apps.folder';
  const SMALL = 5 * 1024 * 1024; // Google's limit for sending a file in one request
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const save = (change) => localStorage.setItem(KEY, JSON.stringify({ ...read(), ...change }));
  class SignInNeeded extends Error {}
  /** A setup or account problem the person can fix. Its message is shown in Settings. */
  class Fixable extends Error {}

  async function login(path, fields) {
    let res;
    try { res = await fetch(LOGIN + path, { method: 'POST', body: new URLSearchParams(fields) }); } catch { throw new Error('offline'); }
    try { return await res.json(); } catch { throw new Error('unexpected reply'); }
  }
  const keepTokens = (t) => save({ access: t.access_token, expires: Date.now() + (t.expires_in - 120) * 1000, ...(t.refresh_token && { refresh: t.refresh_token }) });
  let refreshing = null;
  async function token(force) {
    const s = read();
    if (!s.refresh) throw new SignInNeeded();
    if (!force && s.access && Date.now() < s.expires) return s.access;
    refreshing = refreshing || (async () => {
      const t = await login('token', { client_id: s.clientId, client_secret: s.secret, grant_type: 'refresh_token', refresh_token: s.refresh });
      if (t.access_token) return keepTokens(t);
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(t.error)) { save({ refresh: '', access: '' }); throw new SignInNeeded(); }
      throw new Error(t.error || 'sign-in failed');
    })().finally(() => { refreshing = null; });
    await refreshing;
    return read().access;
  }

  let pausedUntil = 0;
  async function call(url, options = {}, retry = true) {
    if (Date.now() < pausedUntil) throw new Error('waiting');
    const res = await fetch(url, { cache: 'no-store', ...options, headers: { ...options.headers, Authorization: `Bearer ${await token()}` } });
    if (res.ok) return res;
    if (res.status === 401 && retry) { await token(true); return call(url, options, false); }
    const body = await res.text();
    if (res.status === 429 || /rateLimitExceeded/i.test(body)) pausedUntil = Date.now() + 30000;
    else if (/accessNotConfigured|SERVICE_DISABLED/.test(body)) throw new Fixable('The Google Drive API is not turned on for your Google project yet. See step 2 in the README.');
    else if (/storageQuotaExceeded/.test(body)) throw new Fixable('This Google account is out of storage.');
    throw Object.assign(new Error(`Google Drive ${res.status}`), { status: res.status });
  }
  const search = (params) => call(`${API}?${new URLSearchParams(params)}`).then((r) => r.json());
  const json = { 'Content-Type': 'application/json; charset=UTF-8' };
  const FIELDS = 'id,name,md5Checksum,modifiedTime';
  const entry = (f) => ({ id: f.id, ids: [f.id], tag: f.md5Checksum || f.modifiedTime });

  let folder = '';
  async function folderId() {
    if (folder) return folder;
    const found = (await search({ q: `mimeType = '${FOLDER_TYPE}' and name = '${FOLDER}' and trashed = false`, orderBy: 'createdTime', fields: 'files(id)', pageSize: 1 })).files[0];
    folder = (found || await (await call(`${API}?fields=id`, { method: 'POST', headers: json, body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_TYPE }) })).json()).id;
    return folder;
  }
  const recent = new Map(); // files just created here, in case the next listing does not show them yet

  async function create(name, body, type) {
    const about = JSON.stringify({ name, parents: [await folderId()], mimeType: type });
    let res, address;
    try {
      if (body.size > SMALL) address = (await call(`${UPLOAD}?uploadType=resumable&fields=${FIELDS}`, { method: 'POST', headers: json, body: about })).headers.get('Location');
      if (address) res = await call(address, { method: 'PUT', headers: { 'Content-Type': type }, body });
      else { // small files, or the browser was not allowed to read the upload address
        const edge = `rent-${crypto.randomUUID()}`;
        res = await call(`${UPLOAD}?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${edge}` },
          body: new Blob([`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${about}\r\n--${edge}\r\nContent-Type: ${type}\r\n\r\n`, body, `\r\n--${edge}--`]) });
      }
    } catch (e) { if (e.status === 404) folder = ''; throw e; } // the folder was deleted: make it again next time
    const f = entry(await res.json());
    recent.set(name, { ...f, at: Date.now() });
    return f;
  }

  window.CloudDrive = {
    SignInNeeded, Fixable,
    connected: () => !!read().clientId && 'refresh' in read(),
    saved: () => ({ clientId: read().clientId || '', secret: read().secret || '' }),
    /** This device's own records file. */
    fileName() {
      if (!read().device) save({ device: crypto.randomUUID().slice(0, 8) });
      return `records-${read().device}.json`;
    },
    /** Gets a code to type at google.com/device. `show(code, address)` displays it; `cancelled()` stops waiting. */
    async connect(clientId, secret, show, cancelled) {
      const why = (t) => t.error_description || t.error || t.error_code || 'sign-in failed';
      const d = await login('device/code', { client_id: clientId, scope: SCOPE });
      if (!d.device_code) throw new Error(why(d));
      show(d.user_code, d.verification_url);
      const until = Date.now() + d.expires_in * 1000;
      let every = (d.interval || 5) * 1000;
      while (Date.now() < until) {
        await wait(every);
        if (cancelled()) return false;
        let t;
        try { t = await login('token', { client_id: clientId, client_secret: secret, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: d.device_code }); } catch { continue; }
        if (cancelled()) return false;
        if (t.access_token) {
          if (!String(t.scope).split(' ').includes(SCOPE)) throw new Error('Drive access was not ticked. Connect again and allow it.');
          folder = ''; recent.clear(); save({ clientId, secret }); keepTokens(t); return true;
        }
        if (t.error === 'slow_down') every += 5000;
        else if (t.error === 'access_denied') throw new Error('The request was declined.');
        else if (t.error === 'expired_token') break;
        else if (t.error !== 'authorization_pending') throw new Error(why(t));
      }
      throw new Error('The code expired. Try again.');
    },
    disconnect() { folder = ''; recent.clear(); const { clientId, secret, device } = read(); localStorage.setItem(KEY, JSON.stringify({ clientId, secret, device })); },

    /** Every file of ours: Map of name -> {id, ids, tag}. Drive allows two files with one name, so the oldest is used. */
    async list() {
      const out = new Map();
      let pageToken = '';
      do {
        const page = await search({ q: `mimeType != '${FOLDER_TYPE}' and trashed = false`, orderBy: 'createdTime', fields: `nextPageToken,files(${FIELDS})`, pageSize: 1000, ...(pageToken && { pageToken }) });
        for (const f of page.files) { if (out.has(f.name)) out.get(f.name).ids.push(f.id); else out.set(f.name, entry(f)); }
        pageToken = page.nextPageToken;
      } while (pageToken);
      for (const [name, f] of recent) { if (out.has(name) || Date.now() - f.at > 60000) recent.delete(name); else out.set(name, f); }
      return out;
    },
    download: (file) => call(`${API}/${file.id}?alt=media`),
    /** Replaces `existing` when there is one, otherwise makes a new file. */
    async upload(name, content, type, existing) {
      const body = new Blob([content], { type });
      if (existing) {
        try { return entry(await (await call(`${UPLOAD}/${existing.id}?uploadType=media&fields=${FIELDS}`, { method: 'PATCH', headers: { 'Content-Type': type }, body })).json()); } catch (e) { if (e.status !== 404) throw e; }
      }
      return create(name, body, type);
    },
    async remove(name, file) {
      recent.delete(name);
      for (const id of file.ids) await call(`${API}/${id}`, { method: 'DELETE' }).catch((e) => { if (e.status !== 404) throw e; });
    },
  };
})();
