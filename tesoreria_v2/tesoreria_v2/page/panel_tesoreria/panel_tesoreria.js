frappe.pages['panel-tesoreria'].on_page_load = function(wrapper) {
  const page = frappe.ui.make_app_page({ parent: wrapper, title: 'Panel de Tesoreria', single_column: true });
  page.set_primary_action('+ Nuevo Cobro', () => frappe.new_doc('Payment Entry', {payment_type: 'Receive'}), 'add');
  page.set_secondary_action('- Nuevo Pago', () => frappe.new_doc('Payment Entry', {payment_type: 'Pay'}));
  page.add_inner_button('Conciliacion Bancaria', () => frappe.set_route('query-report', 'Bank Reconciliation Statement'));
  const $c = $('<div class="pt-dash"></div>').appendTo(page.body);
  $('<style>'+getCSS()+'</style>').appendTo('head');
  loadDashboard($c);
};

function fmt(v) { return format_currency(v || 0, 'ARS', 0); }

async function loadDashboard($c) {
  $c.html('<div class="text-center" style="padding:40px"><i class="fa fa-spinner fa-spin fa-2x"></i><br>Cargando panel...</div>');
  try {
    const [kpis, factImpagas, provSaldos, suppliers, gastosFijos, descuentos, cajaSaldos, chEmitidos, chCartera] = await Promise.all([
      fetchKPIs(), fetchFacturasImpagas(), fetchProveedoresSaldos(), fetchSupplierGroups(),
      fetchGastosFijos(), fetchDescuentos(), fetchCajaSaldos(), fetchChequesEmitidos(), fetchChequesCartera()
    ]);
    const subGrp = new Set(suppliers.filter(s => s.supplier_group === 'Subcontratistas').map(s => s.name));
    const provNorm = provSaldos.filter(p => !subGrp.has(p.supplier));
    const provSub = provSaldos.filter(p => subGrp.has(p.supplier));
    let h = '';
    h += renderKPIs(kpis);
    h += renderSection('Facturas Impagas por Categoria P&L', renderFacturasTable(factImpagas), factImpagas.length + ' registros');
    h += renderSection('Cuenta Corriente Proveedores', renderCCBlocks(provNorm), provNorm.length + ' con saldo');
    h += renderSection('Cuenta Corriente Subcontratistas', renderCCBlocks(provSub), provSub.length + ' con saldo');
    h += renderSection('Gestion de Gastos Fijos', renderGastosFijos(gastosFijos), gastosFijos.length + ' recurrentes');
    h += renderSection('Descuentos Bancarios y Retenciones (30d)', renderDescuentos(descuentos));
    h += renderSection('Estado de Cajas y Bancos', renderCajas(cajaSaldos));
    h += renderSection('Cheques Emitidos (pendientes)', renderChequesEmitidos(chEmitidos));
    h += renderSection('Cheques en Cartera (recibidos)', renderChequesCartera(chCartera));
    $c.html(h);
    bindEvents($c);
  } catch(e) {
    $c.html('<div class="text-danger" style="padding:20px">Error: ' + e.message + '<br><pre>' + e.stack + '</pre></div>');
    console.error(e);
  }
}

// ===== DATA FETCHING =====

async function fetchKPIs() {
  const [r1, r2, r3, r4, r5, r6] = await Promise.all([
    frappe.xcall('frappe.desk.query_report.run', {report_name: 'Saldo Consolidado Cajas', filters: {}}),
    frappe.xcall('frappe.desk.query_report.run', {report_name: 'Saldo Valores Cartera', filters: {}}),
    frappe.xcall('frappe.desk.query_report.run', {report_name: 'Cheques por Vencer Conteo', filters: {}}),
    frappe.xcall('frappe.client.get_list', {doctype: 'Sales Invoice', filters: [['docstatus','=',1],['outstanding_amount','>',0]], fields: ['count(name) as cnt','sum(outstanding_amount) as total'], limit_page_length: 0}),
    frappe.xcall('frappe.client.get_list', {doctype: 'Purchase Invoice', filters: [['docstatus','=',1],['outstanding_amount','>',0],['is_return','=',0]], fields: ['count(name) as cnt','sum(outstanding_amount) as total'], limit_page_length: 0}),
    frappe.xcall('frappe.client.get_list', {doctype: 'Payment Entry', filters: [['docstatus','=',1],['posting_date','>=',frappe.datetime.month_start()],['posting_date','<=',frappe.datetime.month_end()]], fields: ['payment_type','sum(paid_amount) as total','count(name) as cnt'], group_by: 'payment_type', limit_page_length: 0})
  ]);
  const cobros = r6.find(r => r.payment_type === 'Receive') || {total: 0, cnt: 0};
  const pagos = r6.find(r => r.payment_type === 'Pay') || {total: 0, cnt: 0};
  return {
    saldoTotal: r1.result && r1.result[0] ? r1.result[0][0] : 0,
    valoresCartera: r2.result && r2.result[0] ? r2.result[0][0] : 0,
    chequesPorVencer: r3.result && r3.result[0] ? r3.result[0][0] : 0,
    porCobrar: r4[0]?.total || 0, porCobrarCnt: r4[0]?.cnt || 0,
    porPagar: r5[0]?.total || 0, porPagarCnt: r5[0]?.cnt || 0,
    cobrosMes: cobros.total || 0, cobrosCnt: cobros.cnt || 0,
    pagosMes: pagos.total || 0, pagosCnt: pagos.cnt || 0
  };
}

async function fetchFacturasImpagas() {
  const r = await frappe.xcall('frappe.desk.query_report.run', {report_name: 'Facturas Compra Impagas por Categoria', filters: {}});
  return (r.result || []).map(row => ({mes: row[0], categoria: row[1], monto: row[2]}));
}

async function fetchProveedoresSaldos() {
  const invs = await frappe.xcall('frappe.client.get_list', {
    doctype: 'Purchase Invoice',
    filters: [['docstatus','=',1],['outstanding_amount','>',0],['is_return','=',0]],
    fields: ['supplier','supplier_name','outstanding_amount'],
    order_by: 'outstanding_amount desc',
    limit_page_length: 0
  });
  const map = {};
  invs.forEach(i => {
    if (!map[i.supplier]) map[i.supplier] = {supplier: i.supplier, name: i.supplier_name, saldo: 0, cnt: 0};
    map[i.supplier].saldo += i.outstanding_amount;
    map[i.supplier].cnt++;
  });
  return Object.values(map).sort((a, b) => b.saldo - a.saldo);
}

async function fetchSupplierGroups() {
  return frappe.xcall('frappe.client.get_list', {doctype: 'Supplier', fields: ['name','supplier_group'], limit_page_length: 0});
}

async function fetchGastosFijos() {
  const ars = await frappe.xcall('frappe.client.get_list', {
    doctype: 'Auto Repeat',
    filters: [['disabled','=',0],['reference_doctype','=','Purchase Invoice']],
    fields: ['name','reference_document','frequency','next_schedule_date','status'],
    limit_page_length: 0
  });
  const details = await Promise.all(ars.map(a =>
    frappe.xcall('frappe.client.get_value', {doctype: 'Purchase Invoice', filters: a.reference_document, fieldname: ['supplier_name','grand_total','title']})
  ));
  return ars.map((a, i) => ({
    ...a,
    supplier: details[i]?.message?.supplier_name || '',
    monto: details[i]?.message?.grand_total || 0,
    concepto: details[i]?.message?.title || a.reference_document
  }));
}

async function fetchDescuentos() {
  return frappe.xcall('frappe.client.get_list', {
    doctype: 'GL Entry',
    filters: [
      ['account','in',[
        '5.1.3.08.00 - Gastos Bancarios - Administraci\u00f3n - GD',
        '5.1.7.01.00 - Impuesto al Cheque - GD',
        '1.1.4.01.03 - Percepciones y Retenciones Impto. a las Ganancias - GD',
        '1.1.4.01.04 - Percepciones y Retenciones Impto. a los - GD',
        '1.1.4.01.10 - Percepciones y Retenciones de IVA - GD'
      ]],
      ['is_cancelled','=',0],
      ['posting_date','>=',frappe.datetime.add_days(frappe.datetime.get_today(), -30)]
    ],
    fields: ['posting_date','account','voucher_type','voucher_no','party','debit','credit'],
    order_by: 'posting_date desc',
    limit_page_length: 50
  });
}

async function fetchCajaSaldos() {
  const r = await frappe.xcall('frappe.desk.query_report.run', {report_name: 'Saldo por Caja', filters: {}});
  return (r.result || []).map(row => ({cuenta: row[0], tipo: row[1], saldo: row[2]}));
}

async function fetchChequesEmitidos() {
  const r = await frappe.xcall('frappe.desk.query_report.run', {report_name: 'Cheques Emitidos Detalle', filters: {}});
  return (r.result || []).map(row => ({vencimiento: row[0], semana: row[1], nro: row[2], proveedor: row[3], tipo: row[4], monto: row[5], comprobante: row[6]}));
}

async function fetchChequesCartera() {
  const r = await frappe.xcall('frappe.desk.query_report.run', {report_name: 'Cheques en Cartera', filters: {}});
  return (r.result || []).map(row => Array.isArray(row) ? {fecha: row[0], nro: row[1], cliente: row[2], tipo: row[3], monto: row[4]} : row);
}

// ===== RENDERING =====

function renderKPIs(k) {
  function card(label, value, color, sub) {
    return '<div class="pt-kpi"><div class="pt-kpi-label">' + label + '</div><div class="pt-kpi-value" style="color:' + color + '">' + fmt(value) + '</div><div class="pt-kpi-sub">' + sub + '</div></div>';
  }
  return '<div class="pt-kpi-row">' +
    card('Saldo Total Cajas', k.saldoTotal, '#2490ef', '') +
    card('Total Por Cobrar', k.porCobrar, '#29cd42', k.porCobrarCnt + ' facturas') +
    card('Total Por Pagar', k.porPagar, '#ff5858', k.porPagarCnt + ' facturas') +
    card('Cobros del Mes', k.cobrosMes, '#29cd42', k.cobrosCnt + ' cobros') +
    '</div><div class="pt-kpi-row">' +
    card('Pagos del Mes', k.pagosMes, '#ff5858', k.pagosCnt + ' pagos') +
    card('Cheques en Cartera', k.valoresCartera, '#2490ef', '') +
    card('Cheques por Vencer (30d)', k.chequesPorVencer, '#ffa00a', 'cheques') +
    card('&nbsp;', 0, 'transparent', '') +
    '</div>';
}

function renderSection(title, content, badge) {
  return '<div class="pt-section"><div class="pt-section-header"><h2>' + title + '</h2>' +
    (badge ? '<span class="pt-badge">' + badge + '</span>' : '') +
    '</div>' + content + '</div>';
}

function renderFacturasTable(data) {
  if (!data.length) return '<p class="text-muted">No hay facturas impagas</p>';
  const cats = {};
  data.forEach(d => { if (!cats[d.categoria]) cats[d.categoria] = []; cats[d.categoria].push(d); });
  let h = '<table class="pt-table"><thead><tr><th>Categoria P&L</th><th>Mes</th><th class="num">Impago</th></tr></thead><tbody>';
  let gt = 0;
  Object.keys(cats).sort().forEach(cat => {
    let ct = 0;
    cats[cat].forEach(d => ct += d.monto);
    gt += ct;
    h += '<tr class="pt-subtotal"><td colspan="2">' + cat + '</td><td class="num">' + fmt(ct) + '</td></tr>';
    cats[cat].forEach(d => {
      h += '<tr><td class="text-muted"></td><td>' + d.mes + '</td><td class="num">' + fmt(d.monto) + '</td></tr>';
    });
  });
  h += '<tr class="pt-grand"><td colspan="2">TOTAL</td><td class="num">' + fmt(gt) + '</td></tr></tbody></table>';
  return h;
}

function renderCCBlocks(provs) {
  if (!provs.length) return '<p class="text-muted">Sin saldos pendientes</p>';
  return provs.map(p =>
    '<div class="pt-prov"><div class="pt-prov-header" data-supplier="' + p.supplier + '">' +
    '<span class="pt-arrow">&#9654;</span>' +
    '<span class="pt-prov-name">' + p.name + '</span>' +
    '<span class="pt-prov-cnt">' + p.cnt + ' fact.</span>' +
    '<span class="pt-prov-saldo" style="color:#ff5858">' + fmt(p.saldo) + '</span>' +
    '</div><div class="pt-prov-detail" style="display:none">' +
    '<div class="text-center text-muted" style="padding:10px"><i class="fa fa-spinner fa-spin"></i></div>' +
    '</div></div>'
  ).join('');
}

function renderGastosFijos(data) {
  if (!data.length) return '<p class="text-muted">Sin gastos fijos configurados</p>';
  let h = '<p class="text-muted" style="margin-bottom:10px;font-size:12px">ERPNext crea borradores mensuales. <a href="/app/auto-repeat?reference_doctype=Purchase+Invoice">Ver todos</a></p>';
  h += '<table class="pt-table"><thead><tr><th>Concepto</th><th>Proveedor</th><th>Frecuencia</th><th>Estado</th><th class="num">Ultimo Monto</th><th>Proxima</th><th></th></tr></thead><tbody>';
  data.forEach(d => {
    h += '<tr><td><strong>' + d.concepto + '</strong></td><td>' + d.supplier + '</td><td>' + d.frequency +
      '</td><td><span class="pt-status-active">' + d.status + '</span></td><td class="num">' + fmt(d.monto) +
      '</td><td>' + frappe.datetime.str_to_user(d.next_schedule_date) +
      '</td><td><a href="/app/auto-repeat/' + d.name + '" class="btn btn-xs btn-default">Editar</a></td></tr>';
  });
  h += '</tbody></table>';
  h += '<div style="margin-top:8px"><a href="/app/auto-repeat/new?reference_doctype=Purchase+Invoice" class="btn btn-xs btn-primary-dark">+ Agregar gasto fijo</a></div>';
  return h;
}

function renderDescuentos(data) {
  if (!data.length) return '<p class="text-muted">Sin descuentos en 30 dias</p>';
  let h = '<table class="pt-table"><thead><tr><th>Fecha</th><th>Cuenta</th><th>Comprobante</th><th>Tercero</th><th class="num">Monto</th></tr></thead><tbody>';
  let total = 0;
  data.forEach(d => {
    const m = d.debit || d.credit || 0;
    total += m;
    const a = d.account.replace(/[\d.]+\s*-\s*/, '').replace(' - GD', '');
    h += '<tr><td>' + frappe.datetime.str_to_user(d.posting_date) + '</td><td>' + a +
      '</td><td><a href="/app/' + frappe.router.slug(d.voucher_type) + '/' + d.voucher_no + '">' + d.voucher_no +
      '</a></td><td>' + (d.party || '') + '</td><td class="num" style="color:#ff5858">' + fmt(m) + '</td></tr>';
  });
  h += '<tr class="pt-grand"><td colspan="4">TOTAL</td><td class="num" style="color:#ff5858">' + fmt(total) + '</td></tr></tbody></table>';
  return h;
}

function renderCajas(data) {
  if (!data.length) return '<p class="text-muted">Sin datos de cajas</p>';
  return data.map(c =>
    '<div class="pt-caja"><div class="pt-caja-header">' +
    '<span class="pt-caja-name">' + c.cuenta + '</span>' +
    '<span class="pt-caja-tipo">' + c.tipo + '</span>' +
    '<span class="pt-caja-saldo" style="color:' + (c.saldo >= 0 ? '#2490ef' : '#ff5858') + '">' + fmt(c.saldo) + '</span>' +
    '</div><div class="pt-caja-toggle" data-account="' + c.cuenta + '">' +
    '<span class="pt-arrow">&#9654;</span> Movimientos (30d)</div>' +
    '<div class="pt-caja-detail" style="display:none"><div class="text-center text-muted" style="padding:10px"><i class="fa fa-spinner fa-spin"></i></div></div></div>'
  ).join('');
}

function renderChequesEmitidos(data) {
  if (!data.length) return '<p class="text-muted">Sin cheques emitidos pendientes</p>';
  let h = '<table class="pt-table"><thead><tr><th>Vencimiento</th><th>Semana</th><th>Nro</th><th>Proveedor</th><th>Tipo</th><th class="num">Monto</th></tr></thead><tbody>';
  let cw = '', wt = 0, gt = 0;
  data.forEach((d, i) => {
    if (d.semana !== cw) {
      if (cw) h += '<tr class="pt-subtotal"><td colspan="5">Subtotal ' + cw + '</td><td class="num">' + fmt(wt) + '</td></tr>';
      cw = d.semana; wt = 0;
    }
    wt += d.monto; gt += d.monto;
    h += '<tr><td>' + (d.vencimiento ? frappe.datetime.str_to_user(d.vencimiento) : '') + '</td><td class="text-muted">' + d.semana +
      '</td><td>' + (d.nro || '') + '</td><td>' + d.proveedor + '</td><td>' + d.tipo + '</td><td class="num">' + fmt(d.monto) + '</td></tr>';
    if (i === data.length - 1) h += '<tr class="pt-subtotal"><td colspan="5">Subtotal ' + cw + '</td><td class="num">' + fmt(wt) + '</td></tr>';
  });
  h += '<tr class="pt-grand"><td colspan="5">TOTAL</td><td class="num" style="color:#ff5858">' + fmt(gt) + '</td></tr></tbody></table>';
  return h;
}

function renderChequesCartera(data) {
  if (!data.length) return '<p class="text-muted">Sin cheques en cartera</p>';
  let h = '<table class="pt-table"><thead><tr><th>Fecha Cobro</th><th>Nro</th><th>Cliente</th><th>Tipo</th><th class="num">Monto</th></tr></thead><tbody>';
  let t = 0;
  data.forEach(d => {
    t += (d.monto || 0);
    h += '<tr><td>' + (d.fecha ? frappe.datetime.str_to_user(d.fecha) : '') + '</td><td>' + (d.nro || '') +
      '</td><td>' + (d.cliente || '') + '</td><td>' + (d.tipo || '') + '</td><td class="num">' + fmt(d.monto || 0) + '</td></tr>';
  });
  h += '<tr class="pt-grand"><td colspan="4">TOTAL EN CARTERA</td><td class="num" style="color:#2490ef">' + fmt(t) + '</td></tr></tbody></table>';
  return h;
}

// ===== EVENTS =====

function bindEvents($c) {
  // Expandir/colapsar proveedor
  $c.on('click', '.pt-prov-header', async function() {
    const $t = $(this), $d = $t.next('.pt-prov-detail'), supplier = $t.data('supplier');
    if ($d.is(':visible')) { $d.slideUp(150); $t.find('.pt-arrow').html('&#9654;'); return; }
    $t.find('.pt-arrow').html('&#9660;');
    $d.slideDown(150);
    if ($d.find('table').length) return; // ya cargado
    const entries = await frappe.xcall('frappe.client.get_list', {
      doctype: 'GL Entry',
      filters: {party_type: 'Supplier', party: supplier, is_cancelled: 0, posting_date: ['>=', frappe.datetime.add_days(frappe.datetime.get_today(), -90)]},
      fields: ['posting_date','voucher_type','voucher_no','debit','credit'],
      order_by: 'posting_date asc, creation asc',
      limit_page_length: 200
    });
    let h = '<table class="pt-table pt-table-sm"><thead><tr><th>Fecha</th><th>Tipo</th><th>Comprobante</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead><tbody>';
    let bal = 0;
    entries.forEach(e => {
      bal += (e.credit - e.debit);
      h += '<tr><td>' + frappe.datetime.str_to_user(e.posting_date) + '</td><td>' + e.voucher_type +
        '</td><td><a href="/app/' + frappe.router.slug(e.voucher_type) + '/' + e.voucher_no + '">' + e.voucher_no +
        '</a></td><td class="num">' + (e.debit ? fmt(e.debit) : '') + '</td><td class="num">' + (e.credit ? fmt(e.credit) : '') +
        '</td><td class="num" style="color:' + (bal > 0 ? '#ff5858' : '#29cd42') + '">' + fmt(Math.abs(bal)) + '</td></tr>';
    });
    h += '</tbody></table>';
    if (!entries.length) h = '<p class="text-muted" style="padding:8px">Sin movimientos (90d)</p>';
    $d.html(h);
  });

  // Expandir/colapsar caja
  $c.on('click', '.pt-caja-toggle', async function() {
    const $t = $(this), $d = $t.next('.pt-caja-detail'), account = $t.data('account');
    if ($d.is(':visible')) { $d.slideUp(150); $t.find('.pt-arrow').html('&#9654;'); return; }
    $t.find('.pt-arrow').html('&#9660;');
    $d.slideDown(150);
    if ($d.find('table').length) return;
    const entries = await frappe.xcall('frappe.client.get_list', {
      doctype: 'GL Entry',
      filters: {account: ['like', '%' + account + '%'], is_cancelled: 0, posting_date: ['>=', frappe.datetime.add_days(frappe.datetime.get_today(), -30)]},
      fields: ['posting_date','voucher_type','voucher_no','party','debit','credit'],
      order_by: 'posting_date desc, creation desc',
      limit_page_length: 100
    });
    let h = '<table class="pt-table pt-table-sm"><thead><tr><th>Fecha</th><th>Tipo</th><th>Comprobante</th><th>Tercero</th><th class="num">Ingreso</th><th class="num">Egreso</th></tr></thead><tbody>';
    entries.forEach(e => {
      h += '<tr><td>' + frappe.datetime.str_to_user(e.posting_date) + '</td><td>' + e.voucher_type +
        '</td><td><a href="/app/' + frappe.router.slug(e.voucher_type) + '/' + e.voucher_no + '">' + e.voucher_no +
        '</a></td><td>' + (e.party || '') + '</td><td class="num">' + (e.debit ? '<span style="color:#29cd42">' + fmt(e.debit) + '</span>' : '') +
        '</td><td class="num">' + (e.credit ? '<span style="color:#ff5858">' + fmt(e.credit) + '</span>' : '') + '</td></tr>';
    });
    h += '</tbody></table>';
    if (!entries.length) h = '<p class="text-muted" style="padding:8px">Sin movimientos (30d)</p>';
    $d.html(h);
  });
}

// ===== CSS =====

function getCSS() {
  return `
.pt-dash { padding: 15px; }
.pt-kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 8px; }
.pt-kpi { background: #fff; border: 1px solid #d1d8dd; border-radius: 8px; padding: 14px; }
.pt-kpi-label { font-size: 11px; color: #6c7680; text-transform: uppercase; letter-spacing: .5px; margin-bottom: 3px; }
.pt-kpi-value { font-size: 20px; font-weight: 700; }
.pt-kpi-sub { font-size: 11px; color: #8d99a6; margin-top: 2px; }
.pt-section { background: #fff; border: 1px solid #d1d8dd; border-radius: 8px; padding: 16px; margin-bottom: 14px; margin-top: 14px; }
.pt-section-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.pt-section-header h2 { font-size: 15px; font-weight: 600; margin: 0; }
.pt-badge { background: #e8e8e8; color: #6c7680; font-size: 11px; padding: 2px 8px; border-radius: 10px; }
.pt-table { width: 100%; border-collapse: collapse; }
.pt-table th { text-align: left; font-size: 11px; color: #6c7680; text-transform: uppercase; letter-spacing: .5px; padding: 8px 10px; border-bottom: 2px solid #d1d8dd; }
.pt-table td { padding: 7px 10px; border-bottom: 1px solid #ededed; font-size: 13px; }
.pt-table tr:hover { background: #f7f8fa; }
.pt-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.pt-table th.num { text-align: right; }
.pt-subtotal td { font-weight: 700; background: #f0f4f7; border-top: 2px solid #d1d8dd; }
.pt-grand td { font-weight: 700; background: #e4ecf5; border-top: 2px solid #2490ef; font-size: 14px; }
.pt-table-sm td { padding: 5px 8px; font-size: 12px; }
.pt-table-sm th { padding: 5px 8px; }
.pt-status-active { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; background: #e8f5e9; color: #29cd42; }
.pt-prov { border: 1px solid #ededed; border-radius: 6px; margin-bottom: 6px; }
.pt-prov-header { display: flex; align-items: center; padding: 10px 12px; cursor: pointer; gap: 12px; }
.pt-prov-header:hover { background: #f7f8fa; }
.pt-prov-name { font-weight: 600; flex: 1; }
.pt-prov-cnt { color: #8d99a6; font-size: 11px; }
.pt-prov-saldo { font-weight: 700; font-size: 14px; }
.pt-arrow { color: #8d99a6; font-size: 10px; }
.pt-prov-detail { padding: 0 12px 12px; }
.pt-caja { border: 1px solid #ededed; border-radius: 6px; padding: 12px; margin-bottom: 10px; }
.pt-caja-header { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
.pt-caja-name { font-weight: 600; font-size: 14px; flex: 1; }
.pt-caja-tipo { color: #8d99a6; font-size: 11px; }
.pt-caja-saldo { font-weight: 700; font-size: 18px; }
.pt-caja-toggle { cursor: pointer; color: #6c7680; font-size: 12px; font-weight: 600; padding: 4px 0; user-select: none; }
.pt-caja-toggle:hover { color: #2490ef; }
.pt-caja-detail { padding-top: 8px; }
@media (max-width: 900px) { .pt-kpi-row { grid-template-columns: repeat(2, 1fr); } }
`;
}
