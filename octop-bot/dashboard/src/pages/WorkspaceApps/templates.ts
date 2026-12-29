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
  :root{color-scheme:light dark;--ink:#18223a;--weak:#5e6d84;--line:#e5eaf1;--paper:#fff;--bg:#f7f9fc;--brand:#4f46e5;--accent:#0e907a}
  @media(prefers-color-scheme:dark){:root{--ink:#f1f4fa;--weak:#acb6ce;--line:#313746;--paper:#1e2431;--bg:#161b26;--brand:#9f9cfb;--accent:#5cd5be}}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,sans-serif}
  main{margin:auto;padding:clamp(16px,4vw,38px);max-width:1000px}h1,h2,p{margin:0;overflow-wrap:anywhere}
  h1{font-size:22px;letter-spacing:-.5px}h2{font-size:14px;font-weight:600}
  header,.line{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
  header{margin:4px 0 20px}.badge,small,label,p{font-size:12px;color:var(--weak)}
  .badge{display:inline-flex;align-items:center;background:var(--bg);border:1px solid var(--line);border-radius:16px;padding:3px 10px}
  .badge:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);margin-right:6px}
  section,article,details{border:1px solid var(--line);border-radius:14px;padding:16px;background:var(--paper);margin:12px 0}
  .stats{display:grid;gap:10px;grid-template-columns:repeat(3,minmax(0,1fr))}article{margin:0;padding:14px}
  b{display:block;font-size:clamp(16px,4.6vw,27px);letter-spacing:-.04em;line-height:1.4;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  svg{display:block;width:100%;height:auto;margin:18px 0 4px;color:var(--brand)}.good{color:var(--accent)}.risk{color:#cf742c}
  button,textarea,input,select{border:1px solid var(--line);border-radius:8px;background:var(--paper);color:inherit;font:inherit;padding:6px 10px}
  button,select,summary{cursor:pointer}button{font-weight:600;font-size:12px}button:hover,summary:hover{color:var(--brand)}
  summary{font-size:13px;font-weight:600}details[open] summary{margin-bottom:12px}
  .filters{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:8px;margin-top:10px}
  .filters input,.filters select{min-width:0;width:100%}
  @media(max-width:500px){.filters{grid-template-columns:1fr 1fr}.filters input{grid-column:1/-1}}
  textarea{display:block;width:100%;font:12px/1.6 ui-monospace,monospace;resize:vertical;margin:6px 0 10px;min-height:100px}
  .entry{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid var(--line)}
  .entry:last-child{border:none;padding-bottom:0}.entry span{min-width:0;flex:1;overflow-wrap:anywhere}.entry strong{font-size:13px}
  .hero{padding:clamp(16px,6vw,56px);margin-top:6vh;border-top:3px solid var(--brand)}
  .hero h1{font-size:clamp(24px,5vw,42px);margin:16px 0}.hero p{font-size:15px;max-width:52ch;white-space:pre-wrap}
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
  function chart(rows) {
    const values=rows.map(r=>Number(r[1]));
    const max=Math.max(...values,1);
    const points=values.map((v,i)=>[8 + i*584/Math.max(1,values.length-1),154 - v*138/max]);
    const line=points.map(p=>p.join(',')).join(' ');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 600 166');
    svg.setAttribute('role','img'); svg.setAttribute('aria-label',labels.trend);
    svg.innerHTML='<defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'+
      '<path d="M8 16H592M8 62H592M8 108H592M8 154H592" stroke="var(--line)" stroke-dasharray="4 3"/>'+
      '<polygon points="8,154 '+line+' 592,154" fill="url(#wash)"/>'+
      '<polyline points="'+line+'" stroke="currentColor" stroke-width="3" fill="none" stroke-linejoin="round"/>'+
      '<circle cx="'+points.at(-1)[0]+'" cy="'+points.at(-1)[1]+'" r="5" fill="currentColor"/>';
    const dates=document.createElement('div'); dates.className='line';
    for(const value of [rows[0][0],rows.at(-1)[0]]){
      const date=document.createElement('small'); date.textContent=value; dates.append(date);
    }
    $('trend').replaceChildren(svg,dates);
  }
  function render() {
    const revenue = kind==='revenue';
    $('stats').replaceChildren();
    $('rows').replaceChildren();
    $('badge').textContent=sample ? labels.sample : labels.personal;
    if(revenue){
      const period=data.slice(-Number($('period').value));
      const amount=sum(period,1), refund=sum(period,2);
      metric(labels.latest,money(data.at(-1)[1]*1));
      metric(labels.week,money(sum(data.slice(-7),1)));
      metric(labels.refund,rate(amount,refund),refund>amount*0.05?'risk':'good');
      chart(period);
    } else {
      metric(labels.total,data.length);
      metric(labels.high,data.filter(r=>r[2]==='1').length,'risk');
      metric(labels.normal,data.filter(r=>r[2]==='0').length,'good');
    }
    const visible = revenue ? data.slice(-7).reverse() : data.filter(r=>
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
  const csv=rows=>rows.map(r=>r.join(',')).join('\n');
  source.oninput=()=>{ $('status').textContent=''; };
  $('apply').onclick=async()=>{
    const input=source.value;
    const rows=input.trim().split(/\r?\n/).map(line=>line.split(/[,\t]/).map(s=>s.trim()));
    if(!valid(rows)) { $('status').textContent=labels.invalid; return; }
    $('apply').disabled=true;
    try {
      await window.oteam.save(rows);
      updateRows(rows,false);
      if(input===source.value) $('status').textContent=labels.saved;
    } catch { $('status').textContent=labels.error; }
    finally { $('apply').disabled=false; }
  };
  $('query')?.addEventListener('input',render);
  $('origin')?.addEventListener('change',render);
  $('priority')?.addEventListener('change',render);
  $('period')?.addEventListener('change',render);
  source.value=csv(data);
  updateRows(data,true);
  if(window.oteam) window.oteam.load().then(rows=>{
    if(sample && valid(rows)) {
      if(source.value===csv(data)) source.value=csv(rows);
      updateRows(rows,false);
    }
  }).catch(()=>{$('status').textContent=labels.error;});
  else $('editor').hidden=true;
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
  draft: Omit<AppDraft, "html">,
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
    return (
      head +
      `<section class="hero"><small>Oteam</small><h1>${title}</h1><p>${text(
        kind,
      )}</p></section>` +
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
      "noResults",
      "invalid",
      "saved",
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
    <details id="editor"><summary>${text("import")}</summary><label>${text(
      revenue ? "revenueFormat" : "listFormat",
    )}<textarea id="source" spellcheck="false"></textarea></label><div class="line"><small role="status" id="status"></small><button id="apply">${text(
      "save",
    )}</button></div></details>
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
