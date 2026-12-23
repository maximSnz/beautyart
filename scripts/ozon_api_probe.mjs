// Пробная сверка API Ozon с данными из CSV в базе (этап 3, «загрузка через API вместо CSV»). ТОЛЬКО ЧТЕНИЕ: в базу ничего не пишет.
// Репозиторий публичный — в лог идут только устройство ответов, счётчики и доли; рублей, штук, артикулов и номеров нет.
// Запуск: workflow ozon-api-probe (вручную), вход DAYS — дни через запятую (по умолчанию позавчера).
// Проход 6 (22.10.2026): откуда брать дату заказа (event_date) для начислений — unit_number, /v1/finance/accrual/postings,
// /v3/posting/fbo/get; сверка с event_date из CSV в ozon_charges. Итоги проходов 1–5 — в ROADMAP (этап 3).
const OZON='https://api-seller.ozon.ru';
const H={'Client-Id':process.env.OZON_CLIENT_ID,'Api-Key':process.env.OZON_API_KEY,'Content-Type':'application/json'};
const SB=process.env.SUPABASE_URL, SR={apikey:process.env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function ozon(path,body){
  for(let a=0;a<4;a++){
    const r=await fetch(OZON+path,{method:'POST',headers:H,body:JSON.stringify(body)});
    const t=await r.text(); let j=null; try{j=JSON.parse(t);}catch(e){}
    if(r.status===429||r.status>=500){await sleep(1500*(a+1));continue;}
    return {status:r.status,json:j,text:j?null:t.slice(0,200)};
  }
  return {status:0,json:null,text:'нет ответа'};
}
const msg=r=>r.status+' '+(r.json?.message||r.text||'');
async function sbAll(path){
  let out=[],off=0;
  for(;;){const r=await fetch(`${SB}/rest/v1/${path}&limit=1000&offset=${off}`,{headers:SR}); if(!r.ok)throw new Error('Supabase HTTP '+r.status+' '+path.split('?')[0]);
    const j=await r.json(); out=out.concat(j); if(j.length<1000)break; off+=1000;}
  return out;
}
function shape(o,p='',acc=new Map()){
  const add=(k,t)=>{const s=acc.get(k)||new Set();s.add(t);acc.set(k,s);};
  if(Array.isArray(o)){add(p+'[]','array'); o.forEach(x=>shape(x,p+'[]',acc));}
  else if(o&&typeof o==='object'){for(const k of Object.keys(o))shape(o[k],p?p+'.'+k:k,acc);}
  else add(p,o===null?'null':typeof o);
  return acc;
}
const printShape=(title,acc)=>{console.log(title);[...acc.keys()].sort().forEach(k=>console.log('  '+k+': '+[...acc.get(k)].join('|')));};
const mask=s=>String(s).replace(/[0-9]/g,'9').replace(/[A-Za-zА-Яа-я]/g,'A'); // формат без значений
const mskDay=iso=>{const d=new Date(new Date(iso).getTime()+3*3600e3);return d.toISOString().slice(0,10);};
const addDays=(iso,n)=>{const d=new Date(iso+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const today=mskDay(new Date().toISOString());
const DAYS=(process.env.DAYS||'').split(',').map(s=>s.trim()).filter(Boolean);
if(!DAYS.length)DAYS.push(addDays(today,-2));
const d=DAYS[0]; console.log('День:',d);
// Проход 7 (22.10.2026): теряет ли чтение начислений «как в plan.html» (страницы по 1000, order=source_id — не уникален) строки
// Проход 8 (26.10.2026): в каком поясе время отправления в API — сверка с выгрузкой кабинета (CHECK=time, DAYS = один день).
// Печатает только последние 4 символа номера отправления и время created_at / in_process_at как их отдаёт API.
if(process.env.CHECK==='time'){
  const d=DAYS[0];const j=(await ozon('/v3/posting/fbo/list',{dir:'ASC',filter:{since:d+'T18:00:00.000Z',to:d+'T23:59:59.999Z'},limit:100,cursor:''})).json;
  (j?.postings||[]).filter((p,i)=>i%15===0).slice(0,6).forEach(p=>console.log(`…${p.posting_number.slice(-4)}: created_at ${p.created_at} | in_process_at ${p.in_process_at}`));
  process.exit(0);
}
if(process.env.CHECK==='paging'){
  for(const day of DAYS){
    const dd=day;
    const pg=async ord=>{let out=[],off=0;for(;;){const r=await fetch(`${SB}/rest/v1/ozon_charges?charge_date=eq.${dd}&order=${ord}&select=row_key&limit=1000&offset=${off}`,{headers:SR});const j=await r.json();out=out.concat(j.map(x=>x.row_key));if(j.length<1000)break;off+=1000;}return out;};
    const a=await pg('source_id.asc'),b=await pg('row_key');const sa=new Set(a),sb=new Set(b);
    console.log(`${dd}: как plan.html (order=source_id) строк ${a.length}, уникальных ${sa.size}, дублей ${a.length-sa.size}, потеряно ${[...sb].filter(k=>!sa.has(k)).length}; по row_key строк ${b.length}`);
  }
  console.log('Готово. В базу ничего не записано.');process.exit(0);
}

let acc=[],last_id='',pg=0;
do{const r=await ozon('/v1/finance/accrual/by-day',last_id?{date:d,last_id}:{date:d}); if(r.status!==200){console.log('by-day HTTP',msg(r));break;}
  acc=acc.concat(r.json.accruals||[]); last_id=r.json.last_id||''; pg++;}while(last_id&&pg<500);
console.log('начислений',acc.length);
const fm={};acc.forEach(a=>{const k=a.accrued_category+' '+mask(a.unit_number);fm[k]=(fm[k]||0)+1;});
console.log('Формат unit_number по категориям:');Object.entries(fm).sort((x,y)=>y[1]-x[1]).slice(0,15).forEach(([k,v])=>console.log('  '+k+': '+v));
const niSample=acc.find(a=>a.accrued_category==='NON_ITEM');
if(niSample)printShape('Устройство NON_ITEM[0] (для P&L):',shape(niSample)); else console.log('NON_ITEM-начислений за день нет');
const posts=[...new Set(acc.filter(a=>a.accrued_category==='POSTING').map(a=>a.unit_number))];
console.log('уникальных unit_number у POSTING:',posts.length);

// /v1/finance/accrual/postings — по номерам отправлений
const sample=posts.slice(0,50);
for(const body of [{posting_numbers:sample},{posting_number:sample},{posting_numbers:sample,page:1,page_size:50}]){
  const r=await ozon('/v1/finance/accrual/postings',body);
  console.log(`\n/v1/finance/accrual/postings ${Object.keys(body).join('+')}: HTTP ${msg(r)}`);
  if(r.status===200&&r.json){printShape('  устройство:',shape(r.json));break;}
}
// /v3/posting/fbo/get — одно отправление
for(const path of ['/v3/posting/fbo/get','/v2/posting/fbo/get']){
  const r=await ozon(path,{posting_number:sample[0],with:{analytics_data:true,financial_data:false}});
  console.log(`\n${path}: HTTP ${msg(r)}`);
  if(r.status===200&&r.json){printShape('  устройство:',shape(r.json));
    // сверка с event_date из CSV: дата «принят в обработку» отправлений против event_date строк базы с тем же source_id-префиксом нельзя —
    // в базе нет номера отправления; сравниваем распределение «сколько дней от заказа до начисления»
    const N=Math.min(posts.length,200);const lag={};let got=0;
    for(let i=0;i<N;i++){const g=await ozon(path,{posting_number:posts[i]});const p=g.json?.result||g.json;const t=p?.in_process_at||p?.created_at;
      if(!t)continue;got++;const days=Math.round((new Date(d+'T12:00:00Z')-new Date(mskDay(t)+'T12:00:00Z'))/864e5);lag[days]=(lag[days]||0)+1;}
    console.log(`  API: дней от «принят в обработку» до начисления (${got} из ${N} отправлений):`,JSON.stringify(lag));
    break;
  }
}
// ===== Проход 7: поиск комиссии (type_id=69) в postings (декабрь 2026) =====
// Проблема: с 01.12.2026 commission.sale_commission в by-day = 0 у всех товаров.
// Гипотеза 1: комиссия переехала в /v1/finance/accrual/postings (type_id=69).
// Гипотеза 2: в by-day есть вложенное поле commission.commission (схема, не задокументированная в списке полей).
console.log('\n===== Проход 7: комиссия Ozon =====');
const num=v=>Number(v?.amount??v??0);

// 7a. commission.commission внутри by-day — структура и значения
let commComm=0, commCommCnt=0, commCommTypes=new Set(), commCommSamples=[];
let totalProducts=0, scZero=0, ccNull=0;
acc.forEach(a=>{(a.posting?.products||[]).forEach(pr=>{
  totalProducts++;
  const cc=pr.commission?.commission;
  const sc=num(pr.commission?.sale_commission);
  if(Math.abs(sc)<0.005)scZero++;
  if(cc!=null){
    commCommCnt++;
    const v=num(cc);
    commComm+=v;
    commCommTypes.add(typeof cc+(cc&&typeof cc==='object'?': '+Object.keys(cc).join(','):''));
    if(commCommSamples.length<5)commCommSamples.push({sc,cc:v,type:typeof cc});
  }else{ccNull++;}
})});
console.log(`7a. commission.commission в by-day: товаров всего ${totalProducts}, с cc ${commCommCnt} (${commCommCnt?Math.round(commCommCnt/totalProducts*100):0}%), без cc ${ccNull}, sale_commission=0 у ${scZero}/${totalProducts}`);
console.log(`  типы значений: ${[...commCommTypes].join(' | ')}`);
if(commCommSamples.length)commCommSamples.forEach(s=>console.log(`  образец: sale_commission=${s.sc}, commission.commission=${s.cc} (${s.type})`));

// 7b. /v1/finance/accrual/postings — запрос с type_id=69
const POSTING_NS=posts.filter(pn=>/^\d+-\d+-\d+$/.test(String(pn))); // postings принимает номера из трёх групп цифр
console.log(`7b. unit_number в формате «цифры-цифры-цифры»: ${POSTING_NS.length} из ${posts.length}`);
const BATCH=200, seenTypes=new Set(), type69={cnt:0,sum:0};
let batches=0,empty=0;
for(let i=0;i<POSTING_NS.length;i+=BATCH){
  const batch=POSTING_NS.slice(i,i+BATCH);
  const r=await ozon('/v1/finance/accrual/postings',{posting_numbers:batch});
  if(r.status!==200){console.log(`  postings HTTP ${msg(r)} на батче ${i}`);continue;}
  batches++;
  const list=r.json?.posting_accruals||r.json?.result||[];
  if(!list.length){empty++;continue;}
  list.forEach(p=>(p.accruals||[]).forEach(x=>{
    seenTypes.add(x.type_id);
    if(x.type_id===69){
      type69.cnt++;
      type69.sum+=num(x.accrued);
    }
  }));
}
console.log(`  батчей ${batches}, пустых ${empty}`);
console.log(`  type_id=69: строк ${type69.cnt}, доля от эталона кабинета см. ниже`);

// Вывод всех type_id (без значений, публичный репозиторий)
if(seenTypes.size)console.log(`  встреченные type_id (${seenTypes.size}): ${[...seenTypes].sort((a,b)=>a-b).join(', ')}`);

// 7c. Структура одного ответа postings
if(POSTING_NS.length){
  const r=await ozon('/v1/finance/accrual/postings',{posting_numbers:POSTING_NS.slice(0,1)});
  if(r.status===200){
    const first=r.json?.posting_accruals?.[0]||r.json?.result?.[0];
    if(first)printShape('  устройство postings[0]:',shape(first));
  }
}

const db=await sbAll(`ozon_charges?charge_date=eq.${d}&charge_type=eq.${encodeURIComponent('Выручка')}&select=event_date&order=row_key`);
const lagB={};db.forEach(x=>{if(!x.event_date)return;const days=Math.round((new Date(d+'T12:00:00Z')-new Date(x.event_date+'T12:00:00Z'))/864e5);lagB[days]=(lagB[days]||0)+1;});
console.log('  база (CSV, «Выручка»): дней от event_date до начисления:',JSON.stringify(lagB));
console.log('\nГотово. В базу ничего не записано.');
