/* Single-page amortization simulator (SAC + PRICE) with optional extra amortization plans.
   Designed for static hosting + PDF via print CSS (Salvar simulação).
*/
'use strict';

const el = (id) => document.getElementById(id);
const fmtBRL = (n) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtNum = (n) => (Number.isFinite(n) ? n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
const fmtPct = (n) => (Number.isFinite(n) ? n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%' : '—');

function parseBRNumber(str){
  if(!str) return NaN;
  // Accept "118.310,51" or "118310.51" etc
  const s = String(str).trim()
    .replace(/\s/g,'')
    .replace(/R\$/g,'')
    .replace(/\./g,'')
    .replace(',', '.');
  const v = Number(s);
  return Number.isFinite(v) ? v : NaN;
}

function clamp(n, a, b){ return Math.max(a, Math.min(b, n)); }

function addMonths(date, m){
  const d = new Date(date.getTime());
  const day = d.getDate();
  d.setMonth(d.getMonth() + m);

  // Fix JS month overflow for end-of-month dates
  if(d.getDate() < day){
    d.setDate(0);
  }
  return d;
}

function monthLabel(date){
  const months = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
  return months[date.getMonth()] + ' de ' + date.getFullYear();
}

function pmt(rate, nper, pv){
  if(rate === 0) return pv / nper;
  const pow = Math.pow(1 + rate, nper);
  return pv * rate * pow / (pow - 1);
}

function nperFromPmt(rate, pmtValue, pv){
  // Solve n for PRICE: pmt = pv*r*(1+r)^n / ((1+r)^n -1)
  // n = ln(pmt/(pmt-pv*r)) / ln(1+r)
  if(rate === 0) return Math.ceil(pv / pmtValue);
  const denom = pmtValue - pv * rate;
  if(denom <= 0) return Infinity;
  const n = Math.log(pmtValue / denom) / Math.log(1 + rate);
  return Math.ceil(n - 1e-12);
}

function buildExtraEvents(plans, nTotal){
  // returns map installmentIndex(1-based) => extraAmountSum
  const ev = new Map();
  for(const p of plans){
    const amount = p.amount;
    const from = clamp(p.from, 1, nTotal);
    const to = clamp(p.to, 1, nTotal);
    if(!(amount>0) || from>to) continue;

    if(p.freq === 'UMA'){
      const i = from;
      ev.set(i, (ev.get(i)||0) + amount);
    }else{
      const every = clamp(p.every, 1, 9999);
      for(let i=from; i<=to; i+=every){
        ev.set(i, (ev.get(i)||0) + amount);
      }
    }
  }
  return ev;
}

function simulate({principal, startDate, system, ratePct, ratePeriod, n, plans}){
  const rateAnnual = ratePeriod === 'ANUAL';
  const r = (ratePct/100);
  const rm = rateAnnual ? (Math.pow(1+r, 1/12) - 1) : r;

  const events = buildExtraEvents(plans, n);

  const rows = [];
  let saldo = principal;

  let i = 0;
  let payment = 0;
  let amortConst = 0;
  let nRemaining = n;

  // Initial parameters for schedule
  if(system === 'PRICE'){
    payment = pmt(rm, nRemaining, saldo);
  }else{
    amortConst = saldo / nRemaining;
  }

  while(i < n && saldo > 1e-8){
    i += 1;
    const date = addMonths(startDate, i-1);

    const juros = saldo * rm;
    let amort = 0;
    let parcela = 0;

    if(system === 'PRICE'){
      parcela = payment;
      amort = parcela - juros;
      if(amort > saldo) { amort = saldo; parcela = juros + amort; }
    }else{
      amort = amortConst;
      if(amort > saldo) amort = saldo;
      parcela = juros + amort;
    }

    let extra = events.get(i) || 0;
    extra = clamp(extra, 0, saldo - amort); // can't pay more than remaining after regular amort
    let saldoApos = saldo - amort - extra;

    rows.push({
      idx: i,
      date,
      saldoAntes: saldo,
      juros,
      amortMensal: amort,
      taxas: 0,
      correcao: 0,
      parcela,
      amortExtra: extra,
      saldoDepois: saldoApos
    });

    saldo = saldoApos;

    // If extra paid and we still have debt, recalc according to plan mode.
    if(extra > 0 && saldo > 1e-8){
      // Find which plan mode applies at this installment (if multiple, prefer PRAZO if any at this idx)
      const plansHere = plans.filter(p => {
        const from = clamp(p.from, 1, n);
        const to = clamp(p.to, 1, n);
        if(p.freq === 'UMA') return p.amount>0 && i===from;
        const every = clamp(p.every, 1, 9999);
        if(i < from || i > to) return false;
        return ((i - from) % every) === 0;
      });
      const hasPrazo = plansHere.some(p=>p.mode==='PRAZO');
      const mode = hasPrazo ? 'PRAZO' : (plansHere[0]?.mode || 'PRAZO');

      nRemaining = n - i;

      if(system === 'PRICE'){
        if(mode === 'PARCELA'){
          payment = pmt(rm, nRemaining, saldo);
        }else{
          // keep payment; reduce term
          const newN = nperFromPmt(rm, payment, saldo);
          // cap to remaining
          n = i + Math.min(newN, 10000);
        }
      }else{
        if(mode === 'PARCELA'){
          amortConst = saldo / nRemaining;
        }else{
          // keep amortConst; reduce term
          const newN = Math.ceil(saldo / amortConst);
          n = i + Math.min(newN, 10000);
        }
      }
    }
  }

  // Totals
  const totalPago = rows.reduce((s,r)=>s + r.parcela + r.amortExtra + r.taxas + r.correcao, 0);
  const totalJuros = rows.reduce((s,r)=>s + r.juros, 0);
  const totalAmortExtra = rows.reduce((s,r)=>s + r.amortExtra, 0);
  const totalAmort = rows.reduce((s,r)=>s + r.amortMensal + r.amortExtra, 0);

  const first = rows[0];
  const last = rows[rows.length-1];

  return {
    rm,
    rows,
    totals: {
      principal,
      totalPago,
      totalJuros,
      totalAmortExtra,
      totalAmort,
      totalTaxas: 0,
      totalCorrecao: 0,
      nParcelas: rows.length,
      firstParcela: first ? first.parcela : 0,
      lastParcela: last ? last.parcela : 0,
      lastDate: last ? last.date : null
    }
  };
}

function toAnnual(rows){
  const byYear = new Map();
  for(const r of rows){
    const y = r.date.getFullYear();
    const key = y;
    if(!byYear.has(key)){
      byYear.set(key, {
        ano: y,
        divida: r.saldoAntes,
        correcao: 0,
        dividaCorr: r.saldoAntes,
        juros: 0,
        amortMensal: 0,
        taxas: 0,
        parcela: 0,
        amortExtra: 0,
        saldo: r.saldoDepois
      });
    }
    const a = byYear.get(key);
    a.juros += r.juros;
    a.amortMensal += r.amortMensal;
    a.taxas += r.taxas;
    a.parcela += r.parcela;
    a.amortExtra += r.amortExtra;
    a.saldo = r.saldoDepois;
  }
  return Array.from(byYear.values()).sort((a,b)=>a.ano-b.ano);
}

function downloadCsv(rows, viewMode){
  const lines = [];
  if(viewMode === 'ANUAL'){
    lines.push(['Ano','Dívida','Correção','Dívida corrigida','Juros','Amort. mensal','Taxas/Seguros','Parcela','Amortização extra','Saldo'].join(';'));
    const annual = toAnnual(rows);
    for(const r of annual){
      lines.push([
        r.ano,
        fmtNum(r.divida),
        fmtNum(r.correcao),
        fmtNum(r.dividaCorr),
        fmtNum(r.juros),
        fmtNum(r.amortMensal),
        fmtNum(r.taxas),
        fmtNum(r.parcela),
        fmtNum(r.amortExtra),
        fmtNum(r.saldo)
      ].join(';'));
    }
  }else{
    lines.push(['Parcela','Data','Saldo antes','Juros','Amort. mensal','Taxas/Seguros','Correção','Parcela (R$)','Amortização extra','Saldo'].join(';'));
    for(const r of rows){
      lines.push([
        r.idx,
        r.date.toISOString().slice(0,10),
        fmtNum(r.saldoAntes),
        fmtNum(r.juros),
        fmtNum(r.amortMensal),
        fmtNum(r.taxas),
        fmtNum(r.correcao),
        fmtNum(r.parcela),
        fmtNum(r.amortExtra),
        fmtNum(r.saldoDepois)
      ].join(';'));
    }
  }

  const blob = new Blob([lines.join('\n')], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'simulacao_amortizacao.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function kvHTML(model){
  const t = model.totals;
  const rows = [
    ['Valor emprestado', fmtBRL(t.principal)],
    ['Total a ser pago', fmtBRL(t.totalPago)],
    ['Total amortizado', fmtBRL(t.totalAmortExtra)],
    ['Total de juros', fmtBRL(t.totalJuros)],
    ['Total de taxas/seguros', fmtBRL(t.totalTaxas)],
    ['Correção', fmtBRL(t.totalCorrecao)],
    ['Taxa de juros', fmtPct(parseBRNumber(el('rate').value))],
    ['Quantidade de parcelas', String(t.nParcelas)],
    ['Valor da primeira parcela', fmtBRL(t.firstParcela)],
    ['Valor da última parcela', fmtBRL(t.lastParcela)],
    ['Data da última parcela', t.lastDate ? monthLabel(t.lastDate) : '—'],
    ['Sistema de amortização', el('system').value === 'PRICE' ? 'Tabela PRICE' : 'Tabela SAC']
  ];
  return rows.map(([k,v]) => `<div class="kvRow"><span>${k}</span><b>${v}</b></div>`).join('');
}

let charts = { pieBase:null, pieExtra:null, lineBase:null, lineExtra:null };

function renderCharts(baseModel, extraModel){
  // Destroy previous
  for(const k of Object.keys(charts)){
    if(charts[k]){ charts[k].destroy(); charts[k]=null; }
  }

  const mkPie = (canvasId, model) => {
    const ctx = el(canvasId);
    if(!window.Chart || !ctx) return null;
    const t = model.totals;
    const data = {
      labels: ['Financiado','Juros','Taxas/Seguros','Correção'],
      datasets: [{
        data: [t.principal, t.totalJuros, t.totalTaxas, t.totalCorrecao]
      }]
    };
    return new Chart(ctx, { type:'pie', data, options:{ responsive:true, plugins:{ legend:{ position:'top' } } } });
  };

  const mkLine = (canvasId, model) => {
    const ctx = el(canvasId);
    if(!window.Chart || !ctx) return null;
    const rows = model.rows;
    const labels = rows.map(r=>String(r.idx));
    const parc = rows.map(r=>Number(r.parcela.toFixed(2)));
    const amort = rows.map(r=>Number((r.amortMensal + r.amortExtra).toFixed(2)));
    const data = {
      labels,
      datasets: [
        { label:'Parcela', data: parc, borderWidth:2, pointRadius:0 },
        { label:'Amortização mensal', data: amort, borderWidth:2, pointRadius:0 }
      ]
    };
    return new Chart(ctx, { type:'line', data, options:{
      responsive:true,
      scales:{
        x:{ ticks:{ maxTicksLimit: 10 } },
        y:{ ticks:{ maxTicksLimit: 6 } }
      },
      plugins:{ legend:{ position:'top' } }
    }});
  };

  charts.pieBase = mkPie('pieBase', baseModel);
  charts.pieExtra = mkPie('pieExtra', extraModel);
  charts.lineBase = mkLine('lineBase', baseModel);
  charts.lineExtra = mkLine('lineExtra', extraModel);
}

function renderDetailTable(rows, viewMode){
  const thead = el('detailTable').querySelector('thead');
  const tbody = el('detailTable').querySelector('tbody');
  thead.innerHTML = '';
  tbody.innerHTML = '';

  if(viewMode === 'ANUAL'){
    thead.innerHTML = `<tr>
      <th>Ano</th>
      <th>Dívida</th>
      <th>Correção</th>
      <th>Dívida corrigida</th>
      <th>Juros</th>
      <th>Amort. mensal</th>
      <th>Taxas / Seguros</th>
      <th>Parcela</th>
      <th>Amortização</th>
      <th>Saldo</th>
    </tr>`;
    const annual = toAnnual(rows);
    for(const r of annual){
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.ano}</td>
        <td>${fmtBRL(r.divida)}</td>
        <td>${fmtBRL(r.correcao)}</td>
        <td>${fmtBRL(r.dividaCorr)}</td>
        <td>${fmtBRL(r.juros)}</td>
        <td>${fmtBRL(r.amortMensal)}</td>
        <td>${fmtBRL(r.taxas)}</td>
        <td>${fmtBRL(r.parcela)}</td>
        <td>${fmtBRL(r.amortExtra)}</td>
        <td>${fmtBRL(r.saldo)}</td>
      `;
      tbody.appendChild(tr);
    }
  }else{
    thead.innerHTML = `<tr>
      <th>Parcela</th>
      <th>Data</th>
      <th>Saldo antes</th>
      <th>Juros</th>
      <th>Amort. mensal</th>
      <th>Taxas / Seguros</th>
      <th>Correção</th>
      <th>Parcela</th>
      <th>Amortização extra</th>
      <th>Saldo</th>
    </tr>`;
    for(const r of rows){
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.idx}</td>
        <td>${r.date.toISOString().slice(0,7)}</td>
        <td>${fmtBRL(r.saldoAntes)}</td>
        <td>${fmtBRL(r.juros)}</td>
        <td>${fmtBRL(r.amortMensal)}</td>
        <td>${fmtBRL(r.taxas)}</td>
        <td>${fmtBRL(r.correcao)}</td>
        <td>${fmtBRL(r.parcela)}</td>
        <td>${fmtBRL(r.amortExtra)}</td>
        <td>${fmtBRL(r.saldoDepois)}</td>
      `;
      tbody.appendChild(tr);
    }
  }
}

let state = {
  plans: [],
  lastBase: null,
  lastExtra: null,
  activeTab: 'BASE'
};

function renderPlans(){
  const list = el('plansList');
  if(state.plans.length === 0){
    list.classList.add('muted');
    list.innerHTML = 'Nenhuma amortização extra adicionada.';
    return;
  }
  list.classList.remove('muted');
  list.innerHTML = '';
  state.plans.forEach((p, idx) => {
    const div = document.createElement('div');
    div.className = 'planItem';
    const modeLabel = p.mode === 'PRAZO' ? 'PRAZO' : 'PARCELA';
    const freqLabel = p.freq === 'UMA' ? 'UMA VEZ' : 'MÚLTIPLAS';
    div.innerHTML = `
      <div class="planText">
        Amortizando <span class="planPill">${fmtBRL(p.amount)}</span>
        por <span class="planPill">${modeLabel}</span>
        ${p.freq === 'UMA' ? 'na' : 'a cada'}
        <span class="planPill">${p.freq === 'UMA' ? ('PARCELA ' + p.from) : (p.every + ' MESES')}</span>
        de <span class="planPill">PARCELA ${p.from}</span>
        até <span class="planPill">PARCELA ${p.to}</span>
      </div>
      <div class="planBtns">
        <button class="iconBtn danger" title="Excluir" data-del="${idx}">🗑️</button>
      </div>
    `;
    list.appendChild(div);
  });

  list.querySelectorAll('[data-del]').forEach(btn=>{
    btn.addEventListener('click', () => {
      const i = Number(btn.getAttribute('data-del'));
      state.plans.splice(i, 1);
      renderPlans();
      // auto re-simulate if we already have results
      if(state.lastBase) runSimulation();
    });
  });
}

function openModal(){
  el('modalBackdrop').classList.remove('hidden');
  el('planModal').classList.remove('hidden');
}
function closeModal(){
  el('modalBackdrop').classList.add('hidden');
  el('planModal').classList.add('hidden');
}

function setSeg(group, value){
  document.querySelectorAll(`[data-seg="${group}"]`).forEach(b=>{
    b.classList.toggle('active', b.getAttribute('data-value') === value);
  });
}

function getSeg(group){
  const active = document.querySelector(`[data-seg="${group}"].active`);
  return active ? active.getAttribute('data-value') : null;
}

function runSimulation(){
  const principal = parseBRNumber(el('principal').value);
  const ratePct = parseBRNumber(el('rate').value);
  const n = Number(el('n').value);
  const startDateStr = el('startDate').value;
  const system = el('system').value;
  const ratePeriod = el('ratePeriod').value;

  if(!(principal>0) || !(ratePct>=0) || !(n>0) || !startDateStr){
    alert('Preencha valor do empréstimo, data de início, taxa de juros e quantidade de parcelas.');
    return;
  }

  const startDate = new Date(startDateStr + 'T00:00:00');

  const baseModel = simulate({principal, startDate, system, ratePct, ratePeriod, n, plans: []});
  const extraModel = simulate({principal, startDate, system, ratePct, ratePeriod, n, plans: state.plans});

  state.lastBase = baseModel;
  state.lastExtra = extraModel;

  el('resultCard').classList.remove('hidden');
  el('detailCard').classList.remove('hidden');

  // Headline (economia / redução / data quitação)
  const economiza = baseModel.totals.totalPago - extraModel.totals.totalPago;
  const reduzParcelas = baseModel.totals.nParcelas - extraModel.totals.nParcelas;
  const quitacao = extraModel.totals.lastDate ? monthLabel(extraModel.totals.lastDate) : '—';
  const headline = el('headline');
  if(state.plans.length > 0 && economiza > 0){
    headline.classList.remove('hidden');
    headline.innerHTML = `Com a amortização realizada, o financiamento será quitado em <b><span class="hl strong">${quitacao}</span></b>, proporcionando uma economia de <b><span class="hl strong">${fmtBRL(economiza)}</span></b>, e redução de <b><span class="hl">${reduzParcelas} parcelas</span></b>. O montante total a ser pago será de <b><span class="hl">${fmtBRL(extraModel.totals.totalPago)}</span></b>.`;
  }else{
    headline.classList.add('hidden');
    headline.textContent = '';
  }

  el('kvBase').innerHTML = kvHTML(baseModel);
  el('kvExtra').innerHTML = kvHTML(extraModel);

  renderCharts(baseModel, extraModel);

  const viewMode = el('viewMode').value;
  const activeRows = state.activeTab === 'BASE' ? baseModel.rows : extraModel.rows;
  renderDetailTable(activeRows, viewMode);
}

function init(){
  // defaults from your screenshot
  el('principal').value = '118.310,51';
  const today = new Date();
  const pad = (x)=>String(x).padStart(2,'0');
  el('startDate').value = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`;
  el('rate').value = '4,75';
  el('n').value = 420;

  // Buttons
  el('btnSimulate').addEventListener('click', runSimulation);

  el('btnPrint').addEventListener('click', () => {
    if(!state.lastBase) runSimulation();
    window.print();
  });

  el('btnAddPlan').addEventListener('click', () => {
    // reset modal defaults
    el('planAmount').value = '5.000,00';
    el('planFrom').value = 1;
    el('planTo').value = Number(el('n').value || 1);
    el('planEvery').value = 12;
    setSeg('planMode', 'PRAZO');
    setSeg('planFreq', 'MULTI');
    openModal();
  });

  el('btnClearPlans').addEventListener('click', () => {
    state.plans = [];
    renderPlans();
    if(state.lastBase) runSimulation();
  });

  // Modal actions
  el('btnCancelPlan').addEventListener('click', closeModal);
  el('modalBackdrop').addEventListener('click', closeModal);

  document.querySelectorAll('.segBtn').forEach(b=>{
    b.addEventListener('click', () => {
      const group = b.getAttribute('data-seg');
      const value = b.getAttribute('data-value');
      setSeg(group, value);
    });
  });

  document.querySelectorAll('[data-step]').forEach(b=>{
    b.addEventListener('click', () => {
      const delta = Number(b.getAttribute('data-step'));
      const input = el('planEvery');
      input.value = clamp(Number(input.value || 1) + delta, 1, 999);
    });
  });

  el('btnSavePlan').addEventListener('click', () => {
    const amount = parseBRNumber(el('planAmount').value);
    const from = Number(el('planFrom').value);
    const to = Number(el('planTo').value);
    const mode = getSeg('planMode') || 'PRAZO';
    const freq = getSeg('planFreq') || 'UMA';
    const every = Number(el('planEvery').value);

    const n = Number(el('n').value || 1);

    if(!(amount>0) || !(from>=1) || !(to>=1) || from>to){
      alert('Preencha o valor e o intervalo de parcelas corretamente.');
      return;
    }

    state.plans.push({
      amount,
      mode,
      freq,
      every: clamp(every || 1, 1, 999),
      from: clamp(from, 1, n),
      to: clamp(to, 1, n)
    });
    renderPlans();
    closeModal();
    runSimulation();
  });

  // Tabs
  document.querySelectorAll('.tab').forEach(t=>{
    t.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(x=>x.classList.remove('active'));
      t.classList.add('active');
      state.activeTab = t.getAttribute('data-tab');
      if(state.lastBase){
        const viewMode = el('viewMode').value;
        const rows = state.activeTab === 'BASE' ? state.lastBase.rows : state.lastExtra.rows;
        renderDetailTable(rows, viewMode);
      }
    });
  });

  el('viewMode').addEventListener('change', () => {
    if(state.lastBase){
      const rows = state.activeTab === 'BASE' ? state.lastBase.rows : state.lastExtra.rows;
      renderDetailTable(rows, el('viewMode').value);
    }
  });

  el('btnDownloadCsv').addEventListener('click', () => {
    if(!state.lastBase) runSimulation();
    const rows = state.activeTab === 'BASE' ? state.lastBase.rows : state.lastExtra.rows;
    downloadCsv(rows, el('viewMode').value);
  });

  renderPlans();
}
document.addEventListener('DOMContentLoaded', init);
