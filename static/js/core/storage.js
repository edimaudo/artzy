const DB_NAME = 'artzy-browser-data';
const DB_VERSION = 1;
const STORE_NAME = 'records';
const PREFIX = 'artzy.v1.';
const RECORD_KEYS = ['preferences','settings','collection','acquisition-selection'];
const LEGACY_KEYS = [...RECORD_KEYS];
const records = new Map();
let database = null;
let initializationPromise = null;
let writeQueue = Promise.resolve(true);
let lastWriteError = '';
const status = {ready:false,persistent:false,error:''};
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function signal(name,message) {
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent(name,{detail:{message,...(name === 'artzy:storage-ready' ? getStorageStatus() : {})}}));
}
function requestResult(request) { return new Promise((resolve,reject) => { request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error || new Error('IndexedDB request failed.')); }); }
function openDatabase() {
  return new Promise((resolve,reject) => {
    if (!globalThis.indexedDB) return reject(new Error('IndexedDB is not available in this browser.'));
    const request=globalThis.indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE_NAME))request.result.createObjectStore(STORE_NAME,{keyPath:'key'});};
    request.onsuccess=()=>{database=request.result;database.onversionchange=()=>database.close();resolve(database);};
    request.onerror=()=>reject(request.error || new Error('The artzy browser database could not be opened.'));
    request.onblocked=()=>reject(new Error('The artzy database is blocked by another open tab.'));
  });
}
async function writeBatch(items,deletes=[]) {
  if(!database)throw new Error('IndexedDB is unavailable.');
  await new Promise((resolve,reject)=>{const tx=database.transaction(STORE_NAME,'readwrite');const store=tx.objectStore(STORE_NAME);items.forEach(({key,value})=>store.put({key,value:clone(value),updatedAt:new Date().toISOString()}));deletes.forEach((key)=>store.delete(key));tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error || new Error('IndexedDB write failed.'));tx.onabort=()=>reject(tx.error || new Error('IndexedDB write was cancelled.'));});
}
function readLegacy(){const out=[];try{for(const key of RECORD_KEYS){const raw=globalThis.localStorage?.getItem(PREFIX+key);if(raw==null)continue;try{const value=JSON.parse(raw);if(key==='settings'&&value&&typeof value==='object')delete value.apiKey;out.push({key,value});}catch{}}}catch{}return out;}
function clearLegacy(){try{LEGACY_KEYS.forEach((key)=>globalThis.localStorage?.removeItem(PREFIX+key));}catch{}}
export async function initializeStorage(){if(initializationPromise)return initializationPromise;initializationPromise=(async()=>{try{await openDatabase();const tx=database.transaction(STORE_NAME,'readonly');const rows=await requestResult(tx.objectStore(STORE_NAME).getAll());for(const row of rows||[])if(RECORD_KEYS.includes(row?.key))records.set(row.key,clone(row.value));const legacy=readLegacy().filter((item)=>!records.has(item.key));if(legacy.length){await writeBatch(legacy);legacy.forEach((item)=>records.set(item.key,clone(item.value)));}const obsolete=(rows||[]).map((row)=>row?.key).filter((key)=>key&&!RECORD_KEYS.includes(key));if(obsolete.length)await writeBatch([],obsolete);clearLegacy();status.persistent=true;status.error='';}catch(error){database=null;readLegacy().forEach((item)=>{if(!records.has(item.key))records.set(item.key,clone(item.value));});status.persistent=false;status.error=error?.message||'IndexedDB could not be initialized.';}finally{status.ready=true;signal('artzy:storage-ready');}return getStorageStatus();})();return initializationPromise;}
export function getStorageStatus(){return {...status};}
function persist(key,value,remove=false){if(!database)return Promise.resolve(false);writeQueue=writeQueue.then(async()=>{await writeBatch(remove?[]:[{key,value}],remove?[key]:[]);lastWriteError='';status.error='';return true;}).catch((error)=>{lastWriteError=error?.message||'IndexedDB could not save this change.';status.error=lastWriteError;signal('artzy:storage-error',lastWriteError);return false;});return writeQueue;}
export async function flushStorageWrites(){const ok=await writeQueue;if(!status.persistent)throw new Error(status.error||'Browser persistence is unavailable.');if(!ok||lastWriteError)throw new Error(lastWriteError||'The latest change could not be saved.');return true;}
export function readJSON(key,fallback){return records.has(key)?clone(records.get(key)):clone(fallback);}
export function writeJSON(key,value){if(!RECORD_KEYS.includes(key))return Promise.resolve(false);const safe=clone(value);records.set(key,safe);return persist(key,safe);}
export function removeValue(key){if(!RECORD_KEYS.includes(key))return Promise.resolve(false);records.delete(key);return persist(key,undefined,true);}
export function getPreferences(){const value=readJSON('preferences',{});return {theme:['light','dark'].includes(value.theme)?value.theme:'light',scale:['small','medium','large'].includes(value.scale)?value.scale:'medium'};}
export function savePreferences(value){return writeJSON('preferences',{theme:['light','dark'].includes(value?.theme)?value.theme:'light',scale:['small','medium','large'].includes(value?.scale)?value.scale:'medium'});}
const DEFAULT_SETTINGS={provider:'mozilla_otari',model:'alibaba/qwen3.8-flash',baseUrl:'https://api.otari.ai/api/v1'};
function readSessionKey(){try{return globalThis.sessionStorage?.getItem(PREFIX+'provider-key')||'';}catch{return '';}}
export function getSettings(){const stored=readJSON('settings',{});const provider=['mozilla_otari','openrouter','openai','ollama','custom'].includes(stored.provider)?stored.provider:DEFAULT_SETTINGS.provider;const result={provider,model:typeof stored.model==='string'?stored.model:DEFAULT_SETTINGS.model,baseUrl:typeof stored.baseUrl==='string'?stored.baseUrl:DEFAULT_SETTINGS.baseUrl,apiKey:readSessionKey()};if(Object.keys(stored).some((key)=>!['provider','model','baseUrl'].includes(key)))void writeJSON('settings',{provider:result.provider,model:result.model,baseUrl:result.baseUrl});return result;}
export function saveSettings(value){const provider=['mozilla_otari','openrouter','openai','ollama','custom'].includes(value?.provider)?value.provider:DEFAULT_SETTINGS.provider;const stored={provider,model:String(value?.model||'').slice(0,160),baseUrl:String(value?.baseUrl||'').slice(0,500)};const result=writeJSON('settings',stored);try{if(value?.apiKey)globalThis.sessionStorage?.setItem(PREFIX+'provider-key',String(value.apiKey));else globalThis.sessionStorage?.removeItem(PREFIX+'provider-key');}catch{}return result;}
export function clearProviderCredentials(){try{globalThis.sessionStorage?.removeItem(PREFIX+'provider-key');}catch{}}
export function getCollection(){return readJSON('collection',[]);}
export function saveCollection(items){return writeJSON('collection',Array.isArray(items)?items.slice(0,1000):[]);}
export function getAcquisitionSelection(){return readJSON('acquisition-selection',[]);}
export function saveAcquisitionSelection(items){return writeJSON('acquisition-selection',Array.isArray(items)?items.slice(0,500):[]);}
