"use strict";
/* Good won — module « Bilan d'essai Siperb » (trial.js), chargé à
   la demande par index.html (Phase 5, P5-8). Carte dans Santé :
   où en est l'essai du téléphone navigateur (commencé le
   2026-12-11, décision à une semaine, ~2026-12-18). Sources,
   toutes existantes : le journal local des appels navigateur
   (goodone.phone.callLog — ce sont les appels du sous-compte
   d'essai 589344_gwphone, passés via ce navigateur), croisé avec
   le fil public d'activité (le CDR de VoIP.ms), et le carnet de
   chutes local. La carte Décision écrit les trois issues au
   complet et ne déclenche RIEN : la décision reste à Jean-Martin.
   Expose window.GWTrial = { mount, summary } ; le retrait du
   fichier laisse le tableau intact. */
(function(){
const TRIAL_START="2026-12-11";
const TRIAL_DAYS=7;
let actEvents=null, actBusy=false, actStamp="", actFailed=false;

function numKeyOf(s){const d=String(s||"").replace(/\D/g,"");return d.length>10?d.slice(-10):d}

function todayStr(){
  const m=state.data&&state.data.measuredAt;
  if(m&&/^\d{4}-\d{2}-\d{2}/.test(String(m)))return String(m).slice(0,10);
  const d=new Date();
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
}
function elapsedDays(){
  const n=Math.round((Date.parse(todayStr())-Date.parse(TRIAL_START))/864e5);
  return isFinite(n)?Math.max(0,n):0;
}

function trialCallLog(){
  try{
    if(window.GWPhone&&typeof window.GWPhone.callLog==="function")return window.GWPhone.callLog()||[];
  }catch(e){}
  try{
    const raw=localStorage.getItem("goodone.phone.callLog");
    const l=raw?JSON.parse(raw):[];
    return Array.isArray(l)?l:[];
  }catch(e){return []}
}

function median(xs){
  if(!xs.length)return null;
  const s=xs.slice().sort((a,b)=>a-b);
  const m=s.length>>1;
  return s.length%2?s[m]:(s[m-1]+s[m])/2;
}

/* Croisement CDR : une entrée du journal navigateur est
   « confirmée » si le fil d'activité (CDR VoIP.ms, 7 jours)
   contient un appel du même numéro, dans le même sens, à
   ± 15 minutes. Aucune confirmation inventée : sans fil, on
   dit que le croisement est indisponible. */
function cdrMatchCount(log,events){
  if(!events)return null;
  const calls=events.filter(e=>e&&e.kind==="call");
  let n=0;
  for(const e of log){
    const t=Date.parse(e.at);
    if(!isFinite(t))continue;
    const key=numKeyOf(e.number);
    if(key.length<7)continue;
    const hit=calls.some(c=>{
      const ct=parseDate(c.date);
      if(!ct||Math.abs(ct.getTime()-t)>15*6e4)return false;
      if(e.dir==="in")return c.direction==="inbound"&&numKeyOf(c.callerid)===key;
      return c.direction==="outbound"&&numKeyOf(c.destination)===key;
    });
    if(hit)n++;
  }
  return n;
}

function summary(){
  const elapsed=elapsedDays();
  const startMs=Date.parse(TRIAL_START+"T05:00:00Z");
  const log=trialCallLog().filter(e=>e&&Date.parse(e.at)>=startMs);
  const answered=log.filter(e=>e.result==="answered");
  const rtts=answered.map(e=>e.quality&&e.quality.rttMs).filter(v=>typeof v==="number"&&isFinite(v));
  const codecs=[];
  for(const e of log){
    const c=e.quality&&e.quality.codec;
    if(c&&!codecs.includes(c))codecs.push(c);
  }
  let drops={n:0,ms:0};
  try{
    const d7=drops7d();
    drops={n:d7.length,ms:d7.reduce((s,d)=>{const f=parseDate(d.from);const t=d.to?parseDate(d.to):new Date();return f?s+Math.max(0,(t||new Date())-f):s},0)};
  }catch(e){}
  return {
    elapsed:elapsed,
    day:Math.min(elapsed+1,TRIAL_DAYS),
    decisionDue:elapsed>=TRIAL_DAYS,
    calls:log.length,
    answered:answered.length,
    missed:log.filter(e=>e.result==="missed"||e.result==="rejected").length,
    failed:log.filter(e=>e.result==="failed").length,
    medianRtt:median(rtts),
    codecs:codecs,
    cdrConfirmed:cdrMatchCount(log,actEvents),
    drops:drops
  };
}

function html(){
  const s=summary();
  let h='<section class="card"><h2>Essai téléphone — '+(s.decisionDue?"une semaine écoulée":"jour "+s.day+" sur "+TRIAL_DAYS)+'</h2>';
  h+='<p class="muted" style="font-size:13.5px;line-height:1.55;margin:.2rem 0 .6rem">Essai Siperb commencé le ven. 11 déc. 2026 (sous-compte jetable 589344_gwphone). Chiffres de ce navigateur, croisés avec le CDR quand il répond.</p>';
  h+='<div class="stats3">'
    +ST("Appels navigateur",s.calls)
    +ST("Réussis",s.answered)
    +ST("Confirmés au CDR",actBusy?"…":s.cdrConfirmed==null?"—":s.cdrConfirmed)
    +"</div>";
  h+='<p class="muted" style="font-size:13px;line-height:1.55;margin:.6rem 0 0">'
    +"Manqués/refusés : "+s.missed+" · Échoués : "+s.failed
    +(s.medianRtt!=null?" · RTT réseau médian : "+Math.round(s.medianRtt)+" ms (mesures reçues pendant les appels)":" · Aucune mesure de qualité reçue pour l'instant")
    +(s.codecs.length?" · Codec négocié : "+esc(s.codecs.join(", ")):"")
    +"<br>Chutes de ligne (7 j, ce navigateur) : "+s.drops.n+(s.drops.n?" — "+esc(fmtDur(s.drops.ms))+" au total":"")
    +(actFailed?'<br>Croisement CDR indisponible (le serveur n\'a pas répondu) : les compteurs ci-dessus sont ceux du journal local seulement.':"")
    +"</p>";
  h+='<div style="margin-top:.7rem;padding:.6rem .7rem;border:1px solid #1d2c4d;border-radius:10px"><b style="font-size:14px">Étape 4 — test des appels entrants, pas encore fait</b>'
    +'<p class="muted" style="font-size:13px;line-height:1.55;margin:.35rem 0 0">Le groupe de sonnerie « GW test entrant » (153153) est prêt et aucun numéro ne pointe dessus : zéro effet tant qu\'on ne bascule pas. Le test se fait en direct avec Jean-Martin : pointer le 873-473-0882 vers le groupe, passer les 3 appels test (répondre dans le navigateur, répondre dans Acrobits, laisser sonner), puis retour arrière en ~30 s si ça dégrade.</p>'
    +'<div style="margin-top:.45rem"><button class="linkbtn" data-view="telephone">Ouvrir le panneau Téléphone</button></div></div>';
  if(s.decisionDue){
    h+='<div style="margin-top:.7rem;padding:.6rem .7rem;border:1px solid #f5b84c;border-radius:10px"><b style="font-size:14px">Décision — la semaine d\'essai est écoulée</b>'
      +'<p style="font-size:13.5px;line-height:1.6;margin:.4rem 0 0">Trois portes, chiffres ci-dessus à l\'appui. Rien n\'est déclenché par cette carte : la décision se prend avec Jean-Martin.</p>'
      +'<p style="font-size:13.5px;line-height:1.6;margin:.35rem 0 0"><b>1. Promouvoir</b> — remplacer Siperb par une passerelle auto-hébergée (~5 $/mois) : son « go » de dépense est requis avant tout.<br>'
      +'<b>2. Garder Siperb</b> — 0 $, on continue tel quel, le sous-compte d\'essai reste en place.<br>'
      +'<b>3. Détruire</b> — supprimer le sous-compte 589344_gwphone : fin de l\'essai, le téléphone navigateur s\'éteint avec lui.</p></div>';
  }else{
    h+='<p class="muted" style="font-size:13px;margin:.6rem 0 0">Décision le '+esc(dayLabel(new Date(2026,11,11+TRIAL_DAYS)))+" : promouvoir (passerelle ~5 $/mois, son « go » requis), garder Siperb (0 $) ou détruire le sous-compte. La carte Décision apparaîtra ici ce jour-là.</p>";
  }
  return h+"</section>";
}

function mount(el){
  const slot=el||document.querySelector('[data-mod="trial.js|GWTrial"]');
  if(!slot)return;
  slot.innerHTML=html();
  maybeLoadActivity();
}

function maybeLoadActivity(){
  if(actBusy)return;
  const stamp=state.data?state.data.measuredAt:"";
  if((actEvents||actFailed)&&stamp===actStamp)return;
  if(state.actD&&Array.isArray(state.actD.events)){
    actEvents=state.actD.events;actStamp=stamp;mount();return;
  }
  actBusy=true;
  publicAction("public_activity",{}).then(res=>{
    actBusy=false;
    if(res&&Array.isArray(res.events)){
      actEvents=res.events;actFailed=false;
      actStamp=state.data?state.data.measuredAt:"";
      mount();
    }else{actFailed=true;actStamp=stamp;mount()}
  }).catch(()=>{actBusy=false;actFailed=true;actStamp=stamp;mount()});
}

window.GWTrial={mount:mount,summary:summary};
})();
