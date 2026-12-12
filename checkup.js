"use strict";
/* Good won — module « Tout vérifier » (checkup.js), chargé à la
   demande par index.html (Phase 5, P5-2). Diagnostic en une tape
   depuis le héros : un verdict en phrases par système (site,
   ligne, données, solde, téléphone). Utilise les globaux du
   script principal (state, load, publicAction, helpers de
   format) — même contrat que les autres modules externes.
   Expose window.GWCheckup = { run, mount } ; le retrait du
   fichier laisse le tableau intact. */
(function(){
let busy=false,lines=null;
function html(){
let h='<div style="margin-top:.7rem"><button class="btn secondary" data-checkup'+(busy?" disabled":"")+">"+(busy?"Vérification en cours…":"Tout vérifier")+"</button>";
if(lines)h+='<div style="margin-top:.55rem">'+lines.map(l=>'<div style="font-size:13.5px;margin:.3rem 0"><span class="pill '+(l.s==="ok"?"ok":l.s==="warn"?"amber":"rose")+'">'+(l.s==="ok"?"OK":l.s==="warn"?"À voir":"Problème")+"</span> "+esc(l.t)+"</div>").join("")+"</div>";
return h+"</div>"}
function mount(){const slot=document.getElementById("checkup-slot");if(slot)slot.innerHTML=html()}
async function run(){
if(busy)return;busy=true;mount();
const t0=Date.now();await load(true);const d=state.data,L=[];const P=(s,t)=>L.push({s:s,t:t});
P(state.error?"bad":"ok","Site : "+(state.error?"injoignable de ton appareil":"joint en "+((Date.now()-t0)/1000).toFixed(1).replace(".",",")+" s"));
if(!d)P("warn","Données : aucune photo disponible");
else{const a=d.account||{},rl=regLineOf(a);
if(a.registered)P("ok","Ligne : enregistrée"+(rl?" · "+rl:""));else{const ds=downSince();P("bad","Ligne : désenregistrée"+(ds?" depuis "+hms(ds):""))}
P(photoStale()?"warn":"ok","Données : photo de "+hmsOf(d.measuredAt)+" · "+ageText());
P(Number(d.balance)<=Number(state.thresholds.balance)?"warn":"ok","Solde : "+money(d.balance))}
const ph=await publicAction("public_phone_state",{}),phOk=ph&&ph.configured&&ph.connectionEnabled&&ph.phoneOpen;
P(phOk?"ok":"warn","Téléphone : "+(!ph?"état inconnu (serveur muet)":!ph.configured?"non configuré":phOk?"prêt, connexion active":"configuré, "+(ph.connectionEnabled?"appareil pas ouvert":"connexion inactive")));
lines=L;busy=false;mount()}
window.GWCheckup={run:run,mount:mount};
})();
