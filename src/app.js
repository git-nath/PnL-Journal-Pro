
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Network } from '@capacitor/network';
import { Share } from '@capacitor/share';
import { ImageStore, compressImage } from './imageStorage.js';
import { cleanAnnotations, flattenImage, mergeSlotAnnotations, serializeAnnotations } from './annotations.js';
import { createAnnotationViewer } from './annotationViewer.js';
import { deleteDriveFiles, downloadDriveFile, listAppDataFiles, uploadScreenshot } from './driveImages.js';
import {
  commitSyncOperation,
  deleteAllUserCloudData,
  fetchUserChanges,
  hasFirebaseConfig,
  initializeFirebase,
  observeAuth,
  requestDriveAuthorization,
  signInWithGoogle,
  signOutEverywhere,
  watchUserChanges,
} from './firebaseService.js';

const native=Capacitor.isNativePlatform();
/* ================= PERSISTENCE (IndexedDB with one-time localStorage migration) ================= */
const BASE_TAGS=['FOMO','Revenge trade','No stop loss','Oversized lot','Against trend','Early entry','Late entry','Moved SL','News spike','Overtrading','Broke my rules','Good setup, just lost'];
function validDateKey(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(`${value}T00:00:00Z`);return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value}
const Store=(()=>{const KEY='pnl_journal_v1',DB_NAME='pnl-journal',DB_STORE='journal',LEGACY='pnl_journal_v1';let mem=null,dbPromise=null,queue=Promise.resolve();
  const syncBlank=()=>({mode:'welcome',ownerUid:null,ownerName:null,ownerEmail:null,ownerPhoto:null,lastSyncAt:0,lastSyncedAt:null,migrationComplete:false,paused:false,driveScopeGranted:false,driveScopeDenied:false,imageQueue:[],versions:{trades:{},tombstones:{},notes:{},dayNotes:{},noteTombstones:{},dayNoteTombstones:{},tags:0,settings:0},outbox:[]});
  const blank=()=>({trades:{},notes:{},dayNotes:{},deleted:{},tombstones:{},noteTombstones:{},dayNoteTombstones:{},tags:[...BASE_TAGS],settings:{offsetMin:-new Date().getTimezoneOffset(),currency:'$',theme:'auto',startDate:'',imageSyncWifiOnly:true,imageCacheLimitMB:500},sync:syncBlank()});
  const normalize=d=>{const b=blank();d=d&&typeof d==='object'?d:{};d.trades=d.trades&&typeof d.trades==='object'?d.trades:{};d.notes=d.notes&&typeof d.notes==='object'?d.notes:{};d.dayNotes=d.dayNotes&&typeof d.dayNotes==='object'?d.dayNotes:{};d.deleted=d.deleted&&typeof d.deleted==='object'?d.deleted:{};d.tombstones=d.tombstones&&typeof d.tombstones==='object'?d.tombstones:{};d.noteTombstones=d.noteTombstones&&typeof d.noteTombstones==='object'?d.noteTombstones:{};d.dayNoteTombstones=d.dayNoteTombstones&&typeof d.dayNoteTombstones==='object'?d.dayNoteTombstones:{};d.settings=Object.assign(b.settings,d.settings||{});if(!validDateKey(d.settings.startDate))d.settings.startDate='';d.settings.imageSyncWifiOnly=d.settings.imageSyncWifiOnly!==false;d.settings.imageCacheLimitMB=Math.max(50,Math.min(5000,Number(d.settings.imageCacheLimitMB)||500));if(!Array.isArray(d.tags))d.tags=[...BASE_TAGS,...(Array.isArray(d.customTags)?d.customTags:[])];delete d.customTags;d.sync=Object.assign(syncBlank(),d.sync||{});d.sync.versions=Object.assign(syncBlank().versions,d.sync.versions||{});for(const k of ['trades','tombstones','notes','dayNotes','noteTombstones','dayNoteTombstones'])if(!d.sync.versions[k]||typeof d.sync.versions[k]!=='object')d.sync.versions[k]={};if(!Array.isArray(d.sync.outbox))d.sync.outbox=[];if(!Array.isArray(d.sync.imageQueue))d.sync.imageQueue=[];for(const job of d.sync.imageQueue)if(job.state==='working')job.state='queued';for(const op of d.sync.outbox){if(!op?.id)continue;if(op.kind==='deleteNote'&&!op.deletedAt){op.deletedAt=Date.now();d.noteTombstones[op.id]=op.deletedAt;d.sync.versions.noteTombstones[op.id]=op.deletedAt}else if(op.kind==='deleteDayNote'&&!op.deletedAt){op.deletedAt=Date.now();d.dayNoteTombstones[op.id]=op.deletedAt;d.sync.versions.dayNoteTombstones[op.id]=op.deletedAt}}return d};
  const open=()=>dbPromise||(dbPromise=new Promise((resolve,reject)=>{if(!('indexedDB'in window)){reject(Error('IndexedDB unavailable'));return}const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(DB_STORE))req.result.createObjectStore(DB_STORE)};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||Error('Could not open journal storage'))}));
  const put=async d=>{const db=await open();await new Promise((resolve,reject)=>{const tx=db.transaction(DB_STORE,'readwrite');tx.objectStore(DB_STORE).put(d,'state');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Storage write aborted'))})};
  return{normalize,async load(){try{const db=await open();const stored=await new Promise((resolve,reject)=>{const req=db.transaction(DB_STORE,'readonly').objectStore(DB_STORE).get('state');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});if(stored){mem=normalize(stored);return mem}
      let legacy=null;try{const s=localStorage.getItem(LEGACY);if(s)legacy=JSON.parse(s)}catch(e){}mem=normalize(legacy||blank());await put(mem);if(legacy)try{localStorage.removeItem(LEGACY)}catch(e){}return mem
    }catch(e){let legacy=null;try{const s=localStorage.getItem(LEGACY);if(s)legacy=JSON.parse(s)}catch(x){}mem=normalize(legacy||mem||blank());return mem}},
    save(d){mem=normalize(d);const snapshot=JSON.parse(JSON.stringify(mem));queue=queue.then(()=>put(snapshot)).catch(()=>{try{localStorage.setItem(KEY,JSON.stringify(snapshot))}catch(e){}});return queue}}
})();
let DB,lastDataSnapshot=null,applyingRemote=false,activeUser=null,cloudServices=null,cloudUnsubscribe=null,authUnsubscribe=null;
let syncStatus='setup',syncBusy=false,handledUid=null,handlingUid=null,flushTimer=null,flushPromise=null,syncErrorShown=false,deleteCloudInProgress=false;
let driveAccessToken=null,driveTokenUid=null,driveTokenExpiresAt=0,imageQueuePromise=null,imageWakeTimer=null,imageNetwork={connected:navigator.onLine,connectionType:'unknown'},imageViewer=null,networkListenerRegistered=false;
const dataSnapshot=d=>{const x={...d};delete x.sync;return JSON.parse(JSON.stringify(x))};
const sameData=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function noteImageRefs(note){const result={before:null,after:null};for(const slot of ['before','after']){const image=note?.images?.[slot];if(!image)continue;const annotations=serializeAnnotations(image.annotations);result[slot]={driveFileId:image.driveFileId||null,driveThumbId:image.driveThumbId||null,bytes:Number(image.bytes)||0,w:Number(image.w)||0,h:Number(image.h)||0,updatedAt:Number(image.updatedAt)||0,...(image.pending?{pending:true}:{}),...(image.mime?{mime:String(image.mime)}:{}),...(annotations?{annotations}:{})}}return result}
function publishMergedNote(id,minimum){
  const note=DB.notes[id],stamp=Math.max(Date.now(),minimum+1,nextVersion('notes',id));
  note.updatedAt=stamp;DB.sync.versions.notes[id]=stamp;
  if(localOperationEnabled())queueCloudOperation({key:'note:'+id,kind:'note',id,data:{
    tags:[...(note.tags||[])],text:note.text||'',images:noteImageRefs(note),updatedAt:stamp
  }});
}
function queueCloudOperation(op){if(!DB.sync.outbox)DB.sync.outbox=[];op.opId=`${Date.now()}-${Math.random().toString(36).slice(2)}`;const i=DB.sync.outbox.findIndex(x=>x.key===op.key);if(i>=0)DB.sync.outbox[i]=op;else DB.sync.outbox.push(op)}
function queueImageJob(job){DB.sync.imageQueue??=[];const key=job.key||`${job.kind}:${job.ticket}:${job.slot}`;const i=DB.sync.imageQueue.findIndex(x=>x.key===key);const next={...job,key,id:job.id||DB.sync.imageQueue[i]?.id||`${Date.now()}-${Math.random().toString(36).slice(2)}`,attempts:Number(job.attempts)||0,nextAt:Number(job.nextAt)||0,state:'queued'};if(i>=0)DB.sync.imageQueue[i]=next;else DB.sync.imageQueue.push(next);return next}
function removeImageJob(id){if(!DB?.sync?.imageQueue)return;DB.sync.imageQueue=DB.sync.imageQueue.filter(job=>job.id!==id)}
function imageJobsFor(ticket){return(DB?.sync?.imageQueue||[]).filter(job=>String(job.ticket)===String(ticket))}
function nextVersion(type,id){const v=DB.sync.versions[type];let old=typeof v==='object'?(Number(v[id])||0):(Number(v)||0);if(type==='trades')old=Math.max(old,Number(DB.trades[id]?.updatedAt)||0);if(type==='tombstones')old=Math.max(old,Number(DB.tombstones[id])||0);if(type==='notes')old=Math.max(old,Number(DB.notes[id]?.updatedAt)||0,Number(DB.noteTombstones[id])||0);if(type==='dayNotes')old=Math.max(old,Number(DB.sync.versions.dayNotes[id])||0,Number(DB.dayNoteTombstones[id])||0);if(type==='noteTombstones')old=Math.max(old,Number(DB.noteTombstones[id])||0,Number(DB.notes[id]?.updatedAt)||0);if(type==='dayNoteTombstones')old=Math.max(old,Number(DB.dayNoteTombstones[id])||0,Number(DB.sync.versions.dayNotes[id])||0);return Math.max(Date.now(),old+1)}
function localOperationEnabled(){return !!(DB.sync.ownerUid&&DB.sync.migrationComplete&&!DB.sync.paused)}
function recordLocalChanges(){
  if(!DB)return;
  const previous=lastDataSnapshot||{},current=dataSnapshot(DB),queue=localOperationEnabled();
  if(!applyingRemote){
    const tradeIds=new Set([...Object.keys(previous.trades||{}),...Object.keys(current.trades||{})]);
    for(const id of tradeIds){const before=previous.trades?.[id],after=current.trades?.[id];
      if(before&&!after){const stamp=nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;if(queue)queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:stamp})}
      else if(after&&(!before||!sameData(before,after))){const restored=!!(previous.deleted?.[id]||previous.tombstones?.[id])&&!DB.deleted[id]&&!DB.tombstones[id],stamp=nextVersion('trades',id);after.updatedAt=stamp;DB.trades[id].updatedAt=stamp;DB.sync.versions.trades[id]=stamp;
        if(restored){delete DB.sync.versions.tombstones[id];if(queue)queueCloudOperation({key:`trade:${id}`,kind:'restoreTrade',id,data:{...DB.trades[id],deleted:false,restoredFromTombstone:true}})}else if(queue)queueCloudOperation({key:`trade:${id}`,kind:'trade',id,data:{...DB.trades[id],deleted:false}})}
    }
    const tombstoneIds=new Set([...Object.keys(previous.tombstones||{}),...Object.keys(current.tombstones||{})]);
    for(const id of tombstoneIds){const before=previous.tombstones?.[id],after=current.tombstones?.[id];if(after!==undefined&&after!==before&&!previous.trades?.[id]&&!current.trades?.[id]){const stamp=nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;if(queue)queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:stamp})}}
    for(const id of Object.keys(current.deleted||{})){if(!DB.tombstones[id]){const stamp=nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;if(queue)queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:stamp})}}
    const noteIds=new Set([...Object.keys(previous.notes||{}),...Object.keys(current.notes||{})]);
    for(const id of noteIds){const before=previous.notes?.[id],after=current.notes?.[id];if(after&&(!before||!sameData(before,after))){const stamp=nextVersion('notes',id);DB.notes[id].updatedAt=stamp;DB.sync.versions.notes[id]=stamp;delete DB.noteTombstones[id];delete DB.sync.versions.noteTombstones[id];if(queue)queueCloudOperation({key:`note:${id}`,kind:'note',id,data:{tags:[...(DB.notes[id].tags||[])],text:DB.notes[id].text||'',images:noteImageRefs(DB.notes[id]),updatedAt:stamp}})}else if(before&&!after){const stamp=nextVersion('noteTombstones',id);DB.noteTombstones[id]=stamp;DB.sync.versions.noteTombstones[id]=stamp;if(queue)queueCloudOperation({key:`note:${id}`,kind:'deleteNote',id,deletedAt:stamp})}}
    const dayKeys=new Set([...Object.keys(previous.dayNotes||{}),...Object.keys(current.dayNotes||{})]);
    for(const id of dayKeys){const before=previous.dayNotes?.[id],after=current.dayNotes?.[id];if(after!==undefined&&after!==before){const stamp=nextVersion('dayNotes',id);DB.sync.versions.dayNotes[id]=stamp;delete DB.dayNoteTombstones[id];delete DB.sync.versions.dayNoteTombstones[id];if(queue)queueCloudOperation({key:`dayNote:${id}`,kind:'dayNote',id,data:{text:String(after||''),updatedAt:stamp}})}else if(before!==undefined&&after===undefined){const stamp=nextVersion('dayNoteTombstones',id);DB.dayNoteTombstones[id]=stamp;DB.sync.versions.dayNoteTombstones[id]=stamp;if(queue)queueCloudOperation({key:`dayNote:${id}`,kind:'deleteDayNote',id,deletedAt:stamp})}}
    if(!sameData(previous.tags||[],current.tags||[])){const stamp=nextVersion('tags');DB.sync.versions.tags=stamp;if(queue)queueCloudOperation({key:'meta:tags',kind:'tags',id:'tags',data:{list:[...DB.tags],updatedAt:stamp}})}
    if(!sameData(previous.settings||{},current.settings||{})){const stamp=nextVersion('settings');DB.sync.versions.settings=stamp;if(queue)queueCloudOperation({key:'meta:settings',kind:'settings',id:'settings',data:{offsetMin:DB.settings.offsetMin,currency:DB.settings.currency,theme:DB.settings.theme,startDate:DB.settings.startDate||'',updatedAt:stamp}})}
  }
  lastDataSnapshot=dataSnapshot(DB);
}
const save=()=>{if(!DB)return;recordLocalChanges();const p=Store.save(DB);p.then(()=>{updateSyncStatus();void flushOutbox();void flushImageQueue()});return p};
function persistRemote(){if(!DB)return Promise.resolve();lastDataSnapshot=dataSnapshot(DB);const p=Store.save(DB);p.then(()=>{updateSyncStatus();render();void flushOutbox();void flushImageQueue()});return p}

/* ================= HELPERS ================= */
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const I={cal:'<rect x="3" y="5" width="18" height="16" rx="3.5"/><path d="M3 10h18M8 3v4M16 3v4"/>',list:'<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',chart:'<path d="M5 20v-8M12 20V5M19 20v-11"/>',sliders:'<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',plus:'<path d="M12 5v14M5 12h14"/>',imp:'<path d="M12 15V4M8 8l4-4 4 4M5 14v4a2 2 0 002 2h10a2 2 0 002-2v-4"/>',cl:'<path d="M15 5l-7 7 7 7"/>',cr:'<path d="M9 5l7 7-7 7"/>',trash:'<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',pen:'<path d="M4 20l4-1L19 8l-3-3L5 16l-1 4zM14 7l3 3"/>',x:'<path d="M6 6l12 12M18 6L6 18"/>',note:'<path d="M6 3h9l4 4v14H6zM9 12h7M9 16h5"/>',filter:'<path d="M4 6h16M7 12h10M10 18h4"/>',check:'<path d="M5 12l5 5 9-10"/>',buy:'<path d="M7 17L17 7M9 7h8v8"/>',sell:'<path d="M7 7l10 10M17 9v8H9"/>',bolt:'<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',warn:'<path d="M12 4l9 16H3zM12 10v4M12 17v.5"/>',cloud:'<path d="M7 18h10a4 4 0 000-8 5 5 0 00-9-1 4.5 4.5 0 00-1 9z"/>',cloudcheck:'<path d="M7 18h9a4 4 0 000-8 5 5 0 00-9-1 4.5 4.5 0 000 9zM10 14l2 2 4-4"/>',cloudarrows:'<path d="M7 18h9a4 4 0 000-8 5 5 0 00-9-1 4.5 4.5 0 000 9zM10 11l-2 2 2 2M14 15l2-2-2-2"/>',cloudslash:'<path d="M7 18h10a4 4 0 00.5-8 5 5 0 00-8.9-1M3 3l18 18"/>'};
const ic=(n,s=22)=>`<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${I[n]}</svg>`;
const cur=()=>DB.settings.currency||'$';
const money=n=>(n<0?'-':n>0?'+':'')+cur()+Math.abs(n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const compact=n=>{const a=Math.abs(n);const s=a>=10000?(a/1000).toFixed(0)+'k':a>=1000?(a/1000).toFixed(1)+'k':a>=100?a.toFixed(0):a.toFixed(1);return(n<0?'-':n>0?'+':'')+s};
const cls=n=>n>0?'pos':n<0?'neg':'mut';
const net=t=>t.profit+t.comm+t.swap;
const shift=iso=>new Date(new Date(iso+'Z').getTime()+DB.settings.offsetMin*60000);
const dayKey=t=>shift(t.close).toISOString().slice(0,10);
const hhmm=iso=>shift(iso).toISOString().slice(11,16);
const hourOf=t=>shift(t.open).getUTCHours();
const dowOf=t=>(shift(t.close).getUTCDay()+6)%7;
const byClose=(a,b)=>a.close<b.close?-1:a.close>b.close?1:0;
const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
const DOW=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const CR={sl:'Stop loss',tp:'Take profit',user:'Manual',so:'Stop out'};
const crl=r=>CR[r]||r||'—';
const tagsOf=t=>DB.notes[t.ticket]?.tags||[];
const hasNote=t=>{const n=DB.notes[t.ticket];return !!(n&&(n.text||n.tags?.length))};
const ALL=()=>Object.values(DB.trades);
function journeyStartDate(){return validDateKey(DB.settings.startDate)?DB.settings.startDate:ALL().map(dayKey).sort()[0]||''}
function journeyDayCount(start){const today=shift(new Date().toISOString().slice(0,19)).toISOString().slice(0,10),[sy,sm,sd]=start.split('-').map(Number),[ty,tm,td]=today.split('-').map(Number);return Math.floor((Date.UTC(ty,tm-1,td)-Date.UTC(sy,sm-1,sd))/86400000)+1}
const px=v=>v==null?'—':String(+Number(v).toFixed(5));
const tap=()=>{if(native)Haptics.impact({style:ImpactStyle.Light}).catch(()=>{})};
const dur=t=>{const s=(new Date(t.close+'Z')-new Date(t.open+'Z'))/1000;if(!(s>=0))return'—';if(s<60)return Math.round(s)+'s';if(s<3600)return Math.round(s/60)+'m';if(s<86400)return(s/3600).toFixed(1)+'h';return(s/86400).toFixed(1)+'d'};
const dayTitle=k=>new Date(k+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'});

function toast(msg,label,fn){const t=$('#toast');t.innerHTML=`<span>${esc(msg)}</span>${label?`<b id="tAct">${esc(label)}</b>`:''}`;t.style.display='flex';
  if(label)$('#tAct').onclick=()=>{t.style.display='none';fn&&fn()};clearTimeout(toast.t);toast.t=setTimeout(()=>t.style.display='none',label?6500:3500)}
function ask(o){return new Promise(res=>{const a=$('#al');
  a.innerHTML=`<div class="alert"><h4>${esc(o.title)}</h4>${o.msg?`<p>${esc(o.msg)}</p>`:''}${o.input?`<input type="text" id="alIn" value="${esc(o.value||'')}" placeholder="${esc(o.ph||'')}">`:''}<div class="alb"><button data-a="0">Cancel</button><button data-a="1" class="${o.danger?'dn':''}">${esc(o.ok||'OK')}</button></div></div>`;
  a.classList.add('show');const fin=v=>{a.classList.remove('show');a.onclick=null;res(v)};
  a.onclick=e=>{const b=e.target.closest('[data-a]');if(b)fin(b.dataset.a==='1'?(o.input?$('#alIn').value.trim():true):(o.input?null:false));else if(e.target===a)fin(o.input?null:false)};
  if(o.input)setTimeout(()=>$('#alIn')&&$('#alIn').focus(),60)})}
function askChoice(o){return new Promise(res=>{const a=$('#al');a.innerHTML=`<div class="alert"><h4>${esc(o.title)}</h4>${o.msg?`<p>${esc(o.msg)}</p>`:''}<div class="alb">${o.choices.map(c=>`<button data-choice="${esc(c.value)}" class="${c.class||''}">${esc(c.label)}</button>`).join('')}</div></div>`;a.classList.add('show');const fin=v=>{a.classList.remove('show');a.onclick=null;res(v)};a.onclick=e=>{const b=e.target.closest('[data-choice]');if(b)fin(b.dataset.choice);else if(e.target===a)fin(null)}})}

/* ================= FIREBASE AUTH + FIRESTORE SYNC ================= */
const syncVersions=()=>DB.sync.versions;
const localTimestamp=(kind,id)=>{const v=syncVersions()[kind];if(typeof v==='object')return Number(v[id])||Number(kind==='trades'?DB.trades[id]?.updatedAt:kind==='notes'?DB.notes[id]?.updatedAt:kind==='noteTombstones'?DB.noteTombstones[id]:kind==='dayNoteTombstones'?DB.dayNoteTombstones[id]:kind==='dayNotes'?DB.sync.versions.dayNotes[id]:0)||0;return Number(v)||0};
const pendingTradeOperation=id=>DB.sync.outbox.find(op=>op.key===`trade:${id}`);
const pendingOperationStamp=op=>Number(op?.kind?.startsWith('delete')?op.deletedAt:op?.data?.updatedAt)||0;
function clearSupersededOperation(key,stamp){const i=DB.sync.outbox.findIndex(op=>op.key===key);if(i>=0&&pendingOperationStamp(DB.sync.outbox[i])<=stamp)DB.sync.outbox.splice(i,1)}
function setSyncStatus(s){syncStatus=s;updateSyncStatus()}
function updateSyncStatus(){
  const pending=DB?.sync?.outbox?.length||0,btn=$('#btnSync');
  let state=syncStatus;
  if(!hasFirebaseConfig())state='setup';
  else if(syncBusy||flushPromise)state='syncing';
  else if(!navigator.onLine)state='offline';
  else if(pending)state=activeUser?'pending':'offline';
  else if(activeUser&&!DB.sync.migrationComplete)state='pending';
  else if(activeUser)state='synced';
  else state='local';
  const icon=state==='synced'?'cloudcheck':state==='syncing'?'cloudarrows':'cloudslash';
  const text=state==='setup'?'Firebase setup required':state==='synced'?'Synced':state==='syncing'?'Syncing':state==='pending'?`${pending||'Cloud'} pending`:state==='offline'?`${pending} pending · offline`:'Local only';
  if(btn){btn.innerHTML=`${ic(icon,20)}${pending?`<span class="sync-count">${pending>99?'99+':pending}</span>`:''}`;btn.classList.toggle('synced',state==='synced');btn.title=text;btn.setAttribute('aria-label',text)}
  const detail=$('#syncDetails');if(detail)detail.textContent=text+(pending?` · ${pending} pending`:'' );
  const last=$('#lastSync');if(last)last.textContent=DB?.sync?.lastSyncedAt?new Date(DB.sync.lastSyncedAt).toLocaleString():'Never';
}
function showWelcome(){const w=$('#welcome');if(!w)return;w.hidden=false;w.innerHTML=`<div class="welcome-box"><div class="welcome-brand">PnL Pro</div><p class="welcome-copy">Your trading journal, synced everywhere</p><button class="btn fill" data-welcome-google>Continue with Google</button><button class="welcome-local" data-welcome-local>Use without account</button><p class="welcome-note">Your journal stays on this device when offline. You can sign in later from Settings to sync it.</p></div>`;$('#app').hidden=true;document.querySelector('.tabs').hidden=true}
function showMain(){const w=$('#welcome');if(w)w.hidden=true;$('#app').hidden=false;document.querySelector('.tabs').hidden=false;render();updateSyncStatus()}
function setStatusError(error){console.error('PnL sync error',error);setSyncStatus('pending');if(!syncErrorShown){toast("Couldn't sync, will retry");syncErrorShown=true}}
function stopCloudListeners(){if(cloudUnsubscribe){cloudUnsubscribe();cloudUnsubscribe=null}}
function applyRemoteChange(change){
  if(!DB||!change)return false;const {kind,id,data,removed}=change;let changed=false;
  if(kind==='tombstones'){
    const entity=data?.entityType||(id.startsWith('note:')?'note':id.startsWith('dayNote:')?'dayNote':null),recordId=String(data?.recordId??(entity&&id.startsWith(`${entity}:`)?id.slice(entity.length+1):id));
    if(entity==='note'||entity==='dayNote'){
      const note=entity==='note',key=`${note?'note':'dayNote'}:${recordId}`,map=note?DB.noteTombstones:DB.dayNoteTombstones,version=note?'noteTombstones':'dayNoteTombstones',records=note?DB.notes:DB.dayNotes,localKind=note?'notes':'dayNotes';
      if(removed){const pending=DB.sync.outbox.find(op=>op.key===key);if(pending?.kind!==(note?'deleteNote':'deleteDayNote')&&map[recordId]){delete map[recordId];delete DB.sync.versions[version][recordId];changed=true}}
      else{const stamp=Number(data?.deletedAt)||0,pending=DB.sync.outbox.find(op=>op.key===key),local=Math.max(localTimestamp(localKind,recordId),localTimestamp(version,recordId),pending?pendingOperationStamp(pending):0);if(stamp>local){delete records[recordId];map[recordId]=stamp;DB.sync.versions[version][recordId]=stamp;clearSupersededOperation(key,stamp);changed=true}}
    }else if(removed){const pending=pendingTradeOperation(id);if(pending?.kind!=='deleteTrade'){if(DB.tombstones[id]){delete DB.tombstones[id];delete DB.sync.versions.tombstones[id];changed=true}}}
    else{const stamp=Number(data?.deletedAt)||0,pending=pendingTradeOperation(id),localCsvImport=!!DB.trades[id]?.csvImported,localTomb=Math.max(Number(DB.tombstones[id])||0,localTimestamp('tombstones',id),pending?.kind==='deleteTrade'?pendingOperationStamp(pending):0),localTrade=Math.max(localTimestamp('trades',id),pending&&pending.kind!=='deleteTrade'?pendingOperationStamp(pending):0),pendingRestoreWins=pending?.kind==='restoreTrade'&&pendingOperationStamp(pending)>stamp;if(stamp>localTomb&&(localCsvImport||stamp>=localTrade)&&!pendingRestoreWins){if(DB.trades[id])DB.deleted[id]=DB.trades[id];delete DB.trades[id];DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;const i=DB.sync.outbox.findIndex(op=>op.key===`trade:${id}`);if(i>=0)DB.sync.outbox.splice(i,1);scheduleTradeImageDeletes(id,stamp+600000);changed=true}}
  }else if(removed){return false}
  else if(kind==='trades'){
    const stamp=Number(data?.updatedAt)||0,pending=pendingTradeOperation(id),tomb=Math.max(Number(DB.tombstones[id])||0,localTimestamp('tombstones',id),pending?.kind==='deleteTrade'?pendingOperationStamp(pending):0),trade=Math.max(localTimestamp('trades',id),pending&&pending.kind!=='deleteTrade'?pendingOperationStamp(pending):0),csvBlockedByTombstone=!!data?.csvImported&&tomb>0&&!data?.restoredFromTombstone;if(stamp>tomb&&stamp>trade&&!csvBlockedByTombstone){DB.trades[id]={...data,ticket:id};delete DB.deleted[id];delete DB.tombstones[id];delete DB.sync.versions.tombstones[id];DB.sync.versions.trades[id]=stamp;clearSupersededOperation(`trade:${id}`,stamp);changed=true}
  }else if(kind==='notes'){
    const stamp=Number(data?.updatedAt)||0,pending=DB.sync.outbox.find(op=>op.key==='note:'+id);
    const tomb=Math.max(localTimestamp('noteTombstones',id),pending?.kind==='deleteNote'?pendingOperationStamp(pending):0);
    const localStamp=localTimestamp('notes',id),old=DB.notes[id];
    if(stamp>tomb&&(stamp>localStamp||old&&data?.images)){
      const preferRemote=stamp>localStamp,remoteImages=data?.images,images={};
      for(const slot of ['before','after']){
        const local=old?.images?.[slot]||null,remote=remoteImages?.[slot]||null;
        images[slot]=remoteImages?mergeSlotAnnotations(local,remote,preferRemote):local;
      }
      if(preferRemote){
        DB.notes[id]={tags:Array.isArray(data.tags)?data.tags:[],text:String(data.text||''),images,updatedAt:stamp};
        delete DB.noteTombstones[id];delete DB.sync.versions.noteTombstones[id];
        DB.sync.versions.notes[id]=stamp;clearSupersededOperation('note:'+id,stamp);changed=true;
        const localAnnotationWon=remoteImages&&['before','after'].some(s=>
          !sameData(cleanAnnotations(images[s]?.annotations),cleanAnnotations(remoteImages[s]?.annotations)));
        if(localAnnotationWon)publishMergedNote(id,stamp);
      }else if(old&&!sameData(old.images||{},images)){
        old.images=images;publishMergedNote(id,Math.max(stamp,localStamp));changed=true;
      }
      if(changed){queueRemoteImageThumbs(id,DB.notes[id]);if(DB.deleted[id])scheduleTradeImageDeletes(id,Date.now()+600000)}
    }
  }else if(kind==='dayNotes'){
    const stamp=Number(data?.updatedAt)||0,pending=DB.sync.outbox.find(op=>op.key===`dayNote:${id}`),tomb=Math.max(localTimestamp('dayNoteTombstones',id),pending?.kind==='deleteDayNote'?pendingOperationStamp(pending):0);if(stamp>Math.max(localTimestamp('dayNotes',id),tomb)){DB.dayNotes[id]=String(data.text||'');delete DB.dayNoteTombstones[id];delete DB.sync.versions.dayNoteTombstones[id];DB.sync.versions.dayNotes[id]=stamp;clearSupersededOperation(`dayNote:${id}`,stamp);changed=true}
  }else if(kind==='tags'){
    const stamp=Number(data?.updatedAt)||0;if(stamp>localTimestamp('tags')){if(Array.isArray(data.list))DB.tags=[...data.list];DB.sync.versions.tags=stamp;clearSupersededOperation('meta:tags',stamp);changed=true}
  }else if(kind==='settings'){
    const stamp=Number(data?.updatedAt)||0;if(stamp>localTimestamp('settings')){DB.settings={...DB.settings,offsetMin:Number(data.offsetMin)||0,currency:String(data.currency||'$'),theme:['auto','light','dark'].includes(data.theme)?data.theme:'auto',startDate:validDateKey(data.startDate)?data.startDate:(DB.settings.startDate||'')};DB.sync.versions.settings=stamp;clearSupersededOperation('meta:settings',stamp);changed=true}
  }
  if(changed){const stamp=Number(data?.updatedAt||data?.deletedAt)||0;DB.sync.lastSyncAt=Math.max(Number(DB.sync.lastSyncAt)||0,stamp)}
  return changed
}
function applyRemoteSet(remote){
  let changed=false;applyingRemote=true;
  for(const d of remote.tombstones||[])changed=applyRemoteChange({kind:'tombstones',id:d.id,data:d})||changed;
  for(const kind of ['trades','notes','dayNotes'])for(const d of remote[kind]||[])changed=applyRemoteChange({kind,id:d.id,data:d})||changed;
  if(remote.tags)changed=applyRemoteChange({kind:'tags',id:'tags',data:remote.tags})||changed;
  if(remote.settings)changed=applyRemoteChange({kind:'settings',id:'settings',data:remote.settings})||changed;
  applyingRemote=false;return changed
}
function enqueueMigrationRecords(remote){
  const remoteMap=Object.fromEntries(['trades','tombstones','notes','dayNotes'].map(k=>[k,new Map((remote[k]||[]).map(d=>[d.id,d]))]));
  for(const [id,trade] of Object.entries(DB.trades)){const local=localTimestamp('trades',id),cloud=Number(remoteMap.trades.get(id)?.updatedAt)||0,tomb=Math.max(Number(DB.tombstones[id])||0,localTimestamp('tombstones',id));
    if(tomb>=local&&tomb>cloud){const stamp=tomb||nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:stamp})}
    else if(!remoteMap.trades.has(id)||local>cloud){const stamp=local||nextVersion('trades',id);trade.updatedAt=stamp;trade.csvImported=trade.csvImported??!trade.manual;DB.sync.versions.trades[id]=stamp;queueCloudOperation({key:`trade:${id}`,kind:'trade',id,data:{...trade,deleted:false}})}
  }
  for(const [id,trade] of Object.entries(DB.deleted)){const tomb=Math.max(Number(DB.tombstones[id])||0,localTimestamp('tombstones',id)),cloudT=Number(remoteMap.tombstones.get(id)?.deletedAt)||0,cloudTrade=Number(remoteMap.trades.get(id)?.updatedAt)||0;if(tomb>cloudT&&tomb>=cloudTrade){const stamp=tomb||nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:stamp})}}
  for(const [id,tomb] of Object.entries(DB.tombstones)){const cloudT=Number(remoteMap.tombstones.get(id)?.deletedAt)||0,cloudTrade=Number(remoteMap.trades.get(id)?.updatedAt)||0;if(Number(tomb)>cloudT&&Number(tomb)>=cloudTrade)queueCloudOperation({key:`trade:${id}`,kind:'deleteTrade',id,deletedAt:Number(tomb)})}
  for(const [id,note] of Object.entries(DB.notes)){const local=localTimestamp('notes',id),cloud=Number(remoteMap.notes.get(id)?.updatedAt)||0;if(!remoteMap.notes.has(id)||local>cloud){const stamp=local||nextVersion('notes',id);note.updatedAt=stamp;DB.sync.versions.notes[id]=stamp;queueCloudOperation({key:`note:${id}`,kind:'note',id,data:{tags:[...(note.tags||[])],text:note.text||'',images:noteImageRefs(note),updatedAt:stamp}})}}
  for(const [id,text] of Object.entries(DB.dayNotes)){const local=localTimestamp('dayNotes',id),cloud=Number(remoteMap.dayNotes.get(id)?.updatedAt)||0;if(!remoteMap.dayNotes.has(id)||local>cloud){const stamp=local||nextVersion('dayNotes',id);DB.sync.versions.dayNotes[id]=stamp;queueCloudOperation({key:`dayNote:${id}`,kind:'dayNote',id,data:{text:String(text||''),updatedAt:stamp}})}}
  for(const [id,tomb] of Object.entries(DB.noteTombstones)){const cloudT=Number(remoteMap.tombstones.get(`note:${id}`)?.deletedAt)||0,cloudNote=Number(remoteMap.notes.get(id)?.updatedAt)||0;if(Number(tomb)>cloudT&&Number(tomb)>=cloudNote)queueCloudOperation({key:`note:${id}`,kind:'deleteNote',id,deletedAt:Number(tomb)})}
  for(const [id,tomb] of Object.entries(DB.dayNoteTombstones)){const cloudT=Number(remoteMap.tombstones.get(`dayNote:${id}`)?.deletedAt)||0,cloudNote=Number(remoteMap.dayNotes.get(id)?.updatedAt)||0;if(Number(tomb)>cloudT&&Number(tomb)>=cloudNote)queueCloudOperation({key:`dayNote:${id}`,kind:'deleteDayNote',id,deletedAt:Number(tomb)})}
  const localTags=localTimestamp('tags'),cloudTags=Number(remote.tags?.updatedAt)||0;if(!remote.tags||localTags>cloudTags){const stamp=localTags||nextVersion('tags');DB.sync.versions.tags=stamp;queueCloudOperation({key:'meta:tags',kind:'tags',id:'tags',data:{list:[...DB.tags],updatedAt:stamp}})}
  const localSettings=localTimestamp('settings'),cloudSettings=Number(remote.settings?.updatedAt)||0;if(!remote.settings||localSettings>cloudSettings){const stamp=localSettings||nextVersion('settings');DB.sync.versions.settings=stamp;queueCloudOperation({key:'meta:settings',kind:'settings',id:'settings',data:{offsetMin:DB.settings.offsetMin,currency:DB.settings.currency,theme:DB.settings.theme,startDate:DB.settings.startDate||'',updatedAt:stamp}})}
}
function remoteHighwater(remote){let max=Number(DB.sync.lastSyncAt)||0;for(const kind of ['trades','notes','dayNotes','tombstones'])for(const d of remote[kind]||[])max=Math.max(max,Number(d.updatedAt||d.deletedAt)||0);max=Math.max(max,Number(remote.tags?.updatedAt)||0,Number(remote.settings?.updatedAt)||0);return max}
function startCloudListeners(){stopCloudListeners();if(!activeUser||!cloudServices||DB.sync.paused)return;cloudUnsubscribe=watchUserChanges(cloudServices.db,activeUser.uid,DB.sync.lastSyncAt,change=>{if(deleteCloudInProgress)return;if(applyRemoteChange(change)){void persistRemote()}},setStatusError)}
async function initialCloudMerge(){
  if(!activeUser||!cloudServices)return;
  syncBusy=true;setSyncStatus('syncing');
  try{
    for(const id of Object.keys(DB.deleted)){if(!DB.tombstones[id]){const stamp=nextVersion('tombstones',id);DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp}}
    const remote=await fetchUserChanges(cloudServices.db,activeUser.uid,Number(DB.sync.lastSyncAt)||0);
    applyRemoteSet(remote);enqueueMigrationRecords(remote);await queueAllRemoteImageThumbs();
    DB.sync.ownerUid=activeUser.uid;DB.sync.mode='cloud';DB.sync.migrationComplete=true;DB.sync.paused=false;DB.sync.lastSyncAt=remoteHighwater(remote);DB.sync.lastSyncedAt=Date.now();
    syncBusy=false;await persistRemote();startCloudListeners();await flushOutbox();syncErrorShown=false;
  }catch(error){syncBusy=false;await Store.save(DB);setStatusError(error)}
}
async function handleAuthUser(user){
  if(handlingUid===user?.uid)return;handlingUid=user?.uid||'signed-out';
  try{
    if(!user){activeUser=null;driveAccessToken=null;driveTokenUid=null;driveTokenExpiresAt=0;stopCloudListeners();if(DB?.sync?.mode==='cloud')DB.sync.mode='local';setSyncStatus();if(DB?.sync)await Store.save(DB);if(DB?.sync?.mode==='welcome')showWelcome();else showMain();return}
    if(DB.sync.ownerUid&&DB.sync.ownerUid!==user.uid){const choice=await askChoice({title:'Switch Google account?',msg:'This device has local journal data linked to a different Google account. Clear the local copy and its screenshots to continue? The other account’s cloud copy will remain available when you sign back in.',choices:[{value:'cancel',label:'Cancel'},{value:'switch',label:'Clear & switch',class:'dn'}]});if(choice!=='switch'){await signOutEverywhere();return}driveAccessToken=null;driveTokenUid=null;driveTokenExpiresAt=0;stopCloudListeners();await ImageStore.removeAll();const clean=Store.normalize({});Object.assign(DB,{trades:clean.trades,notes:clean.notes,dayNotes:clean.dayNotes,deleted:clean.deleted,tombstones:clean.tombstones,noteTombstones:clean.noteTombstones,dayNoteTombstones:clean.dayNoteTombstones,tags:clean.tags,settings:clean.settings,sync:clean.sync});DB.sync.ownerUid=user.uid;DB.sync.mode='cloud';lastDataSnapshot=dataSnapshot(DB);await Store.save(DB)}
    activeUser=user;DB.sync.ownerUid=user.uid;DB.sync.ownerName=user.displayName||DB.sync.ownerName;DB.sync.ownerEmail=user.email||DB.sync.ownerEmail;DB.sync.ownerPhoto=user.photoURL||DB.sync.ownerPhoto;DB.sync.mode='cloud';DB.sync.paused=false;showMain();
    if(!DB.sync.migrationComplete)await initialCloudMerge();else{startCloudListeners();void queueAllRemoteImageThumbs();void syncNow()}
  }finally{handlingUid=null;updateSyncStatus();if(SH.stack.length)drawSheet()}
}
async function initializeCloud(){
  if(!hasFirebaseConfig()){syncStatus='setup';updateSyncStatus();return}
  try{cloudServices=initializeFirebase();authUnsubscribe=observeAuth(user=>{void handleAuthUser(user)},setStatusError)}catch(error){setStatusError(error)}
}
async function startGoogleSignIn(){
  if(!hasFirebaseConfig()){toast('Firebase setup is not complete yet');return}
  try{await signInWithGoogle()}catch(error){if(error?.code==='SIGN_IN_CANCELED'||error?.code==='auth/popup-closed-by-user')return;setStatusError(error);toast('Google sign-in failed. Check Firebase setup and try again.')}
}
function ensureTradeNote(ticket){return(DB.notes[ticket]??={tags:[],text:'',images:{before:null,after:null}})}
function queueRemoteImageThumbs(ticket,note){for(const slot of ['before','after']){const image=note?.images?.[slot];if(image?.driveThumbId)queueImageJob({kind:'downloadThumb',key:`thumb:${ticket}:${slot}:${image.driveThumbId}`,ticket:String(ticket),slot,fileId:image.driveThumbId,mime:image.mime||'image/webp',uid:activeUser?.uid})}}
async function queueAllRemoteImageThumbs(){for(const [ticket,note] of Object.entries(DB?.notes||{}))queueRemoteImageThumbs(ticket,note);await Store.save(DB);void flushImageQueue()}
function scheduleTradeImageDeletes(ticket,notBefore=Date.now()+600000){
  const note=DB.notes[ticket];if(!note?.images)return;
  for(const slot of ['before','after']){const image=note.images[slot];if(!image)continue;
    DB.sync.imageQueue=DB.sync.imageQueue.filter(job=>!(String(job.ticket)===String(ticket)&&job.slot===slot&&job.kind==='upload'));
    queueImageJob({kind:'delete',key:`trade-delete:${ticket}:${slot}:${image.updatedAt||0}`,ticket:String(ticket),slot,slotImage:{...image},fileIds:[image.driveFileId,image.driveThumbId].filter(Boolean),notBefore,clearLocal:true,clearRef:true,uid:activeUser?.uid});
  }
}
async function restoreTradeImages(ticket){
  const jobs=imageJobsFor(ticket).filter(job=>job.kind==='delete'&&!job.driveDeleted);
  for(const job of jobs){const note=ensureTradeNote(ticket);if(!note.images[ job.slot ])note.images[job.slot]=job.slotImage||null;removeImageJob(job.id);const image=note.images[job.slot];
    if(image?.pending&&!image.driveFileId)queueImageJob({kind:'upload',key:`upload:${ticket}:${job.slot}`,ticket:String(ticket),slot:job.slot,updatedAt:image.updatedAt,uid:activeUser?.uid});
    else if(image?.driveThumbId&&!await ImageStore.has(ticket,job.slot,'thumb'))queueImageJob({kind:'downloadThumb',key:`thumb:${ticket}:${job.slot}:${image.driveThumbId}`,ticket:String(ticket),slot:job.slot,fileId:image.driveThumbId,mime:image.mime||'image/webp',uid:activeUser?.uid});
  }
}
async function authorizeImageDrive(){
  if(!activeUser){toast('Sign in to sync screenshots to Google Drive');return}
  try{
    const result=await requestDriveAuthorization(activeUser.uid);
    if(!activeUser||result.user.uid!==activeUser.uid)throw new Error('Choose the same Google account used for this journal.');
    await listAppDataFiles(result.accessToken);
    driveAccessToken=result.accessToken;driveTokenUid=activeUser.uid;driveTokenExpiresAt=Date.now()+50*60*1000;
    DB.sync.driveScopeGranted=true;DB.sync.driveScopeDenied=false;
    for(const job of DB.sync.imageQueue)if(!job.uid)job.uid=activeUser.uid;
    await Store.save(DB);drawSheet();toast('Google Drive image sync enabled');void flushImageQueue();
  }catch(error){
    DB.sync.driveScopeDenied=true;driveAccessToken=null;driveTokenUid=null;await Store.save(DB);drawSheet();
    if(error?.code==='SIGN_IN_CANCELED'||error?.code==='auth/popup-closed-by-user')toast('Images are not synced. You can keep them on this device.');
    else{console.warn('Drive authorization was not granted',error);toast('Images are not synced. Check Drive access in Settings.')}
  }
}
async function refreshImageNetwork(){
  try{imageNetwork=await Network.getStatus()}catch(_){imageNetwork={connected:navigator.onLine,connectionType:'unknown'}}
  if(!navigator.onLine)imageNetwork.connected=false;
  return imageNetwork;
}
function imageRetryDelay(job){const exp=Math.min(10,Math.max(0,Number(job.attempts)||0));return Math.min(3600000,1000*2**exp)*(0.8+Math.random()*0.4)}
function scheduleImageWake(){
  if(imageWakeTimer)clearTimeout(imageWakeTimer);imageWakeTimer=null;
  const now=Date.now(),future=(DB?.sync?.imageQueue||[]).flatMap(job=>[Number(job.notBefore)||0,Number(job.nextAt)||0]).filter(time=>time>now);
  if(future.length)imageWakeTimer=setTimeout(()=>{imageWakeTimer=null;void flushImageQueue()},Math.min(2147483647,Math.max(100,Math.min(...future)-now)));
}
async function flushImageQueue(){
  if(imageQueuePromise)return imageQueuePromise;
  if(!DB||!Array.isArray(DB.sync.imageQueue))return;
  imageQueuePromise=(async()=>{
    const now=Date.now();let notesChanged=false;
    for(const job of [...DB.sync.imageQueue].filter(item=>item.kind==='delete'&&Number(item.notBefore)<=now)){
      const image=DB.notes[job.ticket]?.images?.[job.slot],sameVersion=!image||Number(image.updatedAt)===Number(job.slotImage?.updatedAt);
      if(!job.localRemoved){if(job.clearLocal&&sameVersion)await ImageStore.remove(job.ticket,job.slot);job.localRemoved=true}
      if(job.clearRef&&!job.clearRefDone){if(image&&sameVersion){DB.notes[job.ticket].images[job.slot]=null;notesChanged=true}job.clearRefDone=true}
      if(!(job.fileIds||[]).length&&job.localRemoved&&(!job.clearRef||job.clearRefDone))removeImageJob(job.id);
    }
    if(notesChanged)await save();else await Store.save(DB);
    const network=await refreshImageNetwork();
    if(!navigator.onLine||!network.connected)return;
    if(DB.settings.imageSyncWifiOnly&&network.connectionType!=='wifi')return;
    if(!activeUser||activeUser.uid!==DB.sync.ownerUid||!DB.sync.migrationComplete)return;
    if(!driveAccessToken||driveTokenUid!==activeUser.uid||driveTokenExpiresAt<Date.now())return;
    for(;;){
      const job=DB.sync.imageQueue.find(item=>Number(item.nextAt||0)<=Date.now()&&Number(item.notBefore||0)<=Date.now()&&(!item.uid||item.uid===activeUser.uid));
      if(!job)break;
      if(job.kind==='delete'&&Number(job.notBefore)>Date.now())break;
      job.state='working';await Store.save(DB);if(SH.stack[SH.stack.length-1]?.key===job.ticket)drawSheet();
      try{
        if(job.kind==='upload'){
          const image=DB.notes[job.ticket]?.images?.[job.slot];
          if(!image||Number(image.updatedAt)!==Number(job.updatedAt)||!DB.trades[job.ticket]){removeImageJob(job.id);await Store.save(DB);continue}
          const full=await ImageStore.getBlob(job.ticket,job.slot,'full'),thumb=await ImageStore.getBlob(job.ticket,job.slot,'thumb');
          if(!full||!thumb)throw new Error('Local screenshot files are missing. Replace this screenshot to retry.');
          const ids=await uploadScreenshot(driveAccessToken,job.ticket,job.slot,full,thumb);
          const current=DB.notes[job.ticket]?.images?.[job.slot];
          if(!DB.trades[job.ticket]||!current||Number(current.updatedAt)!==Number(job.updatedAt)){
            queueImageJob({kind:'delete',key:`orphan:${job.ticket}:${job.slot}:${Date.now()}`,ticket:job.ticket,slot:job.slot,fileIds:[ids.driveFileId,ids.driveThumbId],notBefore:Date.now(),clearLocal:false,clearRef:false,uid:activeUser.uid});
          }else{
            current.driveFileId=ids.driveFileId;current.driveThumbId=ids.driveThumbId;current.pending=false;await ImageStore.markUploaded(job.ticket,job.slot);
          }
          removeImageJob(job.id);await save();
        }else if(job.kind==='downloadThumb'||job.kind==='downloadFull'){
          const image=DB.notes[job.ticket]?.images?.[job.slot],fileId=job.kind==='downloadThumb'?image?.driveThumbId:image?.driveFileId;
          if(!image||fileId!==job.fileId){removeImageJob(job.id);await Store.save(DB);continue}
          const kind=job.kind==='downloadThumb'?'thumb':'full';
          if(await ImageStore.hasVersion(job.ticket,job.slot,kind,image.updatedAt)){removeImageJob(job.id);await Store.save(DB);continue}
          const blob=await downloadDriveFile(driveAccessToken,job.fileId,job.mime||image.mime||'image/webp');
          await ImageStore.putDownloaded(job.ticket,job.slot,kind,blob,{updatedAt:image.updatedAt});
          if(kind==='full')await ImageStore.evictCache((Number(DB.settings.imageCacheLimitMB)||500)*1024*1024);
          removeImageJob(job.id);await Store.save(DB);if(imageViewer?.ticket===job.ticket)drawImageViewer();drawSheet();void hydrateScreenshotSlots(job.ticket);
        }else if(job.kind==='delete'){
          await deleteDriveFiles(driveAccessToken,job.fileIds||[]);job.driveDeleted=true;removeImageJob(job.id);await Store.save(DB);
        }else{removeImageJob(job.id);await Store.save(DB)}
      }catch(error){
        job.attempts=(Number(job.attempts)||0)+1;job.nextAt=Date.now()+imageRetryDelay(job);job.state='error';job.error=String(error?.message||'Image sync failed');
        if(error?.status===401){driveAccessToken=null;driveTokenUid=null;driveTokenExpiresAt=0}
        await Store.save(DB);if(SH.stack[SH.stack.length-1]?.key===job.ticket)drawSheet();console.warn('Screenshot sync queued for retry',error);break;
      }
    }
    updateImageSettingsView();
  })().finally(()=>{imageQueuePromise=null;scheduleImageWake()});
  return imageQueuePromise;
}
async function startImageNetworkMonitor(){
  await refreshImageNetwork();
  if(!networkListenerRegistered){networkListenerRegistered=true;Network.addListener('networkStatusChange',status=>{imageNetwork=status;void flushImageQueue()}).catch(()=>{networkListenerRegistered=false})}
  if(DB?.sync?.imageQueue?.length)void flushImageQueue();
}
async function flushOutbox(){
  if(flushPromise)return flushPromise;
  if(!DB||!activeUser||!cloudServices||activeUser.uid!==DB.sync.ownerUid||!DB.sync.migrationComplete||DB.sync.paused){updateSyncStatus();return}
  if(!navigator.onLine){setSyncStatus('offline');return}
  flushPromise=(async()=>{syncBusy=true;updateSyncStatus();try{
    while(DB.sync.outbox.length&&activeUser&&activeUser.uid===DB.sync.ownerUid&&!DB.sync.paused){const op=DB.sync.outbox[0];await commitSyncOperation(cloudServices.db,activeUser.uid,op);if(DB.sync.outbox[0]?.opId===op.opId)DB.sync.outbox.shift();await Store.save(DB)}
    DB.sync.lastSyncedAt=Date.now();syncBusy=false;syncErrorShown=false;await Store.save(DB);setSyncStatus('synced');
  }catch(error){syncBusy=false;setStatusError(error);if(flushTimer)clearTimeout(flushTimer);flushTimer=setTimeout(()=>{flushTimer=null;flushPromise=null;void flushOutbox()},5000)}finally{if(syncBusy)syncBusy=false;flushPromise=null;updateSyncStatus();void flushImageQueue()}})();return flushPromise
}
async function syncNow(){
  if(!activeUser||!cloudServices){toast('Sign in with Google to sync this journal');return}
  if(!navigator.onLine){setSyncStatus('offline');toast('Offline. Changes are saved and will sync later.');return}
  if(!DB.sync.migrationComplete){await initialCloudMerge();return}
  if(syncBusy)return;
  syncBusy=true;setSyncStatus('syncing');
  try{const since=Math.max(0,(Number(DB.sync.lastSyncAt)||0)-300000),remote=await fetchUserChanges(cloudServices.db,activeUser.uid,since);applyRemoteSet(remote);DB.sync.lastSyncAt=remoteHighwater(remote);DB.sync.lastSyncedAt=Date.now();syncBusy=false;await persistRemote();startCloudListeners();await flushOutbox();syncErrorShown=false}
  catch(error){syncBusy=false;setStatusError(error)}finally{syncBusy=false;updateSyncStatus()}
}
async function signOutAccount(){
  const choice=await askChoice({title:'Sign out?',msg:'Keep the journal on this device, or clear the local copy? Pending changes stay local if you keep it.',choices:[{value:'cancel',label:'Cancel'},{value:'keep',label:'Keep local'},{value:'clear',label:'Clear local',class:'dn'}]});
  if(!choice||choice==='cancel')return;
  if(choice==='clear'){const fresh=Store.normalize({});fresh.sync.mode='local';await ImageStore.removeAll();Object.assign(DB,{trades:fresh.trades,notes:fresh.notes,dayNotes:fresh.dayNotes,deleted:fresh.deleted,tombstones:fresh.tombstones,noteTombstones:fresh.noteTombstones,dayNoteTombstones:fresh.dayNoteTombstones,tags:fresh.tags,settings:fresh.settings,sync:fresh.sync});lastDataSnapshot=dataSnapshot(DB)}
  else DB.sync.mode='local';
  driveAccessToken=null;driveTokenUid=null;driveTokenExpiresAt=0;
  activeUser=null;stopCloudListeners();await Store.save(DB);try{await signOutEverywhere()}catch(error){console.warn('Firebase sign-out error',error)}showMain();updateSyncStatus();if(SH.stack.length)drawSheet();toast(choice==='keep'?'Signed out. Local journal kept.':'Signed out. Local journal cleared.');
}
async function deleteCloudData(){
  if(!activeUser||!cloudServices)return;
  if(!await ask({title:'Delete cloud data?',msg:'This permanently deletes this account’s Firestore journal copy and clears pending uploads. The journal on this device stays here.',ok:'Delete cloud data',danger:true}))return;
  deleteCloudInProgress=true;stopCloudListeners();setSyncStatus('syncing');
  try{await deleteAllUserCloudData(cloudServices.db,activeUser.uid);DB.sync.outbox=[];DB.sync.lastSyncAt=remoteHighwater({});DB.sync.lastSyncedAt=Date.now();DB.sync.migrationComplete=true;await Store.save(DB);startCloudListeners();toast('Cloud data deleted. Local journal kept.')}
  catch(error){setStatusError(error)}finally{deleteCloudInProgress=false;updateSyncStatus()}
}
window.addEventListener('online',()=>{syncErrorShown=false;void refreshImageNetwork().then(()=>flushImageQueue());if(activeUser){if(!DB.sync.migrationComplete)void initialCloudMerge();else void syncNow()}else updateSyncStatus()});
window.addEventListener('offline',()=>{imageNetwork={connected:false,connectionType:'none'};setSyncStatus('offline')});

/* ================= CSV IMPORT ================= */
function parseCSV(text){text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],f='',q=false;
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){if(c=='"'){if(text[i+1]=='"'){f+='"';i++}else q=false}else f+=c}
    else if(c=='"')q=true;else if(c==','){row.push(f);f=''}
    else if(c=='\n'){row.push(f);rows.push(row);row=[];f=''}else if(c!='\r')f+=c}
  if(f!==''||row.length){row.push(f);rows.push(row)}return rows.filter(r=>r.some(x=>x.trim()!==''))}
const num=v=>{const n=parseFloat(v);return isFinite(n)?n:0};
const pnum=v=>{const n=parseFloat(v);return isFinite(n)?Math.round(n*1e5)/1e5:null};
function importCSV(text){
  const rows=parseCSV(text);if(rows.length<2){toast('That CSV looks empty');return}
  const H=rows[0].map(h=>h.trim().toLowerCase());const ix=n=>H.indexOf(n);
  if(ix('ticket')<0||ix('profit')<0||ix('closing_time_utc')<0){toast('Not an Exness history CSV');return}
  let added=0,dup=0,gone=0,bad=0,sum=0;
  for(const r of rows.slice(1)){const g=n=>ix(n)>=0?(r[ix(n)]||'').trim():'';
    const ticket=g('ticket');if(!ticket||!g('closing_time_utc')){bad++;continue}
    if(DB.trades[ticket]){dup++;continue}if(DB.deleted[ticket]||DB.tombstones[ticket]){gone++;continue}
    const t={ticket,csvImported:true,open:g('opening_time_utc'),close:g('closing_time_utc'),type:g('type').toLowerCase(),lots:num(g('lots')),symbol:g('symbol'),
      op:pnum(g('opening_price'))||0,cp:pnum(g('closing_price'))||0,sl:pnum(g('stop_loss')),tp:pnum(g('take_profit')),
      comm:num(g('commission')),swap:num(g('swap')),profit:num(g('profit')),reason:g('close_reason')};
    DB.trades[ticket]=t;added++;sum+=net(t)}
  save();
  toast(`${added} new · ${dup} already had · ${gone} you deleted`+(added?` · ${money(sum)}`:''));
  if(added){const l=ALL().map(t=>t.close).sort().pop();const d=shift(l);VIEW.y=d.getUTCFullYear();VIEW.m=d.getUTCMonth()}
  render()}
$('#csvIn').addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;const rd=new FileReader();rd.onload=()=>importCSV(String(rd.result));rd.readAsText(f);e.target.value=''});

/* ================= STATE + FILTERS (shared by Calendar, Trades, Insights) ================= */
const nd=new Date();
const VIEW={tab:'cal',y:nd.getFullYear(),m:nd.getMonth(),range:'month',sort:'new',selMode:false,sel:new Set()};
const F={sym:null,side:null,reason:null,tag:null,hour:null,dow:null,result:null,unrev:false,q:''};
const inMonth=t=>{const d=shift(t.close);return d.getUTCFullYear()===VIEW.y&&d.getUTCMonth()===VIEW.m};
function match(t,skip){
  if(F.sym&&skip!=='sym'&&t.symbol!==F.sym)return false;
  if(F.side&&skip!=='side'&&t.type!==F.side)return false;
  if(F.reason&&skip!=='reason'&&t.reason!==F.reason)return false;
  if(F.hour!==null&&skip!=='hour'&&hourOf(t)!==F.hour)return false;
  if(F.dow!==null&&skip!=='dow'&&dowOf(t)!==F.dow)return false;
  if(F.result&&skip!=='result'){const n=net(t);if(F.result==='win'&&!(n>0))return false;if(F.result==='loss'&&!(n<0))return false}
  if(F.unrev&&skip!=='unrev'&&!(net(t)<0&&!hasNote(t)))return false;
  if(F.tag&&skip!=='tag'){const g=tagsOf(t);if(F.tag==='__none'){if(g.length)return false}else if(!g.includes(F.tag))return false}
  return true}
const periodOK=t=>VIEW.range==='all'||inMonth(t);
const facet=skip=>ALL().filter(t=>match(t,skip)&&periodOK(t));
function setFilter(k,v){tap();if(k==='unrev')F.unrev=!F.unrev;else F[k]=(F[k]===v)?null:v;render();if(SH.stack.length)drawSheet()}
function clearFilter(k){if(k==='all'){Object.assign(F,{sym:null,side:null,reason:null,tag:null,hour:null,dow:null,result:null,unrev:false})}else F[k]=k==='unrev'?false:null;render();if(SH.stack.length)drawSheet()}
function activeFilters(){const a=[];if(F.sym)a.push(['sym',F.sym]);if(F.side)a.push(['side',F.side==='buy'?'Buys':'Sells']);if(F.reason)a.push(['reason',crl(F.reason)]);
  if(F.tag)a.push(['tag',F.tag==='__none'?'No reason yet':F.tag]);if(F.hour!==null)a.push(['hour',String(F.hour).padStart(2,'0')+':00']);if(F.dow!==null)a.push(['dow',DOW[F.dow]]);
  if(F.result)a.push(['result',F.result==='win'?'Wins':'Losses']);if(F.unrev)a.push(['unrev','Needs review']);return a}
const fbar=()=>{const a=activeFilters();return a.length?`<div class="fbar">${a.map(([k,l])=>`<span class="fchip" data-clear="${k}">${esc(l)} ${ic('x',13)}</span>`).join('')}<span class="fclr" data-clear="all">Clear all</span></div>`:''};

function stats(ts){const s=[...ts].sort(byClose);let c=0,pk=0,dd=0,gp=0,gl=0,w=0,l=0,best=0,worst=0;
  s.forEach(t=>{const n=net(t);c+=n;pk=Math.max(pk,c);dd=Math.max(dd,pk-c);if(n>0){gp+=n;w++}else if(n<0){gl+=n;l++}best=Math.max(best,n);worst=Math.min(worst,n)});
  const n=s.length;return{n,net:c,wins:w,losses:l,wr:n?w/n*100:0,pf:gl?gp/-gl:(gp?Infinity:0),avgW:w?gp/w:0,avgL:l?gl/l:0,exp:n?c/n:0,best,worst,dd}}

/* ================= SVG CHARTS ================= */
let gid=0;
function lineSVG(pts,H=110){if(pts.length<2)return'<div class="empty" style="padding:18px">Not enough data yet</div>';
  const W=320,p=5,mn=Math.min(0,...pts),mx=Math.max(0,...pts),r=(mx-mn)||1,id='g'+(++gid);
  const X=i=>p+(W-2*p)*i/(pts.length-1),Y=v=>p+(H-2*p)*(1-(v-mn)/r);const up=pts[pts.length-1]>=0,col=up?'var(--up)':'var(--dn)';
  const d=pts.map((v,i)=>(i?'L':'M')+X(i).toFixed(1)+' '+Y(v).toFixed(1)).join('');
  return`<svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" style="display:block;height:${H}px"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
  <line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--tx3)" stroke-dasharray="3 4" stroke-width="1" vector-effect="non-scaling-stroke"/>
  <path d="${d}L${X(pts.length-1)} ${H}L${X(0)} ${H}Z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`}
function barChart(key,slots,sel,labelFn,every){const W=300,H=124,ph=92,top=Math.max(0,...slots.map(s=>s.sum)),bot=Math.max(0,...slots.map(s=>-s.sum)),tot=(top+bot)||1,y0=8+ph*top/tot,bw=W/slots.length;
  let g=`<line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="var(--tx3)" stroke-width=".6"/>`;
  slots.forEach((s,i)=>{const h=Math.abs(s.sum)/tot*ph,hh=s.n?Math.max(h,2):0,y=s.sum>=0?y0-hh:y0,o=(sel!==null&&sel!==s.v)?.22:1;
    g+=`<rect x="${(i*bw+bw*.17).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw*.66).toFixed(1)}" height="${hh.toFixed(1)}" rx="2.5" fill="${s.sum>=0?'var(--up)':'var(--dn)'}" opacity="${o}"/>`;
    g+=`<rect x="${(i*bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}" fill="transparent" data-f="${key}" data-v="${s.v}" style="cursor:pointer"/>`;
    if(i%every===0)g+=`<text x="${(i*bw+bw/2).toFixed(1)}" y="${H-2}" font-size="8.5" text-anchor="middle" fill="var(--tx2)">${labelFn(i)}</text>`});
  return`<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${g}</svg>`}
function groupBy(ts,fn){const m={};ts.forEach(t=>{const k=fn(t);(m[k]??={n:0,sum:0}).n++;m[k].sum+=net(t)});return m}
function rowList(key,entries,sel){const mx=Math.max(1,...entries.map(e=>Math.abs(e[2].sum)));
  return entries.map(([v,l,o])=>`<div class="rrow ${sel===v?'sel':''}" data-f="${key}" data-v="${esc(v)}"><div class="rl">${esc(l)} <span class="mut tiny">×${o.n}</span></div><div class="rb"><i style="width:${Math.max(3,Math.abs(o.sum)/mx*100)}%;background:${o.sum>=0?'var(--up)':'var(--dn)'}"></i></div><div class="rv ${cls(o.sum)}">${money(o.sum)}</div></div>`).join('')||'<div class="mut tiny">No data</div>'}

/* ================= SHEET STACK ================= */
const SH={stack:[]};
function pushSheet(fn,key){SH.stack.push({fn,key});drawSheet(true)}
function drawSheet(anim){const top=SH.stack[SH.stack.length-1];if(!top)return;const el=$('#sheet');const st=el.scrollTop;$('#ov').classList.add('show');
  if(anim){el.style.animation='none';void el.offsetWidth;el.style.animation=''}el.innerHTML=top.fn();el.scrollTop=anim?0:st;
  void hydrateScreenshotSlots();if(top.key==='settings')void updateImageSettingsView()}
function popSheet(){SH.stack.pop();if(SH.stack.length)drawSheet();else closeAll()}
function closeAll(){SH.stack=[];$('#ov').classList.remove('show');render()}
const head=(title,done=true)=>`<div class="grab"></div><div class="sh"><div>${SH.stack.length>1?`<button class="lnk" data-back>${ic('cl',20)}Back</button>`:''}</div><div class="st">${esc(title)}</div><div class="sr">${done?'<button class="lnk b" data-close>Done</button>':''}</div></div>`;

/* ---- trade row / day / trade detail ---- */
const cameraIcon=(size=14)=>`<svg class="ic camera-mark" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/></svg>`;
function tradeRow(t,selMode){const n=net(t),g=tagsOf(t),nt=DB.notes[t.ticket]?.text,images=DB.notes[t.ticket]?.images,shotSlot=images?.before?'before':images?.after?'after':null;
  return`<div class="trow" data-open="${t.ticket}">${selMode?`<div class="chk ${VIEW.sel.has(t.ticket)?'on':''}">${VIEW.sel.has(t.ticket)?ic('check',14):''}</div>`:''}
  <div class="tic ${n>0?'up':n<0?'dn':'z'}">${ic(t.type==='sell'?'sell':'buy',19)}</div>
  <div class="mid"><div><b>${esc(t.symbol)}</b> <span class="side ${t.type}">${esc(t.type.toUpperCase())}</span> <span class="mut">${t.lots}</span></div>
  <div class="s2"><span>${hhmm(t.close)}</span><span>·</span><span>${dur(t)}</span><span>·</span><span>${esc(crl(t.reason))}</span>${net(t)<0&&!hasNote(t)?'<span class="rvdot"></span>':''}${g.slice(0,2).map(x=>`<span class="pill">${esc(x)}</span>`).join('')}${g.length>2?`<span class="pill">+${g.length-2}</span>`:''}${nt?ic('note',12):''}${shotSlot?`<button class="row-shot" data-image-open="${esc(t.ticket)}" data-slot="${shotSlot}" aria-label="Open trade screenshot"><img data-shot-thumb data-ticket="${esc(t.ticket)}" data-slot="${shotSlot}" alt="" hidden>${cameraIcon(12)}</button>`:''}</div></div>
  <div class="amt ${cls(n)}">${money(n)}</div></div>`}

function daySheet(key){const ts=ALL().filter(t=>dayKey(t)===key&&match(t)).sort(byClose),S=stats(ts);
  return head(new Date(key+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}))+
  `<div class="hero2"><div class="mut tiny">Net PnL</div><div class="big ${cls(S.net)}">${money(S.net)}</div><div class="mut">${S.n} trade${S.n===1?'':'s'} · ${S.wins} won · ${S.losses} lost</div></div>
  <div class="gh">Day journal</div><div class="card"><textarea data-daynote="${key}" placeholder="How did you feel? Did you follow the plan? Lesson of the day…">${esc(DB.dayNotes[key]||'')}</textarea></div>
  <div class="gh">Trades</div>${ts.length?`<div class="card list">${ts.map(t=>tradeRow(t)).join('')}</div>`:'<div class="card empty">No trades on this day</div>'}
  <button class="btn" data-add="${key}">${ic('plus',18)}Add trade manually</button>`}

function screenshotSlot(ticket,slot){const image=DB.notes[ticket]?.images?.[slot],job=imageJobsFor(ticket).find(item=>item.slot===slot&&item.kind==='upload'),label=slot==='before'?'Before':'After';
  const badge=job?.state==='working'?'<span class="shot-state uploading"><i></i>Uploading</span>':job?.state==='error'?`<button class="shot-state error" data-image-retry="${esc(ticket)}" data-slot="${slot}">⚠ Retry</button>`:image?.pending?'<span class="shot-state pending">◷ Pending</span>':'';
  return`<div class="shot-slot ${image?'filled':'empty'}" ${image?`data-image-open="${esc(ticket)}" data-slot="${slot}"`:`data-image-add="${esc(ticket)}" data-slot="${slot}"`} role="button" tabindex="0" aria-label="${label} screenshot">${image?`<img data-shot-thumb data-ticket="${esc(ticket)}" data-slot="${slot}" alt="${label} screenshot" hidden><div class="shot-placeholder">${image.driveThumbId?'Loading preview…':image.pending?'Waiting to sync…':'Preview is not stored here'}</div>`:`<span class="shot-plus">${ic('plus',22)}</span>`}<span class="shot-label">${label}</span>${badge}</div>`}
function tradeSheet(id){const t=DB.trades[id];if(!t)return head('Trade')+'<div class="empty">Trade not found</div>';const n=net(t),nt=DB.notes[id]||{tags:[],text:''};
  const row=(l,v)=>`<div class="li"><span>${l}</span><span class="sp"></span><span class="v">${v}</span></div>`;
  return head(t.symbol)+`<div class="hero2"><div class="big ${cls(n)}">${money(n)}</div>
  <div class="mut"><span class="side ${t.type}">${t.type.toUpperCase()}</span> ${t.lots} lot · ${timeFmt(t.open)} → ${timeFmt(t.close)}</div></div>
  <div class="gh">${n<0?'Why did I lose this?':'Reason / tags'}</div>
  <div class="card"><div class="chips" data-tags="${id}">${DB.tags.map(g=>`<span class="chip ${nt.tags?.includes(g)?'on':''}" data-tag="${esc(g)}">${esc(g)}</span>`).join('')}<span class="chip" data-newtag="${id}" style="color:var(--tint)">+ New</span></div>
  <div style="height:12px"></div><textarea data-note="${id}" placeholder="${n<0?'What happened? What will you do differently next time?':'Notes about this trade…'}">${esc(nt.text||'')}</textarea></div>
  <div class="gh">Screenshots</div><div class="card screenshot-card"><div class="screenshot-grid">${screenshotSlot(id,'before')}${screenshotSlot(id,'after')}</div></div>
  <div class="gh">Details</div><div class="card list">${row('Entry',px(t.op))}${row('Exit',px(t.cp))}${row('Stop loss',px(t.sl))}${row('Take profit',px(t.tp))}${row('Profit',money(t.profit))}${row('Commission',t.comm)}${row('Swap',t.swap)}${row('Duration',dur(t))}${row('Closed by',esc(crl(t.reason)))}${row('Ticket',esc(t.ticket)+(t.manual?' · manual':t.edited?' · edited':''))}</div>
  <button class="btn" data-edit="${id}">${ic('pen',18)}Edit trade</button><button class="btn dn" data-del="${id}">${ic('trash',18)}Delete trade</button>`}
const timeFmt=iso=>{const d=shift(iso).toISOString();return d.slice(5,10)+' '+d.slice(11,16)};

/* ---- edit / add ---- */
function editSheet(id,dayK){const nw=!id,t=id?DB.trades[id]:{symbol:(ALL().sort(byClose).pop()||{}).symbol||'XAUUSDc',type:'buy',lots:0.01,open:'',close:'',op:'',cp:'',sl:null,tp:null,comm:0,swap:0,profit:0,reason:'user'};
  if(nw){const base=dayK?new Date(new Date(dayK+'T12:00:00Z').getTime()-DB.settings.offsetMin*60000):new Date();t.open=t.close=base.toISOString().slice(0,16)+':00'}
  const f=(l,i,v,ty='text',extra='')=>`<div class="fld"><label for="${i}">${l}</label><input id="${i}" type="${ty}" ${ty==='number'?'step="any" inputmode="decimal"':''} value="${esc(v??'')}" ${extra}></div>`;
  return head(nw?'New trade':'Edit trade')+`<div class="gh">Trade</div><div class="card list">${f('Symbol','e_sym',t.symbol)}
  <div class="fld"><label>Side</label><div class="seg" style="width:58%;margin:6px 0" id="e_side"><button data-eside="buy" class="${t.type!=='sell'?'on':''}">Buy</button><button data-eside="sell" class="${t.type==='sell'?'on':''}">Sell</button></div></div>
  ${f('Lots','e_lots',t.lots,'number')}${f('Entry price','e_op',t.op,'number')}${f('Exit price','e_cp',t.cp,'number')}${f('Stop loss','e_sl',t.sl,'number')}${f('Take profit','e_tp',t.tp,'number')}
  <div class="fld"><label for="e_by">Closed by</label><select id="e_by">${Object.entries(CR).map(([k,v])=>`<option value="${k}" ${t.reason===k?'selected':''}>${v}</option>`).join('')}</select></div></div>
  <div class="gh">Time (UTC, as in the CSV)</div><div class="card list">${f('Opened','e_open',t.open.slice(0,16),'datetime-local')}${f('Closed','e_close',t.close.slice(0,16),'datetime-local')}</div>
  <div class="gh">Money</div><div class="card list">${f('Profit','e_pr',t.profit,'number')}${f('Commission','e_co',t.comm,'number')}${f('Swap','e_sw',t.swap,'number')}</div>
  <button class="btn fill" data-save="${id||''}" data-day="${dayK||''}">${nw?'Add trade':'Save changes'}</button>${nw?'':`<button class="btn dn" data-del="${id}">${ic('trash',18)}Delete trade</button>`}`}
function saveEdit(id){const v=i=>$('#'+i).value.trim(),n=i=>{const x=parseFloat(v(i));return isFinite(x)?x:null};
  if(!v('e_sym')){toast('Symbol is required');return}if(!v('e_close')||!v('e_open')){toast('Open and close time are required');return}
  const iso=s=>s.length===16?s+':00':s;
  const o={symbol:v('e_sym'),type:$('#e_side .on').dataset.eside,lots:n('e_lots')||0,op:n('e_op')||0,cp:n('e_cp')||0,sl:n('e_sl'),tp:n('e_tp'),reason:v('e_by'),open:iso(v('e_open')),close:iso(v('e_close')),profit:n('e_pr')||0,comm:n('e_co')||0,swap:n('e_sw')||0};
  if(id){Object.assign(DB.trades[id],o,{edited:true})}else{const k='M'+Date.now();DB.trades[k]=Object.assign({ticket:k,manual:true},o)}
  save();popSheet();render();toast(id?'Changes saved':'Trade added')}

/* ---- delete with undo (tombstones stop re-import from resurrecting) ---- */
async function delTrades(ids,fromSheetId){
  if(!await ask({title:ids.length>1?`Delete ${ids.length} trades?`:'Delete this trade?',msg:'They stay deleted even if you import the CSV again. You can undo right after.',ok:'Delete',danger:true}))return;
  ids.forEach(i=>{if(DB.trades[i]){scheduleTradeImageDeletes(i,Date.now()+600000);DB.deleted[i]=DB.trades[i];delete DB.trades[i]}});save();
  while(SH.stack.length&&ids.includes(SH.stack[SH.stack.length-1].key))SH.stack.pop();
  VIEW.sel.clear();VIEW.selMode=false;if(SH.stack.length)drawSheet();else $('#ov').classList.remove('show');render();
  toast(ids.length>1?`${ids.length} trades deleted`:'Trade deleted','Undo',()=>{void restoreDeletedTrades(ids)})}
async function restoreDeletedTrades(ids){for(const id of ids){if(DB.deleted[id]){DB.trades[id]=DB.deleted[id];delete DB.deleted[id];delete DB.tombstones[id];await restoreTradeImages(id)}}await save();render();if(SH.stack.length)drawSheet();toast('Trades restored')}

/* ---- filters sheet ---- */
function filterSheet(){const syms=[...new Set(ALL().map(t=>t.symbol))].sort(),reasons=[...new Set(ALL().map(t=>t.reason).filter(Boolean))];
  const ch=(k,o)=>o.map(([v,l])=>`<span class="chip ${(k==='unrev'?F.unrev:F[k]===v)?'on':''}" data-fs="${k}" data-v="${esc(v)}">${esc(l)}</span>`).join('');
  return head('Filters')+`<div class="mut tiny" style="text-align:center;margin-bottom:4px">Filters apply to Calendar, Trades and Insights together.</div>
  <div class="gh">Result</div><div class="card"><div class="chips">${ch('result',[['win','Wins'],['loss','Losses']])}${ch('unrev',[['1','Losses needing a reason']])}</div></div>
  <div class="gh">Side</div><div class="card"><div class="chips">${ch('side',[['buy','Buy'],['sell','Sell']])}</div></div>
  <div class="gh">Symbol</div><div class="card"><div class="chips">${ch('sym',syms.map(s=>[s,s]))}</div></div>
  <div class="gh">Closed by</div><div class="card"><div class="chips">${ch('reason',reasons.map(r=>[r,crl(r)]))}</div></div>
  <button class="btn" data-clear="all">Clear all filters</button>`}

/* ---- settings + tags ---- */
const DEFAULT_PURGE_DATE='2026-12-18';
function purgeCountsBefore(cutoff){
  const empty={tradeIds:[],activeTrades:0,deletedTrades:0,notes:0,dayNotes:0};
  const parsed=new Date(`${cutoff}T00:00:00Z`);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)||Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==cutoff)return empty;
  const active=[],deleted=[];
  for(const [id,trade] of Object.entries(DB.trades))if(dayKey(trade)<cutoff)active.push(id);
  for(const [id,trade] of Object.entries(DB.deleted))if(dayKey(trade)<cutoff)deleted.push(id);
  const tradeIds=[...new Set([...active,...deleted])];
  return {tradeIds,activeTrades:active.length,deletedTrades:deleted.length,notes:Object.keys(DB.notes).filter(id=>tradeIds.includes(id)).length,dayNotes:Object.keys(DB.dayNotes).filter(id=>id<cutoff).length};
}
function purgePreviewText(c){
  const trades=c.activeTrades+c.deletedTrades;
  return `${trades} trade${trades===1?'':'s'} (${c.activeTrades} active, ${c.deletedTrades} deleted), ${c.notes} trade note${c.notes===1?'':'s'}, and ${c.dayNotes} day journal${c.dayNotes===1?'':'s'} before this date will be permanently removed.`;
}
async function purgeJournalBefore(cutoff){
  const c=purgeCountsBefore(cutoff);
  for(const id of c.tradeIds){scheduleTradeImageDeletes(id,Date.now());const old=DB.trades[id]||DB.deleted[id],stamp=Math.max(nextVersion('tombstones',id),(Number(old?.updatedAt)||0)+1,Date.now());DB.tombstones[id]=stamp;DB.sync.versions.tombstones[id]=stamp;delete DB.trades[id];delete DB.deleted[id]}
  for(const id of Object.keys(DB.notes))if(c.tradeIds.includes(id))delete DB.notes[id];
  for(const id of Object.keys(DB.dayNotes))if(id<cutoff)delete DB.dayNotes[id];
  await save();drawSheet();toast('Older journal entries deleted. Cloud removal will sync when online.');
}
function accountMarkup(){
  const signed=!!activeUser,name=activeUser?.displayName||DB.sync.ownerName||'Google account',email=activeUser?.email||DB.sync.ownerEmail||'',photo=activeUser?.photoURL||DB.sync.ownerPhoto||'';
  return `<div class="gh">Account</div><div class="card list">${signed?`<div class="account-user">${photo?`<img src="${esc(photo)}" alt="">`:''}<div><b>${esc(name)}</b><div class="mut tiny">${esc(email)}</div></div></div>`:`<div class="li"><span>${DB.sync.ownerUid?'Signed out · local journal kept':'Local-only mode'}</span><span class="sp"></span></div>`}
  <div class="li"><span>Sync status</span><span class="sp"></span><span class="v" id="syncDetails"></span></div><div class="li"><span>Last synced</span><span class="sp"></span><span class="v" id="lastSync">${DB.sync.lastSyncedAt?new Date(DB.sync.lastSyncedAt).toLocaleString():'Never'}</span></div>
  ${signed?`<button class="li" style="width:100%;color:var(--tint)" data-syncnow>Sync now</button><button class="li" style="width:100%;color:var(--tint)" data-signout>Sign out</button><button class="li" style="width:100%;color:var(--dn)" data-deletecloud>Delete cloud data</button>`:`<button class="li" style="width:100%;color:var(--tint)" data-signin>Continue with Google</button><div class="mut tiny" style="padding:0 16px 12px">${esc(email?`Previous account: ${email}. Sign in with that account to resume sync.`:'Sign in later to merge this device’s local journal with the cloud copy.')}</div>`}</div>`
}
function settingsSheet(){const th=DB.settings.theme||'auto',nd=Object.keys(DB.deleted).length;
  const purge=purgeCountsBefore(DEFAULT_PURGE_DATE),startDate=journeyStartDate();
  return head('Settings')+accountMarkup()+`<div class="gh">Appearance</div><div class="seg">${['auto','light','dark'].map(x=>`<button data-theme="${x}" class="${th===x?'on':''}">${x[0].toUpperCase()+x.slice(1)}</button>`).join('')}</div>
  <div class="gh">Display</div><div class="card list"><div class="fld"><label>Timezone (UTC + hours)</label><input data-set="off" type="number" step="0.5" value="${DB.settings.offsetMin/60}"></div>
  <div class="fld"><label>Currency label</label><input data-set="cur" type="text" value="${esc(cur())}" placeholder="$ or USC"></div>
  <div class="fld"><label for="journeyStartDate">Journey start date</label><input id="journeyStartDate" data-set="start" type="date" value="${startDate}" style="width:auto;max-width:58%"></div></div>
  <div class="mut tiny" style="margin:-4px 8px 8px">Cent account? Use “USC”. The timezone decides which calendar day a trade belongs to.</div>
  <div class="gh">Screenshots</div><div class="card list"><div class="fld"><label for="imageWifiOnly">Sync images on Wi-Fi only</label><input id="imageWifiOnly" data-image-wifi type="checkbox" ${DB.settings.imageSyncWifiOnly?'checked':''}></div>
  <div class="li"><span>Local image storage</span><span class="sp"></span><span class="v" id="imageStorage">Loading…</span></div>
  <div class="li"><span>Image cache</span><span class="sp"></span><span class="v" id="imageCache">Loading…</span></div><button class="li" style="width:100%;color:var(--tint)" data-image-clear-cache>Clear cache</button>
  <div class="li"><span id="imageSyncState">${activeUser?(DB.sync.driveScopeDenied?'Images are not synced':'Connect Google Drive to sync screenshots'):'Local-only · sign in to sync screenshots'}</span></div>
  <button class="li" style="width:100%;color:var(--tint)" data-drive-connect>${DB.sync.driveScopeGranted?'Connect / resume Drive sync':'Enable Google Drive image sync'}</button>
  <div class="mut tiny" style="padding:4px 16px 12px">Backups contain image references only. Screenshots are stored in Drive or this app’s private storage.</div></div>
  <div class="gh">Journal</div><div class="card list"><button class="li" style="width:100%" data-opentags><span>Manage reason tags</span><span class="sp"></span><span class="v">${DB.tags.length}</span>${ic('cr',16)}</button></div>
  <div class="gh">Data · ${ALL().length} trades on this device</div><div class="card list">
  <button class="li" style="width:100%;color:var(--tint)" data-bk="exp">Export backup (.json)</button><div class="mut tiny" style="padding:0 16px 12px">Backup includes screenshot references only; images stay in Drive or app storage.</div>
  <button class="li" style="width:100%;color:var(--tint)" data-report>Export report (.html)</button>
  <label class="li" style="color:var(--tint)" for="bkIn">Restore backup</label><input type="file" id="bkIn" accept=".json,application/json">
  ${nd?`<button class="li" style="width:100%;color:var(--tint)" data-restore>Restore ${nd} deleted trade${nd>1?'s':''}</button>`:''}
  <div class="fld"><label for="purgeBefore">Keep entries from</label><input id="purgeBefore" type="date" value="${DEFAULT_PURGE_DATE}" style="width:auto;max-width:58%"></div>
  <div id="purgePreview" class="mut tiny" style="padding:4px 16px 10px">${esc(purgePreviewText(purge))}</div>
  <button class="li" style="width:100%;color:var(--dn)" data-purge-before>Permanently delete entries before date</button>
  <button class="li" style="width:100%;color:var(--dn)" data-wipe>Delete everything</button></div>`}
async function hydrateScreenshotSlots(ticket){
  for(const img of document.querySelectorAll('[data-shot-thumb]')){
    const id=img.dataset.ticket,slot=img.dataset.slot;if(ticket!=null&&id!==String(ticket))continue;
    const image=DB.notes[id]?.images?.[slot];if(!image)continue;
    const version=image.updatedAt,annotationVersion=image.annotations?.updatedAt;
    try{
      const url=await ImageStore.getAnnotatedThumbUrl(id,slot,cleanAnnotations(image.annotations),version);
      const latest=DB.notes[id]?.images?.[slot];
      if(!img.isConnected||latest?.updatedAt!==version||latest?.annotations?.updatedAt!==annotationVersion)continue;
      if(url){img.src=url;img.hidden=false;img.parentElement.querySelector('.shot-placeholder')?.remove()}
    }catch(error){console.warn('Could not prepare screenshot preview',error)}
  }
}
function chooseBrowserImage(camera){
  return new Promise(resolve=>{
    const input=document.createElement('input');input.type='file';input.accept='image/*';if(camera)input.setAttribute('capture','environment');input.style.display='none';document.body.append(input);
    const finish=file=>{input.remove();resolve(file||null)};input.addEventListener('change',()=>finish(input.files?.[0]||null),{once:true});input.addEventListener('cancel',()=>finish(null),{once:true});input.click();
  });
}
async function chooseScreenshot(ticket,slot){
  const choice=await askChoice({title:`Add ${slot==='before'?'Before':'After'} screenshot`,choices:[{value:'camera',label:'Take photo'},{value:'gallery',label:'Choose from gallery'},{value:'cancel',label:'Cancel'}]});
  if(!choice||choice==='cancel')return;
  try{
    let blob;
    if(native){const photo=await Camera.getPhoto({quality:100,allowEditing:false,resultType:CameraResultType.Uri,source:choice==='camera'?CameraSource.Camera:CameraSource.Photos,correctOrientation:true,saveToGallery:false});if(!photo.webPath)return;const response=await fetch(photo.webPath);if(!response.ok)throw new Error('Could not read the selected photo.');blob=await response.blob()}
    else blob=await chooseBrowserImage(choice==='camera');
    if(!blob)return;
    toast('Preparing screenshot…');const compressed=await compressImage(blob),note=ensureTradeNote(ticket),old=note.images?.[slot];
    let retained=null;
    if(old&&cleanAnnotations(old.annotations)?.items.length){
      const keep=await askChoice({title:'Keep annotations?',msg:'The drawings can stay on the replacement screenshot.',choices:[
        {value:'no',label:'No, clear drawings'},{value:'yes',label:'Keep annotations'},{value:'cancel',label:'Cancel'}
      ]});
      if(!keep||keep==='cancel')return;
      if(keep==='yes')retained=cleanAnnotations(old.annotations);
    }
    const updatedAt=Date.now();await ImageStore.put(ticket,slot,compressed.fullBlob,compressed.thumbBlob,{updatedAt});
    if(old?.driveFileId||old?.driveThumbId)queueImageJob({kind:'delete',key:`replace:${ticket}:${slot}:${old.updatedAt||0}`,ticket:String(ticket),slot,fileIds:[old.driveFileId,old.driveThumbId].filter(Boolean),notBefore:Date.now(),clearLocal:false,clearRef:false,uid:activeUser?.uid});
    DB.sync.imageQueue=DB.sync.imageQueue.filter(job=>!(String(job.ticket)===String(ticket)&&job.slot===slot&&job.kind==='upload'));
    note.images??={before:null,after:null};note.images[slot]={driveFileId:null,driveThumbId:null,bytes:compressed.fullBlob.size,w:compressed.width,h:compressed.height,updatedAt,pending:true,mime:compressed.mime,...(retained?{annotations:retained}:{})};
    queueImageJob({kind:'upload',key:`upload:${ticket}:${slot}`,ticket:String(ticket),slot,updatedAt,uid:activeUser?.uid});
    await save();drawSheet();toast('Screenshot saved on this device');
  }catch(error){
    console.warn('Could not save screenshot',error);drawSheet();toast(error?.message||'Could not save this screenshot');
  }
}
async function removeScreenshot(ticket,slot){
  const note=DB.notes[ticket],image=note?.images?.[slot];if(!image)return;
  const wasOpen=imageViewer?.ticket===String(ticket)&&imageViewer.slot===slot;
  if(wasOpen)closeImageViewer();
  if(!await ask({title:`Remove ${slot==='before'?'Before':'After'} screenshot?`,msg:'The local copy and its Google Drive copy will be deleted.',ok:'Remove',danger:true})){if(wasOpen)openImageViewer(ticket,slot);return}
  DB.sync.imageQueue=DB.sync.imageQueue.filter(job=>!(String(job.ticket)===String(ticket)&&job.slot===slot&&job.kind!=='delete'));
  if(image.driveFileId||image.driveThumbId)queueImageJob({kind:'delete',key:`remove:${ticket}:${slot}:${image.updatedAt||0}`,ticket:String(ticket),slot,fileIds:[image.driveFileId,image.driveThumbId].filter(Boolean),notBefore:Date.now(),clearLocal:false,clearRef:false,uid:activeUser?.uid});
  await ImageStore.remove(ticket,slot);note.images[slot]=null;
  if(imageViewer?.ticket===ticket&&imageViewer.slot===slot)closeImageViewer();else if(imageViewer?.ticket===ticket)drawImageViewer();
  await save();drawSheet();toast('Screenshot removed');
}
function openImageViewer(ticket,slot){
  closeImageViewer();ticket=String(ticket);
  imageViewer=createAnnotationViewer({
    ticket,slot,
    getImage:s=>DB.notes[ticket]?.images?.[s],
    async getUrl(s){
      const image=DB.notes[ticket]?.images?.[s];
      const url=await ImageStore.getFullUrl(ticket,s,image?.updatedAt);if(url)return url;
      if(image?.driveFileId){
        queueImageJob({kind:'downloadFull',key:'full:'+ticket+':'+s+':'+image.driveFileId,ticket,slot:s,fileId:image.driveFileId,mime:image.mime||'image/webp',uid:activeUser?.uid});
        await Store.save(DB);if(driveAccessToken)void flushImageQueue();
      }
      return null;
    },
    onChange(s,items){
      const image=DB.notes[ticket]?.images?.[s];if(!image)return;
      const updatedAt=Math.max(Date.now(),(Number(image.annotations?.updatedAt)||0)+1);
      image.annotations={v:1,updatedAt,items};const persisted=save();
      void hydrateScreenshotSlots(ticket);
      return persisted;
    },
    onClose(){imageViewer=null;render();if(SH.stack.length)drawSheet()},
    onReplace(s){void chooseScreenshot(ticket,s)},
    onRemove(s){void removeScreenshot(ticket,s)},
    onShare(s,items){void shareScreenshot(ticket,s,items)}
  });
}
function closeImageViewer(){imageViewer?.close()}
function drawImageViewer(){void imageViewer?.refreshImage()}
async function shareScreenshot(ticket,slot,items){
  try{
    const original=await ImageStore.getFullBlob(ticket,slot,DB.notes[ticket]?.images?.[slot]?.updatedAt);if(!original){toast('Open the full screenshot before sharing');return}
    const blob=await flattenImage(original,items),extension=blob.type==='image/png'?'png':'webp';
    const filename='pnl-'+slot+'-'+Date.now()+'.'+extension;
    if(!native){
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
    }
    const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
    for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
    const file=await Filesystem.writeFile({path:filename,data:btoa(binary),directory:Directory.Cache});
    await Share.share({title:'Trade screenshot',url:file.uri,dialogTitle:'Share image'});
  }catch(error){if(error?.message!=='Share canceled'){console.warn('Could not share screenshot',error);toast('Could not share this screenshot')}}
}
function updateImageSettingsView(){
  if(!$('#imageStorage'))return;
  void (async()=>{try{
    const stats=await ImageStore.stats(),mb=bytes=>(Number(bytes||0)/(1024*1024)).toFixed(2);
    if($('#imageStorage'))$('#imageStorage').textContent=`${stats.images} images · ${mb(stats.bytes)} MB locally`;
    if($('#imageCache'))$('#imageCache').textContent=`${mb(stats.cacheBytes)} MB / ${Number(DB.settings.imageCacheLimitMB)||500} MB`;
    const pending=new Set(DB.sync.imageQueue.filter(job=>job.kind==='upload').map(job=>`${job.ticket}:${job.slot}`)).size;
    const state=$('#imageSyncState');
    if(state)state.textContent=!activeUser?'Local-only · sign in to sync screenshots':DB.sync.driveScopeDenied?'Images are not synced':pending?`${pending} image${pending===1?'':'s'} waiting to upload`:!DB.sync.driveScopeGranted?'Connect Google Drive to sync screenshots':driveAccessToken?'Drive image sync ready':'Drive connected · resume sync to upload';
    const button=$('[data-drive-connect]');if(button)button.textContent=DB.sync.driveScopeGranted?'Connect / resume Drive sync':'Enable Google Drive image sync';
  }catch(error){console.warn('Could not read screenshot storage totals',error)}})();
}
function tagsSheet(){return head('Reason tags')+`<div class="card list">${DB.tags.map(g=>`<div class="li"><span>${esc(g)}</span><span class="sp"></span><button class="lnk" data-rn="${esc(g)}">${ic('pen',18)}</button><button class="lnk" style="color:var(--dn);margin-left:14px" data-dt="${esc(g)}">${ic('trash',18)}</button></div>`).join('')}</div>
  <button class="btn" data-addtag>${ic('plus',18)}New tag</button>`}

function reportSheet(){return head('Export HTML report')+`<div class="mut" style="padding:14px 6px;text-align:center">Choose the date range for your self-contained report.</div>
  <button class="btn" data-report-range="month">${MONTHS[VIEW.m]} ${VIEW.y}</button><button class="btn fill" data-report-range="all">All time</button>`}
async function shareFile(filename,content,mime){
  if(!native){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:mime}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);return}
  try{const file=await Filesystem.writeFile({path:filename,data:content,directory:Directory.Cache,encoding:Encoding.UTF8});await Share.share({title:filename,url:file.uri,dialogTitle:'Save or share'});}
  catch(e){if(e?.message==='Share canceled')return;console.error('File sharing failed',e);toast('Could not open the Share sheet')}
}
function makeReport(scope){
  const all=ALL().slice().sort(byClose),title=scope==='all'?'All time':`${MONTHS[VIEW.m]} ${VIEW.y}`;
  const trades=scope==='all'?all:all.filter(t=>{const d=shift(t.close);return d.getUTCFullYear()===VIEW.y&&d.getUTCMonth()===VIEW.m});
  const S=stats(trades),days={};trades.forEach(t=>{const k=dayKey(t);(days[k]??={sum:0,trades:[]}).trades.push(t);days[k].sum+=net(t)});
  const dayKeys=[...new Set([...Object.keys(days),...Object.keys(DB.dayNotes).filter(k=>scope==='all'||k.startsWith(`${VIEW.y}-${String(VIEW.m+1).padStart(2,'0')}-`))])].sort();
  const calendar=scope==='all'?dayKeys.map(k=>`<tr><td>${esc(k)}</td><td>${days[k]?.trades.length||0}</td><td class="${netClass(days[k]?.sum||0)}">${esc(reportMoney(days[k]?.sum||0))}</td><td>${esc(DB.dayNotes[k]||'')}</td></tr>`).join(''):
    (()=>{const first=(new Date(Date.UTC(VIEW.y,VIEW.m,1)).getUTCDay()+6)%7,dim=new Date(Date.UTC(VIEW.y,VIEW.m+1,0)).getUTCDate();let cells=Array(first).fill('<td class="empty"></td>');for(let d=1;d<=dim;d++){const k=`${VIEW.y}-${String(VIEW.m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`,x=days[k],note=DB.dayNotes[k];cells.push(`<td><b>${d}</b>${x?`<div class="${netClass(x.sum)}">${esc(reportMoney(x.sum))}</div><small>${x.trades.length} trade${x.trades.length===1?'':'s'}</small>`:''}${note?`<div class="journal">${esc(note)}</div>`:''}</td>`)}while(cells.length%7)cells.push('<td class="empty"></td>');return Array.from({length:cells.length/7},(_,i)=>`<tr>${cells.slice(i*7,i*7+7).join('')}</tr>`).join('')})();
  const tradeRows=trades.slice().reverse().map(t=>{const n=DB.notes[t.ticket]||{};return`<tr><td>${esc(t.close.replace('T',' '))}</td><td>${esc(t.symbol)} ${esc((t.type||'').toUpperCase())} · ${esc(t.lots)}</td><td class="${netClass(net(t))}">${esc(reportMoney(net(t)))}</td><td>${(n.tags||[]).map(g=>`<span class="tag">${esc(g)}</span>`).join(' ')||'—'}</td><td>${esc(n.text||'—')}</td></tr>`}).join('');
  const css='body{font:14px/1.5 system-ui,sans-serif;max-width:1000px;margin:32px auto;padding:0 18px;color:#17202a}h1,h2{margin:24px 0 10px}header{border-bottom:1px solid #d8dee4;padding-bottom:12px}.kpis{display:flex;gap:14px;flex-wrap:wrap;margin:18px 0}.kpi{padding:12px 16px;border-radius:12px;background:#f2f4f7;min-width:120px}.kpi b{display:block;font-size:20px}table{width:100%;border-collapse:collapse;margin:10px 0 30px}th,td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top}th{background:#f4f6f8}.calendar{table-layout:fixed}.calendar td{height:58px;width:14.28%}.calendar small,.journal{color:#667085}.journal{font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere}.empty{background:#fafafa}.pos{color:#16803b}.neg{color:#c43228}.tag{display:inline-block;border-radius:20px;padding:1px 8px;background:#edf3ff;color:#1769dc;margin:1px}';
  return`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PnL Journal · ${esc(title)}</title><style>${css}</style></head><body><header><h1>PnL Journal</h1><div>${esc(title)} · Generated ${new Date().toLocaleDateString()}</div></header><h2>Summary</h2><div class="kpis"><div class="kpi">Net PnL<b class="${netClass(S.net)}">${esc(reportMoney(S.net))}</b></div><div class="kpi">Trades<b>${S.n}</b></div><div class="kpi">Win rate<b>${S.wr.toFixed(1)}%</b></div><div class="kpi">Wins / losses<b>${S.wins} / ${S.losses}</b></div><div class="kpi">Profit factor<b>${S.pf===Infinity?'∞':S.pf.toFixed(2)}</b></div><div class="kpi">Max drawdown<b>${esc(reportMoney(-S.dd))}</b></div></div><h2>Calendar</h2><table class="calendar"><thead><tr>${DOW.map(d=>`<th>${d}</th>`).join('')}</tr></thead><tbody>${scope==='all'?`<tr><td colspan="7"><table><thead><tr><th>Date</th><th>Trades</th><th>Net PnL</th><th>Day journal</th></tr></thead><tbody>${calendar||'<tr><td colspan="4">No trades</td></tr>'}</tbody></table></td></tr>`:calendar||'<tr><td colspan="7">No trades</td></tr>'}</tbody></table><h2>Trades</h2><table><thead><tr><th>Closed</th><th>Trade</th><th>Net PnL</th><th>Reason tags</th><th>Trade note</th></tr></thead><tbody>${tradeRows||'<tr><td colspan="5">No trades</td></tr>'}</tbody></table></body></html>`;
}
const netClass=n=>n>0?'pos':n<0?'neg':'';
const reportMoney=n=>`${n<0?'-':''}${cur()}${Math.abs(n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;

/* ================= MAIN VIEWS ================= */
function periodBar(withRange){return(VIEW.range==='all'?`<div class="nav"><div style="width:38px"></div><div class="mt">All time</div><div style="width:38px"></div></div>`:
  `<div class="nav"><button class="ib" data-nav="-1">${ic('cl',20)}</button><div class="mt" data-today>${MONTHS[VIEW.m]} ${VIEW.y}</div><button class="ib" data-nav="1">${ic('cr',20)}</button></div>`)+
  (withRange?`<div class="seg"><button data-range="month" class="${VIEW.range==='month'?'on':''}">Month</button><button data-range="all" class="${VIEW.range==='all'?'on':''}">All time</button></div>`:'')}
const reviewCount=ts=>ts.filter(t=>net(t)<0&&!hasNote(t)).length;

function calHTML(){
  const mts=ALL().filter(t=>match(t)&&inMonth(t)),S=stats(mts),byDay={};mts.forEach(t=>(byDay[dayKey(t)]??=[]).push(t));
  const keys=Object.keys(byDay).sort(),dn=keys.map(k=>byDay[k].reduce((s,t)=>s+net(t),0));let c=0;const cum=[0].concat(dn.map(x=>c+=x));
  const first=(new Date(Date.UTC(VIEW.y,VIEW.m,1)).getUTCDay()+6)%7,dim=new Date(Date.UTC(VIEW.y,VIEW.m+1,0)).getUTCDate(),maxA=Math.max(1,...dn.map(Math.abs));
  const today=shift(new Date().toISOString().slice(0,19)).toISOString().slice(0,10),startDate=journeyStartDate();
  let g=DOW.map(d=>`<div class="dow">${d}</div>`).join('')+'<div class="dow">Wk</div>';const weeks=Math.ceil((first+dim)/7);let day=1-first;
  for(let w=0;w<weeks;w++){let wn=0,wc=0;
    for(let k=0;k<7;k++,day++){if(day<1||day>dim){g+='<div class="cell e"></div>';continue}
      const key=`${VIEW.y}-${String(VIEW.m+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`,a=byDay[key];
      if(!a){const cellClasses=['cell',key===today?'tdy':'',key===startDate?'start':''].filter(Boolean).join(' ');g+=`<div class="${cellClasses}" data-day="${key}"><div class="d">${day}</div></div>`;continue}
      const x=a.reduce((s,t)=>s+net(t),0);wn+=x;wc+=a.length;const al=(.14+.5*Math.abs(x)/maxA).toFixed(2);
      const bg=x>0?`rgba(52,199,89,${al})`:x<0?`rgba(255,59,48,${al})`:'var(--grp2)';const unrev=reviewCount(a)>0,noted=a.some(hasNote)||DB.dayNotes[key];
      const cellClasses=['cell',key===today?'tdy':'',key===startDate?'start':''].filter(Boolean).join(' ');
      g+=`<div class="${cellClasses}" data-day="${key}" style="background:${bg}">${unrev?'<i class="w"></i>':noted?'<i class="k"></i>':''}<div class="d">${day}</div><div class="p ${cls(x)}">${compact(x)}</div><div class="n">${a.length}t</div></div>`}
    g+=`<div class="cell wk"><div class="d">W${w+1}</div><div class="p ${cls(wn)}">${wc?compact(wn):'–'}</div><div class="n">${wc?wc+'t':''}</div></div>`}
  const rc=reviewCount(mts),bi=dn.indexOf(Math.max(...dn)),wi=dn.indexOf(Math.min(...dn));
  return periodBar(false)+(startDate?`<button class="journey-chip" data-journey-start><span class="journey-flag" aria-hidden="true">⚑</span><span>Journey start · Day ${journeyDayCount(startDate)}</span></button>`:'')+`<div class="card hero"><div class="lab">Net PnL · ${MONTHS[VIEW.m]}</div><div class="big ${cls(S.net)}">${money(S.net)}</div>
    <div class="sub">${S.n} trades · ${S.wins} won · ${S.losses} lost</div><div class="spark">${lineSVG(cum,70)}</div>
    <div class="kpis k4"><div class="tile"><span>Win rate</span><b>${S.wr.toFixed(0)}%</b></div><div class="tile"><span>Profit factor</span><b>${S.pf===Infinity?'∞':S.pf.toFixed(2)}</b></div>
    <div class="tile"><span>Green days</span><b class="pos">${dn.filter(x=>x>0).length}</b></div><div class="tile"><span>Red days</span><b class="neg">${dn.filter(x=>x<0).length}</b></div></div></div>
  <div class="card"><div class="calg">${g}</div></div>
  ${keys.length?`<div class="kpis" style="grid-template-columns:1fr 1fr;margin:0 0 12px"><button class="tile" data-day="${keys[bi]}"><span>Best day · ${keys[bi].slice(8)}</span><b class="pos">${money(dn[bi])}</b></button><button class="tile" data-day="${keys[wi]}"><span>Worst day · ${keys[wi].slice(8)}</span><b class="neg">${money(dn[wi])}</b></button></div>`:''}
  ${rc?`<button class="banner" data-act="review">${ic('warn',22)}<div class="sp">${rc} losing trade${rc>1?'s':''} without a reason<small>Tap to review them one by one</small></div>${ic('cr',18)}</button>`:''}
  <div class="mut tiny" style="text-align:center;margin-top:6px"><span style="color:var(--warn)">●</span> loss needs a reason &nbsp; <span style="color:var(--tint)">●</span> has notes &nbsp; · swipe to change month</div>`}

function tradesHTML(){return periodBar(true)+`<div class="row" style="display:flex;gap:8px;margin-bottom:6px"><input class="inp" id="q" type="search" placeholder="Search symbol, ticket, note, tag" value="${esc(F.q)}" style="flex:1"><button class="ib" data-add="">${ic('plus',20)}</button><button class="ib" data-selmode style="${VIEW.selMode?'background:var(--tint);color:#fff':''}">${ic('check',20)}</button></div>
  <div class="seg">${[['new','Newest'],['old','Oldest'],['best','Best'],['worst','Worst']].map(([k,l])=>`<button data-sort="${k}" class="${VIEW.sort===k?'on':''}">${l}</button>`).join('')}</div><div id="tlist">${tradeListHTML()}</div>`}
function tradeListHTML(){let ts=facet(null);const q=F.q.trim().toLowerCase();
  if(q)ts=ts.filter(t=>(t.symbol+' '+t.ticket+' '+t.type+' '+(DB.notes[t.ticket]?.text||'')+' '+tagsOf(t).join(' ')).toLowerCase().includes(q));
  const S=stats(ts);let out=`<div class="mut tiny" style="margin:2px 6px 0">${S.n} trades · <span class="${cls(S.net)}">${money(S.net)}</span></div>`;
  if(!ts.length)return out+'<div class="empty">No trades match.<br><span class="fclr" data-clear="all">Clear filters</span></div>';
  if(VIEW.sort==='new'||VIEW.sort==='old'){ts.sort(byClose);if(VIEW.sort==='new')ts.reverse();const days=[];const m={};ts.forEach(t=>{const k=dayKey(t);if(!m[k]){m[k]=[];days.push(k)}m[k].push(t)});
    out+=days.map(k=>{const dn=m[k].reduce((s,t)=>s+net(t),0);return`<div class="dayh"><span>${new Date(k+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'})}</span><span class="${cls(dn)}">${money(dn)}</span></div><div class="card list">${m[k].map(t=>tradeRow(t,VIEW.selMode)).join('')}</div>`}).join('')}
  else{ts.sort((a,b)=>VIEW.sort==='best'?net(b)-net(a):net(a)-net(b));out+=`<div class="card list" style="margin-top:10px">${ts.slice(0,200).map(t=>tradeRow(t,VIEW.selMode)).join('')}</div>`}
  if(VIEW.selMode)out+=`<div class="selbar"><div><span>${VIEW.sel.size} selected</span><button class="btn sm dn" data-delsel ${VIEW.sel.size?'':'disabled style="opacity:.4"'}>Delete</button><button class="btn sm" data-selmode>Done</button></div></div>`;
  return out}

function insHTML(){const base=facet(null),S=stats(base),act=activeFilters().length;
  if(!base.length)return periodBar(true)+fbar()+'<div class="empty">No trades match these filters.<br><span class="fclr" data-clear="all">Clear filters</span></div>';
  const sorted=[...base].sort(byClose);let c=0;const cum=[0].concat(sorted.map(t=>c+=net(t)));
  const hrs=groupBy(facet('hour'),hourOf),hSlots=Array.from({length:24},(_,i)=>({v:i,sum:hrs[i]?.sum||0,n:hrs[i]?.n||0}));
  const dws=groupBy(facet('dow'),dowOf),dSlots=Array.from({length:7},(_,i)=>({v:i,sum:dws[i]?.sum||0,n:dws[i]?.n||0}));
  const tg={};let none={n:0,sum:0};facet('tag').filter(t=>net(t)<0).forEach(t=>{const g=tagsOf(t);if(!g.length){none.n++;none.sum+=net(t)}g.forEach(k=>{(tg[k]??={n:0,sum:0}).n++;tg[k].sum+=net(t)})});
  const tagE=Object.entries(tg).sort((a,b)=>a[1].sum-b[1].sum).map(([k,o])=>[k,k,o]);if(none.n)tagE.push(['__none','No reason yet',none]);
  const symE=Object.entries(groupBy(facet('sym'),t=>t.symbol)).sort((a,b)=>b[1].sum-a[1].sum).map(([k,o])=>[k,k,o]);
  const sideE=Object.entries(groupBy(facet('side'),t=>t.type)).sort((a,b)=>b[1].sum-a[1].sum).map(([k,o])=>[k,k==='buy'?'Buys':'Sells',o]);
  const crE=Object.entries(groupBy(facet('reason'),t=>t.reason||'—')).sort((a,b)=>b[1].sum-a[1].sum).map(([k,o])=>[k,crl(k),o]);
  const losses=base.filter(t=>net(t)<0),rev=losses.length-reviewCount(base),pct=losses.length?rev/losses.length*100:100;
  /* smart tips */
  const tips=[];const hv=hSlots.filter(s=>s.n>=2);if(hv.length){const w=hv.reduce((a,b)=>b.sum<a.sum?b:a),b=hv.reduce((a,b)=>b.sum>a.sum?b:a);
    if(w.sum<0)tips.push(['hour',w.v,'dn','clock',`Costliest hour: ${String(w.v).padStart(2,'0')}:00`,`${money(w.sum)} over ${w.n} trades`]);if(b.sum>0)tips.push(['hour',b.v,'up','clock',`Best hour: ${String(b.v).padStart(2,'0')}:00`,`${money(b.sum)} over ${b.n} trades`])}
  const dv=dSlots.filter(s=>s.n>=2);if(dv.length){const w=dv.reduce((a,b)=>b.sum<a.sum?b:a);if(w.sum<0)tips.push(['dow',w.v,'dn','cal',`Weakest day: ${DOW[w.v]}`,`${money(w.sum)} over ${w.n} trades`])}
  if(tagE.length&&tagE[0][0]!=='__none')tips.push(['tag',tagE[0][0],'dn','bolt',`Most expensive mistake: ${tagE[0][1]}`,`${money(tagE[0][2].sum)} over ${tagE[0][2].n} losses`]);
  const tipH=tips.slice(0,4).map(([k,v,col,i,a,b])=>`<button class="tip" data-f="${k}" data-v="${esc(v)}"><div class="dot" style="background:${col==='up'?'rgba(48,209,88,.16)':'rgba(255,69,58,.16)'};color:var(--${col})">${ic(i,17)}</div><div class="sp"><b>${esc(a)}</b><div class="mut tiny">${esc(b)}</div></div>${ic('cr',16)}</button>`).join('');
  return periodBar(true)+fbar()+`<div class="card hero"><div class="lab">${act?'Filtered net PnL':'Net PnL'}</div><div class="big ${cls(S.net)}">${money(S.net)}</div><div class="sub">${S.n} trades · max drawdown ${cur()}${S.dd.toLocaleString(undefined,{maximumFractionDigits:0})}</div><div class="spark">${lineSVG(cum,96)}</div></div>
  ${act?`<button class="btn" data-go="trades">View ${S.n} trade${S.n===1?'':'s'}${ic('cr',16)}</button>`:''}
  <div class="kpis"><div class="tile"><span>Win rate</span><b>${S.wr.toFixed(0)}%</b></div><div class="tile"><span>Profit factor</span><b>${S.pf===Infinity?'∞':S.pf.toFixed(2)}</b></div><div class="tile"><span>Expectancy</span><b class="${cls(S.exp)}">${compact(S.exp)}</b></div>
  <div class="tile"><span>Avg win</span><b class="pos">${compact(S.avgW)}</b></div><div class="tile"><span>Avg loss</span><b class="neg">${compact(S.avgL)}</b></div><div class="tile"><span>Best / worst</span><b><span class="pos">${compact(S.best)}</span> <span class="neg">${compact(S.worst)}</span></b></div></div>
  ${losses.length?`<div class="gh">Loss review</div><button class="card" style="width:100%;text-align:left" data-f="unrev" data-v="1"><div style="display:flex;justify-content:space-between"><b>${rev} of ${losses.length} losses explained</b><span class="mut">${pct.toFixed(0)}%</span></div><div class="prog"><i style="width:${pct}%"></i></div><div class="mut tiny">${losses.length-rev?'Tap to see the '+(losses.length-rev)+' that still need a reason':'All explained. Nice discipline.'}</div></button>`:''}
  ${tipH?`<div class="gh">Highlights</div><div class="card list">${tipH}</div>`:''}
  <div class="gh">Entry hour</div><div class="card">${barChart('hour',hSlots,F.hour,i=>i,3)}<div class="mut tiny" style="text-align:center;margin-top:6px">Tap a bar to filter everything by that hour</div></div>
  <div class="gh">Weekday</div><div class="card">${barChart('dow',dSlots,F.dow,i=>DOW[i],1)}</div>
  <div class="gh">Why I lose</div><div class="card">${tagE.length?rowList('tag',tagE,F.tag):'<div class="mut">Tag your losing trades to see which mistakes cost you most.</div>'}</div>
  <div class="gh">Symbol</div><div class="card">${rowList('sym',symE,F.sym)}</div>
  <div class="gh">Side</div><div class="card">${rowList('side',sideE,F.side)}</div>
  <div class="gh">Closed by</div><div class="card">${rowList('reason',crE,F.reason)}</div>`}

function emptyHTML(){return`<div class="card empty" style="margin-top:30px"><div style="font-size:46px">📂</div><h2 style="color:var(--tx);margin:8px 0 4px">Import your trades</h2>
  <p>Export history as CSV from Exness, then pick it here. Upload it again any day: only new trades are added, your notes stay.</p>
  <label class="btn fill" for="csvIn">${ic('imp',18)}Choose CSV file</label></div>`}

function render(){
  applyTheme();const T={cal:'Journal',trades:'Trades',ins:'Insights'};$('#title').textContent=T[VIEW.tab];
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on',b.dataset.tab===VIEW.tab));
  const n=activeFilters().length,fb=$('#fb');fb.style.display=n?'grid':'none';fb.textContent=n;
  const v=$('#view');if(!ALL().length&&!Object.keys(DB.deleted).length){v.innerHTML=emptyHTML();return}
  v.innerHTML=(VIEW.tab==='ins'?'':fbar())+(VIEW.tab==='cal'?calHTML():VIEW.tab==='trades'?tradesHTML():insHTML());void hydrateScreenshotSlots()}
let sentTheme=null;
function syncSystemBars(){if(!native)return;const th=DB.settings.theme||'auto',dark=th==='dark'||(th==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches),color=dark?'#000000':'#f2f2f7';
  document.documentElement.style.setProperty('--bg',color);SystemBars.setStyle({style:dark?SystemBarsStyle.Dark:SystemBarsStyle.Light}).catch(()=>{});sentTheme=th}
function applyTheme(){const th=DB.settings.theme||'auto';document.documentElement.dataset.th=th;if(native&&sentTheme!==th)syncSystemBars()}

/* ================= EVENTS ================= */
function navMonth(d){if(VIEW.range==='all')return;VIEW.m+=d;if(VIEW.m<0){VIEW.m=11;VIEW.y--}if(VIEW.m>11){VIEW.m=0;VIEW.y++}render()}
document.addEventListener('click',async e=>{const t=e.target,C=s=>t.closest(s);let x;
  if(C('#tAct'))return;
  if(C('[data-welcome-local]')){DB.sync.mode='local';await save();showMain();return}
  if(C('[data-welcome-google]')||C('[data-signin]'))return startGoogleSignIn();
  if(C('#btnSync')){if(activeUser)return syncNow();return pushSheet(settingsSheet,'settings')}
  if(C('[data-syncnow]'))return syncNow();
  if(C('[data-signout]'))return signOutAccount();
  if(C('[data-deletecloud]'))return deleteCloudData();
  if(C('[data-viewer-close]')){closeImageViewer();return}
  if(C('[data-viewer-switch]')){switchViewerSlot(1);return}
  if(C('[data-viewer-replace]')){const {ticket,slot}=imageViewer||{};closeImageViewer();if(ticket)void chooseScreenshot(ticket,slot);return}
  if(C('[data-viewer-remove]')){const {ticket,slot}=imageViewer||{};if(ticket)void removeScreenshot(ticket,slot);return}
  if((x=C('[data-image-retry]'))){const job=imageJobsFor(x.dataset.imageRetry).find(item=>item.slot===x.dataset.slot&&item.kind==='upload');if(job){job.attempts=0;job.nextAt=0;job.state='queued';delete job.error;await Store.save(DB);void flushImageQueue();drawSheet()}return}
  if((x=C('[data-image-add]'))){void chooseScreenshot(x.dataset.imageAdd,x.dataset.slot);return}
  if((x=C('[data-image-open]'))){openImageViewer(x.dataset.imageOpen,x.dataset.slot);return}
  if(C('[data-drive-connect]'))return authorizeImageDrive();
  if(C('[data-image-clear-cache]')){const count=await ImageStore.evictCache(0);await updateImageSettingsView();toast(count?`${count} cached full image${count===1?'':'s'} cleared`:'No downloaded full images to clear');return}
  if(C('[data-close]')||t===$('#ov'))return closeAll();
  if(C('[data-back]'))return popSheet();
  if((x=C('#tabs button'))){tap();VIEW.tab=x.dataset.tab;if(VIEW.tab==='cal')VIEW.range='month';VIEW.selMode=false;VIEW.sel.clear();$('#view').classList.remove('view-in');render();void $('#view').offsetWidth;$('#view').classList.add('view-in');return scrollTo(0,0)}
  if((x=C('[data-clear]')))return clearFilter(x.dataset.clear);
  if((x=C('[data-fs]'))){const k=x.dataset.fs;return setFilter(k,(k==='hour'||k==='dow')?+x.dataset.v:x.dataset.v)}
  if((x=C('[data-f]'))){const k=x.dataset.f;return setFilter(k,(k==='hour'||k==='dow')?+x.dataset.v:x.dataset.v)}
  if((x=C('[data-nav]')))return navMonth(+x.dataset.nav);
  if(C('[data-today]')){VIEW.y=nd.getFullYear();VIEW.m=nd.getMonth();return render()}
  if(C('[data-journey-start]')){const start=journeyStartDate();if(!start)return;VIEW.tab='cal';VIEW.range='month';VIEW.y=Number(start.slice(0,4));VIEW.m=Number(start.slice(5,7))-1;render();const cell=document.querySelector(`.calg [data-day="${start}"]`);if(cell){cell.scrollIntoView({behavior:'smooth',block:'center'});cell.classList.add('start-pulse');setTimeout(()=>cell.classList.remove('start-pulse'),1200)}pushSheet(()=>daySheet(start),'day');return}
  if((x=C('[data-range]'))){VIEW.range=x.dataset.range;return render()}
  if((x=C('[data-sort]'))){VIEW.sort=x.dataset.sort;return render()}
  if(C('[data-selmode]')){VIEW.selMode=!VIEW.selMode;VIEW.sel.clear();return render()}
  if(C('[data-delsel]')){if(VIEW.sel.size)delTrades([...VIEW.sel]);return}
  if((x=C('[data-go]'))){VIEW.tab=x.dataset.go;render();return scrollTo(0,0)}
  if(C('[data-act="review"]')){F.unrev=true;VIEW.tab='trades';render();return scrollTo(0,0)}
  if((x=C('[data-open]'))){const id=x.dataset.open;if(VIEW.selMode&&!SH.stack.length){VIEW.sel.has(id)?VIEW.sel.delete(id):VIEW.sel.add(id);$('#tlist').innerHTML=tradeListHTML();return}return pushSheet(()=>tradeSheet(id),id)}
  if((x=C('[data-day]'))&&!x.classList.contains('e')){const k=x.dataset.day;return pushSheet(()=>daySheet(k),'day')}
  if((x=C('[data-add]'))){const k=x.dataset.add||null;return pushSheet(()=>editSheet(null,k),'new')}
  if((x=C('[data-edit]'))){const id=x.dataset.edit;return pushSheet(()=>editSheet(id),id)}
  if((x=C('[data-del]')))return delTrades([x.dataset.del]);
  if((x=C('[data-save]')))return saveEdit(x.dataset.save||null);
  if((x=C('[data-eside]'))){document.querySelectorAll('[data-eside]').forEach(b=>b.classList.toggle('on',b===x));return}
  if((x=C('[data-tag]'))){const id=x.closest('[data-tags]').dataset.tags,nt=(DB.notes[id]??={tags:[],text:''});nt.tags??=[];const g=x.dataset.tag,i=nt.tags.indexOf(g);i>=0?nt.tags.splice(i,1):nt.tags.push(g);x.classList.toggle('on');save();return tap()}
  if((x=C('[data-newtag]'))){const id=x.dataset.newtag,n=await ask({title:'New reason tag',input:true,ph:'e.g. Chased price',ok:'Add'});if(n){if(!DB.tags.includes(n))DB.tags.push(n);const nt=(DB.notes[id]??={tags:[],text:''});nt.tags??=[];if(!nt.tags.includes(n))nt.tags.push(n);save();drawSheet()}return}
  if(C('#btnFilter'))return pushSheet(filterSheet,'filters');
  if(C('#btnSet'))return pushSheet(settingsSheet,'settings');
  if((x=C('[data-theme]'))){DB.settings.theme=x.dataset.theme;save();applyTheme();return drawSheet()}
  if(C('[data-opentags]'))return pushSheet(tagsSheet,'tags');
  if(C('[data-report]'))return pushSheet(reportSheet,'report');
  if((x=C('[data-report-range]'))){const scope=x.dataset.reportRange,month=String(VIEW.m+1).padStart(2,'0'),filename=scope==='all'?'pnl-journal-report-all-time.html':`pnl-journal-report-${VIEW.y}-${month}.html`;const report=makeReport(scope);await shareFile(filename,report,'text/html');return}
  if(C('[data-addtag]')){const n=await ask({title:'New reason tag',input:true,ok:'Add'});if(n&&!DB.tags.includes(n)){DB.tags.push(n);save();drawSheet()}return}
  if((x=C('[data-rn]'))){const o=x.dataset.rn,n=await ask({title:'Rename tag',input:true,value:o,ok:'Rename'});if(n&&n!==o&&!DB.tags.includes(n)){DB.tags[DB.tags.indexOf(o)]=n;Object.values(DB.notes).forEach(z=>{if(z.tags){const i=z.tags.indexOf(o);if(i>=0)z.tags[i]=n}});if(F.tag===o)F.tag=n;save();drawSheet()}return}
  if((x=C('[data-dt]'))){const o=x.dataset.dt;if(await ask({title:`Delete “${o}”?`,msg:'It will be removed from all trades that use it.',ok:'Delete',danger:true})){DB.tags=DB.tags.filter(g=>g!==o);Object.values(DB.notes).forEach(z=>{if(z.tags)z.tags=z.tags.filter(g=>g!==o)});if(F.tag===o)F.tag=null;save();drawSheet()}return}
  if(C('[data-bk="exp"]')){await shareFile('pnl-journal-backup.json',JSON.stringify(dataSnapshot(DB),null,2),'application/json');return}
  if(C('[data-restore]'))return restoreDeletedTrades(Object.keys(DB.deleted));
  if(C('[data-purge-before]')){const cutoff=$('#purgeBefore')?.value||'',c=purgeCountsBefore(cutoff),total=c.activeTrades+c.deletedTrades+c.notes+c.dayNotes;if(!total){toast('No entries found before that date');return}const label=new Date(`${cutoff}T00:00:00Z`).toLocaleDateString(undefined,{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'});if(await ask({title:'Permanently delete older entries?',msg:`${purgePreviewText(c)} This removes them from this phone and your Google cloud journal. Other signed-in devices remove them when they sync. Entries dated ${label} and later stay. This cannot be undone; export a backup first if needed.`,ok:'Delete permanently',danger:true}))await purgeJournalBefore(cutoff);return}
  if(C('[data-wipe]')){if(await ask({title:'Delete everything?',msg:'This clears the local journal and syncs the deletion to this Google account. Screenshots will be queued for deletion from Google Drive too.',ok:'Erase',danger:true})){for(const ticket of new Set([...Object.keys(DB.trades),...Object.keys(DB.deleted)]))scheduleTradeImageDeletes(ticket,Date.now()+600000);DB.trades={};DB.notes={};DB.dayNotes={};DB.deleted={};save();closeAll()}return}
});
document.addEventListener('input',e=>{const a=e.target;
  if(a.matches('[data-note]')){(DB.notes[a.dataset.note]??={tags:[],text:''}).text=a.value;save()}
  else if(a.matches('[data-daynote]')){DB.dayNotes[a.dataset.daynote]=a.value;save()}
  else if(a.id==='purgeBefore'){const preview=$('#purgePreview');if(preview)preview.textContent=purgePreviewText(purgeCountsBefore(a.value))}
  else if(a.matches('[data-set="off"]')){DB.settings.offsetMin=Math.round((parseFloat(a.value)||0)*60);save()}
  else if(a.matches('[data-set="cur"]')){DB.settings.currency=a.value||'$';save()}
  else if(a.id==='q'){F.q=a.value;$('#tlist').innerHTML=tradeListHTML()}});
document.addEventListener('change',async e=>{if(e.target.id==='purgeBefore'){const preview=$('#purgePreview');if(preview)preview.textContent=purgePreviewText(purgeCountsBefore(e.target.value))}else if(e.target.id==='journeyStartDate'){const start=validDateKey(e.target.value)?e.target.value:'';if(DB.settings.startDate!==start){DB.settings.startDate=start;const effective=journeyStartDate();if(effective){VIEW.tab='cal';VIEW.range='month';VIEW.y=Number(effective.slice(0,4));VIEW.m=Number(effective.slice(5,7))-1}save();render();if(SH.stack.length)drawSheet()}}else if(e.target.matches('[data-image-wifi]')){DB.settings.imageSyncWifiOnly=e.target.checked;save();void flushImageQueue()}else if(e.target.id==='bkIn'){const f=e.target.files[0];if(!f)return;try{const d=JSON.parse(await f.text());if(!d.trades||typeof d.trades!=='object')throw 0;const keepSync=DB.sync,incoming=Store.normalize(d);DB={...incoming,sync:keepSync};save();closeAll();toast('Backup restored');void queueAllRemoteImageThumbs()}catch(x){toast('Invalid backup file')}e.target.value=''}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&imageViewer){closeImageViewer();return}if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-image-add],[data-image-open]')){e.preventDefault();e.target.click()}});
let sx=0,sy=0;const V=$('#view');V.addEventListener('touchstart',e=>{sx=e.touches[0].clientX;sy=e.touches[0].clientY},{passive:true});
V.addEventListener('touchend',e=>{const dx=e.changedTouches[0].clientX-sx,dy=e.changedTouches[0].clientY-sy;if(Math.abs(dx)>70&&Math.abs(dy)<45)navMonth(dx<0?1:-1)},{passive:true});

/* ================= BOOT ================= */
$('#icF').innerHTML=ic('filter',20);$('#icI').innerHTML=ic('imp',20);$('#icS').innerHTML=ic('sliders',20);
$('#tabs').innerHTML=[['cal','Calendar','cal'],['trades','Trades','list'],['ins','Insights','chart']].map(([k,l,i])=>`<button data-tab="${k}">${ic(i,26)}${l}</button>`).join('');
async function boot(){
  DB=await Store.load();lastDataSnapshot=dataSnapshot(DB);applyTheme();render();updateSyncStatus();void startImageNetworkMonitor();void queueAllRemoteImageThumbs();
  if(DB.sync.mode==='welcome')showWelcome();else showMain();
  void initializeCloud();
  if(native){App.addListener('backButton',()=>{if(imageViewer){closeImageViewer();return}if($('#al').classList.contains('show')){$('#al').querySelector('[data-a="0"]')?.click();return}if(SH.stack.length){popSheet();return}App.exitApp()});
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(DB.settings.theme==='auto'){sentTheme=null;syncSystemBars()}})}
}
boot();
