"use strict";
/* Good won — module Admin, chargé à la demande (Phase 2).
   index.html ne télécharge ce fichier que lorsque l'onglet
   Admin / « Plus » s'ouvre pour la première fois (stub
   ensureAdmin du script principal) : avant ça, zéro octet
   d'admin téléchargé. Ce code utilise les globaux du script
   principal (state, esc, render, helpers…), toujours chargés
   avant lui. Aucun secret ici : l'authentification reste
   entièrement côté serveur (api/admin.py). */
/* Destinataire SMS pré-rempli (boutons « Texter » des listes
   d'appels du cœur) : gardé en mémoire du module, appliqué au
   champ « À » du composeur quand la section VoIP.ms se rend, ou
   tout de suite si le champ est déjà à l'écran. Aucun envoi
   n'est déclenché : écrire et envoyer restent les gestes de
   Jean-Martin, dans la session admin. */
let smsPrefillDst="";
function prefillSmsDst(num){smsPrefillDst=String(num==null?"":num).replace(/\D/g,"");try{const el=typeof document!=="undefined"?document.getElementById("voipms-sms-dst"):null;if(el)el.value=smsPrefillDst}catch(e){}return smsPrefillDst}
let smsPrefillMsg="";
function prefillSmsMsg(text){smsPrefillMsg=String(text==null?"":text).slice(0,320);try{const el=typeof document!=="undefined"?document.getElementById("voipms-sms-msg"):null;if(el)el.value=smsPrefillMsg}catch(e){}return smsPrefillMsg}

function adminSubnav(){
  const chip=([id,label])=>'<a class="adminchip'+(state.adminSection===id?" active":"")+'" href="#/admin/'+id+'"'+(state.adminSection===id?' aria-current="page"':"")+">"+label+"</a>";
  return '<div class="adminnav" role="navigation" aria-label="Sections admin">'+ADMIN_SECTIONS.map(chip).join("")+"</div>";
}

function exportData(kind){const d=state.data;if(!d){state.adminMsg="Aucune donnée à exporter pour l\'instant.";render();return}
if(kind==="calls"){const rows=[["date","callerid","destination","description","disposition","durationSeconds","total","direction"]].concat((d.recentCalls||[]).map(c=>[c.date,c.callerid,c.destination,c.description,c.disposition,c.durationSeconds,c.total,c.direction]));downloadFile("appels-recents.csv",rows.map(r=>r.map(csvCell).join(",")).join("\n"),"text/csv;charset=utf-8");state.adminMsg="CSV des appels téléchargé ("+(d.recentCalls||[]).length+" appels)."}
else if(kind==="history"){const ps=photos();const rows=[["measuredAt","archive","balance","calls","answered","registered","minutes","cost"]].concat(ps.map(p=>[p.measuredAt,p.archive?"true":"false",p.archive?"":p.balance,p.archive?"":p.calls,p.archive?"":p.answered,p.archive?"":p.registered,p.minutes==null?"":p.minutes,p.cost==null?"":p.cost]));downloadFile("historique-photos.csv",rows.map(r=>r.map(csvCell).join(",")).join("\n"),"text/csv;charset=utf-8");state.adminMsg="CSV de l'historique téléchargé ("+ps.length+" horodatages, valeurs d'archive non conservées)."}
else{downloadFile("donnees-voipms.json",JSON.stringify(d,null,2),"application/json");state.adminMsg="JSON complet téléchargé."}
audit("Export",kind==="calls"?"appels récents CSV":kind==="history"?"historique CSV":"données JSON");render()}
async function testData(){const t0=Date.now();state.testResult="Test en cours…";render();try{const r=await fetch("./data.json",{cache:"no-store"});const ms=Date.now()-t0;state.lastFetch=new Date();state.lastFetchMs=ms;state.lastStatus=r.status;if(r.ok){const fresh=normalizeData(await r.json());if(!state.imported)state.data=fresh;recordPhoto(fresh);state.error=false;state.lastError=""}else{state.lastError="HTTP "+r.status}state.testResult="HTTP "+r.status+" · "+ms+" ms · "+hms(state.lastFetch)}catch(e){const ms=Date.now()-t0;state.lastFetch=new Date();state.lastFetchMs=ms;state.lastStatus=null;state.lastError=String(e&&e.message||e);state.testResult="Échec · "+ms+" ms · "+state.lastError}audit("Test data.json",state.testResult);render()}
async function copyLink(){const url=typeof location!=="undefined"?location.href.split("#")[0]:"";let ok=false;try{if(typeof navigator!=="undefined"&&navigator.clipboard&&navigator.clipboard.writeText){await navigator.clipboard.writeText(url);ok=true}}catch(e){}
if(!ok){try{const ta=document.createElement("textarea");ta.value=url;ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();ok=document.execCommand("copy");ta.remove()}catch(e){}}
state.adminMsg=ok?"Lien public copié.":"Copie impossible ici — copie l'adresse depuis la barre du navigateur.";render()}

/* 7b. Real VoIP.ms administration (serve */
function voipmsIsIpNotEnabled(payload){
  if(!payload||typeof payload!=="object")return false;
  if(payload.error==="ip_not_enabled")return true;
  const r=payload.result;
  if(!r||typeof r!=="object")return false;
  if(r.status==="ip_not_enabled"||r.error==="ip_not_enabled")return true;
  return Object.values(r).some(x=>x&&typeof x==="object"&&(x.error==="ip_not_enabled"||(x.result&&x.result.status==="ip_not_enabled")));
}
async function voipmsFetchEgressIp(pwd){
  /* Read-only action "ip" (getIP): reports */
  try{
    const r=await fetch("./api/admin",{method:"POST",headers:{"Content-Type":"application/json","X-Admin-Password":pwd},body:JSON.stringify({action:"ip",params:{}})});
    let payload=null;try{payload=await r.json()}catch(e){}
    const ip=payload&&payload.result?String(payload.result.ip||""):"";
    if(r.ok&&payload&&payload.ok&&/^[0-9a-fA-F:.]{3,45}$/.test(ip))state.voipms.egressIp=ip;
  }catch(e){}
}
/* Historique SMS filtré (Lot B) : action serveur « sms » (recherche,
   période bornée, pagination) quand la session admin est active;
   repli local honnête sur les messages déjà chargés sinon. */
let smsF=Object.assign({did:"",q:"",days:90,page:1,size:20},lsJSON(LS_SMSF,{}));
function loadSms(){const v=state.voipms;const sz=smsF.size||20;
if(!(ssGet(SS_PWD)||fieldVal("voipms-password"))){const src=v.smsLocalAll||(v.smsHist&&v.smsHist.sms)||[];if(!src.length){v.msg="Session admin inactive : connecte-toi pour charger les SMS.";render();return}
v.smsLocalAll=src;const q=smsF.q.trim().toLowerCase(),cut=Date.now()-smsF.days*864e5,f=src.filter(s=>(!smsF.did||String(s.did||"")===smsF.did)&&(!q||(String(s.message||"")+" "+String(s.contact||"")).toLowerCase().includes(q))&&(!parseDate(s.date)||parseDate(s.date)>=cut)),pages=Math.max(1,Math.ceil(f.length/sz));smsF.page=Math.min(Math.max(1,smsF.page),pages);v.smsHist={sms:f.slice((smsF.page-1)*sz,smsF.page*sz),total:f.length,page:smsF.page,pages:pages,local:true,from:v.smsHist?v.smsHist.from:"",to:v.smsHist?v.smsHist.to:""};render();return}
voipmsCall("sms",Object.assign({days:smsF.days,query:smsF.q,page:smsF.page,pageSize:sz},smsF.did?{did:smsF.did}:{})).then(r=>{if(r){v.smsHist=r;v.smsLocalAll=null;v.msg="Historique SMS chargé."}render()})}
/* Vues sauvegardées SMS (Phase 2) : même mécanisme que les vues
   Appels (savedViewsHTML, puces, persistance goodone.views) —
   le module expose la lecture/application des filtres parce que
   smsF vit ici; la délégation de clics de la page appelle ces
   deux fonctions via GWAdmin. */
function smsViewFilters(){return Object.assign({},smsF)}
function applySmsView(vw){smsF=Object.assign({did:"",q:"",days:90,page:1,size:20},(vw&&vw.f)||{});smsF.page=1;lsSet(LS_SMSF,JSON.stringify(smsF));loadSms()}
function vLoad(action,params,key,msg){voipmsCall(action,params).then(r=>{if(r){state.voipms[key]=r;state.voipms.msg=msg}render()})}
async function voipmsCall(action,params){
  const pwd=fieldVal("voipms-password")||ssGet(SS_PWD)||"";
  if(pwd)ssSet(SS_PWD,pwd);
  state.voipms.busy=true;state.voipms.msg="";state.voipms.error="";render();
  try{
    const r=await fetch("./api/admin",{method:"POST",headers:{"Content-Type":"application/json","X-Admin-Password":pwd},body:JSON.stringify({action:action,params:params||{}})});
    let payload=null;try{payload=await r.json()}catch(e){}
    if(r.status===503&&payload&&payload.error==="not_configured"){state.voipms.busy=false;state.voipms.missing=payload.missing||[];state.voipms.error="not_configured";audit("VoIP.ms admin","non configuré");render();return null}
    if(r.status===401){state.voipms.busy=false;state.voipms.error="Mot de passe admin incorrect.";audit("VoIP.ms admin","401");render();return null}
    if(voipmsIsIpNotEnabled(payload)){
      state.voipms.error="ip_not_enabled";audit("VoIP.ms "+action,"ip_not_enabled");
      if(action!=="ip")await voipmsFetchEgressIp(pwd);
      state.voipms.busy=false;render();return null;
    }
    state.voipms.busy=false;
    if(!r.ok||!payload||!payload.ok){state.voipms.error="Erreur "+r.status+" : "+esc((payload&&(payload.message||payload.error))||"réponse illisible");audit("VoIP.ms "+action,"échec HTTP "+r.status);render();return null}
    state.voipms.missing=[];
    audit("VoIP.ms "+action,"ok");
    tableauPull();
    return payload.result;
  }catch(e){state.voipms.busy=false;state.voipms.error="Réseau : "+String(e&&e.message||e);render();return null}
}
/* Auto-vérification de la liste blanche : quand la section s'ouvre et qu'un
   mot de passe admin est déjà en session, on lance ip_status sans attendre
   le clic. Une seule tentative automatique par session de page; le bouton
   reste là pour revérifier. */
let ipAutoTried=false;
function maybeAutoIpStatus(){
  if(state.view!=="admin"||state.adminSection!=="whitelist")return;
  if(ipAutoTried||state.voipms.busy||state.voipms.ipStatus)return;
  let pwd="";try{pwd=ssGet(SS_PWD)||""}catch(e){}
  if(!pwd)return;
  ipAutoTried=true;
  voipmsCall("ip_status",{}).then(r=>{if(r){state.voipms.ipStatus=r;state.voipms.ipCheckedAt=Date.now();state.voipms.msg="État de la liste blanche vérifié automatiquement."}render()});
}
/* Plages publiques AWS us-east-1 : référence seulement, chargée à la
   demande depuis le serveur (ip_status avec ranges:1 → champ awsRanges).
   Rien n'est embarqué dans la page; si le serveur ne fournit pas encore
   la liste, on pointe la source officielle AWS. */
let awsRanges=null,awsSource="",awsErr="",awsBusy=false;
function awsBlock(){
  if(awsRanges)return '<details style="margin-top:.6rem" open><summary style="cursor:pointer;font-size:13.5px;font-weight:600">Plages publiques AWS us-east-1 (référence) — '+awsRanges.length+' plages</summary><div '+MF+'12px;line-height:1.6;max-height:220px;overflow:auto;word-break:break-all;margin-top:.5rem">'+awsRanges.map(esc).join(", ")+'</div><p '+M12+';line-height:1.5;margin:.5rem 0 0">Source : serveur, d\'après AWS ip-ranges.json'+(awsSource?" ("+esc(awsSource)+")":"")+'. Référence seulement.</p></details>';
  return '<p '+M13+';line-height:1.55;margin:.6rem 0 0">La liste des plages publiques AWS us-east-1 (référence) se charge à la demande depuis le serveur — elle n\'est plus embarquée dans la page.</p>'
  +''+BB2+'voipms-aws"'+(awsBusy?" disabled":"")+'>'+(awsBusy?"Chargement…":"Charger les plages AWS (serveur)")+'</button>'
  +(awsErr?'<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(awsErr)+' Source officielle : <a href="https://ip-ranges.amazonaws.com/ip-ranges.json" target="_blank" rel="noopener">ip-ranges.json (AWS)</a>.</p>':"");
}

/* Cache serveur (Redis) : taille et purge, chargés à la demande via
   cache_info / cache_purge (mot de passe admin). La purge ne touche
   jamais le compte VoIP.ms : le cache se remplit tout seul. */
let cacheInfo=null,cacheBusy=false,cacheMsg="";
function cacheBlock(){
  let h=''+SEC+'Cache serveur (Redis)</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">Copies rapides gardées côté serveur : photo du tableau, réponses d\'appels et plages CDR préchargées. Les originaux restent chez VoIP.ms; purger ne supprime rien du compte, le cache se remplit tout seul au besoin.</p>';
  if(!cacheInfo){
    let hasPwd=false;try{hasPwd=!!ssGet(SS_PWD)}catch(e){}
    if(!hasPwd)h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Connecte-toi d\'abord dans <b>Compte VoIP.ms</b> (mot de passe admin) : la taille du cache s\'affichera ici automatiquement.</p>';
    else h+=''+BB2+'voipms-cache-load"'+(cacheBusy?" disabled":"")+'>'+(cacheBusy?"Chargement…":"Voir la taille du cache")+'</button>';
  }else if(cacheInfo.available===false){
    h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Cache Redis injoignable ou non configuré.</p>'
    +''+BB2+'voipms-cache-load">Réessayer</button>';
  }else{
    h+='<div style="margin-top:.6rem">'+cacheInfo.groups.map(g=>kv(esc(g.label),g.keys+" clé"+(g.keys>1?"s":"")+" · "+esc(g.sizeLabel))).join("")+kv("Total",cacheInfo.totalKeys+" clés · "+esc(cacheInfo.totalSizeLabel))+'</div>';
    const cg=cacheInfo.groups.find(g=>g.id==="cdrrange");
    const rg=cg&&Array.isArray(cg.ranges)?cg.ranges:[];
    if(rg.length)h+='<p '+M12+';line-height:1.6;margin:.5rem 0 0">Plages en cache : '+rg.map(r=>esc(r.range)+(r.ttlDays!=null?" ("+String(r.ttlDays).replace(".",",")+" j restants)":"")).join(" · ")+'</p>';
    h+=''+BB2+'voipms-cache-purge-cdr">Purger les plages CDR</button>'
    +''+BB2+'voipms-cache-purge-all">Tout purger</button>'
    +''+BB2+'voipms-cache-load">Actualiser</button>';
  }
  if(cacheMsg)h+='<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(cacheMsg)+'</p>';
  return h;
}

/* Archives CDR : copie de l'historique par tranches de mois dans le
   cache serveur (action archive_warm), gardée le nombre de jours du
   réglage « Plages CDR préchargées », puis purgée automatiquement
   par expiration. Les originaux restent chez VoIP.ms. */
let archiveBusy=false,archiveMsg="";
function archiveBlock(){
  let h=''+SEC+'Archives CDR</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">L\'historique des appels est copié par tranches de mois dans le cache serveur : l\'Historique s\'affiche alors vite, sans re-télécharger chez VoIP.ms. Chaque archive est gardée le nombre de jours du réglage « Plages CDR préchargées » ci-dessus, puis purgée automatiquement par expiration. Les originaux restent chez VoIP.ms.</p>'
  +''+BB2+'voipms-archive-warm"'+(archiveBusy?" disabled":"")+'>'+(archiveBusy?"Archivage en cours…":"Archiver l'historique (par mois)")+'</button>';
  if(archiveMsg)h+='<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(archiveMsg)+'</p>';
  return h+'</section>';
}

/* Archives SMS : même patron que les Archives CDR — copies des SMS
   par tranches de mois dans le cache serveur (action
   sms_archive_warm), gardées le nombre de jours du réglage
   « Plages CDR préchargées », puis purgées automatiquement par
   expiration. Les originaux restent chez VoIP.ms. */
let archiveSmsBusy=false,archiveSmsMsg="";
function archiveSmsBlock(){
  let h=''+SEC+'Archives SMS</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">Les SMS sont copiés par tranches de mois dans le cache serveur : ils se consultent alors vite, sans re-télécharger chez VoIP.ms. Chaque archive est gardée le nombre de jours du réglage « Plages CDR préchargées » ci-dessus, puis purgée automatiquement par expiration. Les originaux restent chez VoIP.ms.</p>'
  +''+BB2+'voipms-sms-archive-warm"'+(archiveSmsBusy?" disabled":"")+'>'+(archiveSmsBusy?"Archivage en cours…":"Archiver les SMS (par mois)")+'</button>';
  if(archiveSmsMsg)h+='<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(archiveSmsMsg)+'</p>';
  return h+'</section>';
}

/* Archives transactions : même patron que les Archives SMS — copies
   des transactions du compte par tranches de mois dans le cache
   serveur (action transactions_archive_warm), gardées le nombre de
   jours du réglage « Plages CDR préchargées », puis purgées
   automatiquement par expiration. Les originaux restent chez
   VoIP.ms. */
let archiveTxBusy=false,archiveTxMsg="";
function archiveTxBlock(){
  let h=''+SEC+'Archives transactions</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">Les transactions du compte sont copiées par tranches de mois dans le cache serveur : elles se consultent alors vite, sans re-télécharger chez VoIP.ms. Chaque archive est gardée le nombre de jours du réglage « Plages CDR préchargées » ci-dessus, puis purgée automatiquement par expiration. Les originaux restent chez VoIP.ms.</p>'
  +''+BB2+'voipms-tx-archive-warm"'+(archiveTxBusy?" disabled":"")+'>'+(archiveTxBusy?"Archivage en cours…":"Archiver les transactions (par mois)")+'</button>';
  if(archiveTxMsg)h+='<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(archiveTxMsg)+'</p>';
  return h+'</section>';
}

/* Journal du serveur : derniers événements enregistrés côté serveur
   (action server_log, mot de passe admin), chargé tout seul à
   l'ouverture de la section Système quand une session admin existe
   (voir maybeAutoServerLog); le bouton recharge à la demande. */
let serverLog=null,serverLogBusy=false,serverLogMsg="";
function serverLogBlock(){
  let h=''+SEC+'Journal du serveur</h2>';
  if(serverLog&&Array.isArray(serverLog.events)){
    if(serverLog.events.length)h+='<div style="margin-top:.6rem">'+serverLog.events.map(e=>kv(esc(e.at||""),esc(e.kind||"")+(e.detail?" — "+esc(e.detail):""))).join("")+'</div>';
    else h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Aucun événement enregistré pour l\'instant.</p>';
  }else{
    let hasPwd=false;try{hasPwd=!!ssGet(SS_PWD)}catch(e){}
    if(!hasPwd)h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Connecte-toi d\'abord dans <b>Compte VoIP.ms</b> (mot de passe admin) : le journal se chargera ici automatiquement.</p>';
    else h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Le journal se charge automatiquement à l\'ouverture de la section.</p>';
  }
  h+=''+BB2+'voipms-server-log-refresh"'+(serverLogBusy?" disabled":"")+'>'+(serverLogBusy?"Chargement…":"Actualiser")+'</button>';
  if(serverLogMsg)h+='<p '+M13+';line-height:1.55;margin:.5rem 0 0">'+esc(serverLogMsg)+'</p>';
  return h+'</section>';
}

/* Historique des photos serveur (actions snapshot_history_list /
   snapshot_history_get, mot de passe admin) : alimenté par le cycle
   du worker, consulté en lecture seule dans Comparaison (Rewind).
   La carte Système montre sa taille; le réglage de rétention est
   dans la carte des réglages ci-dessus. Chargé tout seul à
   l'ouverture de la section Système ou Comparaison quand une
   session admin existe (même patron que maybeAutoServerLog). */
let snapHistInfo=null,snapHistBusy=false;
function snapHistBlock(){
  let h=''+SEC+'Historique des snapshots (serveur)</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">Photos du compte gardées côté serveur à chaque cycle du worker (au plus une par 10 minutes), pour le Rewind de la section Comparaison. Durée de garde : le réglage « Rétention de l\'historique des snapshots » ci-dessus (défaut 7 jours, plafond 500 photos). Lecture seule : rien ici ne touche la photo live.</p>';
  if(snapHistInfo&&snapHistInfo.available){
    h+='<div style="margin-top:.6rem">'
    +kv("Photos gardées",String(snapHistInfo.count))
    +kv("Plus ancienne",snapHistInfo.oldestAt?esc(hmsOf(snapHistInfo.oldestAt))+" · "+esc(dayLabel(parseDate(snapHistInfo.oldestAt))):"—")
    +kv("Plus récente",snapHistInfo.newestAt?esc(hmsOf(snapHistInfo.newestAt))+" · "+esc(dayLabel(parseDate(snapHistInfo.newestAt))):"—")
    +'</div>';
  }else if(snapHistInfo){
    h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Redis injoignable : taille de l\'historique inconnue pour l\'instant.</p>';
  }else{
    let hasPwd=false;try{hasPwd=!!ssGet(SS_PWD)}catch(e){}
    h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">'+(hasPwd?"La taille se charge automatiquement à l'ouverture de la section.":"Connecte-toi d'abord dans <b>Compte VoIP.ms</b> (mot de passe admin) : la taille se chargera ici automatiquement.")+'</p>';
  }
  h+=''+BB2+'snaphist-refresh"'+(snapHistBusy?" disabled":"")+'>'+(snapHistBusy?"Chargement…":"Actualiser")+'</button>';
  return h+'</section>';
}
let snapHistAutoTried=false;
function maybeAutoSnapHist(){
  const sec=state.adminSection;
  if(state.view!=="admin"||(sec!=="systeme"&&sec!=="comparaison"))return;
  if(snapHistAutoTried||snapHistBusy||snapHistInfo)return;
  let pwd="";try{pwd=ssGet(SS_PWD)||""}catch(e){}
  if(!pwd)return;
  snapHistAutoTried=true;snapHistBusy=true;
  voipmsCall("snapshot_history_list",{limit:1}).then(r=>{snapHistBusy=false;if(r)snapHistInfo=r;render()});
}

/* Rewind (Comparaison) : liste des photos serveur et comparaison
   présent vs photo choisie. Strictement en lecture : choisir une
   photo ne remplace jamais les données affichées ailleurs, et le
   bouton « Retour au présent » referme la comparaison. */
let rewindList=null,rewindBusy=false,rewindSel=null,rewindSelAt=null,rewindSelKey=null,rewindMsg="";
function rewindPoints(){
  // Points de la frise Rewind : photos serveur (rewindList, plus
  // récentes d'abord) fusionnées avec les photos locales de ce
  // navigateur (state.localPhotos, clé goodone.photos). Une photo
  // locale à ±30 s d'une photo serveur est écartée — le serveur
  // gagne. Format commun, plus récentes d'abord :
  // {id,atMs,measuredAt,source,balance,calls}.
  const pts=[];
  (Array.isArray(rewindList)?rewindList:[]).forEach(e=>{
    const d=e&&parseDate(e.measuredAt);if(!d)return;
    pts.push({id:"srv:"+e.at,atMs:d.getTime(),measuredAt:e.measuredAt,source:"server",serverAt:e.at,balance:e.balanceCad,calls:e.cdrCallsToday});
  });
  (Array.isArray(state.localPhotos)?state.localPhotos:[]).forEach(x=>{
    if(!x)return;const d=parseDate(x.measuredAt);if(!d)return;
    const t=d.getTime();
    if(pts.some(p=>Math.abs(p.atMs-t)<=30000))return;
    pts.push({id:"loc:"+x.measuredAt,atMs:t,measuredAt:x.measuredAt,source:"local",balance:x.balance,calls:x.calls});
  });
  pts.sort((a,b)=>b.atMs-a.atMs);
  return pts;
}
function rewindLocalSel(x){
  // Photo locale → même forme que le payload serveur du Rewind.
  // Les champs absents (minutes/coût quand la mesure ne les avait
  // pas) restent undefined : la comparaison omet ces rangées.
  return {measuredAt:x.measuredAt,balanceCad:x.balance,cdrCallsToday:x.calls,cdrAnswered:x.answered,cdrMinutes:x.minutes,cdrCostCad:x.cost,_local:true};
}
function rewindLoad(){
  if(rewindBusy)return;
  rewindBusy=true;render();
  voipmsCall("snapshot_history_list",{limit:50}).then(r=>{
    rewindBusy=false;
    if(r&&r.available){rewindList=r.entries||[];snapHistInfo=r;rewindMsg=""}
    else rewindMsg="Historique injoignable pour l'instant (Redis ou session admin).";
    render();
  });
}
let rewindAutoTried=false;
function maybeAutoRewind(){
  if(state.view!=="admin"||state.adminSection!=="comparaison")return;
  if(rewindAutoTried||rewindBusy||rewindList)return;
  let pwd="";try{pwd=ssGet(SS_PWD)||""}catch(e){}
  if(!pwd)return;
  rewindAutoTried=true;rewindLoad();
}
function rewindTimeline(points){
  // Frise des photos fusionnées (serveur + locales), de gauche
  // (plus ancienne) à droite (plus récente) : points arrive plus
  // récentes d'abord, on inverse. Chaque point est un bouton —
  // même action rewind-pick que la liste; le point sélectionné
  // passe en turquoise, plus gros. Serveur = plein, locale = creux.
  const chrono=points.slice().reverse();
  const t0=chrono[0].atMs,t1=chrono[chrono.length-1].atMs,span=Math.max(0,t1-t0);
  const pos=at=>span>0?((at-t0)/span*100):50;
  let h='<div style="position:relative;height:40px;margin:.9rem 6px 0" role="group" aria-label="Frise des photos">'
  +'<div style="position:absolute;left:0;right:0;top:50%;height:2px;background:var(--border);transform:translateY(-50%)"></div>'
  +chrono.map(p=>{
    const sel=rewindSelKey!=null&&p.id===rewindSelKey,sz=sel?20:13;
    const src=p.source==="server"?"serveur":"locale";
    return '<button data-admin="rewind-pick" data-rewind-id="'+esc(p.id)+'" title="'+esc(hmsOf(p.measuredAt))+" · "+esc(dayLabel(parseDate(p.measuredAt)))+" · photo "+src+'" aria-label="Photo '+src+" du "+esc(hmsOf(p.measuredAt))+'" style="position:absolute;left:'+pos(p.atMs).toFixed(1)+'%;top:50%;transform:translate(-50%,-50%);width:'+sz+'px;height:'+sz+'px;border-radius:50%;border:2px solid '+(sel?"#2dd4bf":"#3b82f6")+';background:'+(sel?"#2dd4bf":p.source==="server"?"#3b82f6":"#0b1730")+';padding:0;margin:0;cursor:pointer"></button>';
  }).join("")
  +'</div>'
  +'<div class="spread" style="margin-top:.1rem"><span '+MF+'11px">'+esc(hmsOf(chrono[0].measuredAt))+" · "+esc(dayLabel(parseDate(chrono[0].measuredAt)))+'</span><span '+MF+'11px">'+esc(hmsOf(chrono[chrono.length-1].measuredAt))+" · "+esc(dayLabel(parseDate(chrono[chrono.length-1].measuredAt)))+'</span></div>';
  return h;
}
function rewindCharts(points){
  // Deux mini-graphiques SVG (aucune librairie) : courbe du solde
  // et barres des appels du jour, un point par photo de la frise
  // fusionnée (serveur + locales).
  const chrono=points.slice().reverse(),W=320,H=84,pad=6;
  const isSel=p=>rewindSelKey!=null&&p.id===rewindSelKey;
  const bals=chrono.map(p=>Number(p.balance)).filter(v=>isFinite(v));
  let curve="";
  if(bals.length){
    let mn=Math.min.apply(null,bals),mx=Math.max.apply(null,bals);
    if(mx-mn<0.01){mx+=0.005;mn-=0.005}
    const xs=i=>chrono.length===1?W/2:pad+i*(W-2*pad)/(chrono.length-1);
    const ys=v=>H-10-((v-mn)/(mx-mn))*(H-24);
    const pts=chrono.map((p,i)=>{const v=Number(p.balance);return isFinite(v)?xs(i).toFixed(1)+","+ys(v).toFixed(1):null}).filter(Boolean).join(" ");
    curve='<svg viewBox="0 0 '+W+' '+H+'" style="width:100%;height:auto;display:block" role="img" aria-label="Courbe du solde">'
    +'<polyline points="'+pts+'" fill="none" stroke="#3b82f6" stroke-width="2"/>'
    +chrono.map((p,i)=>{const v=Number(p.balance);if(!isFinite(v))return "";return '<circle cx="'+xs(i).toFixed(1)+'" cy="'+ys(v).toFixed(1)+'" r="'+(isSel(p)?4.5:3)+'" fill="'+(isSel(p)?"#2dd4bf":"#3b82f6")+'"/>'}).join("")
    +'</svg>'
    +'<div class="spread"><span '+MF+'11px">min '+esc(money(Math.min.apply(null,bals)))+'</span><span '+MF+'11px">max '+esc(money(Math.max.apply(null,bals)))+'</span></div>';
  }
  const calls=chrono.map(p=>Number(p.calls)||0),cmax=Math.max.apply(null,calls.concat([1])),bw=chrono.length?W/chrono.length:W;
  const bars='<svg viewBox="0 0 '+W+' '+H+'" style="width:100%;height:auto;display:block" role="img" aria-label="Appels par photo">'
  +chrono.map((p,i)=>{const bh=Math.max(2,(calls[i]/cmax)*(H-16));return '<rect x="'+(i*bw+bw*0.2).toFixed(1)+'" y="'+(H-8-bh).toFixed(1)+'" width="'+(bw*0.6).toFixed(1)+'" height="'+bh.toFixed(1)+'" rx="2" fill="'+(isSel(p)?"#2dd4bf":"#3b82f6")+'" opacity="'+(isSel(p)?1:0.75)+'"/>'}).join("")
  +'</svg>'
  +'<div class="spread"><span '+MF+'11px">max '+esc(cmax)+' appels</span><span '+MF+'11px">'+chrono.length+' photo(s)</span></div>';
  return '<div style="margin-top:.9rem"><div class="label">Solde dans le temps</div>'+(curve||'<p '+M13+'>Pas de solde à tracer.</p>')
  +'<div class="label" style="margin-top:.9rem">Appels du jour par photo</div>'+bars+'</div>';
}
function rewindCompare(cur){
  // Présent vs photo choisie : deux cartes côte à côte, deltas
  // colorés (photo − présent) et barres de proportion.
  const s=rewindSel;
  const card=(titre,gros,rows)=>'<div class="inner" style="flex:1 1 150px;margin:0"><div class="label">'+titre+'</div><div style="font-size:21px;font-weight:800;margin:.15rem 0 .35rem">'+gros+'</div>'+rows+'</div>';
  const row=(l,v)=>'<div class="spread" style="padding:.18rem 0"><span '+M13+'>'+l+'</span><b>'+v+'</b></div>';
  const chip=(l,a,b,fmt)=>{
    if(a==null||b==null||!isFinite(Number(a))||!isFinite(Number(b)))return "";
    const dv=Number(b)-Number(a),col=dv>0?"var(--ok)":dv<0?"var(--rose)":"var(--muted)";
    return '<span '+MF+'12px">'+l+' <b style="color:'+col+'">'+(dv>0?"+":"")+esc(fmt(dv))+'</b></span>';
  };
  // Rangée omise quand la mesure manque (photo locale sans
  // minutes/coût, p. ex.) — jamais de NaN ni d'« undefined ».
  const has=v=>v!=null&&isFinite(Number(v));
  const srow=(l,v,fmt)=>has(v)?row(l,esc(fmt(Number(v)))):"";
  const prop=(l,a,b)=>{
    const mx=Math.max(Math.abs(Number(a)||0),Math.abs(Number(b)||0),0.0001);
    const w=v=>Math.max(2,Math.abs(Number(v)||0)/mx*100).toFixed(0);
    return '<div style="margin-top:.55rem"><div class="label">'+l+'</div>'
    +'<div style="display:flex;align-items:center;gap:.5rem;margin-top:.25rem"><span '+MF+'11px">présent</span><div style="height:7px;border-radius:4px;background:#3b82f6;width:'+w(a)+'%"></div></div>'
    +'<div style="display:flex;align-items:center;gap:.5rem;margin-top:.25rem"><span '+MF+'11px">photo&nbsp;&nbsp;&nbsp;</span><div style="height:7px;border-radius:4px;background:#2dd4bf;width:'+w(b)+'%"></div></div></div>';
  };
  let h='<div class="frow" style="margin-top:.9rem;gap:.7rem">'
  +card("Présent",esc(money(cur.balance)),srow("Appels du jour",cur.calls,v=>nf.format(v))+srow("Répondus",cur.answered,v=>nf.format(v))+srow("Minutes",cur.minutes,v=>nf.format(v))+srow("Coût du jour",cur.cost,v=>money4(v)))
  +card("Photo "+(s._local?"locale":"serveur")+" · "+esc(hmsOf(s.measuredAt)),esc(money(s.balanceCad)),srow("Appels du jour",s.cdrCallsToday,v=>nf.format(v))+srow("Répondus",s.cdrAnswered,v=>nf.format(v))+srow("Minutes",s.cdrMinutes,v=>nf.format(v))+srow("Coût du jour",s.cdrCostCad,v=>money4(v)))
  +'</div>'
  +'<div style="display:flex;flex-wrap:wrap;gap:.4rem 1.1rem;margin-top:.7rem">'
  +chip("Solde",cur.balance,s.balanceCad,v=>money(v))
  +chip("Appels",cur.calls,s.cdrCallsToday,v=>nf.format(v))
  +chip("Répondus",cur.answered,s.cdrAnswered,v=>nf.format(v))
  +chip("Minutes",cur.minutes,s.cdrMinutes,v=>nf.format(v))
  +chip("Coût",cur.cost,s.cdrCostCad,v=>money4(v))
  +'</div>'
  +prop("Solde — proportion",cur.balance,s.balanceCad)
  +prop("Appels — proportion",cur.calls,s.cdrCallsToday)
  +''+BB+'rewind-clear">Retour au présent</button>';
  return h;
}
function rewindBlock(cur){
  let h='<h2 style="font-size:15px;margin-top:1.2rem">Rewind — photos serveur et locales</h2>'
  +'<p '+M13+';line-height:1.5;margin:0">Photos gardées côté serveur par le worker (rétention réglable dans Système) et photos locales de ce navigateur, réunies sur une même frise. Choisir une photo la compare au présent, en lecture seule — la photo live n\'est jamais remplacée.</p>';
  let hasPwd=false;try{hasPwd=!!ssGet(SS_PWD)}catch(e){}
  if(rewindMsg)h+='<div class="adminmsg" aria-live="polite">'+esc(rewindMsg)+'</div>';
  const points=rewindPoints();
  if(points.length){
    h+=rewindTimeline(points);
    h+=rewindCharts(points);
  }else if(Array.isArray(rewindList)){
    h+='<p '+M14+';margin:.6rem 0 0">Aucune photo pour l\'instant — l\'historique serveur s\'alimente à chaque cycle du worker et les photos locales à chaque mesure reçue.</p>';
  }
  if(rewindSel){
    h+=rewindCompare(cur);
  }
  if(points.length){
    const nSrv=points.filter(p=>p.source==="server").length,nLoc=points.length-nSrv;
    const srcChip=p=>'<span '+MF+'10px" style="border:1px solid var(--border);border-radius:99px;padding:.08rem .5rem;white-space:nowrap">'+(p.source==="server"?"Serveur":"Locale")+'</span>';
    h+=points.slice(0,10).map(p=>'<div class="spread" style="padding:.45rem 0;border-bottom:1px solid var(--border)"><span '+MF+'12px">'+esc(hmsOf(p.measuredAt))+" · "+esc(dayLabel(parseDate(p.measuredAt)))+" · solde "+esc(money(p.balance))+" · "+esc(p.calls==null?"—":p.calls)+' appels</span><span style="display:flex;gap:.5rem;align-items:center">'+srcChip(p)+'<button class="btn secondary" style="width:auto;margin:0;padding:.4rem .7rem" data-admin="rewind-pick" data-rewind-id="'+esc(p.id)+'">Rewind</button></span></div>').join("")
    +(points.length>10?'<p '+M13+'">'+points.length+' photos ('+nSrv+' serveur, '+nLoc+' locales) — 10 plus récentes affichées.</p>':"");
  }
  if(!hasPwd){
    h+='<p '+M13+';line-height:1.5;margin:.6rem 0 0">Connecte-toi dans <b>Compte VoIP.ms</b> (mot de passe admin) pour charger aussi l\'historique serveur — les photos locales ci-dessus fonctionnent déjà.</p>';
    return h;
  }
  h+=''+BB2+'rewind-load"'+(rewindBusy?" disabled":"")+'>'+(rewindBusy?"Chargement…":rewindList?"Recharger l'historique":"Charger l'historique")+'</button>';
  return h;
}

function sysFld(id,label,val){
  return '<label '+LF+id+'">'+label+'</label>'
  +'<input '+FD+id+'" type="number" step="1" value="'+esc(val)+'">';
}
function systemSection(){
  let h=''+SEC+'Système — réglages du serveur</h2>'
  +'<p '+M13+';line-height:1.55;margin:.4rem 0 0">Durées de vie du cache serveur, gardées dans Redis et appliquées sans redéploiement. Les données originales restent chez VoIP.ms.</p>';
  const s=cacheInfo&&cacheInfo.settings;
  if(s){
    h+='<div style="margin-top:.7rem">'
    +sysFld("sys-cdrrange","Plages CDR préchargées — durée de garde (jours, 1 à 365)",s.cdrrange_days)
    +sysFld("sys-calls","Réponses d\'appels — cache Redis (secondes, 60 à 86400)",s.calls_ttl_s)
    +sysFld("sys-stale","Photo et numéros — fenêtre de repli (secondes, 300 à 86400)",s.stale_ttl_s)
    +sysFld("sys-snaphist","Rétention de l'historique des snapshots (jours, 1 à 90)",s.snap_history_days)
    +'</div>'
    +''+BB+'voipms-cache-settings-save">Enregistrer les réglages</button>';
  }else{
    h+='<p '+M13+';line-height:1.55;margin:.6rem 0 0">Charge l\'état du cache (carte ci-dessous) pour voir et modifier les réglages.</p>';
  }
  h+='</section>';
  h+=snapHistBlock();
  h+=archiveBlock();
  h+=archiveSmsBlock();
  h+=archiveTxBlock();
  h+=cacheBlock();
  h+=serverLogBlock();
  h+=''+SEC+'Informations</h2><div style="margin-top:.4rem">'
  +kv("Région des fonctions Vercel",cacheInfo?esc(cacheInfo.region||"—"):"— (charge l\'état du cache)")
  +kv("Heure du serveur (Toronto)",cacheInfo?esc(cacheInfo.serverTime||"—"):"—")
  +kv("Cache mémoire de l\'instance",cacheInfo&&cacheInfo.l1?cacheInfo.l1.calls+" réponse(s) d\'appels · "+cacheInfo.l1.cdrrange+" plage(s) CDR":"—")
  +kv("Base de cache","Upstash Redis (store good-won-redis, Montréal) — connexion dans Vercel → Settings → Environment Variables")
  +'</div></section>';
  return h;
}

/* 7c. Admin « Tableau » : persistance se */
let tableauTimer=null,tableauPulled=false,tableauApplying=false;
function scheduleTableauPush(){
  if(tableauApplying)return;
  let absent=false;try{absent=state.tableauServer==="absent"}catch(e){return}
  if(absent||!ssGet(SS_PWD))return;
  if(tableauTimer)clearTimeout(tableauTimer);
  tableauTimer=setTimeout(tableauPush,900);
}
async function tApi(action,params){
  const pwd=ssGet(SS_PWD)||"";if(!pwd)return{status:0,payload:null};
  try{
    const r=await fetch("./api/admin",{method:"POST",headers:{"Content-Type":"application/json","X-Admin-Password":pwd},body:JSON.stringify({action:action,params:params||{}})});
    let payload=null;try{payload=await r.json()}catch(e){}
    return{status:r.status,payload:payload};
  }catch(e){return{status:0,payload:null}}
}
function tStorageOff(res){return res.status===400||(res.status===503&&res.payload&&res.payload.error==="storage_not_configured")}
async function tableauPush(){
  if(state.tableauServer==="absent")return;
  const res=await tApi("tableau_set",{data:{mask:!!state.mask,refreshSec:state.refreshSec,thresholds:state.thresholds,notes:state.notes,audit:state.audit}});
  if(tStorageOff(res)){state.tableauServer="absent";return}
  if(res.payload&&res.payload.ok)state.tableauServer="actif";
}
async function tableauPull(){
  if(tableauPulled||state.tableauServer==="absent")return;
  tableauPulled=true;
  const res=await tApi("tableau_get",{});
  if(tStorageOff(res)){state.tableauServer="absent";return}
  if(res.payload&&res.payload.ok){
    state.tableauServer="actif";
    const result=res.payload.result||{};
    if(!result.empty&&result.data){
      const data=result.data;tableauApplying=true;
      try{
        if(typeof data.mask==="boolean"){state.mask=data.mask;lsSet(LS_MASK,data.mask?"1":"0")}
        if([0,15,30,60].includes(data.refreshSec)){state.refreshSec=data.refreshSec;lsSet(LS_REFRESH,String(data.refreshSec))}
        if(data.thresholds&&typeof data.thresholds==="object"){state.thresholds=Object.assign({balance:5,age:5,rate:20},data.thresholds);lsSet(LS_THRESH,JSON.stringify(state.thresholds))}
        if(data.notes&&typeof data.notes==="object"){state.notes=data.notes;lsSet(LS_NOTES,JSON.stringify(state.notes))}
        if(Array.isArray(data.audit))state.audit=data.audit.slice(0,100);
      }finally{tableauApplying=false}
      render();
    }
  }
}

function voipmsDidRows(){
  const st=state.voipms.status;if(!st||!st.dids||!st.dids.ok)return[];
  const r=st.dids.result||{};const list=Array.isArray(r.dids)?r.dids:(r.dids&&typeof r.dids==="object"?Object.values(r.dids):[]);
  return list.filter(x=>x&&typeof x==="object");
}
function voipmsSection(){
  const v=state.voipms;let h=''+SEC+'Compte VoIP.ms</h2>'
  +'<p class="sub">Routage, SMS, POP, sous-comptes et CDR live, via le serveur. Mot de passe gardé dans cette session seulement.</p>'
  +''+LF+'voipms-password">Mot de passe admin</label>'
  +'<input '+FD+'voipms-password" type="password" autocomplete="current-password" placeholder="ADMIN_PASSWORD">'
  +VB("connect",v)+(v.busy?"Chargement…":"Connecter / Charger le compte")+'</button>'
  +''+BB2+'voipms-disconnect">Oublier le mot de passe (session)</button>';
  if(v.error==="not_configured"){
    h+='<div class="alertbad">Non configuré côté Vercel. Définis ces variables dans Vercel (Project → Settings → Environment Variables), puis redéploie : <b>'+esc((v.missing||[]).join(", ")||"VOIPMS_API_USERNAME, VOIPMS_API_PASSWORD, VOIPMS_SIP_ACCOUNT, ADMIN_PASSWORD")+'</b>. Ne mets jamais ces valeurs dans le clavardage.</div>';
  }else if(v.error==="ip_not_enabled"){
    h+='<div class="alertbad"><b>IP de sortie Vercel non autorisée chez VoIP.ms (ip_not_enabled).</b> '
    +(v.egressIp?'IP de sortie observée : <b class="mono">'+esc(v.egressIp)+'</b>. ':'IP de sortie inconnue pour l\'instant. ')
    +'Autorise cette IP dans le portail VoIP.ms (Enable IP Addresses), puis réessaie. L\'IP de sortie de Vercel peut changer — il faudra alors autoriser la nouvelle. L\'appel refusé n\'a rien modifié côté VoIP.ms.</div>';
  }else if(v.error){h+='<div class="alertbad">'+v.error+'</div>'}
  if(v.msg)h+='<div class="adminmsg" aria-live="polite">'+esc(v.msg)+'</div>';
  const st=v.status;
  if(st){
    const bal=st.balance&&st.balance.ok?((st.balance.result||{}).balance||{}):{};
    const balVal=bal.current_balance!=null?bal.current_balance:((st.balance||{}).result||{}).current_balance;
    const reg=st.registration&&st.registration.ok?JSON.stringify(st.registration.result):((st.registration||{}).error||"—");
    const subs=st.subaccounts&&st.subaccounts.ok?(((st.subaccounts.result||{}).subaccounts)||[]):[];
    const subList=Array.isArray(subs)?subs:Object.values(subs||{});
    // no_account (normalisé empty:true côté API) = aucun sous-compte, état vide normal.
    const subEmpty=!subList.length&&st.subaccounts&&(st.subaccounts.empty===true||st.subaccounts.error==="no_account"||st.subaccounts.ok);
    h+=''+ES+''+SEC+'État du compte</h2><div class="kpis">'
    +'<div class="inner stat"><div class="label">Solde VoIP.ms</div><div class="v">'+(balVal!=null?money(balVal):"—")+'</div><div class="d">solde actuel</div></div>'
    +'<div class="inner stat"><div class="label">Numéros (DID)</div><div class="v">'+voipmsDidRows().length+'</div><div class="d">numéros du compte</div></div>'
    +'<div class="inner stat"><div class="label">Sous-comptes</div><div class="v">'+subList.length+'</div><div class="d">sous-comptes SIP</div></div></div>'
    +'<div class="inner" style="margin-top:.7rem"><div class="label">Enregistrement SIP</div><div '+MF+'12.5px;line-height:1.5;margin-top:.35rem;overflow-wrap:anywhere">'+esc(String(reg).slice(0,300))+'</div></div>';
    if(subList.length)h+='<h3>Sous-comptes</h3>'+subList.map(x=>'<div class="kv"><span class="k mono">'+esc(maskAcct(x.account||x.username||x.id||""))+'</span><span class="v">'+esc(x.description||x.callerid_number||"")+'</span></div>').join("");
    else if(subEmpty)h+='<p '+M13+';line-height:1.5">Aucun sous-compte (compte principal seulement) — état normal, pas une erreur.</p>';
    h+=''+ES+''+SEC+'Numéros — contrôles</h2>';
    const dids=voipmsDidRows();
    if(!dids.length)h+='<p '+M14+'">Aucun DID retourné par l\'API.</p>';
    dids.forEach((x,i)=>{
      const did=String(x.did||"");const smsOn=String(x.sms_enabled)==="1"||x.sms_enabled===true;
      h+='<div class="inner" style="padding:.85rem;margin:.6rem 0"><div class="spread"><span class="row">'+AO+''+icon("hash")+'</span><b class="mono">'+esc(maskNum(did))+'</b></span><span '+M13+'">'+esc(x.description||"")+' · POP '+esc(x.pop||"—")+'</span></div>'
      +'<div class="spread" style="margin-top:.6rem"><span style="font-size:14px"><b>SMS</b> <span class="muted">'+(smsOn?"activé":"désactivé")+'</span></span>'
      +'<button class="switch'+(smsOn?" on":"")+'" data-admin="voipms-sms-toggle" data-did="'+esc(did)+'" data-enable="'+(smsOn?"0":"1")+'" role="switch" aria-checked="'+smsOn+'" aria-label="SMS pour '+esc(maskNum(did))+'"><i></i></button></div>'
      +'<p '+M12+';line-height:1.45;margin:.35rem 0 0">Le serveur relit la livraison SMS courante (courriel/SIP) avant d\'écrire et refuse si elle est illisible.</p>'
      +''+LF+'voipms-routing-'+i+'">Routing (ex. account:123456)</label>'
      +'<input '+FD+'voipms-routing-'+i+'" value="'+esc(x.routing||"")+'" autocomplete="off">'
      +''+BB2+'voipms-routing" data-did="'+esc(did)+'" data-index="'+i+'">Appliquer le routing</button>'
      +''+LF+'voipms-pop-'+i+'">POP</label>'
      +'<input '+FD+'voipms-pop-'+i+'" value="'+esc(x.pop||"")+'" inputmode="numeric" autocomplete="off">'
      +''+BB2+'voipms-pop" data-did="'+esc(did)+'" data-index="'+i+'">Appliquer le POP</button></div>';
    });
    h+=''+ES+''+SEC+'CDR live (aujourd\'hui)</h2>'
    +VB("cdr",v)+'Charger le CDR du jour</button>';
    if(v.cdr){
      const rows=Array.isArray(v.cdr.cdr)?v.cdr.cdr:(v.cdr.cdr&&typeof v.cdr.cdr==="object"?Object.values(v.cdr.cdr):[]);
      h+='<p '+M13+'">'+rows.length+' appels retournés.</p>'
      +rows.slice(0,30).map(c=>'<div class="call">'+AO+''+icon("phone")+'</span><span>'+NM+''+esc(maskNum(c.destination||""))+'</span>'+MT+''+esc(c.date||"")+' '+statusPill(c.disposition)+'</span></span><span class="right"><b class="mono">'+dur(c.seconds||c.duration||0)+'</b>'+MT+''+money4(c.total||0)+'</span></span></div>').join("");
    }
    h+=''+ES+''+SEC+'Envoyer un SMS</h2>'
    +''+LF+'voipms-sms-from">De (DID)</label><select '+FD+'voipms-sms-from">'
    +dids.map(x=>'<option value="'+esc(x.did||"")+'">'+esc(maskNum(x.did||""))+'</option>').join("")+'</select>'
    +''+LF+'voipms-sms-dst">À (10 chiffres)</label><input '+FD+'voipms-sms-dst" inputmode="tel" autocomplete="off" placeholder="5145551234" value="'+esc(smsPrefillDst)+'">'
    +''+LF+'voipms-sms-msg">Message (320 max)</label><textarea '+FD+'voipms-sms-msg" maxlength="320" rows="3">'+esc(smsPrefillMsg)+'</textarea>'
    +VB("send",v)+'Envoyer le SMS</button>';
    h+=''+ES+''+SEC+'Historique SMS</h2>'
    +savedViewsHTML("sms")
    +''+LF+'voipms-sms-hist-did">Numéro</label><select '+FD+'voipms-sms-hist-did"><option value=""'+(smsF.did?"":" selected")+'>Tous les numéros</option>'
    +dids.map(x=>'<option value="'+esc(x.did||"")+'"'+(smsF.did===String(x.did||"")?" selected":"")+'>'+esc(maskNum(x.did||""))+'</option>').join("")+'</select>'
    +''+LF+'voipms-sms-q">Recherche</label><input '+FD+'voipms-sms-q" type="search" placeholder="Recherche" value="'+esc(smsF.q)+'">'
    +''+LF+'voipms-sms-days">Période</label><select '+FD+'voipms-sms-days">'+[[90,"90 jours"],[30,"30 jours"],[7,"7 jours"]].map(([n,l])=>'<option value="'+n+'"'+(smsF.days===n?" selected":"")+'>'+l+"</option>").join("")+'</select>'
    +''+LF+'voipms-sms-size">Par page</label><select '+FD+'voipms-sms-size">'+[10,25,50].map(n=>'<option value="'+n+'"'+(smsF.size===n?" selected":"")+'>'+n+"</option>").join("")+'</select>'
    +VB("sms-history",v)+'Charger et filtrer les SMS</button>'
    +''+BB2+'voipms-sms-csv"'+BD(v)+'>Exporter les SMS filtrés (CSV serveur)</button>';
    if(v.smsHist){
      const srows=Array.isArray(v.smsHist.sms)?v.smsHist.sms:[];
      const tot=v.smsHist.total!=null?v.smsHist.total:srows.length;
      const show=v.smsHist.pages?srows:srows.slice(0,40);
      const pg=v.smsHist.page||1,pgs=v.smsHist.pages||1,sz=smsF.size||20;
      h+='<p '+M13+'">'+tot+' messages ('+esc(v.smsHist.from||"")+' → '+esc(v.smsHist.to||"")+')'+(v.smsHist.local?" · filtre local, messages déjà chargés (session admin inactive)":"")+(v.smsHist.pages?" · "+(tot?((pg-1)*sz+1)+"–"+((pg-1)*sz+show.length)+" sur "+tot+" · ":"")+"page "+pg+" de "+pgs:"")+'.</p>'
      +(show.length?show.map(s=>'<div class="call">'+AO+''+icon("phone")+'</span><span>'+NM+''+esc(maskNum(s.contact||""))+'</span>'+MT+''+esc(s.date||"")+' · sur '+esc(maskNum(s.did||""))+'</span><span style="display:block;font-size:13.5px;overflow-wrap:anywhere">'+esc(s.message||"")+'</span></span></div>').join(""):'<p '+M13+'">Aucun SMS pour ces filtres.</p>');
      if(v.smsHist.pages>1)h+=''+FR+''+BB2+'voipms-sms-goto" data-page="1"'+(pg<=1||v.busy?" disabled":"")+'>«</button>'+BB2+'voipms-sms-page" data-delta="-1"'+(pg<=1||v.busy?" disabled":"")+'>Précédent</button>'+BB2+'voipms-sms-page" data-delta="1"'+(pg>=pgs||v.busy?" disabled":"")+'>Suivant</button>'+BB2+'voipms-sms-goto" data-page="'+pgs+'"'+(pg>=pgs||v.busy?" disabled":"")+'>»</button></div>';
    }
    h+=''+ES+''+SEC+'Messagerie vocale</h2>'
    +VB("voicemails",v)+'Charger les boîtes vocales</button>';
    if(v.voicemails){
      const boxes=Array.isArray(v.voicemails.voicemails)?v.voicemails.voicemails:[];
      if(!boxes.length)h+='<p '+M13+'">Aucune boîte vocale.</p>';
      boxes.forEach(b=>{
        const mb=String(b.mailbox||"");
        h+='<div class="inner" style="padding:.85rem;margin:.6rem 0"><div class="spread"><b class="mono">'+esc(maskNum(mb))+'</b><span '+M13+'">'+esc(b.name||"")+'</span></div>'
        +'<p '+M13+';margin:.4rem 0">'+esc(b.new||"0")+' nouveaux · '+esc(b.urgent||"0")+' urgents</p>'
        +''+BB2+'voipms-vm-messages" data-mailbox="'+esc(mb)+'"'+BD(v)+'>Voir les messages</button>'
        +'<button class="btn danger" data-admin="voipms-vm-delete-all" data-mailbox="'+esc(mb)+'">Tout effacer (boîte)</button></div>';
      });
    }
    if(v.vmMessages){
      const msgs=Array.isArray(v.vmMessages.messages)?v.vmMessages.messages:[];
      h+='<h3>Messages — boîte '+esc(maskNum(v.vmMessages.mailbox||""))+'</h3>'
      +(msgs.length?msgs.map(m=>{const listened=String(m.listened)==="1"||m.listened===true||m.listened==="yes";
        return '<div class="call">'+AO+''+icon("phone")+'</span><span>'+NM+''+esc(maskNum(m.callerid||""))+'</span>'+MT+''+esc(m.date||"")+' · '+esc(m.duration||"")+' · '+(listened?"écouté":"nouveau")+'</span></span><span class="right">'+BBS+' style="width:auto;margin:0;padding:.4rem .7rem" data-admin="voipms-vm-mark" data-mailbox="'+esc(v.vmMessages.mailbox||"")+'" data-folder="'+esc(m.folder||v.vmMessages.folder||"INBOX")+'" data-num="'+esc(m.message_num||"")+'" data-listened="'+(listened?"0":"1")+'">'+(listened?"Marquer non écouté":"Marquer écouté")+'</button></span></div>'}).join(""):'<p '+M13+'">Aucun message dans cette boîte.</p>');
    }
    h+=''+ES+''+SEC+'Enregistrements d\'appels (30 jours)</h2>'
    +VB("recordings",v)+'Charger les enregistrements</button>';
    if(v.recordings){
      const rrows=Array.isArray(v.recordings.recordings)?v.recordings.recordings:[];
      h+='<p '+M13+'">'+rrows.length+' enregistrements ('+esc(v.recordings.from||"")+' → '+esc(v.recordings.to||"")+').</p>'
      +rrows.slice(0,30).map(r=>'<div class="kv"><span class="k">'+esc(r.date||r.datetime||"")+'</span><span class="v">'+esc(maskNum(r.callerid||r.source||""))+' → '+esc(maskNum(r.destination||""))+' · '+esc(r.duration||"")+'</span></div>').join("");
    }
    h+=''+ES+''+SEC+'Transactions (90 jours)</h2>'
    +VB("transactions",v)+'Charger les transactions</button>'
    +''+BB2+'voipms-transactions-csv"'+BD(v)+'>Exporter les transactions (CSV serveur)</button>';
    if(v.transactions){
      const trows=Array.isArray(v.transactions.transactions)?v.transactions.transactions:[];
      h+='<p '+M13+'">'+trows.length+' transactions.</p>'
      +trows.slice(0,40).map(t=>'<div class="kv"><span class="k">'+esc(t.date||"")+'</span><span class="v">'+esc(t.description||t.type||"")+' · <b class="mono">'+esc(t.ammount||t.amount||"")+' $</b></span></div>').join("");
    }
    h+=''+ES+''+SEC+'Configuration (lecture seule)</h2>'
    +'<p '+M13+';line-height:1.5;margin:0 0 .6rem">Répertoire, IVR, groupes d\'appel, files d\'attente et conditions de temps, tels que configurés chez VoIP.ms.</p>'
    +VB("directory",v)+'Charger la configuration</button>';
    if(v.directory){
      const labels={phonebook:"Répertoire",ivrs:"IVR",ring_groups:"Groupes d'appel",queues:"Files d'attente",time_conditions:"Conditions de temps"};
      h+=Object.keys(labels).map(k=>{const p=v.directory[k]||{};const rows=Array.isArray(p.rows)?p.rows:[];
        return '<div class="kv"><span class="k">'+labels[k]+'</span><span class="v">'+(p.ok?(rows.length?rows.map(r=>esc(r.name||r.description||r.id||"—")).join(", "):"aucun"):"erreur : "+esc(p.error||""))+'</span></div>'}).join("");
    }
  }
  return h+"</section>";
}
/* --- Phase 3 (C + S2) : alertes locales généralisées, en langage clair.
   Une seule évaluation partagée : alertEvalAll() = alertList() (les 3
   seuils historiques, définis dans index.html) + alertExtras() (échecs
   d'appels du jour, projection du solde, chutes de ligne « flapping »).
   La section Alertes et le résumé du hub lisent cette même liste —
   aucune logique dupliquée. Nouveaux seuils gardés dans state.thresholds
   (même stockage local que les historiques : goodone.thresholds). --- */
const ALERTX_DEF={fails:3,projDays:7,flap:3};
function alertThreshX(){const t=state.thresholds||{};const num=(v,d)=>{const n=Number(v);return isFinite(n)&&n>=0?n:d};return{fails:num(t.fails,ALERTX_DEF.fails),projDays:num(t.projDays,ALERTX_DEF.projDays),flap:num(t.flap,ALERTX_DEF.flap)}}
function projToFloor(){const d=state.data;if(!d||typeof costTrends!=="function")return null;const ct=costTrends();if(!ct||!(Number(ct.rate)>0))return null;const bal=Number(d.balance),floor=Number((state.thresholds||{}).balance);if(!isFinite(bal)||!isFinite(floor))return null;return{days:bal<=floor?0:(bal-floor)/Number(ct.rate),rate:Number(ct.rate),floor:floor}}
function regDropsToday(){const d=state.data;if(!d)return 0;const dk=typeof dayKeyOf==="function"?dayKeyOf:(p=>String((p&&p.measuredAt)||"").slice(0,10));const today=dk(d);if(!today)return 0;const ps=measuredPhotos(photos());let n=0;for(let i=1;i<ps.length;i++){if(ps[i-1].registered&&!ps[i].registered&&dk(ps[i])===today)n++}return n}
function alertExtras(){const d=state.data;if(!d)return[];const t=alertThreshX(),c=d.cdr||{},out=[];
const failed=Number(c.failed)||0;
out.push({key:"fails",ok:failed<t.fails,text:failed>=t.fails?(failed===1?"1 appel a échoué":failed+" appels ont échoué")+" aujourd'hui (seuil : "+t.fails+") — vérifie les numéros composés ou réessaie plus tard.":"Échecs d'appels aujourd'hui : "+failed+" (seuil : "+t.fails+")."});
const pj=projToFloor();
if(!pj)out.push({key:"proj",ok:true,text:"Projection du solde : aucune dépense mesurée — pas d'épuisement en vue."});
else{const dj=pj.days<1?"moins d'1 jour":nf.format(Math.round(pj.days))+" jours";out.push({key:"proj",ok:pj.days>=t.projDays,text:pj.days<t.projDays?"Au rythme actuel ("+money4(pj.rate)+" par jour), le solde passera sous "+money(pj.floor)+" dans environ "+dj+" — ton seuil d'alerte est de "+t.projDays+" jours. Pense à recharger.":"Projection du solde : le seuil de "+money(pj.floor)+" serait atteint dans environ "+dj+" (alerte sous "+t.projDays+" jours)."})}
const drops=regDropsToday();
out.push({key:"flap",ok:drops<t.flap,text:drops>=t.flap?drops+" chutes de ligne aujourd'hui (seuil : "+t.flap+") — pense à vérifier la batterie ou la veille d'Acrobits.":"Chutes de ligne aujourd'hui : "+drops+" (seuil : "+t.flap+")."});
return out}
function alertEvalAll(){return alertList().concat(alertExtras())}
function alertSummary(){const act=alertEvalAll().filter(a=>!a.ok);return{count:act.length,text:act.length?act.length+" alerte"+(act.length>1?"s":"")+" active"+(act.length>1?"s":"")+" — "+act[0].text:"Aucune alerte — tout va bien."}}
function viewAdminImpl(){const d=state.data;
const head="<h1>Administration</h1><p class=\"sub\">Compte VoIP.ms (serveur) + tableau (admin locale de ce navigateur), au même endroit.</p>";let h="";
if(state.pinHash&&!state.pinUnlocked){
h+=''+SEC+'Verrou admin local</h2><p '+M14+';line-height:1.55;margin:0">Entre ton NIP pour ouvrir l\'administration dans cette session. Verrou local au navigateur seulement — ce n\'est pas une sécurité serveur et ça ne protège pas le lien public.</p>'
+''+LF+'pin-unlock">NIP</label><input '+FD+'pin-unlock" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8" placeholder="4 à 8 chiffres">'
+''+BB+'pin-unlock">Déverrouiller</button>'
+(state.pinMsg?'<div class="adminmsg" aria-live="polite">'+esc(state.pinMsg)+"</div>":"")
+'<button class="btn danger" data-admin="pin-forgot">NIP oublié — tout réinitialiser</button>'
+'<p '+M13+';line-height:1.5;margin:.7rem 0 0">« Oublié » efface le NIP et les réglages admin de ce navigateur, après confirmation. Rien n\'est effacé côté VoIP.ms ni Vercel.</p>'+ES+'';
return head+h}
if(!d){if(state.adminSection==="voipms")return head+adminSubnav()+voipmsSection();if(state.adminSection==="systeme")return head+adminSubnav()+systemSection();h+='<section class="card admin-section"><p class="muted" style="margin:0">Aucune donnée chargée pour l\'instant.</p>'+ES+'';return head+adminSubnav()+h}
const c=d.cdr||{},calls=d.recentCalls||[],all=photos(),age=dataAgeMin();
const rate=c.total?c.answered/c.total*100:0;
const costPerMin=c.minutes?c.cost/c.minutes:0;
const smsCount=(d.dids||[]).filter(x=>x.smsEnabled).length;
const sections={};ADMIN_SECTIONS.forEach(([id])=>sections[id]="");let sec="voipms";const flush=next=>{sections[sec]=h;h="";sec=next};
h+=voipmsSection();flush("systeme");
h+=systemSection();flush("vue-ensemble");
const aSum=alertSummary();
h+=''+SEC+'Vue d\'ensemble admin</h2><p '+M13+';line-height:1.55;margin:0 0 .7rem">'+esc(accountHealthLine())+'</p>'
+'<p '+M13+';line-height:1.5;margin:-.3rem 0 .8rem"><a href="#/admin/alertes">'+(aSum.count?"⚠ ":"✓ ")+esc("Alertes : "+aSum.text)+"</a></p>"
+'<div class="frow" style="flex-wrap:wrap;gap:.5rem;margin:0 0 .9rem" aria-label="Actions rapides">'
+[["voipms","SMS"],["voipms","Transactions"],["whitelist","Liste blanche"],["audit","Journal"]].map(([id,label])=>'<a class="adminchip" href="#/admin/'+id+'">'+label+"</a>").join("")
+"</div>"
+'<div class="kpis">'
+ST("Solde",money(d.balance),"mesure "+esc(hmOf(d.measuredAt)))
+ST("Appels",esc(c.total),esc(c.inbound)+" entrant · "+esc(c.outbound)+" sortants")
+ST("Taux répondu",pct(rate),esc(c.answered)+" / "+esc(c.total))
+ST("Coût / min moyen",state.mask?"•••":money4(costPerMin),"coût du jour "+money4(c.cost))
+ST("Minutes",nf.format(c.minutes||0),"au CDR du jour")
+ST("Numéros SMS",smsCount+" / "+(d.dids||[]).length,"SMS actifs")
+ST("Âge des données",age==null?"—":age<0?"heure à vérifier":nf.format(age)+" min",esc(ageText()))
+ST("Disponibilité",measuredPhotos(all).length?pct(stats(all).disp):"—",measuredPhotos(all).length+" photo(s) mesurée(s)"+(archiveCount(all)?" · "+archiveCount(all)+" horodatages d'archive exclus":""))
+"</div></section>";
h+=''+SEC+'Sections</h2>'
+[["voipms","Compte VoIP.ms","Routage · SMS · POP · sous-comptes · CDR live","cloud"],["whitelist","Liste blanche IP (API VoIP.ms)","IP de sortie Vercel, état d'autorisation, marche à suivre portail","check"],["analyse","Analyse des appels","Top destinations, statuts, heures, recherche","dashboard"],["alertes","Alertes locales","Seuils solde / âge / taux / échecs / projection / chutes","heart"],["notes","Notes par numéro","Notes locales, visibles dans le détail","hash"],["confidentialite","Confidentialité — masquage","Numéros, solde, coûts, compte SIP","check"],["securite","Verrou NIP local","Haché SHA-256, session seulement","gear"],["exports","Exports","Appels CSV · données JSON · historique CSV","download"],["comparaison","Comparaison + photos locales","Comparer deux photos, supprimer les copies locales","history"],["audit","Journal d\\'audit local","Actions admin de ce navigateur","clock"],["diagnostics","Diagnostics","Fraîcheur, pipeline, payload, stockage","sliders"],["import","Import","Aperçu local d\\'un data.json exporté","download"],["reglages","Données / suppression","Rafraîchissement, lien public, suppression locale","gear"]].map(([id,label,sub,ic])=>'<a class="hublink" href="#/admin/'+id+'"><span class="admin-ic">'+icon(ic)+'</span><span class="txt">'+label+'<small>'+sub+'</small></span><span class="chev">'+icon("chev")+'</span></a>').join("")+"</section>";
flush("whitelist");
h+=''+SEC+'Liste blanche IP — API VoIP.ms</h2>'
+'<p class="muted" style="font-size:13.5px;line-height:1.55;margin:0">L\'API VoIP.ms ne peut ni lire ni modifier sa liste d\'IP autorisées — elle se gère dans le portail seulement. Ici, on vérifie l\'IP de sortie de la fonction Vercel (via getIP, seule méthode qui contourne la liste) et si elle est autorisée (un appel normal, getBalance, doit passer). Mot de passe admin requis.</p>'
+(state.voipms.msg?'<div class="adminmsg" aria-live="polite">'+esc(state.voipms.msg)+'</div>':"")
+(state.voipms.error&&state.voipms.error!=="ip_not_enabled"&&state.voipms.error!=="not_configured"?'<div class="alertbad">'+esc(state.voipms.error)+'</div>':"")
+''+BB+'voipms-ip-status"'+(state.voipms.busy?" disabled":"")+'>'+(state.voipms.ipStatus?"Revérifier l'IP de sortie":"Vérifier l'IP de sortie")+'</button>';
const ips=state.voipms.ipStatus;
if(state.voipms.busy)h+='<p '+M13+';margin:.6rem 0 0">Vérification en cours…</p>';
if(!ips&&!state.voipms.busy){let hasPwd=false;try{hasPwd=!!ssGet(SS_PWD)}catch(e){}
h+=hasPwd?'<p '+M13+';margin:.6rem 0 0">La vérification démarre automatiquement quand la section s\'ouvre; le bouton ci-dessus la relance à la demande.</p>':'<p '+M13+';margin:.6rem 0 0">Entre ton mot de passe admin (section « Compte VoIP.ms ») : la vérification partira automatiquement.</p>';}
if(ips){
h+='<div style="margin-top:.8rem">'+kv("IP de sortie Vercel (vue par VoIP.ms)",ips.egressIp?'<span class="mono">'+esc(ips.egressIp)+'</span>':"—")
+kv("État dans la liste blanche",ips.allowed===true?'<span style="color:var(--ok);font-weight:700">Autorisée — les appels API passent</span>':ips.allowed===false?'<span style="color:var(--rose);font-weight:700">Non autorisée (ip_not_enabled)</span>':"Indéterminé"+(ips.balanceError?" ("+esc(ips.balanceError)+")":""))
+(state.voipms.ipCheckedAt?kv("Test effectué à",esc(hms(new Date(state.voipms.ipCheckedAt)))):"")
+kv("Dernier appel API réussi",esc(hmOf(d.measuredAt))+(age!=null?" — photo mesurée il y a "+(age<1?"moins d'1":nf.format(Math.round(age)))+" min":""))+"</div>"
+(ips.egressIp?''+BB2+'ip-copy" data-ip="'+esc(ips.egressIp)+'">Copier l\'IP</button>':"");
}
h+='<h2 style="font-size:15px;margin-top:1.1rem">Couverture en place</h2>'
+'<p class="muted" style="font-size:13.5px;line-height:1.55;margin:0">Le 2026-12-10, la liste collée dans le portail couvrait les plages <b>AWS us-east-1</b> en format wildcard (<b>62 entrées</b>), plus la plage de synchro locale de la VM : les appels API de la fonction Vercel passent même quand son IP de sortie change, tant qu\'elle reste dans ces plages.</p>'
+'<p style="font-size:13.5px;line-height:1.55;margin:.6rem 0 0"><b>Attention — référence seulement :</b> le contenu exact de la liste dans le portail ne peut pas être relu par l\'API. La liste chargée à la demande ci-dessous est la liste <b>publique</b> d\'AWS, pas le contenu de ton compte VoIP.ms.</p>'
+awsBlock();
h+='<p '+M13+';line-height:1.55;margin:.8rem 0 0">Pour autoriser une IP : portail VoIP.ms → <b>Main Menu → SOAP &amp; REST/JSON API → Enable IP Addresses</b>, colle l\'IP vérifiée ci-dessus, puis sauvegarde. Attention : l\'IP de sortie de Vercel tourne dans de grandes plages AWS — une IP seule peut cesser de fonctionner; la liste en place couvre ces plages en format wildcard/CSV.</p>';
h+="</section>";
flush("alertes");
const alerts=alertEvalAll(),t=state.thresholds,tx=alertThreshX();
h+=''+SEC+'Alertes locales</h2><p '+M13+';line-height:1.5;margin:0">Seuils gardés dans ce navigateur, évalués sur les données affichées. Aucune notification n\'est envoyée.</p>'
+alerts.map(a=>'<div class="'+(a.ok?"alertok":"alertbad")+'">'+(a.ok?"✓ ":"⚠ ")+esc(a.text)+"</div>").join("")
+''+FR+'<div>'+LF+'th-balance">Solde bas ($)</label><input '+FD+'th-balance" type="number" min="0" step="0.5" value="'+esc(t.balance)+'"></div>'
+'<div>'+LF+'th-age">Âge données max (min)</label><input '+FD+'th-age" type="number" min="1" step="1" value="'+esc(t.age)+'"></div></div>'
+''+LF+'th-rate">Taux répondu min (%)</label><input '+FD+'th-rate" type="number" min="0" max="100" step="1" value="'+esc(t.rate)+'">'
+''+LF+'th-fails">Échecs d\'appels du jour (max)</label><input '+FD+'th-fails" type="number" min="1" step="1" value="'+esc(tx.fails)+'">'
+''+LF+'th-proj">Projection du solde (jours min avant le seuil bas)</label><input '+FD+'th-proj" type="number" min="1" step="1" value="'+esc(tx.projDays)+'">'
+''+LF+'th-flap">Chutes de ligne du jour (max)</label><input '+FD+'th-flap" type="number" min="1" step="1" value="'+esc(tx.flap)+'">'
+''+BB+'thresholds-save">Enregistrer les seuils</button>'+ES+'';
flush("analyse");
const destMap={};calls.forEach(call=>{const key=String(call.destination||"—");if(!destMap[key])destMap[key]={key,count:0,minutes:0,cost:0};destMap[key].count++;destMap[key].minutes+=(Number(call.durationSeconds)||0)/60;destMap[key].cost+=Number(call.total)||0});
const topDest=Object.values(destMap).sort((a,b)=>b.count-a.count||b.minutes-a.minutes).slice(0,8);
const statusCounts={};calls.forEach(call=>{const k=callStatusKey(call);statusCounts[k]=(statusCounts[k]||0)+1});
const statusLabels={answered:"Répondus",noanswer:"Sans réponse",busy:"Occupés",failed:"Échoués",cancelled:"Annulés",other:"Autres"};
const dirCounts={inbound:0,outbound:0};calls.forEach(call=>{if(dirCounts[call.direction]!=null)dirCounts[call.direction]++});
const hours=Array(24).fill(0);calls.forEach(call=>{const dt=parseDate(call.date);if(dt)hours[dt.getHours()]++});
const maxHour=Math.max(...hours,1);
h+=''+SEC+'Analyse des appels</h2><p '+M13+';line-height:1.5;margin:0">Calculée sur les '+calls.length+' appels du journal affiché.</p>'
+'<h2 style="font-size:15px;margin-top:1rem">Top destinations</h2><div class="tablewrap"><table class="minitable"><thead><tr><th>Destination</th><th>Appels</th><th>Minutes</th><th>Coût</th></tr></thead><tbody>'
+(topDest.length?topDest.map(x=>"<tr><td class=\"mono\">"+esc(maskNum(x.key))+"</td><td>"+x.count+"</td><td>"+nf.format(x.minutes)+"</td><td>"+money4(x.cost)+"</td></tr>").join(""):'<tr><td colspan="4" class="muted">Aucun appel au journal.</td></tr>')
+"</tbody></table></div>"
+'<div class="frow" style="margin-top:1rem"><div><div class="label">Par statut</div>'+Object.keys(statusLabels).filter(k=>statusCounts[k]).map(k=>kv(statusLabels[k],statusCounts[k])).join("")+"</div>"
+'<div><div class="label">Par direction</div>'+kv("Entrants",dirCounts.inbound)+kv("Sortants",dirCounts.outbound)+"</div></div>"
+'<div class="label" style="margin-top:1rem">Par heure</div><div class="hourbars">'+hours.map((n,hr)=>'<i style="height:'+Math.max(4,n/maxHour*100)+'%" title="'+hr+" h : "+n+'"></i>').join("")+'</div><div class="hourlabels">'+hours.map((n,hr)=>"<span>"+(hr%3===0?hr:"")+"</span>").join("")+"</div>";
const f=state.adminFilter,results=filteredCalls();
h+='<h2 style="font-size:15px;margin-top:1.2rem">Recherche dans le journal</h2>'
+'<div class="frow frow3"><div>'+LF+'call-q">Texte</label><input '+FD+'call-q" type="search" placeholder="Numéro, description…" value="'+esc(f.q)+'"></div>'
+'<div>'+LF+'call-status">Statut</label><select '+FD+'call-status">'+[["tout","Tous"],["answered","Répondus"],["noanswer","Sans réponse"],["busy","Occupés"],["failed","Échoués"],["cancelled","Annulés"]].map(([v,l])=>'<option value="'+v+'"'+(f.status===v?" selected":"")+">"+l+"</option>").join("")+"</select></div>"
+'<div>'+LF+'call-direction">Direction</label><select '+FD+'call-direction">'+[["tout","Toutes"],["inbound","Entrants"],["outbound","Sortants"]].map(([v,l])=>'<option value="'+v+'"'+(f.direction===v?" selected":"")+">"+l+"</option>").join("")+"</select></div></div>"
+'<p '+M13+';margin:.8rem 0 0" aria-live="polite">'+results.length+" résultat"+(results.length===1?"":"s")+" sur "+calls.length+"</p>";
if(!results.length)h+='<p '+M14+';margin:.8rem 0 0">'+(calls.length?"Aucun appel ne correspond à cette recherche. Essaie un autre texte ou réinitialise les filtres.":"Aucun appel au journal pour l\'instant.")+"</p>";
h+=results.slice(0,50).map(({call,index})=>{const inbound=call.direction==="inbound";const other=maskNum(callOther(call));
return '<button class="call callbtn" data-call-index="'+index+'"><span class="avatar '+(inbound?"in":"out")+'">'+icon(inbound?"downleft":"upright")+'</span><span style="min-width:0">'+NM+''+esc(other)+"</span> "+statusPill(call.disposition)+''+MT+''+(inbound?"Entrant":"Sortant")+" · "+esc(hmOf(call.date))+" · "+dur(call.durationSeconds)+'</span><span class="desc" style="display:block">'+esc(call.description)+'</span></span><span class="right mono" style="font-weight:700">'+money4(call.total)+"</span></button>"}).join("");
if(results.length>50)h+='<p '+M13+'">50 premiers résultats affichés — affine la recherche pour voir les autres.</p>';
if(state.selectedCall!=null&&calls[state.selectedCall]){const call=calls[state.selectedCall];
h+='<div class="inner" style="margin-top:1rem"><div class="label">Détail de l\'appel</div>'
+kv("Date",esc(call.date))+kv("Direction",call.direction==="inbound"?"Entrant":"Sortant")
+kv("De",esc(maskNum(String(call.callerid||"").replace(/\D/g,""))))+kv("Vers",esc(maskNum(call.destination)))
+kv("Statut",statusPill(call.disposition))+kv("Durée",dur(call.durationSeconds))+kv("Coût",money4(call.total))+kv("Description",esc(call.description))+"</div>"}
h+="</section>";
flush("comparaison");
const idxA=Math.min(Math.max(0,state.compareA||0),Math.max(0,all.length-1));
const idxB=state.compareB==null?all.length-1:Math.min(Math.max(0,state.compareB),Math.max(0,all.length-1));
const photoOpts=sel=>all.map((p,i)=>'<option value="'+i+'"'+(i===sel?" selected":"")+">"+esc(hmOf(p.measuredAt))+" · "+esc(dayLabel(parseDate(p.measuredAt)))+(p.archive?" · archive, valeurs non conservées":" · mesurée")+"</option>").join("");
const pa=all[idxA],pb=all[idxB];
const deltaRow=(l,a,b,fmt)=>{const has=a!=null&&b!=null;const dv=has?b-a:null;return"<tr><td>"+l+"</td><td>"+(a==null?"—":fmt(a))+"</td><td>"+(b==null?"—":fmt(b))+"</td><td>"+(has?(dv>0?"+":"")+fmt(dv):"—")+"</td></tr>"};
h+=''+SEC+'Comparaison de photos</h2>'+FR+'<div>'+LF+'cmp-a">Photo A</label><select '+FD+'cmp-a">'+photoOpts(idxA)+'</select></div>'
+'<div>'+LF+'cmp-b">Photo B</label><select '+FD+'cmp-b">'+photoOpts(idxB)+"</select></div></div>";
if(pa&&pb)h+='<div class="tablewrap"><table class="minitable" style="margin-top:.8rem"><thead><tr><th>Mesure</th><th>A</th><th>B</th><th>Delta B−A</th></tr></thead><tbody>'
+deltaRow("Solde",pa.balance,pb.balance,v=>money(v))
+deltaRow("Appels",pa.calls,pb.calls,v=>nf.format(v))
+deltaRow("Répondus",pa.answered,pb.answered,v=>nf.format(v))
+deltaRow("Minutes",pa.minutes,pb.minutes,v=>nf.format(v))
+deltaRow("Coût",pa.cost,pb.cost,v=>money4(v))
+"</tbody></table></div>";
h+=rewindBlock({balance:d.balance,calls:c.total,answered:c.answered,minutes:c.minutes,cost:c.cost});

const localPs=(Array.isArray(state.localPhotos)?state.localPhotos:[]).slice().reverse();
h+='<h2 style="font-size:15px;margin-top:1.2rem">Photos locales ('+localPs.length+')</h2><p '+M13+';line-height:1.5;margin:0">Chaque mesure vue par ce navigateur est gardée localement (200 max) pour comparer. Supprimer enlève seulement la copie locale — archive et serveur ne sont pas touchés.</p>'
+(localPs.length?localPs.slice(0,10).map(x=>'<div class="spread" style="padding:.45rem 0;border-bottom:1px solid var(--border)"><span '+MF+'12px">'+esc(hmsOf(x.measuredAt))+" · "+esc(dayLabel(parseDate(x.measuredAt)))+'</span><button class="btn danger" style="width:auto;margin:0;padding:.4rem .7rem" data-admin="photo-delete" data-photo-at="'+esc(x.measuredAt)+'">Supprimer</button></div>').join("")+(localPs.length>10?'<p '+M13+'">10 plus récentes affichées.</p>':"")+'<button class="btn danger" data-admin="photos-clear">Supprimer toutes les photos locales</button>':'<p '+M14+'">Aucune photo locale pour l\'instant — elles s\'accumulent à chaque mesure reçue.</p>');
h+="</section>";
flush("notes");
h+=''+SEC+'Notes par numéro</h2><p '+M13+';line-height:1.5;margin:0">Notes locales à ce navigateur; elles s\'affichent aussi dans le détail du numéro.</p>'
+(d.dids||[]).map((x,i)=>''+LF+'note-'+i+'">'+esc(maskNum(x.number))+" · "+esc(city(x))+'</label><textarea '+FD+'note-'+i+'" placeholder="Note sur ce numéro…">'+esc(state.notes[x.number]||"")+'</textarea>'+BB2+'note-save" data-note-index="'+i+'">Enregistrer la note</button>').join("")
+"</section>";
flush("confidentialite");
h+=''+SEC+'Confidentialité</h2><div class="spread"><div style="min-width:0"><b>Masquer les données sensibles</b><div '+M13+';line-height:1.5;margin-top:.3rem">Numéros (4 derniers chiffres gardés), solde, coûts et compte SIP masqués partout. Réglage gardé dans ce navigateur.</div></div><button class="switch'+(state.mask?" on":"")+'" data-admin="mask" role="switch" aria-checked="'+state.mask+'" aria-label="Masquer les données sensibles"><i></i></button></div>'+ES+'';
flush("import");
h+=''+SEC+'Import</h2><p '+M13+';line-height:1.5;margin:0">Charge un fichier data.json exporté pour l\'apercevoir ici même, sans rien envoyer. La dernière photo revient avec le bouton prévu.</p>'
+'<label class="filedrop" for="import-file"><span class="admin-ic">'+icon("download")+'</span><b>Choisir ou déposer un fichier data.json</b><small>JSON seulement · lu localement dans ce navigateur · rien n\'est envoyé à VoIP.ms ni à Vercel</small><span class="fname">'+esc(state.importFileName||"Aucun fichier choisi")+'</span><input class="fileinput" id="import-file" type="file" accept=".json,application/json"></label>'
+(state.imported?''+BB+'import-live">Revenir à la dernière photo</button>':"")
+(state.importMsg?'<div class="adminmsg" aria-live="polite">'+esc(state.importMsg)+"</div>":"")+"</section>"
+''+SEC+'État actuel</h2>'
+kv("Source affichée",state.imported?"aperçu importé (fichier local)":"dernière photo (data.json)")
+kv("Photo mesurée à",hmsOf(d.measuredAt))
+kv("Âge de la photo",ageText().replace(/^photo /,"")||"—")
+kv("Appels dans la photo",String((d.recentCalls||[]).length))
+kv("Numéros dans la photo",String((d.dids||[]).length))
+"</section>"
+''+SEC+'Comment ça marche</h2><ol class="importsteps"><li>Exporte un data.json depuis Admin → Exports.</li><li>Choisis ou dépose le fichier ci-dessus : l\'aperçu remplace l\'affichage, localement seulement.</li><li>Reviens à la dernière photo avec le bouton prévu; les snapshots aux 2 minutes reprennent la main.</li></ol>'+ES+'';
flush("exports");
h+=''+SEC+'Exports</h2><p '+M13+';line-height:1.5;margin:0">Les fichiers contiennent les données réelles, même si elles sont masquées à l\'écran.</p>'
+''+BB+'export-calls">'+icon("download")+' Appels récents (CSV)</button>'
+''+BB+'export-json">'+icon("download")+' Données complètes (JSON)</button>'
+''+BB+'export-history">'+icon("download")+' Historique des photos (CSV)</button>'+ES+'';
flush("audit");
h+=''+SEC+'Journal d\'audit local</h2><p '+M13+';line-height:1.5;margin:0">Actions admin faites dans ce navigateur (100 dernières, gardées localement).</p>';
h+=state.audit.length?state.audit.slice(0,30).map(e=>'<div class="auditrow"><span class="mono muted" style="font-size:12px">'+esc(hmsOf(e.at))+" · "+esc(dayLabel(parseDate(e.at)))+'</span><br><b>'+esc(e.action)+"</b>"+(e.detail?' <span class="muted">— '+esc(e.detail)+"</span>":"")+"</div>").join(""):'<p '+M14+'">Aucune action enregistrée pour l\'instant.</p>';
if(state.audit.length>30)h+='<p '+M13+'">30 dernières affichées; l\'export contient les '+state.audit.length+".</p>";
h+=''+BB+'audit-export">'+icon("download")+' Journal d\'audit (CSV)</button><button class="btn danger" data-admin="audit-clear">Effacer le journal</button>'+ES+'';
flush("securite");
h+=''+SEC+'Verrou admin local</h2><p '+M13+';line-height:1.5;margin:0">NIP optionnel de 4 à 8 chiffres, gardé haché (SHA-256 si le navigateur le permet) dans ce navigateur. Il verrouille la vue Admin pour la session seulement — pas une sécurité serveur, et ça ne protège pas le lien public.</p>';
if(state.pinHash){
h+=''+LF+'pin-current">NIP actuel</label><input '+FD+'pin-current" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8">'
+''+LF+'pin-new">Nouveau NIP</label><input '+FD+'pin-new" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" placeholder="4 à 8 chiffres">'
+''+BB+'pin-change">Changer le NIP</button><button class="btn danger" data-admin="pin-remove">Retirer le NIP</button>';
}else{
h+=''+LF+'pin-new">Nouveau NIP</label><input '+FD+'pin-new" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" placeholder="4 à 8 chiffres">'
+''+LF+'pin-confirm">Confirme le NIP</label><input '+FD+'pin-confirm" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8">'
+''+BB+'pin-set">Activer le verrou</button>';
}
h+=(state.pinMsg?'<div class="adminmsg" aria-live="polite">'+esc(state.pinMsg)+"</div>":"")+"</section>";
flush("diagnostics");
const ua=typeof navigator!=="undefined"&&navigator.userAgent?navigator.userAgent:"—";
const onlineNav=typeof navigator!=="undefined"?(navigator.onLine?"En ligne":"Hors ligne"):"—";
const conn=typeof navigator!=="undefined"?navigator.connection:null;
const vp=typeof window!=="undefined"&&window.innerWidth?window.innerWidth+" × "+window.innerHeight+(window.devicePixelRatio?" · DPR "+nf.format(window.devicePixelRatio):""):"—";
let lsRows="",lsTotal=0;
try{if(typeof localStorage!=="undefined"){for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);const v=localStorage.getItem(k)||"";const bytes=(k.length+v.length)*2;lsTotal+=bytes;lsRows+=kv('<span '+MF+'12px">'+esc(k)+"</span>",fmtBytes(bytes))}}}catch(e){}
const dataBytes=JSON.stringify(d).length;
h+=''+SEC+'Diagnostics</h2>'
+kv("Statut des données",esc(d.status||"—"))
+kv("Mesure",esc(hmsOf(d.measuredAt))+" · "+esc(ageText()))
+kv("Mesure (brut)",'<span '+MF+'12px">'+esc(d.measuredAt)+"</span>")
+kv("Source affichée",state.imported?"aperçu importé":"data.json (photo)")
+kv("Numéros",(d.dids||[]).length)+kv("Appels au journal",calls.length)+kv("Historique",all.length+" horodatages · "+measuredPhotos(all).length+" photo(s) mesurée(s)")
+kv("Dernier fetch",state.lastFetch?esc(hms(state.lastFetch))+(state.lastFetchMs!=null?" · "+state.lastFetchMs+" ms":"")+(state.lastStatus!=null?" · HTTP "+state.lastStatus:""):"pas encore")
+kv("Erreur de fetch",state.lastError?'<span style="color:var(--rose)">'+esc(state.lastError)+"</span>":"aucune")
+kv("Navigateur",onlineNav)
+kv("Connexion",conn?esc([conn.effectiveType,conn.downlink!=null?nf.format(conn.downlink)+" Mb/s":null,conn.rtt!=null?conn.rtt+" ms":null,conn.saveData?"économie de données":null].filter(Boolean).join(" · ")||"—"):"non exposée par ce navigateur")
+kv("Fenêtre",vp)
+kv("Pipeline","VoIP.ms → /api/snapshot (cache 60 s) → ce navigateur, repli data.json (rafraîchissement "+(state.refreshSec?state.refreshSec+" s":"arrêté")+")")
+kv("Fraîcheur",esc(ageText())+(photoStale()?" · photo ancienne":" · dans les temps"))
+kv("Photos locales",(Array.isArray(state.localPhotos)?state.localPhotos.length:0)+" gardée(s) dans ce navigateur")
+kv("Taille des données affichées (payload)",fmtBytes(dataBytes))
+kv("Stockage local (clés)",fmtBytes(lsTotal))
+(lsRows||kv("Clés locales","aucune"))
+kv("Estimation stockage navigateur",state.storageEst?fmtBytes(state.storageEst.usage)+" / "+fmtBytes(state.storageEst.quota):"en cours ou non exposée")
+kv("Agent utilisateur",'<span '+MF+'11px">'+esc(ua.length>90?ua.slice(0,90)+"…":ua)+"</span>")
+''+BB+'test">Tester data.json</button>'
+(state.testResult?'<div class="adminmsg" aria-live="polite">'+esc(state.testResult)+"</div>":"")+"</section>";
flush("reglages");
h+=''+SEC+'Données / suppression</h2><div class="spread" style="flex-wrap:wrap"><span><b>Rafraîchissement auto</b><div '+M13+';margin-top:.3rem">Relit data.json à cet intervalle.</div></span><div class="seg" role="group" aria-label="Intervalle de rafraîchissement">'
+[[15,"15 s"],[30,"30 s"],[60,"60 s"],[0,"Arrêt"]].map(([v,l])=>'<button data-refreshsec="'+v+'" class="'+(state.refreshSec===v?"active":"")+'" aria-pressed='+(state.refreshSec===v)+'>'+l+"</button>").join("")+"</div></div>"
+''+BB+'copy">Copier le lien public</button>'
+'<button class="btn danger" data-admin="reset">Réinitialiser les réglages</button>'
+"<p class=\"muted\" style=\"font-size:13px;line-height:1.5;margin:.8rem 0 0\">Suppression locale seulement : notes, journal, photos locales, NIP et réglages de ce navigateur. Rien côté VoIP.ms ni Vercel.</p>"
+'<button class="btn danger" data-admin="wipe">Supprimer les données locales</button>'
+"</section>";
flush("vue-ensemble");const adminBanner='<div class="banner">Admin local au navigateur : ne change rien côté VoIP.ms ni Vercel et ne protège pas le lien public — quiconque a le lien voit les données non masquées sur son appareil.</div>';
return head+adminSubnav()+(state.adminMsg?'<div class="adminmsg" aria-live="polite" style="margin:0 0 .9rem">'+esc(state.adminMsg)+"</div>":"")+(sections[state.adminSection]||sections["vue-ensemble"])+(state.adminSection==="vue-ensemble"?adminBanner:"")}

function scrollAdminChip(){try{const bar=document.querySelector(".adminnav"),chip=bar&&bar.querySelector(".adminchip.active");if(bar&&chip)bar.scrollLeft=Math.max(0,chip.offsetLeft-(bar.clientWidth-chip.offsetWidth)/2)}catch(e){}maybeAutoCacheInfo();maybeAutoServerLog();maybeAutoSnapHist();maybeAutoRewind()}
/* État du cache chargé tout seul à l'ouverture de la section Système
   quand une session admin existe (même patron que maybeAutoIpStatus) :
   la taille s'affiche sans devoir peser sur le bouton. Une tentative
   automatique par session de page; le bouton reste pour recharger. */
let cacheAutoTried=false;
function maybeAutoCacheInfo(){
  if(state.view!=="admin"||state.adminSection!=="systeme")return;
  if(cacheAutoTried||cacheBusy||cacheInfo)return;
  let pwd="";try{pwd=ssGet(SS_PWD)||""}catch(e){}
  if(!pwd)return;
  cacheAutoTried=true;cacheBusy=true;
  voipmsCall("cache_info",{}).then(r=>{cacheBusy=false;if(r){cacheInfo=r;cacheMsg=""}else cacheMsg=state.voipms.error||"Échec de la lecture du cache.";render()});
}
/* Journal du serveur chargé tout seul à l'ouverture de la section
   Système quand une session admin existe (même patron que
   maybeAutoCacheInfo) : une tentative automatique par session de
   page, silencieuse si elle échoue; le bouton « Actualiser » de la
   carte reste pour recharger et, lui, affiche l'erreur. */
let serverLogAutoTried=false;
function maybeAutoServerLog(){
  if(state.view!=="admin"||state.adminSection!=="systeme")return;
  if(serverLogAutoTried||serverLogBusy||serverLog)return;
  let pwd="";try{pwd=ssGet(SS_PWD)||""}catch(e){}
  if(!pwd)return;
  serverLogAutoTried=true;serverLogBusy=true;
  voipmsCall("server_log",{}).then(r=>{serverLogBusy=false;if(r)serverLog=r;render()});
}

function clearAdminSettings(clearPin){[LS_MASK,LS_REFRESH,LS_THRESH].forEach(lsDel);state.mask=false;state.refreshSec=30;state.thresholds={balance:5,age:5,rate:20,fails:3,projDays:7,flap:3};if(clearPin){lsDel(LS_PIN);state.pinHash="";state.pinUnlocked=false}startRefreshTimer()}
async function handlePin(act){
if(act==="pin-unlock"){const pin=fieldVal("pin-unlock").trim();if(await hashPin(pin)===state.pinHash){state.pinUnlocked=true;if(!lsGet(LS_MODE))state.mode="complet";state.pinMsg="";audit("Déverrouillage admin","")}else{state.pinMsg="NIP incorrect."}render();return}
if(act==="pin-forgot"){if(typeof confirm!=="undefined"&&!confirm("Effacer le NIP et les réglages admin de ce navigateur ?"))return;clearAdminSettings(true);state.pinMsg="";state.adminMsg="NIP et réglages admin effacés de ce navigateur.";audit("Réinitialisation (NIP oublié)","");render();return}
if(act==="pin-set"){const pin=fieldVal("pin-new").trim(),conf=fieldVal("pin-confirm").trim();
if(!/^\d{4,8}$/.test(pin)){state.pinMsg="Le NIP doit avoir de 4 à 8 chiffres.";render();return}
if(pin!==conf){state.pinMsg="Les deux NIP ne correspondent pas.";render();return}
state.pinHash=await hashPin(pin);lsSet(LS_PIN,state.pinHash);state.pinUnlocked=true;state.pinMsg="Verrou admin activé pour les prochaines sessions.";audit("Verrou admin activé","");render();return}
if(act==="pin-change"){const cur=fieldVal("pin-current").trim(),pin=fieldVal("pin-new").trim();
if(await hashPin(cur)!==state.pinHash){state.pinMsg="NIP actuel incorrect.";render();return}
if(!/^\d{4,8}$/.test(pin)){state.pinMsg="Le nouveau NIP doit avoir de 4 à 8 chiffres.";render();return}
state.pinHash=await hashPin(pin);lsSet(LS_PIN,state.pinHash);state.pinMsg="NIP changé.";audit("NIP admin changé","");render();return}
if(act==="pin-remove"){const cur=fieldVal("pin-current").trim();
if(await hashPin(cur)!==state.pinHash){state.pinMsg="NIP actuel incorrect.";render();return}
state.pinHash="";lsDel(LS_PIN);state.pinMsg="Verrou admin retiré.";audit("Verrou admin retiré","");render();return}
}

/* Dispatch des clics data-admin : le script principal délègue
   ici dès qu'un bouton [data-admin] est cliqué (le module est
   alors chargé, ou chargé à la demande pour la bannière import). */
function handleAdminAction(act,adm){
if(act==="mask"){state.mask=!state.mask;lsSet(LS_MASK,state.mask?"1":"0");state.adminMsg=state.mask?"Données sensibles masquées.":"Données sensibles affichées.";audit(state.mask?"Masquage activé":"Masquage désactivé","");render()}
else if(act==="export-calls")exportData("calls");
else if(act==="export-json")exportData("json");
else if(act==="export-history")exportData("history");
else if(act==="test")testData();
else if(act==="copy")copyLink();
else if(act==="thresholds-save"){const b=Number(fieldVal("th-balance")),a=Number(fieldVal("th-age")),r=Number(fieldVal("th-rate")),f=Number(fieldVal("th-fails")),p=Number(fieldVal("th-proj")),fl=Number(fieldVal("th-flap"));
if(!isFinite(b)||b<0||!isFinite(a)||a<1||!isFinite(r)||r<0||r>100||!isFinite(f)||f<1||!isFinite(p)||p<1||!isFinite(fl)||fl<1){state.adminMsg="Seuils invalides : vérifie les valeurs.";render();return}
state.thresholds={balance:b,age:a,rate:r,fails:f,projDays:p,flap:fl};lsSet(LS_THRESH,JSON.stringify(state.thresholds));state.adminMsg="Seuils d'alerte enregistrés.";audit("Seuils d'alerte modifiés","solde "+b+" $, âge "+a+" min, taux "+r+" %, échecs "+f+", projection "+p+" j, chutes "+fl);render()}
else if(act==="note-save"){const idx=Number(adm.dataset.noteIndex);const num=((state.data&&state.data.dids)||[])[idx]&&state.data.dids[idx].number;if(!num)return;const txt=fieldVal("note-"+idx);if(txt.trim())state.notes[num]=txt;else delete state.notes[num];lsSet(LS_NOTES,JSON.stringify(state.notes));state.adminMsg="Note enregistrée pour •••-"+String(num).slice(-4)+".";audit("Note enregistrée","numéro •••-"+String(num).slice(-4));render()}
else if(act==="audit-export"){const rows=[["at","action","detail"]].concat(state.audit.map(x=>[x.at,x.action,x.detail]));downloadFile("journal-audit.csv",rows.map(r=>r.map(csvCell).join(",")).join("\n"),"text/csv;charset=utf-8");state.adminMsg="Journal d'audit téléchargé ("+state.audit.length+" entrées).";audit("Export","journal d'audit CSV");render()}
else if(act==="photo-delete"){const at=adm.dataset.photoAt;state.localPhotos=(state.localPhotos||[]).filter(x=>x.measuredAt!==at);lsSet(LS_PHOTOS,JSON.stringify(state.localPhotos));state.adminMsg="Photo locale supprimée.";audit("Photo locale supprimée",at);render()}
else if(act==="photos-clear"){if(typeof confirm!=="undefined"&&!confirm("Supprimer toutes les photos locales de ce navigateur ?"))return;state.localPhotos=[];lsSet(LS_PHOTOS,"[]");state.adminMsg="Photos locales supprimées.";audit("Photos locales supprimées","");render()}
else if(act==="audit-clear"){state.audit=[];lsSet(LS_AUDIT,"[]");state.adminMsg="Journal d'audit effacé.";render()}
else if(act==="import-live"){state.imported=false;state.importMsg="";if(state.liveBackup){state.data=state.liveBackup;state.liveBackup=null;render()}audit("Retour à la dernière photo","");load(true)}
else if(act==="voipms-disconnect"){ssDel(SS_PWD);ipAutoTried=false;state.voipms=Object.assign(voipmsInit(),{msg:"Mot de passe oublié pour cette session."});audit("VoIP.ms admin","déconnexion session");render()}
else if(act==="voipms-connect"){vLoad("status",{},"status","Compte VoIP.ms chargé.")}
else if(act==="voipms-cdr"){vLoad("cdr",{},"cdr","CDR du jour chargé.")}
else if(act==="voipms-sms-toggle"){const did=adm.dataset.did,enable=adm.dataset.enable==="1";
if(typeof confirm!=="undefined"&&!confirm((enable?"Activer":"Désactiver")+" le SMS pour "+fmtNum(did)+" ?"))return;
voipmsCall("set_sms",{did:did,enable:enable}).then(r=>{if(r){state.voipms.msg="SMS "+(enable?"activé":"désactivé")+" pour "+fmtNum(did)+".";audit("VoIP.ms SMS "+(enable?"activé":"désactivé"),"•••-"+did.slice(-4));return voipmsCall("status",{})}return null}).then(r=>{if(r)state.voipms.status=r;render()})}
else if(act==="voipms-routing"){const did=adm.dataset.did,routing=fieldVal("voipms-routing-"+adm.dataset.index).trim();
if(typeof confirm!=="undefined"&&!confirm("Changer le routing de "+fmtNum(did)+" vers "+routing+" ?"))return;
voipmsCall("set_routing",{did:did,routing:routing}).then(r=>{if(r){state.voipms.msg="Routing appliqué pour "+fmtNum(did)+".";audit("VoIP.ms routing","•••-"+did.slice(-4)+" → "+routing);return voipmsCall("status",{})}return null}).then(r=>{if(r)state.voipms.status=r;render()})}
else if(act==="voipms-pop"){const did=adm.dataset.did,pop=fieldVal("voipms-pop-"+adm.dataset.index).trim();
if(typeof confirm!=="undefined"&&!confirm("Changer le POP de "+fmtNum(did)+" pour "+pop+" ?"))return;
voipmsCall("set_pop",{did:did,pop:pop}).then(r=>{if(r){state.voipms.msg="POP appliqué pour "+fmtNum(did)+".";audit("VoIP.ms POP","•••-"+did.slice(-4)+" → "+pop);return voipmsCall("status",{})}return null}).then(r=>{if(r)state.voipms.status=r;render()})}
else if(act==="voipms-send"){const did=fieldVal("voipms-sms-from"),dst=fieldVal("voipms-sms-dst").trim(),message=fieldVal("voipms-sms-msg");
if(typeof confirm!=="undefined"&&!confirm("Envoyer ce SMS de "+fmtNum(did)+" à "+fmtNum(dst)+" ?\n\n"+message))return;
voipmsCall("send_sms",{did:did,dst:dst,message:message}).then(r=>{if(r){smsPrefillMsg="";state.voipms.msg="SMS envoyé à "+fmtNum(dst)+".";audit("VoIP.ms SMS envoyé","vers •••-"+dst.slice(-4))}render()})}
else if(act==="voipms-sms-history"){smsF={did:fieldVal("voipms-sms-hist-did"),q:fieldVal("voipms-sms-q").trim(),days:Number(fieldVal("voipms-sms-days"))||90,page:1,size:Number(fieldVal("voipms-sms-size"))||20};lsSet(LS_SMSF,JSON.stringify(smsF));loadSms()}
else if(act==="voipms-sms-page"){smsF.page=Math.max(1,smsF.page+(Number(adm.dataset.delta)||0));lsSet(LS_SMSF,JSON.stringify(smsF));loadSms()}
else if(act==="voipms-sms-goto"){const maxP=(state.voipms.smsHist&&state.voipms.smsHist.pages)||1;smsF.page=Math.min(Math.max(1,Number(adm.dataset.page)||1),maxP);lsSet(LS_SMSF,JSON.stringify(smsF));loadSms()}
else if(act==="voipms-sms-csv"){voipmsCall("sms",Object.assign({days:smsF.days,query:smsF.q,format:"csv"},smsF.did?{did:smsF.did}:{})).then(r=>{if(r&&typeof r.csv==="string"){downloadFile("sms-filtres.csv","\ufeff"+r.csv,"text/csv;charset=utf-8");state.voipms.msg="Export SMS téléchargé ("+r.count+" lignes"+(r.truncated?", tronqué à 5 000 — plafond serveur":"")+")"}render()})}
else if(act==="voipms-transactions-csv"){voipmsCall("transactions",{format:"csv"}).then(r=>{if(r&&typeof r.csv==="string"){downloadFile("transactions.csv","\ufeff"+r.csv,"text/csv;charset=utf-8");state.voipms.msg="Export transactions téléchargé ("+r.count+" lignes"+(r.truncated?", tronqué à 5 000 — plafond serveur":"")+")"}render()})}
else if(act==="voipms-voicemails"){vLoad("voicemails",{},"voicemails","Boîtes vocales chargées.")}
else if(act==="voipms-vm-messages"){const mb=adm.dataset.mailbox;vLoad("voicemail_messages",{mailbox:mb},"vmMessages","Messages vocaux chargés.")}
else if(act==="voipms-vm-mark"){const mb=adm.dataset.mailbox,folder=adm.dataset.folder,num=adm.dataset.num,listened=adm.dataset.listened==="1";
if(typeof confirm!=="undefined"&&!confirm("Marquer ce message comme "+(listened?"écouté":"non écouté")+" ?"))return;
voipmsCall("voicemail_mark",{mailbox:mb,folder:folder,message_num:Number(num),listened:listened}).then(r=>{if(r){state.voipms.msg="Message marqué.";return voipmsCall("voicemail_messages",{mailbox:mb})}return null}).then(r=>{if(r)state.voipms.vmMessages=r;render()})}
else if(act==="voipms-vm-delete-all"){const mb=adm.dataset.mailbox;
if(typeof confirm!=="undefined"&&!confirm("Effacer TOUS les messages de la boîte "+fmtNum(mb)+" ? C'est irréversible."))return;
voipmsCall("voicemail_delete_all",{mailbox:mb,confirm:mb}).then(r=>{if(r){state.voipms.msg="Boîte vocale vidée.";state.voipms.vmMessages=null}render()})}
else if(act==="voipms-recordings"){vLoad("recordings",{},"recordings","Enregistrements chargés.")}
else if(act==="voipms-transactions"){vLoad("transactions",{},"transactions","Transactions chargées.")}
else if(act==="voipms-directory"){vLoad("directory",{},"directory","Configuration chargée.")}
else if(act==="voipms-ip-status"){voipmsCall("ip_status",{}).then(r=>{if(r){state.voipms.ipStatus=r;state.voipms.ipCheckedAt=Date.now();state.voipms.msg="État de la liste blanche vérifié."}render()})}
else if(act==="voipms-aws"){awsBusy=true;render();voipmsCall("ip_status",{ranges:1}).then(r=>{awsBusy=false;if(r&&Array.isArray(r.awsRanges)&&r.awsRanges.length){awsRanges=r.awsRanges;awsSource=String(r.awsSource||"");awsErr=""}else awsErr="Le serveur ne renvoie pas encore la liste des plages.";render()})}
else if(act==="voipms-cache-load"){cacheBusy=true;render();voipmsCall("cache_info",{}).then(r=>{cacheBusy=false;if(r){cacheInfo=r;cacheMsg=""}else cacheMsg=state.voipms.error||"Échec de la lecture du cache.";render()})}
else if(act==="voipms-cache-purge-cdr"||act==="voipms-cache-purge-all"){const scope=act==="voipms-cache-purge-all"?"all":"cdrrange";if(typeof confirm!=="undefined"&&!confirm(scope==="all"?"Purger TOUT le cache serveur ? Il se remplira tout seul au besoin.":"Purger les plages CDR préchargées ? Elles se rechargeront à la prochaine demande."))return;voipmsCall("cache_purge",{scope:scope}).then(r=>{if(r){cacheMsg="Purge : "+r.deleted+" clé(s) supprimée(s).";cacheInfo=null;voipmsCall("cache_info",{}).then(i=>{if(i)cacheInfo=i;render()})}else cacheMsg="Échec de la purge.";render()})}
else if(act==="voipms-cache-settings-save"){const gv=id=>{const el=document.getElementById(id);return el?Number(el.value):NaN};voipmsCall("cache_settings_set",{cdrrange_days:gv("sys-cdrrange"),calls_ttl_s:gv("sys-calls"),stale_ttl_s:gv("sys-stale"),snap_history_days:gv("sys-snaphist")}).then(r=>{if(r&&r.settings){if(cacheInfo)cacheInfo.settings=r.settings;cacheMsg=r.available===false?"Redis injoignable : réglages non enregistrés.":"Réglages enregistrés — déjà en vigueur."}else cacheMsg="Échec de l'enregistrement des réglages.";render()})}
else if(act==="snaphist-refresh"){snapHistBusy=true;render();voipmsCall("snapshot_history_list",{limit:1}).then(r=>{snapHistBusy=false;if(r)snapHistInfo=r;render()})}
else if(act==="rewind-load"){rewindLoad()}
else if(act==="rewind-pick"){const p=rewindPoints().find(q=>q.id===adm.dataset.rewindId);if(!p){render()}
else if(p.source==="local"){const x=(Array.isArray(state.localPhotos)?state.localPhotos:[]).find(y=>y&&y.measuredAt===p.measuredAt);if(x){rewindSel=rewindLocalSel(x);rewindSelKey=p.id;rewindSelAt=null;rewindMsg=""}else rewindMsg="Photo locale introuvable (peut-être supprimée).";render()}
else{rewindBusy=true;rewindMsg="";render();voipmsCall("snapshot_history_get",{at:p.serverAt}).then(r=>{rewindBusy=false;if(r&&r.found&&r.data){rewindSel=r.data;rewindSelKey=p.id;rewindSelAt=r.at;rewindMsg=""}else rewindMsg="Photo introuvable dans l'historique (peut-être purgée par la rétention).";render()})}}
else if(act==="rewind-clear"){rewindSel=null;rewindSelAt=null;rewindSelKey=null;rewindMsg="";render()}
else if(act==="voipms-archive-warm"){archiveBusy=true;archiveMsg="";render();voipmsCall("archive_warm",{}).then(r=>{archiveBusy=false;if(r&&Array.isArray(r.chunks)){const ch=r.chunks;const total=r.totalRows!=null?Number(r.totalRows):ch.reduce((a,c)=>a+(Number(c.rows)||0),0);archiveMsg="Archivage terminé : "+ch.length+" tranche"+(ch.length>1?"s":"")+" de mois · "+total+" appel"+(total>1?"s":"")+" archivé"+(total>1?"s":"")+(ch.length?" · période "+ch[0].from+" → "+ch[ch.length-1].to:"")+(r.days!=null?" · gardées "+r.days+" jours":"")+".";cacheInfo=null;voipmsCall("cache_info",{}).then(i=>{if(i)cacheInfo=i;render()})}else{archiveMsg="Échec de l'archivage : le serveur n'a pas renvoyé le résumé attendu.";render()}})}
else if(act==="voipms-sms-archive-warm"){archiveSmsBusy=true;archiveSmsMsg="";render();voipmsCall("sms_archive_warm",{}).then(r=>{archiveSmsBusy=false;if(r&&Array.isArray(r.chunks)){const ch=r.chunks;const total=r.totalRows!=null?Number(r.totalRows):ch.reduce((a,c)=>a+(Number(c.rows)||0),0);archiveSmsMsg="Archivage terminé : "+total+" SMS archivé"+(total>1?"s":"")+" en "+ch.length+" tranche"+(ch.length>1?"s":"")+" de mois"+(ch.length?" · période "+ch[0].from+" → "+ch[ch.length-1].to:"")+(r.days!=null?" · gardés "+r.days+" jours":"")+".";cacheInfo=null;voipmsCall("cache_info",{}).then(i=>{if(i)cacheInfo=i;render()})}else{archiveSmsMsg=state.voipms.error||"Échec de l'archivage des SMS : le serveur n'a pas renvoyé le résumé attendu.";render()}})}
else if(act==="voipms-tx-archive-warm"){archiveTxBusy=true;archiveTxMsg="";render();voipmsCall("transactions_archive_warm",{}).then(r=>{archiveTxBusy=false;if(r&&Array.isArray(r.chunks)){const ch=r.chunks;const total=r.totalRows!=null?Number(r.totalRows):ch.reduce((a,c)=>a+(Number(c.rows)||0),0);archiveTxMsg="Archivage terminé : "+total+" transaction"+(total>1?"s":"")+" archivée"+(total>1?"s":"")+" en "+ch.length+" tranche"+(ch.length>1?"s":"")+" de mois"+(ch.length?" · période "+ch[0].from+" → "+ch[ch.length-1].to:"")+(r.days!=null?" · gardées "+r.days+" jours":"")+".";cacheInfo=null;voipmsCall("cache_info",{}).then(i=>{if(i)cacheInfo=i;render()})}else{archiveTxMsg=state.voipms.error||"Échec de l'archivage des transactions : le serveur n'a pas renvoyé le résumé attendu.";render()}})}
else if(act==="voipms-server-log-refresh"){serverLogBusy=true;serverLogMsg="";render();voipmsCall("server_log",{}).then(r=>{serverLogBusy=false;if(r){serverLog=r;serverLogMsg=""}else serverLogMsg=state.voipms.error||"Échec de la lecture du journal.";render()})}
else if(act==="ip-copy"){const ip=adm.dataset.ip||"";const copied=()=>{state.voipms.msg="IP copiée : "+ip;render()};const failed=()=>{state.voipms.msg="Copie impossible ici — copie l'IP à la main.";render()};if(typeof navigator!=="undefined"&&navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(ip).then(copied).catch(failed);else failed()}
else if(act.startsWith("pin-"))handlePin(act);
else if(act==="reset"){clearAdminSettings();state.adminMsg="Réglages réinitialisés.";audit("Réinitialisation des réglages","");render()}
else if(act==="wipe"){if(typeof confirm!=="undefined"&&!confirm("Supprimer notes, journal, photos, NIP et réglages de ce navigateur ?"))return;[LS_NOTES,LS_AUDIT,LS_PHOTOS].forEach(lsDel);state.notes={};state.audit=[];state.localPhotos=[];clearAdminSettings(true);state.pinUnlocked=false;state.adminMsg="Données locales supprimées.";render()}
}

/* Envoi SMS programmatique pour le mini-script du module
   Téléphone : MÊME mécanisme que le bouton « Envoyer le SMS »
   (voipmsCall → action serveur send_sms), sans le confirm()
   — l'exécution automatique des scripts a été décidée par
   Jean-Martin (2026-12-12, « arrêt les restrictions »).
   Retourne un résultat structuré pour que l'appelant
   journalise le vrai résultat, y compris l'erreur renvoyée
   par le serveur (ex. invalid_dst, lu dans state.voipms.error
   que voipmsCall vient d'écrire). */
async function sendSms(did,dst,message){
  const r=await voipmsCall("send_sms",{did:did,dst:dst,message:message});
  if(r){audit("VoIP.ms SMS envoyé (script)","vers •••-"+String(dst).slice(-4));return{ok:true,result:r}}
  const err=String(state.voipms.error||"échec inconnu").replace(/^Erreur \d+ : /,"");
  return{ok:false,error:err};
}
window.GWAdmin={viewAdmin:viewAdminImpl,scrollAdminChip:scrollAdminChip,maybeAutoIpStatus:maybeAutoIpStatus,handle:handleAdminAction,handlePin:handlePin,smsViewFilters:smsViewFilters,applySmsView:applySmsView,prefillSmsDst:prefillSmsDst,prefillSmsMsg:prefillSmsMsg,sendSms:sendSms};
