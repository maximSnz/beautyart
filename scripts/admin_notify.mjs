// Telegram-бот администратора (этап 3): итоги ночной загрузки и тревоги.
// С 03.11.2026 (решение владельца) ежедневная сводка не рассылается: итоги пишутся в журнал admin_load_log, бот показывает их
// по кнопкам меню (Edge Function tg-bot, «Админ → Дата / Лог ошибок»); в Telegram сами по себе уходят только тревоги.
// MODE=load  — шаг после ozon-daily-load (всегда, даже при падении): итоги шагов из load_summary.txt + свежесть → журнал;
//              загрузка не удалась или журнал недоступен — сообщение в Telegram.
// LOAD=wb   — то же для ночной загрузки WB (wb-daily-load, только ИП): своя свежесть (заказы, остатки WB), в заголовке и журнале — «WB».
// MODE=watch — сторож: упала синхронизация товаров / нет успешной загрузки дольше 32 ч / устарели данные / не собраны
//              цены витрины или аналитика Ozon — тревога (Telegram + журнал); при ручном запуске — полный статус.
// Сообщение уходит только в Telegram (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID); в публичный лог цифры не пишутся.
import fs from 'node:fs';
const SB=process.env.SUPABASE_URL, SR={apikey:process.env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`};
const REPO=process.env.GITHUB_REPOSITORY||'', ENT=/-ooo$/.test(REPO)?'ООО':'ИП';
const MODE=process.env.MODE||'watch', EVENT=process.env.EVENT||'', WB=process.env.LOAD==='wb';
const mskDay=iso=>new Date(new Date(iso).getTime()+3*3600e3).toISOString().slice(0,10);
const mskTime=iso=>new Date(new Date(iso).getTime()+3*3600e3).toISOString().slice(11,16);
const addDays=(iso,n)=>{const d=new Date(iso+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const dm=iso=>iso?iso.slice(8,10)+'.'+iso.slice(5,7):'—';
const esc=s=>String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const TODAY=mskDay(new Date().toISOString()), YEST=addDays(TODAY,-1);

async function lastValue(table,col){
  try{const r=await fetch(`${SB}/rest/v1/${table}?select=${col}&order=${col}.desc.nullslast&limit=1`,{headers:SR,signal:AbortSignal.timeout(30000)});
    if(!r.ok)return null;const j=await r.json();return j[0]?.[col]??null;}catch(e){return null;}
}
// последний день с данными без сортировки всей таблицы: по дням назад от вчера (до 7), запрос «день = X, 1 строка».
// Для ozon_charges (~2 млн строк ИП): order=charge_date.desc не укладывался в лимит времени базы — бот писал «начисления —» (12.11.2026).
async function lastDayEq(table,col){
  for(let i=1;i<=7;i++){const d=addDays(TODAY,-i);
    try{const r=await fetch(`${SB}/rest/v1/${table}?${col}=eq.${d}&select=${col}&limit=1`,{headers:SR,signal:AbortSignal.timeout(30000)});
      if(!r.ok)return null;if((await r.json()).length)return d;}catch(e){return null;}}
  return null;
}
// свежесть: заказы/начисления/остатки/маржа/реклама — не старше need (по умолчанию вчера; реклама из API с 30.10.2026); спрос — не старше суток
async function freshness(need=YEST){
  if(WB){const out=[];let bad=0;
    for(const [name,t,c] of [['заказы WB','wb_orders','order_day'],['остатки WB','wb_stock_history','report_date']]){const v=await lastValue(t,c);const ok=v&&String(v).slice(0,10)>=need;if(!ok)bad++;out.push(`${ok?'':'⚠️'}${name} ${dm(v&&String(v).slice(0,10))}`);}
    return {text:out.join(' · '),bad};}
  const f=[['заказы','product_sales','sale_date',need],['начисления','ozon_charges','charge_date',need],['остатки','stock_history','report_date',need],
           ['маржа CF','cf_daily','day',need],['реклама','ozon_ad_spend','spend_date',need]];
  const out=[];let bad=0;
  for(const [name,t,c,nd] of f){const v=t==='ozon_charges'?await lastDayEq(t,c):await lastValue(t,c);const ok=v&&String(v).slice(0,10)>=nd;if(!ok)bad++;out.push(`${ok?'':'⚠️'}${name} ${dm(v&&String(v).slice(0,10))}`);}
  const cd=await lastValue('cluster_demand','updated_at');const cdOk=cd&&(Date.now()-new Date(cd).getTime())<26*3600e3;if(!cdOk)bad++;
  out.push(`${cdOk?'':'⚠️'}спрос ${cd?dm(mskDay(cd))+' '+mskTime(cd):'—'}`);
  return {text:out.join(' · '),bad};
}
async function gh(path){
  const r=await fetch(`https://api.github.com/repos/${REPO}/${path}`,{headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(30000)});
  return r.ok?r.json():null;
}
// запись в журнал admin_load_log (sql/2026-11-03_admin_load_log.sql); false — таблицы нет или ошибка
async function log(row){
  try{const r=await fetch(`${SB}/rest/v1/admin_load_log`,{method:'POST',headers:{...SR,'Content-Type':'application/json',Prefer:'return=minimal'},
    body:JSON.stringify(row),signal:AbortSignal.timeout(30000)});console.log('Журнал:',r.ok?'записано':'ошибка HTTP '+r.status);return r.ok;}
  catch(e){console.log('Журнал: ошибка',e.message);return false;}
}
const RUN_URL=process.env.RUN_URL||`${process.env.GITHUB_SERVER_URL||'https://github.com'}/${REPO}/actions/runs/${process.env.GITHUB_RUN_ID||''}`;
async function send(text){
  const r=await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chat_id:process.env.TELEGRAM_CHAT_ID,text,parse_mode:'HTML',disable_web_page_preview:true})});
  console.log('Telegram:',r.ok?'отправлено':'ошибка HTTP '+r.status);
  if(!r.ok)process.exitCode=1;
}

if(MODE==='load'){
  const fr=await freshness();
  const st=process.env.STATUS||'unknown', ok=st==='success', write=process.env.WRITE==='1';
  let lines=[];try{lines=fs.readFileSync('load_summary.txt','utf8').split('\n').filter(Boolean);}catch(e){}
  const head=`${ok?'✅':'❌'} <b>${ENT}</b> · ${WB?'WB · ':''}ночная загрузка за ${dm(process.env.DAY||YEST)} — ${ok?'готово':st==='cancelled'?'остановлена (время вышло?)':'ОШИБКА'}${write?'':' (режим проверки)'}`;
  const body=lines.map(esc).join('\n')||(ok?'':'итогов шагов нет — упала в самом начале');
  const logged=await log({kind:'load',day:process.env.DAY||YEST,status:st,write,summary:(WB?['WB'+(lines.length?':':' — итогов шагов нет'),...lines]:lines).join('\n')||null,freshness:fr.text,run_url:RUN_URL});
  if(!ok||!logged)await send(`${head}\n${body}\n\n<i>Свежесть:</i> ${fr.text}\n<a href="${RUN_URL}">лог запуска</a>${logged?'':'\n<i>журнал admin_load_log недоступен — сводка отправлена сообщением</i>'}`);
  else if(lines.some(l=>l.startsWith('ℹ️')))await send(`${head}\n${lines.filter(l=>l.startsWith('ℹ️')).map(esc).join('\n')}\n<a href="${RUN_URL}">лог запуска</a>`); // ℹ️ — присылать и при успехе (12.11.2026: «Оплата за заказ» с артикулами)
  else console.log('Загрузка успешна, итоги — в журнале, сообщение не отправлено');
}else{
  const alerts=[];
  const sync=(await gh('actions/workflows/ozon-products-sync.yml/runs?per_page=1'))?.workflow_runs?.[0];
  const load=(await gh('actions/workflows/ozon-daily-load.yml/runs?per_page=10'))?.workflow_runs||[];
  const loadOk=load.length>0; // удалось ли прочитать список запусков (GitHub API доступен)
  const loadRunning=load.some(r=>r.status!=='completed'); // загрузка идёт прямо сейчас — тревожить рано
  const lastOk=load.find(r=>r.conclusion==='success'&&['workflow_run','workflow_dispatch'].includes(r.event)); // 18.11.2026: ручной перезапуск тоже считается (17.11 ложная тревога после перезапуска в 07:59)
  const lastOkH=lastOk?(Date.now()-new Date(lastOk.created_at).getTime())/3600e3:Infinity;
  // 30.11.2026: GitHub задерживает плановые запуски на часы, и сторож приходил РАНЬШЕ ночной загрузки — отсюда были
  // ложные «сегодня нет загрузки» и «устаревшие данные». Теперь свежесть считаем от дня последней успешной загрузки
  // (вчера по Москве на момент её запуска), а пропуск загрузки — по времени (нет успешной дольше 32 ч при обычном ~24 ч).
  const needDay=lastOk?addDays(mskDay(lastOk.created_at),-1):YEST;
  const fr=await freshness(needDay);
  const okToday=!!load.find(r=>r.conclusion==='success'&&mskDay(r.created_at)===TODAY&&['workflow_run','workflow_dispatch'].includes(r.event)); // для статуса ручного запуска
  if(sync&&sync.status==='completed'&&sync.conclusion!=='success'&&mskDay(sync.created_at)===TODAY)alerts.push(`❌ синхронизация товаров упала (${mskTime(sync.created_at)} Мск) — ночная загрузка не запускалась. <a href="${sync.html_url}">лог</a>`);
  if(!loadRunning&&loadOk&&EVENT!=='workflow_run'&&lastOkH>32)alerts.push(`❌ нет успешной ночной загрузки${lastOk?` больше ${Math.round(lastOkH)} ч — последняя: ${dm(mskDay(lastOk.created_at))} ${mskTime(lastOk.created_at)}, ${lastOk.conclusion||lastOk.status}`:' — за последние запуски успешных нет'}`);
  if(!loadRunning&&loadOk&&EVENT!=='workflow_run'&&fr.bad)alerts.push(`⚠️ устаревшие данные: ${fr.text}`);
  // Цены Ozon (этап 5 плана цен): сбор теперь РУЧНОЙ (решение владельца 25.11.2026, автосбор отменён) — вечером напоминаем, если снимка за сегодня нет.
  if(new Date(Date.now()+3*3600e3).getUTCHours()>=15){
    const snap=await lastValue('market_price_snapshot','day');
    if(!snap||String(snap).slice(0,10)<TODAY)
      alerts.push(`⚠️ цены витрины Ozon за сегодня не собраны — последний снимок ${snap?dm(String(snap).slice(0,10)):'—'}. Запустите вручную: «Запустить цены Ozon.command»`);
  }
  // Аналитика Ozon (этап 6 плана цен): сбор теперь РУЧНОЙ (решение владельца 26.11.2026) — напоминаем, если доли не обновлялись 4 дня.
  const anaDay=await lastValue('market_category_daily','day');
  if(!anaDay||String(anaDay).slice(0,10)<addDays(TODAY,-4))
    alerts.push(`⚠️ доли категорий Ozon не обновлялись (последние ${anaDay?dm(String(anaDay).slice(0,10)):'—'}). Запустите вручную: «Запустить аналитику Ozon.command»`);
  if(alerts.length){await send(`<b>${ENT}</b> · сторож\n${alerts.join('\n')}`);
    await log({kind:'watch',day:TODAY,status:'alert',summary:alerts.join('\n').replace(/<[^>]+>/g,''),freshness:fr.text,run_url:sync&&alerts[0].includes('синхронизация')?sync.html_url:RUN_URL});}
  else if(EVENT==='workflow_dispatch')await send(`🟢 <b>${ENT}</b> · сторож: всё в порядке\nсинхронизация ${sync?dm(mskDay(sync.created_at))+' '+mskTime(sync.created_at)+' '+(sync.conclusion||sync.status):'—'} · загрузка ${okToday?'сегодня ✅':'—'}\n<i>Свежесть:</i> ${fr.text}`);
  else console.log('Сторож: тревог нет, сообщение не отправлено');
}
