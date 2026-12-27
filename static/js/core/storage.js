const DB_NAME = 'artzy-browser-data';
const DB_VERSION = 1;
const STORE_NAME = 'records';
const PREFIX = 'artzy.v1.';
const RECORD_KEYS = ['preferences', 'settings', 'collection', 'projects', 'gallery-requests', 'room'];

const DEFAULT_ROOM = {
  preset:'living', wall:'#ded2c3', scaleReference:'sofa', artworkIds:[],
  wallWidthFt:12, wallHeightFt:8, positions:{}, savedLayouts:[], artworkSnapshots:{}
};

const records = new Map();
let database = null;
let initializationPromise = null;
let initialized = false;
let writeQueue = Promise.resolve(true);
let lastWriteError = '';
const storageStatus = {ready:false, persistent:false, error:''};

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}


function signalStorageError(message) {
  storageStatus.error = message;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('artzy:storage-error', {detail:{message}}));
  }
}

function signalStorageReady() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('artzy:storage-ready', {detail:getStorageStatus()}));
  }
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
  });
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    let request;
    try { request = globalThis.indexedDB.open(DB_NAME, DB_VERSION); }
    catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, {keyPath:'key'});
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('The artzy browser database could not be opened.'));
    request.onblocked = () => reject(new Error('The artzy browser database is blocked by another open tab. Close older artzy tabs and reload.'));
  });
}

async function readAllRecords(db) {
  const transaction = db.transaction(STORE_NAME, 'readonly');
  const request = transaction.objectStore(STORE_NAME).getAll();
  return await requestResult(request);
}

function readLegacyRecords() {
  const migrated = [];
  try {
    const legacy = globalThis.localStorage;
    if (!legacy) return migrated;
    for (const key of RECORD_KEYS) {
      const raw = legacy.getItem(PREFIX + key);
      if (raw === null) continue;
      try {
        const value = JSON.parse(raw);
        if (key === 'settings' && value && typeof value === 'object' && !Array.isArray(value)) {
          // Credentials are never migrated from localStorage into IndexedDB.
          delete value.apiKey;
        }
        migrated.push({key, value});
      } catch { /* Ignore malformed legacy records; the app will use defaults. */ }
    }
  } catch { /* localStorage may be unavailable in private or restricted contexts. */ }
  return migrated;
}

async function writeRecords(db, items) {
  if (!items.length) return;
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    for (const item of items) store.put({key:item.key, value:clone(item.value), updatedAt:new Date().toISOString()});
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB migration failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB migration was cancelled.'));
  });
}

function removeLegacyRecords() {
  try {
    const legacy = globalThis.localStorage;
    if (!legacy) return;
    for (const key of RECORD_KEYS) legacy.removeItem(PREFIX + key);
  } catch { /* The IndexedDB copy remains authoritative if legacy cleanup is blocked. */ }
}

export async function initializeStorage() {
  if (initializationPromise) return initializationPromise;
  initializationPromise = (async () => {
    try {
      database = await openDatabase();
      const rows = await readAllRecords(database);
      for (const row of rows || []) {
        if (row && typeof row.key === 'string') records.set(row.key, clone(row.value));
      }

      const legacyRows = readLegacyRecords();
      const missingRows = legacyRows.filter((row) => !records.has(row.key));
      if (missingRows.length) {
        await writeRecords(database, missingRows);
        for (const row of missingRows) records.set(row.key, clone(row.value));
      }
      removeLegacyRecords();
      storageStatus.persistent = true;
      storageStatus.error = '';
    } catch (error) {
      database = null;
      // Keep any recoverable legacy data in memory, but never use localStorage as
      // the application's persistence layer or silently claim that it was saved.
      for (const row of readLegacyRecords()) {
        if (!records.has(row.key)) records.set(row.key, clone(row.value));
      }
      storageStatus.persistent = false;
      storageStatus.error = error?.message || 'IndexedDB could not be initialized.';
    } finally {
      initialized = true;
      storageStatus.ready = true;
      signalStorageReady();
    }
    return getStorageStatus();
  })();
  return initializationPromise;
}

export function getStorageStatus() {
  return {...storageStatus};
}

function persistRecord(key, value, remove = false) {
  if (!database) return Promise.resolve(false);
  writeQueue = writeQueue.then(() => new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    if (remove) store.delete(key);
    else store.put({key, value:clone(value), updatedAt:new Date().toISOString()});
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB could not save this change.'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB save was cancelled.'));
  })).then((result) => {
    lastWriteError = '';
    storageStatus.error = '';
    return result;
  }).catch((error) => {
    lastWriteError = error?.message || 'IndexedDB could not save this change.';
    signalStorageError(lastWriteError);
    return false;
  });
  return writeQueue;
}

export async function flushStorageWrites() {
  const completed = await writeQueue;
  if (!storageStatus.persistent) throw new Error(storageStatus.error || 'Browser persistence is unavailable.');
  if (!completed || lastWriteError) throw new Error(lastWriteError || 'The latest change could not be saved to IndexedDB.');
  return true;
}

export function readJSON(key, fallback) {
  return records.has(key) ? clone(records.get(key)) : clone(fallback);
}

export function writeJSON(key, value) {
  const safeValue = clone(value);
  records.set(key, safeValue);
  return persistRecord(key, safeValue);
}

export function removeValue(key) {
  records.delete(key);
  return persistRecord(key, undefined, true);
}

export function getPreferences() {
  const stored = readJSON('preferences', {});
  return {
    theme:['light','dark'].includes(stored.theme) ? stored.theme : 'light',
    scale:['small','medium','large'].includes(stored.scale) ? stored.scale : 'medium'
  };
}

export function savePreferences(value) {
  return writeJSON('preferences', {
    theme:['light','dark'].includes(value?.theme) ? value.theme : 'light',
    scale:['small','medium','large'].includes(value?.scale) ? value.scale : 'medium'
  });
}

const DEFAULT_SETTINGS = {
  provider:'mozilla_otari', model:'alibaba/qwen3.8-flash', baseUrl:'https://api.otari.ai/api/v1',
  catalogueUrl:'', peerNetworkUrl:'', holdApiUrl:''
};

function getSessionApiKey() {
  try { return globalThis.sessionStorage?.getItem(PREFIX + 'provider-key') || ''; }
  catch { return ''; }
}

export function getSettings() {
  const stored = readJSON('settings', {});
  if (Object.hasOwn(stored, 'apiKey')) {
    delete stored.apiKey;
    writeJSON('settings', stored);
  }
  return {...DEFAULT_SETTINGS, ...stored, apiKey:getSessionApiKey()};
}

export function saveSettings(value) {
  const {apiKey = '', ...settings} = value || {};
  const write = writeJSON('settings', settings);
  try {
    if (apiKey) globalThis.sessionStorage?.setItem(PREFIX + 'provider-key', apiKey);
    else globalThis.sessionStorage?.removeItem(PREFIX + 'provider-key');
  } catch { /* Credentials are never written to IndexedDB or a persistent fallback. */ }
  return write;
}

export function clearProviderCredentials() {
  try { globalThis.sessionStorage?.removeItem(PREFIX + 'provider-key'); } catch { /* No persistent fallback for credentials. */ }
}

export function getCollection() { return readJSON('collection', []); }
export function saveCollection(items) { return writeJSON('collection', items); }
export function getProjects() { return readJSON('projects', []); }
export function saveProjects(items) { return writeJSON('projects', items); }
export function getGalleryRequests() { return readJSON('gallery-requests', []); }
export function saveGalleryRequests(items) { return writeJSON('gallery-requests', items); }
export function getRoomState() { return readJSON('room', DEFAULT_ROOM); }
export function saveRoomState(room) { return writeJSON('room', room); }
