"use strict";
/* Good won — module « Centre d'attention » (attention.js), chargé
   à la demande par index.html (Phase 5, P5-5 + P5-4). Pastille
   dans le héros de l'Aperçu : le compte seulement. La feuille
   « Ce qui demande attention » regroupe uniquement ce qui existe
   déjà : les alertes admin (alertList du script principal, ou
   alertEvalAll si admin.js est chargé), la chute en cours, le
   solde bas et la photo vieillissante (deux des alertes), et les
   manqués non retournés (P5-4). Aucune source inventée.
   Expose window.GWAttention = { mount, items, missedUnreturned } ;
   le retrait du fichier laisse le tableau intact. */
(function(){
let open=false, showMissed=false;
let actEvents=null, actBusy=false, actStamp="", actTried="";

function numKeyOf(s){const d=String(s||"").replace(/\D/g,"");return d.length>10?d.slice(-10):d}

/* P5-4 — Manqués non retournés. Un entrant « missed » ou « failed »
   est retourné si, APRÈS lui, un appel réussi a eu lieu avec le
   même numéro (sortant répondu vers lui, ou entrant répondu de
   lui). Marque « chute » quand le manqué tombe dans une fenêtre
   du carnet de chutes local (knownDrops). Seuls les appels que
   VoIP.ms a enregistrés existent ici — le fil public couvre
   7 jours ; un retour fait hors VoIP.ms n'y apparaît pas. */
function missedUnreturned(events){
  const calls=(events||[]).filter(e=>e&&e.kind==="call");
  let wins=[];
  try{
    wins=(knownDrops()||[]).map(d=>({from:parseDate(d.from),to:d.to?parseDate(d.to):null,raw:d})).filter(w=>w.from);
  }catch(e){wins=[]}
  const out=[];
  for(const ev of calls){
    if(ev.direction!=="inbound")continue;
    if(ev.status!=="missed"&&ev.status!=="failed")continue;
    const key=numKeyOf(ev.callerid);
    if(key.length<7)continue;
    const t=parseDate(ev.date);
    if(!t)continue;
    const returned=calls.some(o=>{
      if(o===ev||o.status!=="answered")return false;
      const ot=parseDate(o.date);
      if(!ot||ot.getTime()<=t.getTime())return false;
      if(o.direction==="outbound")return numKeyOf(o.destination)===key;
      if(o.direction==="inbound")return numKeyOf(o.callerid)===key;
      return false;
    });
    if(returned)continue;
    let drop=null;
    for(const w of wins){
      const to=w.to||new Date();
      if(t>=w.from&&t<=to){drop=w.raw;break}
    }
    out.push({ev:ev,at:t,drop:drop});
  }
  out.sort((a,b)=>b.at-a.at);
  return out.slice(0,20);
}

function adminAlerts(){
  try{
    const all=(typeof alertEvalAll==="function")?alertEvalAll():alertList();
    return (all||[]).filter(a=>a&&!a.ok);
  }catch(e){return []}
}
const ALERT_GO={balance:"apercu",age:"apercu",rate:"appels",fails:"appels",proj:"sante",flap:"sante"};

function buildItems(){
  const items=[];
  const d=state.data;
  if(!d)return items;
  if(d.account&&!d.account.registered){
    const ds=downSince();
    items.push({sev:"bad",text:"Ligne désenregistrée"+(ds?" depuis "+hms(ds):"")+" — les appels entrants ne sonnent pas.",view:"sante",go:"Voir la santé"});
  }
  if(actEvents){
    const n=missedUnreturned(actEvents).length;
    if(n)items.push({sev:"warn",text:n+" manqué"+(n>1?"s":"")+" non retourné"+(n>1?"s":"")+" sur 7 jours",missed:true,go:showMissed?"Masquer la liste":"Voir la liste"});
  }
  for(const a of adminAlerts()){
    items.push({sev:"warn",text:a.text,view:ALERT_GO[a.key]||"admin",go:"Ouvrir"});
  }
  return items;
}

function missedListHTML(){
  const mu=missedUnreturned(actEvents||[]);
  if(!mu.length)return '<p class="muted" style="font-size:13.5px;margin:.5rem 0 0">Aucun manqué non retourné sur les 7 derniers jours.</p>';
  let h='<div style="margin-top:.3rem">'+mu.map(m=>{
    const ev=m.ev;
    let line='<div style="padding:.5rem 0;border-top:1px solid #1d2c4d"><div style="font-size:14px"><b>'+actLabel(ev)+'</b> '+actPill(ev)+'</div>'
      +'<div class="muted" style="font-size:12.5px;margin-top:.15rem">'+esc(dayLabel(m.at))+" · "+esc(hm(m.at))+(ev.cause?" · "+esc(ev.cause):"")+'</div>';
    if(m.drop){
      const df=parseDate(m.drop.from);
      line+='<div style="font-size:12.5px;margin-top:.2rem;color:#f5b84c">Manqué pendant la chute de '+esc(hm(df))+(m.drop.to?"":" (en cours)")+'</div>';
    }
    line+=callTextBtnsHTML(actDigits(ev))+"</div>";
    return line;
  }).join("")+"</div>";
  h+='<p class="muted" style="font-size:12px;line-height:1.5;margin:.5rem 0 0">Définition : retourné = un appel réussi avec ce numéro après le manqué (sortant répondu, ou entrant répondu de ce numéro). Seuls les appels enregistrés chez VoIP.ms sont comptés.</p>';
  return h;
}

function html(){
  const items=buildItems();
  if(!items.length)return "";
  let h='<div style="margin-top:.7rem"><button class="pill amber" data-attn-toggle aria-expanded="'+open+'" style="cursor:pointer">Attention · '+items.length+"</button>";
  if(open){
    h+='<div style="margin-top:.55rem"><div class="label">Ce qui demande attention</div>'
      +items.map(it=>'<div style="font-size:13.5px;margin:.45rem 0"><span class="pill '+(it.sev==="bad"?"rose":"amber")+'">'+(it.sev==="bad"?"Problème":"À voir")+'</span> '+esc(it.text)
        +(it.missed?' <button class="linkbtn" data-attn-missed>'+esc(it.go)+"</button>"
                   :' <button class="linkbtn" data-view="'+it.view+'">'+esc(it.go)+"</button>")
        +"</div>").join("");
    if(showMissed)h+=missedListHTML();
    h+="</div>";
  }
  return h+"</div>";
}

function mount(el){
  const slot=el||document.querySelector('[data-mod="attention.js|GWAttention"]');
  if(!slot)return;
  slot.innerHTML=html();
  maybeLoadActivity();
}

function maybeLoadActivity(){
  if(actBusy)return;
  const stamp=state.data?state.data.measuredAt:"";
  if(actEvents&&stamp===actStamp)return;
  if(state.actD&&Array.isArray(state.actD.events)){
    actEvents=state.actD.events;actStamp=stamp;mount();return;
  }
  if(stamp&&actTried===stamp)return;
  actBusy=true;actTried=stamp;
  publicAction("public_activity",{}).then(res=>{
    actBusy=false;
    if(res&&Array.isArray(res.events)){
      actEvents=res.events;
      actStamp=state.data?state.data.measuredAt:"";
      mount();
    }else{actStamp=stamp}
  }).catch(()=>{actBusy=false;actStamp=stamp});
}

document.addEventListener("click",e=>{
  const t=e.target.closest("[data-attn-toggle]");
  if(t){open=!open;if(!open)showMissed=false;mount();return}
  const m=e.target.closest("[data-attn-missed]");
  if(m){showMissed=!showMissed;mount();return}
});

window.GWAttention={mount:mount,items:buildItems,missedUnreturned:missedUnreturned};
})();
