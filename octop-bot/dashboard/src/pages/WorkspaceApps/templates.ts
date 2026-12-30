import { boardHtml, defaultBoard } from "./boardSpec";
import type { TFunction } from "i18next";
import type {
  AppAudience,
  AppDraft,
  AppTemplate,
  WorkspaceApp,
} from "../../api/modules/workspaceApps";

export const templates: Record<AppAudience, AppTemplate[]> = {
  internal: ["release", "tracker", "radar", "revenue"],
  external: ["showcase", "feedback", "events"],
};

export function example(t: TFunction, template: AppTemplate) {
  return {
    title: t(`workspaceApps.examples.${template}.title`),
    brief: t(`workspaceApps.examples.${template}.brief`),
  };
}

export function appPrompt(t: TFunction, app: WorkspaceApp, edit: boolean) {
  return [
    t(
      edit
        ? "workspaceApps.editInstruction"
        : "workspaceApps.createInstruction",
      {
        title: app.title,
        audience: t(`workspaceApps.${app.audience}`),
        file: app.file,
      },
    ),
    app.brief,
    app.template === "tracker"
      ? t("workspaceApps.boardInstruction")
      : t("workspaceApps.fileInstruction"),
    app.template === "tracker"
      ? ""
      : app.audience === "internal"
      ? t("workspaceApps.dataInstruction")
      : t("workspaceApps.publicInstruction"),
    app.template === "feedback" ? t("workspaceApps.formInstruction") : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const starterStyles = `
  :root{color-scheme:light dark;--ink:#18223a;--weak:#5e6d84;--line:#e5eaf1;--paper:#fff;--bg:#f7f9fc;--brand:#4f46e5;--accent:#0b7864;--risk:#a34b0b}
  @media(prefers-color-scheme:dark){:root{--ink:#f1f4fa;--weak:#acb6ce;--line:#313746;--paper:#1e2431;--bg:#161b26;--brand:#9f9cfb;--accent:#5cd5be;--risk:#f7ad69}}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,sans-serif}
  main{margin:auto;padding:clamp(16px,4vw,38px);max-width:1000px}h1,h2,p{margin:0;overflow-wrap:anywhere}
  h1{font-size:22px;letter-spacing:-.5px}h2{font-size:14px;font-weight:600}
  header,.line{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
  header{margin:4px 0 20px}.badge,small,label,p{font-size:12px;color:var(--weak)}
  .badge{display:inline-flex;align-items:center;background:var(--bg);border:1px solid var(--line);border-radius:16px;padding:3px 10px}
  #loadProblem{color:var(--ink);border-left:3px solid var(--brand)}
  #loadProblem button{margin-left:8px}
  #conflict{border-left:3px solid var(--risk);padding-left:10px;margin:10px 0}
  #conflict p{color:var(--ink)}#conflict label{display:block;margin-top:6px}
  #conflict button,#conflict .ack{min-height:40px}#conflict .ack{display:flex;align-items:center;gap:6px}
  #replace{min-width:18px;height:18px}
  button:disabled{opacity:.55;cursor:default}
  .badge:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);margin-right:6px}
  section,article,details{border:1px solid var(--line);border-radius:14px;padding:16px;background:var(--paper);margin:12px 0}
  .stats{display:grid;gap:10px;grid-template-columns:repeat(3,minmax(0,1fr))}article{margin:0;padding:14px}
  b{display:block;font-size:clamp(16px,4.6vw,27px);letter-spacing:-.04em;line-height:1.4;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  svg{display:block;width:100%;height:auto;margin:18px 0 4px;color:var(--brand)}.good{color:var(--accent)}.risk{color:var(--risk)}
  button,textarea,input,select{border:1px solid var(--line);border-radius:8px;background:var(--paper);color:inherit;font:inherit;padding:6px 10px}
  button,select,summary{cursor:pointer}button{font-weight:600;font-size:12px}button:hover,summary:hover{color:var(--brand)}
  input::placeholder{color:var(--weak);opacity:1}
  #editor{padding-block:0}#editor[open]{padding-bottom:12px}
  summary{font-size:13px;font-weight:600;color:var(--brand);padding:12px 0}
  #editor p{margin-bottom:8px}
  .filters{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:8px;margin-top:10px}
  .filters input,.filters select{min-width:0;width:100%}
  @media(max-width:500px){.filters{grid-template-columns:1fr 1fr}.filters input{grid-column:1/-1}}
  textarea{display:block;width:100%;font:12px/1.6 ui-monospace,monospace;white-space:pre;tab-size:2;overflow:auto;resize:vertical;margin:6px 0 10px;min-height:100px}
  .entry{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid var(--line)}
  .entry:last-child{border:none;padding-bottom:0}.entry span{min-width:0;flex:1;overflow-wrap:anywhere}.entry strong{font-size:13px}
  .hero{padding:clamp(16px,6vw,56px);margin-top:6vh;border-top:3px solid var(--brand)}
  .hero h1{font-size:clamp(24px,5vw,42px);margin:16px 0}.hero p{font-size:15px;max-width:52ch;white-space:pre-wrap}
  @media(max-width:480px){textarea,input,select{font-size:16px}button,summary{min-height:38px}}
  @media(max-width:430px){.stats{gap:6px}article{padding:10px 8px}section,details{padding:12px}.entry{gap:7px}small{font-size:11px}}
`;

const boardScript = String.raw`
  const $ = (id) => document.getElementById(id);
  const metric = (name, value, cls='') => {
    const card = document.createElement('article');
    const caption = document.createElement('small');
    const number = document.createElement('b');
    caption.textContent=name; number.textContent=value; number.className=cls;
    card.append(caption,number); $('stats').append(card);
  };
  const money = n => n.toLocaleString(locale,{maximumFractionDigits:2});
  const rate = (amount,refund) => amount>0 ? (refund/amount*100).toFixed(1)+'%' : '—';
  const sum = (rows,col) => rows.reduce((total,r)=>total+Number(r[col]),0);
  function dateValue(day) {
    const parts=/^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})$/.exec(day);
    if(!parts || parts[1]==='0000') return NaN;
    const iso=[parts[1] || '2000',parts[2].padStart(2,'0'),parts[3].padStart(2,'0')].join('-');
    const ms=Date.parse(iso);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===iso ? ms : NaN;
  }
  function recent(days) {
    const last=dateValue(data.at(-1)[0]);
    // Personal data from previous templates may use free-form labels.
    if(!Number.isFinite(last)) return data.slice(-days);
    return data.filter(row=>dateValue(row[0])>last-days*86400000);
  }
  function chart(rows) {
    const note=document.createElement('p');
    if(rows.length===1){
      note.textContent=rows[0][0]+' · '+labels.singleDay;
      $('trend').replaceChildren(note);
      return;
    }
    const values=rows.map(r=>Number(r[1]));
    const max=Math.max(...values,1);
    const days=rows.map(r=>dateValue(r[0]));
    const span=days.at(-1)-days[0];
    const gaps=span>(days.length-1)*86400000 && days.every(Number.isFinite);
    const points=values.map((v,i)=>[
      8 + 584*(gaps ? (days[i]-days[0])/span : i/(values.length-1)),154 - v*138/max
    ]);
    const line=points.map(p=>p.join(',')).join(' ');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 600 166');
    svg.setAttribute('role','img'); svg.setAttribute('aria-label',labels.trend);
    // Only measured dates get marks. Connecting across gaps would suggest
    // values for days that were never supplied.
    const marks=gaps ? points.map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="6" fill="currentColor"/>').join('')
      : '<defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'+
        '<polygon points="8,154 '+line+' 592,154" fill="url(#wash)"/>'+
        '<polyline points="'+line+'" stroke="currentColor" stroke-width="3" fill="none" stroke-linejoin="round"/>'+
        '<circle cx="'+points.at(-1)[0]+'" cy="'+points.at(-1)[1]+'" r="5" fill="currentColor"/>';
    svg.innerHTML='<path d="M8 16H592M8 62H592M8 108H592M8 154H592" stroke="var(--line)" stroke-dasharray="4 3"/>'+marks;
    const dates=document.createElement('div'); dates.className='line';
    for(const value of [rows[0][0],rows.at(-1)[0]]){
      const date=document.createElement('small'); date.textContent=value; dates.append(date);
    }
    if(gaps) note.textContent=labels.gaps;
    $('trend').replaceChildren(svg,dates,...(gaps?[note]:[]));
  }
  function render() {
    const revenue = kind==='revenue';
    $('stats').replaceChildren();
    $('rows').replaceChildren();
    $('badge').textContent=sample ? labels.sample : labels.personal;
    const period=revenue ? recent(Number($('period').value)) : [];
    if(revenue){
      const amount=sum(period,1), refund=sum(period,2);
      metric(labels.latest,money(data.at(-1)[1]*1));
      metric(labels.week,money(sum(recent(7),1)));
      metric($('period').selectedOptions[0].textContent+' · '+labels.refund,rate(amount,refund),refund>amount*0.05?'risk':'good');
      chart(period);
    } else {
      metric(labels.total,data.length);
      metric(labels.high,data.filter(r=>r[2]==='1').length,'risk');
      metric(labels.normal,data.filter(r=>r[2]==='0').length,'good');
    }
    const visible = revenue ? period.reverse() : data.filter(r=>
      (!$('origin').value || r[0]===$('origin').value) &&
      (!$('priority').value || r[2]===$('priority').value) &&
      (r[0]+' '+r[1]).toLowerCase().includes($('query').value.trim().toLowerCase()));
    if(!visible.length) $('rows').textContent=labels.noResults;
    for(const [name,detail,status] of visible){
      const row=document.createElement('div'); row.className='entry';
      const label=document.createElement('span');
      const title=document.createElement('strong'); title.textContent=name; label.append(title);
      if(!revenue){
        const text=document.createElement('p'); text.textContent=detail; label.append(text);
      }
      const info=document.createElement('small');
      info.textContent=revenue ? money(detail*1) : status==='1'?labels.high:labels.normal;
      info.className=(revenue ? Number(status)>Number(detail)*0.05 : status==='1')?'risk':'good';
      row.append(label,info);
      if(revenue){
        const ratio=document.createElement('small');
        ratio.textContent=rate(Number(detail),Number(status));
        row.append(ratio);
      }
      $('rows').append(row);
    }
  }
  function valid(rows){
    return Array.isArray(rows) && rows.length>0 && rows.length<=200 &&
      rows.every(r=>Array.isArray(r) && r.length===3 && r.every(v=>typeof v==='string' && v.length>0) &&
        (kind==='revenue' ? r.slice(1).every(v=>Number.isFinite(Number(v)) && Number(v)>=0) : ['0','1'].includes(r[2])));
  }
  function updateRows(rows, isSample){
    data=rows; sample=isSample;
    if($('origin')){
      const select=$('origin');
      const previous=select.value;
      select.length=1;
      for(const name of new Set(rows.map(r=>r[0]))) select.add(new Option(name,name));
      select.value=rows.some(r=>r[0]===previous) ? previous : '';
    }
    render();
  }
  const source=$('source');
  const sheet=rows=>rows.map(r=>r.join('\t')).join('\n');
  function readSheet(input) {
    const revenue=kind==='revenue';
    const lines=input.split(/\r\n?|\n/).map((text,i)=>({text,i})).filter(({text})=>text.trim());
    if(lines.length) {
      const cells=lines[0].text.split(/[\t,]/).map(s=>s.trim());
      const header=revenue ? [/^(日期|date)$/i,/^(营收|收入|revenue|amount)$/i,/^(退款金额|退款|refunds?)$/i]
        : [/^(名称|来源|name|source)$/i,/^(说明|描述|description|details?)$/i,/^(关注级别|级别|priority)$/i];
      if(cells.length===3 && header.every((pattern,i)=>pattern.test(cells[i]))) lines.shift();
    }
    if(!lines.length || lines.length>200) return {error:labels.invalid};
    const rows=[];
    let previous;
    for(const {text,i} of lines) {
      const invalid=reason=>({error:labels.line.replace('{n}',String(i+1))+' · '+reason});
      const fields=text.split(text.includes('\t')?'\t':',').map(s=>s.trim());
      if(fields.length!==3 || fields.some(v=>!v)) return invalid(labels.columns);
      if(revenue) {
        const day=dateValue(fields[0]);
        if(!Number.isFinite(day))return invalid(labels.day);
        if(previous!==undefined && day<=previous)return invalid(labels.order);
        previous=day;
        for(const col of [1,2]){
          if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(fields[col]))return invalid(labels.amount);
          fields[col]=fields[col].replace(/,/g,'');
          if(Number(fields[col])>Number.MAX_SAFE_INTEGER/100)return invalid(labels.amount);
        }
      } else if(!['0','1'].includes(fields[2]))return invalid(labels.priority);
      rows.push(fields);
    }
    return new Blob([JSON.stringify(rows)]).size>65536 ? {error:labels.sizeLimit}:{rows};
  }
  const initial=data;
  let clean=sheet(initial), loading=true, saving=false, comparing=false, dirty=false;
  function updateForm(){
    const next=saving || source.value!==clean;
    if(next) window.oteam?.setDirty?.(true,source.value);
    else if(dirty) window.oteam?.setDirty?.(false);
    dirty=next;
    $('apply').disabled=loading || saving || (comparing && !$('replace').checked);
    $('adopt').disabled=$('replace').disabled=saving;
  }
  function review(show){
    comparing=show;
    $('conflict').hidden=!show;
    $('replace').checked=false;
    $('latest').value=show ? (sample ? labels.emptyPersonal : clean) : '';
    $('apply').textContent=show ? labels.replace : labels.save;
    updateForm();
  }
  $('adopt').onclick=()=>{
    source.value=clean;
    $('status').textContent=labels.adopted;
    review(false);
    source.focus();
  };
  $('replace').onchange=updateForm;
  source.oninput=()=>{ $('status').textContent=''; updateForm(); };
  $('apply').onclick=async()=>{
    if($('apply').disabled) return;
    const input=source.value;
    const {rows,error}=readSheet(input);
    if(error) { $('status').textContent=error; return; }
    saving=true;
    updateForm();
    try {
      if(!await window.oteam.saveIfUnchanged(rows)){
        await loadPersonal(true);
        return;
      }
      clean=input;
      updateRows(rows,false);
      review(false);
      $('status').textContent=input===source.value ? labels.saved : labels.newEdits;
    } catch { $('status').textContent=labels.error; }
    finally { saving=false; updateForm(); }
  };
  $('query')?.addEventListener('input',render);
  $('origin')?.addEventListener('change',render);
  $('priority')?.addEventListener('change',render);
  $('period')?.addEventListener('change',render);
  source.value=clean;
  updateRows(data,true);
  let recheck=false;
  async function loadPersonal(conflict=false){
    loading=true;
    recheck=conflict;
    review(false);
    $('retry').disabled=true;
    try{
      const rows=await window.oteam.load();
      if(rows!=null && !valid(rows)) throw new Error();
      const preserve=conflict || source.value!==clean;
      clean=sheet(rows ?? initial);
      if(!preserve) source.value=clean;
      updateRows(rows ?? initial,rows==null);
      $('loadProblem').hidden=true;
      $('status').textContent='';
      loading=false;
      const changed=preserve && (conflict || rows!=null) && source.value!==clean;
      review(changed);
      if(changed){
        $('status').textContent=labels.changed;
        $('conflict').scrollIntoView?.({block:'nearest'});
      } else if(conflict) $('status').textContent=labels.adopted;
    }catch{
      $('loadProblem').hidden=false;
      $('retry').disabled=false;
      $('status').textContent=labels.loadError;
    }
  }
  if(window.oteam){
    $('retry').onclick=()=>loadPersonal(recheck);
    loadPersonal();
  } else $('editor').hidden=true;
`;

function sampleRows(template: AppTemplate, t: TFunction) {
  if (template === "revenue") {
    return [
      92, 105, 96, 128, 124, 142, 123, 106, 114, 110, 98, 102, 120, 143, 128,
      162, 150, 139, 132, 145, 159, 141, 134, 160, 142, 171, 180, 156, 184, 198,
    ].map((n, i) => [
      "11-" + String(i + 1).padStart(2, "0"),
      String(n * 100),
      String(n * (i % 6 === 0 ? 8 : 3)),
    ]);
  }
  const source =
    template === "release"
      ? ["release/main", "feature/mobile", "fix/import", "docs/start"]
      : ["GitHub", "Reddit", "X", "GitHub"];
  return source.map((name, i) => [
    name,
    t(`workspaceApps.sample.${template}${i}`),
    String(i % 2),
  ]);
}

export function starterHtml(
  draft: Omit<AppDraft, "html"> & { publicIntro?: string },
  t: TFunction,
  locale: string,
) {
  if (draft.template === "tracker")
    return boardHtml(defaultBoard(draft.title, t));
  const title = escapeHtml(draft.title);
  const kind = draft.template;
  const text = (key: string) => escapeHtml(t(`workspaceApps.sample.${key}`));
  const head = `<!doctype html><html lang="${escapeHtml(
    locale,
  )}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${starterStyles}</style></head><body><main>`;
  const end = "</main></body></html>";
  if (kind === "blank" || draft.audience === "external") {
    // Only the explicitly public copy belongs in the page. The brief stays private.
    const intro = kind === "showcase" && draft.publicIntro?.trim();
    return (
      head +
      `<section class="hero"><small>Oteam</small><h1>${title}</h1><p>${
        intro ? escapeHtml(intro) : text(kind)
      }</p></section>` +
      end
    );
  }
  const labels = Object.fromEntries(
    [
      "sample",
      "personal",
      "latest",
      "week",
      "refund",
      "total",
      "high",
      "normal",
      "trend",
      "singleDay",
      "gaps",
      "noResults",
      "invalid",
      "line",
      "columns",
      "day",
      "order",
      "amount",
      "priority",
      "sizeLimit",
      "save",
      "saved",
      "newEdits",
      "changed",
      "adopted",
      "emptyPersonal",
      "loadError",
      "replace",
      "error",
    ].map((key) => [key, t(`workspaceApps.sample.${key}`)]),
  );
  const serialize = (value: unknown) =>
    JSON.stringify(value).replace(/</g, "\\u003c");
  const revenue = kind === "revenue";
  return (
    head +
    `
    <header><h1>${title}</h1><span class="badge" id="badge"></span></header>
    <section hidden role="alert" id="loadProblem">${text(
      "loadError",
    )}<button id="retry">${text("retry")}</button></section>
    <details id="editor"><summary>${text("import")}</summary><label>${text(
      revenue ? "revenueFormat" : "listFormat",
    )}<textarea id="source" spellcheck="false" wrap="off"></textarea></label>
    <div id="conflict" hidden>
      <p role="alert">${text("compare")}</p>
      <label>${text(
        "latestData",
      )}<textarea id="latest" readonly wrap="off"></textarea></label>
      <button id="adopt">${text("adopt")}</button>
      <label class="ack"><input id="replace" type="checkbox">${text(
        "allowReplace",
      )}</label>
    </div>
    <p>${text("replaceHint")}</p>
    <div class="line"><small role="status" id="status"></small><button id="apply" disabled>${text(
      "save",
    )}</button></div></details>
    <div id="stats" class="stats"></div>
    ${
      revenue
        ? `<section><div class="line"><h2>${text(
            "trend",
          )}</h2><select id="period" aria-label="${text(
            "period",
          )}"><option value="30">${text(
            "month",
          )}</option><option value="7">${text(
            "lastWeek",
          )}</option></select></div><div id="trend"></div></section>`
        : ""
    }
    <section><div class="line"><h2>${text(kind + "Rows")}</h2>${
      revenue
        ? `<small>${text("amountRate")}</small>`
        : `</div><div class="filters"><input type="search" id="query" placeholder="${text(
            "filter",
          )}" aria-label="${text("filter")}">
            <select id="origin" aria-label="${text(
              "origins",
            )}"><option value="">${text("origins")}</option></select>
            <select id="priority" aria-label="${text(
              "priorities",
            )}"><option value="">${text("priorities")}</option>
            <option value="1">${text("high")}</option><option value="0">${text(
              "normal",
            )}</option></select>`
    }</div><div id="rows"></div></section>
    <script>
    const kind=${serialize(kind)}, labels=${serialize(
      labels,
    )}, locale=${serialize(locale)};
    let sample=true, data=${serialize(sampleRows(kind, t))};
    ${boardScript}
    </script>` +
    end
  );
}
