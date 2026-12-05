import { auth, db } from './firebase.js';
import { onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { ref, get, set, update, push, onValue, remove, runTransaction } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

const $ = id => document.getElementById(id);
const OFFICE_UID = 'Xs3dEd3LUzZ38TCdBYhT3DC8teW2';
const ROLE_NAMES = { dispatch: 'المكتب', driver: 'السائق', passenger: 'الراكب' };
const STATUS = {
  offline: { label: 'غير متوفر', color: '#ffffff' },
  available: { label: 'متوفر', color: '#facc15' },
  accepted: { label: 'قبول الطلب', color: '#22c55e' },
  to_pickup: { label: 'متوجه للراكب', color: '#22c55e' },
  with_passenger: { label: 'مع الراكب', color: '#3b82f6' },
  in_progress: { label: 'في الرحلة', color: '#3b82f6' },
  busy: { label: 'مشغول', color: '#ef4444' },
  in_trip: { label: 'في الرحلة', color: '#3b82f6' }
};
const VEHICLES = { '4_seats': 'سيارة 4 ركاب', '7_van': 'باص 7 ركاب', car4: 'سيارة 4 ركاب', bus7: 'باص 7 ركاب' };
const PAYMENTS = { cash: 'كاش', visa: 'فيزا' };
let user = null, userRole = null, currentRole = 'dispatch', soundEnabled = true, signupMode = false;
let drivers = {}, statuses = {}, locations = {}, rides = {}, applications = {};
let maps = {}, layers = {}, pickup = null, pickupMarker = null;
let selectedVehicle = '4_seats', selectedPayment = 'cash', selectedRoute = 'nearest';
let currentDriverId = null, activeRideId = null, currentRide = null, geoWatch = null;
let unsubs = [], assignmentUnsubs = {}, passengerRideUnsub = null, passengerGeoWatch = null, passengerGeoRideId = null, lastIncomingIds = new Set();

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const notify = (message, kind='') => { const el=$('toastBanner'); if(!el)return; el.textContent=message; el.style.display='block'; el.className=`toast-banner ${kind}`; clearTimeout(window.__toastTimer); window.__toastTimer=setTimeout(()=>el.style.display='none',3500); };
const authMessage = (message, kind='') => { $('authMessage').textContent=message; $('authMessage').className=`auth-message ${kind}`; };
const dbRef = path => ref(db,path);
const digits = v => String(v||'').replace(/\D/g,'');
function loginEmail(role, identity) {
  const val = role==='passenger' ? digits(identity) : String(identity||'').trim().toLowerCase().replace(/[^a-z0-9_-]/g,'');
  if(!val) throw new Error('أدخل بيانات الدخول بشكل صحيح.');
  return `${role==='dispatch'?'office':role}-${val}@taxialhassan.app`;
}
function activeView(role) {
  document.querySelectorAll('.role-btn').forEach(b=>b.classList.toggle('active',b.dataset.role===role));
  document.querySelectorAll('.view-container').forEach(v=>v.classList.toggle('active',v.id===`${role}-view`));
  currentRole=role; signupMode=false;
  setTimeout(()=>maps[role]?.invalidateSize(),100);
  updateAuthPanel();
  if(user && userRole===role) renderAll();
}
function updateAuthPanel() {
  const ok=!!user && userRole===currentRole;
  $('authPanel').classList.add('visible');
  document.querySelector('.auth-fields').classList.toggle('hidden',ok);
  $('authRoleHint').textContent=`تسجيل دخول لوحة ${ROLE_NAMES[currentRole]} باستخدام الحساب المعتمد.`;
  $('authIdentity').placeholder=currentRole==='dispatch'?'اسم مستخدم المكتب (alhassan)':currentRole==='driver'?'رقم السائق':'رقم هاتف الراكب';
  $('authName').classList.toggle('hidden',currentRole==='dispatch'||!signupMode);
  $('authPhone').classList.toggle('hidden',currentRole!=='driver'||!signupMode);
  $('authVehicle').classList.toggle('hidden',currentRole!=='driver'||!signupMode);
  $('authSignup').classList.toggle('hidden',currentRole==='dispatch' || (!!user && userRole===currentRole));
  $('authSignup').textContent=signupMode?'تأكيد إنشاء الحساب':'إنشاء حساب جديد';
  $('authLogout').classList.toggle('hidden',!user);
  $('authLogin').classList.toggle('hidden',!!user && userRole===currentRole);
  if(user && userRole!==currentRole) authMessage(`أنت مسجل كـ ${userRole==='admin'?'المكتب':(ROLE_NAMES[userRole]||'حساب آخر')}. سجّل الخروج للدخول إلى لوحة ${ROLE_NAMES[currentRole]}.`,'error');
}
function clearWatchers(){
  stopPassengerGeo();
  unsubs.forEach(fn=>{try{fn()}catch{}}); unsubs=[];
  Object.values(assignmentUnsubs).forEach(fn=>{try{fn()}catch{}}); assignmentUnsubs={};
  if(passengerRideUnsub){passengerRideUnsub();passengerRideUnsub=null;}
}
function createMaps(){
  const center=[32.2211,35.2544];
  for(const role of ['dispatch','driver','passenger']){
    const id=role==='dispatch'?'dispatch-map':role==='driver'?'driver-map':'passenger-map';
    if(!$(id)||maps[role])continue;
    maps[role]=L.map(id).setView(center,13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(maps[role]);
    layers[role]=L.layerGroup().addTo(maps[role]);
  }
  maps.passenger?.on('click',e=>setPickup(e.latlng.lat,e.latlng.lng,`موقع على الخريطة (${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)})`));
}
function setPickup(lat,lng,label){
  pickup={lat:Number(lat),lng:Number(lng),label:label||''};
  if($('pickupText') && label && !label.startsWith('موقع على الخريطة')) $('pickupText').value=label;
  if(pickupMarker) maps.passenger.removeLayer(pickupMarker);
  pickupMarker=L.circleMarker([pickup.lat,pickup.lng],{radius:9,color:'#0f172a',weight:2,fillColor:'#38bdf8',fillOpacity:1}).addTo(maps.passenger).bindPopup('📍 موقع الانطلاق');
  maps.passenger.setView([pickup.lat,pickup.lng],15);
}
function markerIcon(driver){
  const color=STATUS[driver.status]?.color||'#fff';
  const label=esc(driver.name||'سائق');
  const stopped=driver.isStopped?`<span class="stop-timer-badge">⏱ ${Math.floor(Math.max(0,Date.now()-(driver.stoppedAt||Date.now()))/60000)}د</span>`:'';
  const html=`<div class="vehicle-marker-container"><div class="vehicle-label-tag"><span>${label}</span>${stopped}</div><svg class="car-icon-svg" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect x="14" y="18" width="36" height="28" rx="8" fill="${color}" stroke="#0f172a" stroke-width="3.5"/><rect x="20" y="23" width="24" height="9" rx="3" fill="#0f172a" opacity=".25"/><circle cx="20" cy="48" r="4.5" fill="#0f172a"/><circle cx="44" cy="48" r="4.5" fill="#0f172a"/><circle cx="20" cy="16" r="4.5" fill="#0f172a"/><circle cx="44" cy="16" r="4.5" fill="#0f172a"/></svg></div>`;
  return L.divIcon({html,className:'',iconSize:[48,58],iconAnchor:[24,28]});
}
function renderMaps(){
  Object.values(layers).forEach(l=>l.clearLayers());
  Object.entries(drivers).forEach(([uid,d])=>{
    const p=locations[uid]; if(!p||!Number.isFinite(Number(p.lat))||!Number.isFinite(Number(p.lng)))return;
    const st=statuses[uid]?.status||'offline'; const item={...d,...statuses[uid],status:st};
    const m=L.marker([Number(p.lat),Number(p.lng)],{icon:markerIcon(item)}).bindPopup(`<b>${esc(d.name||'سائق')}</b><br>${esc(STATUS[st]?.label||st)}`);
    layers.dispatch?.addLayer(m);
    if(uid===user?.uid) layers.driver?.addLayer(L.marker([Number(p.lat),Number(p.lng)],{icon:markerIcon(item)}));
    const activePassengerRide=Object.values(rides).some(r=>r.driverUid===uid && ['to_pickup','with_passenger','in_progress'].includes(r.status));
    if(st==='available'||(currentRole==='passenger'&&activePassengerRide)) layers.passenger?.addLayer(L.marker([Number(p.lat),Number(p.lng)],{icon:markerIcon(item)}).bindPopup(esc(d.name||'سائق')));
  });
  if(userRole==='driver') Object.entries(rides).forEach(([id,r])=>{const p=r.passengerLocation;if(p&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lng)))layers.driver?.addLayer(L.circleMarker([Number(p.lat),Number(p.lng)],{radius:9,color:'#fff',weight:2,fillColor:'#38bdf8',fillOpacity:1}).bindPopup('📍 موقع الراكب'));});
  if(pickup && pickupMarker && maps.passenger && !maps.passenger.hasLayer(pickupMarker)) pickupMarker.addTo(maps.passenger);
}
function haversine(a,b){const rad=x=>x*Math.PI/180,R=6371,dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng),x=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;return 2*R*Math.asin(Math.sqrt(x));}
function findNearestDriver(){
  if(!pickup) throw new Error('حدد موقع الانطلاق على الخريطة أو استخدم موقعي.');
  const list=Object.entries(drivers).filter(([uid,d])=>d.active!==false&&!d.deleted&&statuses[uid]?.status==='available'&&locations[uid]&&((d.vehicleType||d.vehicle||'4_seats')===selectedVehicle));
  if(!list.length)throw new Error('لا توجد مركبة متاحة من النوع الذي اخترته حالياً.');
  list.sort((a,b)=>haversine(pickup,locations[a[0]])-haversine(pickup,locations[b[0]]));
  return list[0];
}
function renderOffice(){
  const driverRows=Object.entries(drivers).map(([uid,d])=>{
    const st=statuses[uid]?.status||'offline', stopped=!!statuses[uid]?.isStopped, stopMins=stopped?Math.floor(Math.max(0,Date.now()-(statuses[uid]?.stoppedAt||Date.now()))/60000):0;
    return `<div class="drawer-driver-item"><div class="drawer-driver-top"><span><span class="dot" style="background:${STATUS[st]?.color||'#fff'};margin-left:5px"></span>${esc(d.name||'سائق')} (${esc(VEHICLES[d.vehicleType||'4_seats']||d.vehicleType||'مركبة')})</span><span style="color:#fbbf24">${stopped?`متوقف ${stopMins}د`:'متحرك'}</span></div><div class="driver-controls-row"><select class="mini-select" data-driver-status="${uid}">${['available','busy','in_trip','offline'].map(s=>`<option value="${s}" ${st===s?'selected':''}>${STATUS[s].label}</option>`).join('')}</select><button class="mini-btn" data-stop-driver="${uid}">${stopped?'▶ تحريك':'⏸ إيقاف'}</button></div></div>`;
  }).join('');
  const pending=Object.entries(applications).filter(([,a])=>a.status==='pending').map(([uid,a])=>`<div class="drawer-driver-item"><b>${esc(a.name||'سائق جديد')}</b><div class="small-muted">${esc(a.phone||'')} — رقم ${esc(a.driverNo||'')}</div><div class="driver-controls-row"><button class="mini-btn" data-approve="${uid}">موافقة</button><button class="btn-cancel" data-reject="${uid}">رفض</button></div></div>`).join('');
  $('drawer-count').textContent=`(${Object.keys(drivers).length})`;
  $('drawerDriversList').innerHTML=(driverRows||'')+(pending?`<h4 style="margin:12px 0;color:#fbbf24">طلبات انضمام السائقين</h4>${pending}`:'')||'لا يوجد سائقون مسجلون.';
  const all=Object.entries(rides).map(([id,r])=>({id,...r})).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
  $('orders-count-badge').textContent=all.length;
  $('dispatchOrdersLog').innerHTML=all.length?all.map(r=>{
    const statusText={requested:'⏳ بانتظار توجيه المكتب',assigned:'📨 أُرسل للسائق — بانتظار الرد',to_pickup:'🟢 السائق متوجه للراكب',with_passenger:'🔵 وصل السائق',in_progress:'🔵 الرحلة جارية',completed:'✅ مكتمل',cancelled:'❌ ملغي'}[r.status]||r.status;
    const source=r.dispatchMode==='driver'?'مباشر للسائق':'عبر المكتب';
    const choices=Object.entries(drivers).filter(([uid,d])=>d.active!==false&&!d.deleted).map(([uid,d])=>`<option value="${uid}" ${r.driverUid===uid?'selected':''}>${esc(d.name||'سائق')}</option>`).join('');
    return `<div class="order-item"><div style="display:flex;justify-content:space-between;gap:8px;font-weight:800;flex-wrap:wrap"><span>#${esc(r.id||r.id)} — ${source}</span><span>${statusText}</span></div><div style="color:#cbd5e1">${esc(r.passengerName||'راكب')} | ${esc(VEHICLES[r.vehicle]||r.vehicleName||'')} | الدفع: ${esc(PAYMENTS[r.payment]||r.paymentName||'')}</div><div class="small-muted">من: ${esc(r.pickup?.label||'موقع الانطلاق')} — إلى: ${esc(r.destination?.label||'')}</div><div class="order-actions">${['requested','assigned'].includes(r.status)?`<select class="mini-select" data-assign-select="${r.id}"><option value="">نقل/تعيين سائق</option>${choices}</select><button class="mini-btn" data-assign="${r.id}">إرسال</button>`:''}${!['completed','cancelled'].includes(r.status)?`<button class="btn-cancel" data-cancel="${r.id}">إلغاء</button>`:''}</div></div>`;
  }).join(''):'<div style="font-size:.78rem;color:#94a3b8">لا توجد طلبات مسجلة حالياً.</div>';
}
function renderDriver(){
  const d=drivers[user?.uid]; const st=statuses[user?.uid]?.status||'offline';
  $('activeDriverSelect').innerHTML=d?`<option value="${user.uid}">${esc(d.name||'السائق')} (${esc(STATUS[st]?.label||st)})</option>`:'<option>لا يوجد ملف سائق</option>';
  $('activeDriverSelect').disabled=true;
  $('driverStatusSummary').innerHTML=d?`<span class="dot" style="background:${STATUS[st]?.color||'#fff'};margin-left:6px"></span> الحالة: <b>${esc(STATUS[st]?.label||st)}</b> | المركبة: <b>${esc(VEHICLES[d.vehicleType||'4_seats']||'مركبة')}</b>`:'لا يوجد ملف سائق مرتبط بهذا الحساب.';
  const assigned=Object.entries(assignmentUnsubs).length;
  const pending=Object.values(rides).filter(r=>r.driverUid===user?.uid&&['assigned','requested'].includes(r.status));
  const active=Object.entries(rides).find(([,r])=>r.driverUid===user?.uid&&['to_pickup','with_passenger','in_progress'].includes(r.status));
  activeRideId=active?.[0]||null; currentRide=active?.[1]||null;
  if(active){
    const r=currentRide; $('incomingOrderBox').innerHTML=`<div class="incoming-request-card"><b>رحلتك الحالية #${esc(activeRideId)}</b><div class="small-muted">الراكب: ${esc(r.passengerName||'—')}<br>من: ${esc(r.pickup?.label||'—')}<br>إلى: ${esc(r.destination?.label||'—')}<br>${esc(r.vehicleName||VEHICLES[r.vehicle]||'')} — ${esc(r.paymentName||PAYMENTS[r.payment]||'')}</div><div class="driver-controls-row">${r.status==='to_pickup'?`<button class="btn-accept" data-arrived="${activeRideId}">وصلت للراكب</button>`:''}${r.status==='with_passenger'?`<button class="btn-accept" data-start="${activeRideId}">بدء الرحلة</button>`:''}${r.status==='in_progress'?`<button class="btn-accept" data-finish="${activeRideId}">إنهاء الرحلة</button>`:''}</div></div>`;
  } else if(pending.length){
    $('incomingOrderBox').innerHTML=pending.map(r=>`<div class="incoming-request-card"><div style="font-weight:800;color:#86efac;margin-bottom:6px">🔔 طلب رحلة جديد #${esc(r.id)}</div><div class="small-muted">الراكب: ${esc(r.passengerName||'—')}<br>الهاتف: ${esc(r.passengerPhone||'—')}<br>من: ${esc(r.pickup?.label||'—')}<br>إلى: ${esc(r.destination?.label||'—')}<br>${esc(r.vehicleName||VEHICLES[r.vehicle]||'')} — ${esc(r.paymentName||PAYMENTS[r.payment]||'')}<br>مصدر الطلب: ${r.dispatchMode==='driver'?'مباشر من الراكب':'المكتب'}</div><div class="driver-controls-row"><button class="btn-accept" data-accept="${esc(r.id)}">✅ قبول الطلب</button><button class="btn-reject" data-decline="${esc(r.id)}">❌ رفض الطلب</button></div></div>`).join('');
  } else $('incomingOrderBox').innerHTML='<div class="card"><div class="card-title">الطلبات الواردة</div><div class="small-muted">لا توجد طلبات بانتظار الرد حالياً.</div></div>';
}
function renderPassenger(){
  const available=Object.entries(drivers).filter(([uid,d])=>d.active!==false&&!d.deleted&&statuses[uid]?.status==='available'&&locations[uid]);
  const active=Object.entries(rides).find(([,r])=>r.passengerUid===user?.uid&&!['completed','cancelled','rejected'].includes(r.status));
  if(!active){$('passengerTripStatus').textContent='لا يوجد طلب نشط حالياً. يمكنك مشاهدة المركبات المتوفرة (الصفراء) على الخريطة.';return;}
  const [id,r]=active;
  const state={requested:'⏳ وصل طلبك إلى المكتب وبانتظار التوجيه',assigned:'⏳ تم إرسال الطلب للسائق وبانتظار قبوله',to_pickup:'🟢 السائق قبل الطلب وهو متوجه إليك',with_passenger:'🔵 وصل السائق إليك',in_progress:'🔵 الرحلة جارية',completed:'✅ اكتملت الرحلة',cancelled:'❌ تم إلغاء الطلب'}[r.status]||r.status;
  $('passengerTripStatus').innerHTML=`<div>رقم الطلب: <b>#${esc(id)}</b></div><div>المركبة: <b>${esc(r.vehicleName||VEHICLES[r.vehicle]||'—')}</b> | الدفع: <b>${esc(r.paymentName||PAYMENTS[r.payment]||'—')}</b></div><div>المسار: <b>${r.dispatchMode==='driver'?'مباشر للسائق':'عبر المكتب'}</b></div><div>السائق: <b>${esc(r.driverName||'بانتظار التعيين')}</b></div><div>الحالة: <b>${state}</b></div>${['requested','assigned'].includes(r.status)?`<button class="btn-cancel" style="margin-top:8px" data-passenger-cancel="${id}">إلغاء الطلب</button>`:''}`;
}
function renderAll(){renderMaps(); if(userRole==='dispatch')renderOffice(); if(userRole==='driver')renderDriver(); if(userRole==='passenger')renderPassenger();}
function listenCommon(){
  unsubs.push(onValue(dbRef('driverDirectory'),s=>{drivers=s.val()||{};renderAll()}));
  unsubs.push(onValue(dbRef('driverStatus'),s=>{statuses=s.val()||{};if(userRole==='driver'&&statuses[user?.uid]?.status==='available')startDriverGeo();renderAll()}));
  unsubs.push(onValue(dbRef('driverLocations'),s=>{locations=s.val()||{};renderAll()}));
}
function listenOffice(){
  unsubs.push(onValue(dbRef('rideRequests'),s=>{rides=s.val()||{};renderAll()}));
  unsubs.push(onValue(dbRef('driverApplications'),s=>{applications=s.val()||{};renderAll()}));
}
function listenDriver(){
  unsubs.push(onValue(dbRef(`driverAssignments/${user.uid}`),s=>{
    const assignments=s.val()||{}; const ids=new Set(Object.keys(assignments));
    for(const [id,unsub] of Object.entries(assignmentUnsubs)){if(!ids.has(id)){unsub();delete assignmentUnsubs[id];}}
    for(const id of ids){if(!assignmentUnsubs[id]) assignmentUnsubs[id]=onValue(dbRef(`rideRequests/${id}`),snap=>{if(snap.exists()){const ride=snap.val();rides[id]=ride;if(['completed','cancelled','rejected'].includes(ride.status))remove(dbRef(`driverAssignments/${user.uid}/${id}`)).catch(()=>{});renderAll()}else{delete rides[id];renderAll()}});}
    renderAll();
  }));
}
function listenPassenger(){
  unsubs.push(onValue(dbRef(`passengerActiveRide/${user.uid}`),s=>{
    const id=s.val(); if(passengerRideUnsub){passengerRideUnsub();passengerRideUnsub=null;} stopPassengerGeo();
    if(!id){Object.keys(rides).forEach(k=>{if(rides[k]?.passengerUid===user.uid)delete rides[k]});renderAll();return;}
    passengerRideUnsub=onValue(dbRef(`rideRequests/${id}`),snap=>{if(snap.exists()){const value=snap.val();rides[id]=value;if(['to_pickup','with_passenger','in_progress'].includes(value.status))startPassengerGeo(id);if(['completed','cancelled','rejected'].includes(value.status)){stopPassengerGeo();remove(dbRef(`passengerActiveRide/${user.uid}`)).catch(()=>{});}}else delete rides[id];renderAll()});
  }));
}
function startRoleData(){clearWatchers();drivers={};statuses={};locations={};rides={};applications={};listenCommon();if(userRole==='dispatch')listenOffice();if(userRole==='driver')listenDriver();if(userRole==='passenger')listenPassenger();if(userRole==='driver'&&statuses[user?.uid]?.status==='available')startDriverGeo();}
async function login(){
  try{
    if(user)await signOut(auth);
    const identity=$('authIdentity').value.trim(),password=$('authPassword').value;
    if(!identity||!password)throw new Error('أدخل اسم المستخدم وكلمة المرور.');
    const cred=await signInWithEmailAndPassword(auth,loginEmail(currentRole,identity),password);
    const roleSnap=await get(dbRef(`roles/${cred.user.uid}`)); const role=roleSnap.val();
    const expected=currentRole==='dispatch'?'admin':currentRole;
    if(role!==expected){await signOut(auth);throw new Error('هذا الحساب غير مصرح له بدخول هذه اللوحة.');}
    authMessage('تم تسجيل الدخول بنجاح.','success');
  }catch(e){authMessage(e.message||'تعذر تسجيل الدخول.','error')}
}
async function signup(){
  let cred;
  try{
    if(!['passenger','driver'].includes(currentRole))throw new Error('إنشاء حساب المكتب غير متاح من هذه الصفحة.');
    const identity=$('authIdentity').value.trim(),password=$('authPassword').value,name=$('authName').value.trim();
    if(!name||!identity||password.length<6)throw new Error('أدخل الاسم ورقم الحساب وكلمة مرور من 6 خانات على الأقل.');
    cred=await createUserWithEmailAndPassword(auth,loginEmail(currentRole,identity),password);
    const uid=cred.user.uid,now=Date.now();
    if(currentRole==='passenger'){
      await set(dbRef(`roles/${uid}`),'passenger');
      await set(dbRef(`profiles/${uid}`),{name,phone:digits(identity),role:'passenger',createdAt:now});
      await signOut(auth); signupMode=false; updateAuthPanel(); authMessage('تم إنشاء حساب الراكب. سجّل الدخول الآن.','success');
    }else{
      const driverNo=digits(identity); if(!driverNo)throw new Error('رقم السائق يجب أن يتكون من أرقام.');
      const vehicleType=$('authVehicle').value||'4_seats'; const phone=$('authPhone').value.trim(); if(!phone)throw new Error('أدخل رقم هاتف للتواصل.');
      await set(dbRef(`profiles/${uid}`),{name,phone,driverNo,vehicleType,role:'driver',createdAt:now});
      await set(dbRef(`driverApplications/${uid}`),{uid,driverNo,name,phone,vehicleType,status:'pending',createdAt:now});
      await signOut(auth); signupMode=false; updateAuthPanel(); authMessage('تم إرسال طلب انضمامك للمكتب. يمكنك الدخول بعد الموافقة.','success');
    }
  }catch(e){if(cred?.user)try{await signOut(auth)}catch{}authMessage(e.message||'تعذر إنشاء الحساب.','error')}
}
function authState(u){
  clearWatchers(); if(!u)stopDriverGeo(); user=u; userRole=null;
  if(!u){updateAuthPanel();return;}
  get(dbRef(`roles/${u.uid}`)).then(s=>{
    userRole=s.val();
    if(u.uid===OFFICE_UID)userRole='admin';
    const expected=currentRole==='dispatch'?'admin':currentRole;
    if(userRole!==expected){updateAuthPanel();return;}
    $('authMessage').textContent=`تم تسجيل الدخول: ${u.email||''}`;
    updateAuthPanel(); startRoleData();
  }).catch(e=>{userRole=null;updateAuthPanel();authMessage(e.message,'error')});
}
function toggleDrawer(){const p=$('driversDrawerPanel');p.classList.toggle('open');$('drawer-arrow').textContent=p.classList.contains('open')?'▲':'▼';}
function selectChoice(id,group,value){document.querySelectorAll(`.${group}`).forEach(x=>x.classList.remove('selected'));$(id).classList.add('selected');return value;}
function bindUI(){
  document.querySelectorAll('.role-btn').forEach(b=>b.addEventListener('click',async()=>{if(user && userRole!==(b.dataset.role==='dispatch'?'admin':b.dataset.role))await signOut(auth);activeView(b.dataset.role)}));
  $('authLogin').addEventListener('click',login); $('authLogout').addEventListener('click',()=>signOut(auth));
  $('authSignup').addEventListener('click',()=>{if(!signupMode){signupMode=true;$('authName').classList.remove('hidden');if(currentRole==='driver'){$('authPhone').classList.remove('hidden');$('authVehicle').classList.remove('hidden');}$('authSignup').textContent='تأكيد إنشاء الحساب';$('authIdentity').placeholder=currentRole==='driver'?'رقم السائق':'رقم هاتف الراكب';authMessage('أدخل بيانات الحساب ثم اضغط تأكيد إنشاء الحساب.');return;} signup();});


  document.querySelectorAll('.mini-btn').forEach(b=>{const t=b.textContent;if(t.includes('متوفر'))b.dataset.status='available';else if(t.includes('مشغول'))b.dataset.status='busy';else if(t.includes('الرحلة'))b.dataset.status='in_trip';else if(t.includes('غير متوفر'))b.dataset.status='offline';else if(t.includes('تبديل'))b.dataset.stop='1'});
  $('activeDriverSelect').addEventListener('change',()=>{});
  $('veh-4').addEventListener('click',()=>{selectedVehicle='4_seats';$('veh-4').classList.add('selected');$('veh-7').classList.remove('selected')});
  $('veh-7').addEventListener('click',()=>{selectedVehicle='7_van';$('veh-7').classList.add('selected');$('veh-4').classList.remove('selected')});
  $('pay-cash').addEventListener('click',()=>{selectedPayment='cash';$('pay-cash').classList.add('selected');$('pay-visa').classList.remove('selected')});
  $('pay-visa').addEventListener('click',()=>{selectedPayment='visa';$('pay-visa').classList.add('selected');$('pay-cash').classList.remove('selected')});
  $('route-nearest').addEventListener('click',()=>{selectedRoute='nearest';$('route-nearest').classList.add('selected');$('route-office').classList.remove('selected')});
  $('route-office').addEventListener('click',()=>{selectedRoute='office';$('route-office').classList.add('selected');$('route-nearest').classList.remove('selected')});
  $('useMyLocation').addEventListener('click',()=>{if(!navigator.geolocation){$('geoMessage').textContent='المتصفح لا يدعم تحديد الموقع';return}$('geoMessage').textContent='جارٍ تحديد موقعك…';navigator.geolocation.getCurrentPosition(p=>{setPickup(p.coords.latitude,p.coords.longitude,'موقعي الحالي');$('pickupText').value='موقعي الحالي';$('geoMessage').textContent='تم تحديد موقعك.'},e=>{$('geoMessage').textContent='لم يتم السماح بالموقع؛ يمكنك تحديده من الخريطة.'}, {enableHighAccuracy:true,timeout:15000,maximumAge:10000})});
  document.body.addEventListener('click',handleAction);
  document.querySelectorAll('[data-driver-self-status]').forEach(b=>b.addEventListener('click',()=>setDriverStatusSelf(b.dataset.driverSelfStatus)));
  document.querySelector('[data-driver-self-stop]')?.addEventListener('click',toggleDriverStopSelf);
  document.querySelector('[data-toggle-drawer]')?.addEventListener('click',toggleDrawer);
  document.querySelector('[data-toggle-sound]')?.addEventListener('click',()=>{soundEnabled=!soundEnabled;$('soundToggleBtn').textContent=soundEnabled?'🔔 الصوت: مفعل':'🔇 الصوت: مكتوم';});
  document.querySelector('[data-toggle-booking]')?.addEventListener('click',()=>{if(!user||userRole!=='passenger'){notify('سجّل الدخول بحساب الراكب أولاً');return;}$('bookingOptionsPanel').classList.toggle('open')});
  document.querySelector('[data-submit-ride]')?.addEventListener('click',submitPassengerOrder);
}
function handleAction(e){
  const b=e.target.closest('[data-action],[data-driver-status],[data-stop-driver],[data-approve],[data-reject],[data-assign],[data-cancel],[data-accept],[data-decline],[data-arrived],[data-start],[data-finish],[data-passenger-cancel]'); if(!b)return;
  if(b.dataset.driverStatus){setDriverStatusOffice(b.dataset.driverStatus,b.value);return}
  if(b.dataset.stopDriver){toggleStopOffice(b.dataset.stopDriver);return}
  if(b.dataset.approve){approveDriver(b.dataset.approve);return}
  if(b.dataset.reject){rejectDriver(b.dataset.reject);return}
  if(b.dataset.assign){const sel=document.querySelector(`[data-assign-select="${CSS.escape(b.dataset.assign)}"]`);assignRide(b.dataset.assign,sel?.value);return}
  if(b.dataset.cancel){cancelRide(b.dataset.cancel);return}
  if(b.dataset.accept){respondRide(b.dataset.accept,true);return}
  if(b.dataset.decline){respondRide(b.dataset.decline,false);return}
  if(b.dataset.arrived){advanceRide(b.dataset.arrived,'with_passenger');return}
  if(b.dataset.start){advanceRide(b.dataset.start,'in_progress');return}
  if(b.dataset.finish){finishRide(b.dataset.finish);return}
  if(b.dataset.passengerCancel){cancelRide(b.dataset.passengerCancel);return}
}
async function setDriverStatusSelf(status){
  if(!user||userRole!=='driver')return;
  try{
    if(status==='offline'){if(currentRide&&!['completed','cancelled'].includes(currentRide.status))throw new Error('أنهِ الرحلة الحالية أولاً.');stopDriverGeo();await setDriverStatusOffice(user.uid,'offline');await remove(dbRef(`driverLocations/${user.uid}`));notify('أصبحت خارج الخدمة.');return;}
    if(status==='available'){await setDriverStatusOffice(user.uid,'available');startDriverGeo();notify('أنت متوفر الآن.');return;}
    if(status==='busy'||status==='in_trip'){await setDriverStatusOffice(user.uid,status);notify('تم تحديث حالة المركبة.');}
  }catch(e){notify(e.message,'error')}
}
async function toggleDriverStopSelf(){if(!user||userRole!=='driver')return;const was=!!statuses[user.uid]?.isStopped;await update(dbRef(`driverStatus/${user.uid}`),{isStopped:!was,stoppedAt:!was?Date.now():null,updatedAt:Date.now()});notify(was?'تم استئناف الحركة.':'تم إيقاف المركبة.')}
function startPassengerGeo(rideId){
  if(passengerGeoWatch!==null||!navigator.geolocation||!user||userRole!=='passenger')return;
  passengerGeoRideId=rideId;
  passengerGeoWatch=navigator.geolocation.watchPosition(async p=>{try{await update(dbRef(`rideRequests/${rideId}`),{passengerLocation:{lat:p.coords.latitude,lng:p.coords.longitude,accuracy:p.coords.accuracy,updatedAt:Date.now()}})}catch(e){console.warn('Passenger location update failed',e)}},()=>{notify('تعذر مشاركة موقعك المباشر؛ سيبقى الطلب والقبول فعالين.','error');stopPassengerGeo()},{enableHighAccuracy:true,maximumAge:5000,timeout:20000});
}
function stopPassengerGeo(){if(passengerGeoWatch!==null&&navigator.geolocation){navigator.geolocation.clearWatch(passengerGeoWatch);passengerGeoWatch=null;}passengerGeoRideId=null;}
function startDriverGeo(){
  if(geoWatch!==null||!navigator.geolocation)return;
  geoWatch=navigator.geolocation.watchPosition(async p=>{try{await set(dbRef(`driverLocations/${user.uid}`),{lat:p.coords.latitude,lng:p.coords.longitude,accuracy:p.coords.accuracy,updatedAt:Date.now()})}catch(e){console.warn(e)}},e=>{notify('تعذر تحديث موقع السائق. قبول الطلب والرحلة لا يتأثران.','error')},{enableHighAccuracy:true,maximumAge:5000,timeout:20000});
}
function stopDriverGeo(){if(geoWatch!==null&&navigator.geolocation){navigator.geolocation.clearWatch(geoWatch);geoWatch=null;}}
async function setDriverStatusOffice(uid,status){try{await set(dbRef(`driverStatus/${uid}`),{status,active:status!=='offline',updatedAt:Date.now()});if(status==='offline'){await remove(dbRef(`driverLocations/${uid}`))}}catch(e){notify(e.message,'error')}}
async function toggleStopOffice(uid){const was=!!statuses[uid]?.isStopped;await update(dbRef(`driverStatus/${uid}`),{isStopped:!was,stoppedAt:!was?Date.now():null,updatedAt:Date.now()})}
async function approveDriver(uid){try{const a=applications[uid];if(!a)return;await set(dbRef(`roles/${uid}`),'driver');await update(dbRef(`driverApplications/${uid}`),{status:'approved',reviewedAt:Date.now()});await set(dbRef(`driverDirectory/${uid}`),{name:a.name,phone:a.phone||'',driverNo:a.driverNo,vehicleType:a.vehicleType||'4_seats',active:true});await set(dbRef(`driverStatus/${uid}`),{status:'offline',active:false,updatedAt:Date.now()});notify('تمت الموافقة على السائق.')}catch(e){notify(e.message,'error')}}
async function rejectDriver(uid){try{await update(dbRef(`driverApplications/${uid}`),{status:'rejected',reviewedAt:Date.now()});notify('تم رفض طلب السائق.')}catch(e){notify(e.message,'error')}}
async function assignRide(id,uid){try{if(!uid)throw new Error('اختر السائق أولاً.');const r=rides[id],d=drivers[uid];if(!r||!d)throw new Error('الطلب أو السائق غير موجود.');if(statuses[uid]?.status!=='available')throw new Error('السائق لم يعد متوفراً.');if(r.driverUid&&r.driverUid!==uid)await remove(dbRef(`driverAssignments/${r.driverUid}/${id}`));await update(dbRef(`rideRequests/${id}`),{driverUid:uid,driverName:d.name||'سائق',status:'assigned',assignedAt:Date.now(),dispatchMode:r.dispatchMode||'office'});await set(dbRef(`driverAssignments/${uid}/${id}`),{rideId:id,state:'pending',createdAt:Date.now()});await set(dbRef(`passengerActiveRide/${r.passengerUid}`),id);notify('تم إرسال الطلب للسائق.')}catch(e){notify(e.message,'error')}}
async function cancelRide(id){try{const r=rides[id];if(!r)return;if(!confirm('هل تريد إلغاء الطلب؟'))return;await update(dbRef(`rideRequests/${id}`),{status:'cancelled',cancelledAt:Date.now()});if(r.passengerUid)await remove(dbRef(`passengerActiveRide/${r.passengerUid}`));if(userRole==='admin'&&r.driverUid)await remove(dbRef(`driverAssignments/${r.driverUid}/${id}`));notify('تم إلغاء الطلب.')}catch(e){notify(e.message,'error')}}
async function respondRide(id,accepted){
  try{
    const snap=await get(dbRef(`rideRequests/${id}`)); if(!snap.exists())throw new Error('الطلب غير موجود.'); const r=snap.val();
    if(!accepted){await update(dbRef(`rideRequests/${id}`),{status:'requested',driverResponse:'declined',driverResponseAt:Date.now(),driverUid:null,driverName:null});await remove(dbRef(`driverAssignments/${user.uid}/${id}`));await setDriverStatusOffice(user.uid,'available');notify('تم رفض الطلب وإعادته لسجل المكتب.');return;}
    const profile=(await get(dbRef(`profiles/${user.uid}`))).val()||{};
    const tx=await runTransaction(dbRef(`rideRequests/${id}`),current=>{if(!current||current.status!=='assigned'||current.driverUid!==user.uid)return;return {...current,status:'to_pickup',driverName:profile.name||drivers[user.uid]?.name||'السائق',acceptedAt:Date.now()};});
    if(!tx.committed)throw new Error('تم سحب الطلب أو قبوله من قبل سائق آخر.');
    await set(dbRef(`driverStatus/${user.uid}`),{status:'to_pickup',active:true,activeRideId:id,updatedAt:Date.now()});
    startDriverGeo(); notify('تم قبول الطلب. مشاركة موقع السائق بدأت إن سمحت بصلاحية الموقع.');
  }catch(e){notify(e.message||'تعذر تنفيذ الإجراء.','error')}
}
async function advanceRide(id,status){try{const stamp=Date.now(),field=status==='with_passenger'?'arrivedAt':'startedAt';await update(dbRef(`rideRequests/${id}`),{status,[field]:stamp});await set(dbRef(`driverStatus/${user.uid}`),{status:status==='with_passenger'?'with_passenger':'busy',active:true,activeRideId:id,updatedAt:stamp});notify(status==='with_passenger'?'تم تسجيل الوصول.':'بدأت الرحلة.')}catch(e){notify(e.message,'error')}}
async function finishRide(id){try{const r=rides[id];const completedAt=Date.now();await update(dbRef(`rideRequests/${id}`),{status:'completed',completedAt});await remove(dbRef(`driverAssignments/${user.uid}/${id}`));await set(dbRef(`driverStatus/${user.uid}`),{status:'available',active:true,updatedAt:completedAt});notify('تم إنهاء الرحلة.');}catch(e){notify(e.message,'error')}}
async function submitPassengerOrder(){
  try{
    if(!user||userRole!=='passenger')throw new Error('سجّل الدخول بحساب الراكب أولاً.');
    if(!pickup)throw new Error('حدد موقع الانطلاق بالنقر على الخريطة أو استخدم موقعي.');
    const destination=$('destinationText').value.trim(); if(!destination)throw new Error('اكتب مكان الوصول أولاً.');
    const profile=(await get(dbRef(`profiles/${user.uid}`))).val()||{};
    let chosen=null;if(selectedRoute==='nearest')chosen=findNearestDriver();
    const id=push(dbRef('rideRequests')).key,createdAt=Date.now();
    const ride={id,passengerUid:user.uid,passengerName:profile.name||'راكب',passengerPhone:profile.phone||'',pickup:{lat:pickup.lat,lng:pickup.lng,label:$('pickupText').value.trim()||pickup.label||`(${pickup.lat.toFixed(5)}, ${pickup.lng.toFixed(5)})`},destination:{label:destination},notes:$('passengerNotes').value.trim(),vehicle:selectedVehicle,vehicleName:VEHICLES[selectedVehicle],payment:selectedPayment,paymentName:PAYMENTS[selectedPayment],dispatchMode:selectedRoute==='nearest'?'driver':'office',status:selectedRoute==='nearest'?'assigned':'requested',driverUid:chosen?chosen[0]:null,driverName:chosen?.[1]?.name||null,createdAt};
    await set(dbRef(`rideRequests/${id}`),ride);
    if(chosen){try{await set(dbRef(`driverAssignments/${chosen[0]}/${id}`),{rideId:id,state:'pending',createdAt})}catch(e){notify(`تم حفظ الطلب في سجل المكتب لكن تعذر إرساله للسائق. رقم الطلب: ${id}. ${e.message}`,'error');await set(dbRef(`passengerActiveRide/${user.uid}`),id);return}}
    await set(dbRef(`passengerActiveRide/${user.uid}`),id);
    $('bookingOptionsPanel').classList.remove('open');notify(chosen?`تم إرسال طلبك إلى ${chosen[1].name||'أقرب سائق'}.`:'تم إرسال الطلب إلى المكتب.');
  }catch(e){notify(e.message||'تعذر إرسال الطلب.','error')}
}
function playSound(){if(!soundEnabled)return;try{const Ctx=window.AudioContext||window.webkitAudioContext,ctx=new Ctx();[880,1174,1568].forEach((f,i)=>{const o=ctx.createOscillator(),g=ctx.createGain();o.frequency.value=f;o.connect(g);g.connect(ctx.destination);g.gain.setValueAtTime(.15,ctx.currentTime+i*.12);g.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+i*.12+.25);o.start(ctx.currentTime+i*.12);o.stop(ctx.currentTime+i*.12+.26)})}catch{}}

createMaps(); bindUI(); activeView('dispatch'); onAuthStateChanged(auth,authState);
setInterval(()=>{if(!user)return;renderMaps();if(userRole==='dispatch')renderOffice();},60000);
